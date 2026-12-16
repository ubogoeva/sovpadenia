import { DurableObject } from 'cloudflare:workers';
import { DECKS, blitzDeck, autoGroup, groupValue, points, shuffle } from './game.js';

const VERSION = '2026-12-16.4';

// Воркер: статика из public/, WebSocket /ws/КОД уходит в комнату (Durable Object на код).
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/ws\/([A-Za-z0-9]{3,8})$/);
    if (m) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(m[1].toUpperCase())).fetch(req);
    }
    if (url.pathname === '/version') return Response.json({ version: VERSION, colo: req.cf?.colo || null, country: req.cf?.country || null });
    return env.ASSETS.fetch(req);
  },
};

const MAX_PLAYERS = 12;
const ROOM_TTL = 3 * 24 * 3600 * 1000; // комната без активности стирается через 3 дня
// Присутствие: клиент шлёт ping раз в 10 с. Сокет без сообщений 30 с считаем мёртвым
// (телефон уснул, сеть пропала, вкладку закрыли без close-фрейма).
const STALE = 30000;
const HOST_GRACE = 15000;  // столько ждём ведущего, потом ведущим становится первый игрок в сети
const LOBBY_DROP = 30000;  // в лобби отвалившийся игрок исчезает из списка через это время
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const clone = x => JSON.parse(JSON.stringify(x));
const MODES = ['box', 'owl', 'lark', 'mixed'];
const BOX = ['owl', 'lark', 'blitz']; // порядок раундов «как в коробке»
const scoring = rtype => rtype === 'lark' ? 'unique' : 'match';
// Комнаты, сохранённые старой версией, переводим на новые режимы
function migrate(g) {
  if (!g) return g;
  const old = { match: 'owl', unique: 'lark' };
  if (old[g.settings.mode]) g.settings.mode = old[g.settings.mode];
  if (![3, 6, 9, 12].includes(g.settings.rounds)) g.settings.rounds = 6;
  if (!g.rtype) { g.rtype = g.rmode === 'unique' ? 'lark' : 'owl'; g.cats = g.cat ? [g.cat] : []; }
  if (!g.decks?.blitz) g.decks = null;
  return g;
}

function newGame(code) {
  return {
    code, host: null, phase: 'lobby', players: [], scores: {},
    settings: { mode: 'box', rounds: 6, per: 5, timer: 90, custom: '' },
    decks: null, used: [], bi: 0, round: 0, rtype: 'owl', rmode: 'match', cats: [], cat: '', deadline: null,
    answers: {}, submitted: {}, ans: [], groups: [], auto: [], hist: [], touched: Date.now(),
  };
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => { this.g = migrate((await ctx.storage.get('g')) || null); });
  }

  async fetch() {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 20000) return;
    let msg; try { msg = JSON.parse(raw); } catch { return; }
    await this.handle(ws, msg);
  }
  async webSocketClose(ws, code, reason) { try { ws.close(code, reason); } catch {} await this.presence(ws); }
  async webSocketError(ws) { await this.presence(ws); }

  // Пересчитать, кто в сети; если что-то поменялось — сохранить и разослать всем
  async presence(exclude) {
    if (!this.g) return;
    if (this.sweep(exclude)) { await this.save(); this.broadcast(exclude); }
  }

  sweep(exclude) {
    const g = this.g, now = Date.now(), on = this.online(exclude);
    let ch = false;
    g.off = g.off || {};
    for (const p of g.players) {
      if (on.has(p.id)) { if (g.off[p.id]) { delete g.off[p.id]; ch = true; } }
      // замолчавший сокет считаем ушедшим с момента последнего сообщения, закрытый — с текущего момента
      else if (!g.off[p.id]) { g.off[p.id] = this.lastSeen[p.id] || now; ch = true; }
    }
    if (g.phase === 'lobby') {
      const keep = g.players.filter(p => !g.off[p.id] || now - g.off[p.id] < LOBBY_DROP);
      if (keep.length !== g.players.length) {
        for (const p of g.players) if (!keep.includes(p)) this.forget(p.id);
        g.players = keep; ch = true;
      }
    }
    const hostHere = g.players.some(p => p.id === g.host);
    if (!on.has(g.host) && (!hostHere || now - (g.off[g.host] || 0) >= HOST_GRACE)) {
      const nh = g.players.find(p => on.has(p.id));
      if (nh && nh.id !== g.host) { g.host = nh.id; ch = true; }
    }
    // все, кто в сети, уже сдали ответы — закрываем приём
    if (g.phase === 'write' && on.size && g.players.filter(p => on.has(p.id)).every(p => g.submitted[p.id])) { this.endWrite(); ch = true; }
    return ch;
  }

  forget(pid) {
    const g = this.g;
    delete g.scores[pid]; delete g.answers[pid]; delete g.submitted[pid]; if (g.off) delete g.off[pid];
  }

  async alarm() {
    const g = this.g;
    if (!g) return;
    if (g.phase === 'write' && g.deadline && Date.now() >= g.deadline - 300) {
      this.endWrite(); await this.save(); this.broadcast(); return;
    }
    if (Date.now() - g.touched > ROOM_TTL && this.online().size === 0) {
      await this.ctx.storage.deleteAll(); this.g = null; return;
    }
    await this.armAlarm();
  }

  async armAlarm() {
    const g = this.g;
    const t = g.phase === 'write' && g.deadline ? g.deadline : g.touched + ROOM_TTL;
    await this.ctx.storage.setAlarm(t);
  }

  online(exclude) {
    const s = new Set(), now = Date.now();
    this.lastSeen = {};
    for (const w of this.ctx.getWebSockets()) {
      if (w === exclude) {
        const a = w.deserializeAttachment();
        if (a?.pid) this.lastSeen[a.pid] = Math.max(this.lastSeen[a.pid] || 0, a.seen || 0);
        continue;
      }
      const a = w.deserializeAttachment();
      if (!a?.pid) continue;
      if (now - (a.seen || 0) > STALE) { this.lastSeen[a.pid] = Math.max(this.lastSeen[a.pid] || 0, a.seen || 0); try { w.close(4001, 'stale'); } catch {} continue; }
      s.add(a.pid);
    }
    return s;
  }

  err(ws, msg) { try { ws.send(JSON.stringify({ t: 'err', msg })); } catch {} }
  async save() { this.g.touched = Date.now(); await this.ctx.storage.put('g', this.g); await this.armAlarm(); }

  async handle(ws, msg) {
    if (msg.t === 'hello') return this.hello(ws, msg);
    const att = ws.deserializeAttachment();
    if (att) { att.seen = Date.now(); ws.serializeAttachment(att); }
    const g = this.g, pid = att?.pid;
    if (!g || !pid) return;
    if (!g.players.some(p => p.id === pid)) { try { ws.send('{"t":"rehello"}'); } catch {} return; }
    if (msg.t === 'ping') { try { ws.send('{"t":"pong"}'); } catch {} return this.presence(); }
    const host = g.host === pid;
    let quiet = false;

    switch (msg.t) {
      case 'settings': {
        if (!host || g.phase !== 'lobby') return;
        const s = msg.settings || {}, S = g.settings;
        if (MODES.includes(s.mode)) S.mode = s.mode;
        if ([3, 6, 9, 12].includes(s.rounds)) S.rounds = s.rounds;
        if ([1, 3, 5].includes(s.per)) S.per = s.per;
        if ([0, 60, 90, 120].includes(s.timer)) S.timer = s.timer;
        if (typeof s.custom === 'string') S.custom = s.custom.slice(0, 4000);
        break;
      }
      case 'start': {
        if (!host || !['lobby', 'final'].includes(g.phase)) return;
        if (g.players.length < 3) return this.err(ws, 'Нужно хотя бы три игрока');
        const own = g.settings.custom.split('\n').map(s => clean(s, 80)).filter(Boolean);
        g.decks = this.makeDecks(own);
        g.used = []; g.bi = 0;
        g.scores = Object.fromEntries(g.players.map(p => [p.id, 0]));
        g.hist = []; g.round = 0;
        this.nextRound();
        break;
      }
      case 'answers': {
        if (g.phase !== 'write') return;
        const list = (Array.isArray(msg.list) ? msg.list : []).slice(0, g.rtype === 'blitz' ? g.cats.length : g.settings.per).map(s => clean(s, 40));
        const was = !!g.submitted[pid];
        g.answers[pid] = list;
        g.submitted[pid] = !!msg.final;
        quiet = was === g.submitted[pid]; // черновик: остальным знать нечего
        const on = this.online();
        if (g.players.filter(p => on.has(p.id)).every(p => g.submitted[p.id])) { this.endWrite(); quiet = false; }
        break;
      }
      case 'endWrite': if (!host || g.phase !== 'write') return; this.endWrite(); break;
      case 'move': {
        if (!host || g.phase !== 'group') return;
        const id = String(msg.aid);
        const a = g.ans.find(x => x.id === id);
        if (!a) return;
        const ciOf = grp => g.ans.find(x => x.id === grp[0])?.ci || 0;
        if (msg.to !== 'new' && !(Number.isInteger(msg.to) && g.groups[msg.to] && ciOf(g.groups[msg.to]) === (a.ci || 0))) return;
        const gs = g.groups.map(x => x.filter(y => y !== id));
        if (msg.to === 'new') {
          // новая группа встаёт в конец своей категории
          let at = gs.length;
          for (let i = gs.length - 1; i >= 0; i--) if (gs[i].length && ciOf(gs[i]) === (a.ci || 0)) { at = i + 1; break; }
          gs.splice(at, 0, [id]);
        } else gs[msg.to].push(id);
        g.groups = gs.filter(x => x.length);
        break;
      }
      case 'reset': if (!host || g.phase !== 'group') return; g.groups = clone(g.auto); break;
      case 'score': {
        if (!host || g.phase !== 'group') return;
        const p = points(g.groups, g.ans, scoring(g.rtype));
        for (const [id, v] of Object.entries(p)) if (id in g.scores) g.scores[id] += v;
        g.hist.push({ r: g.round, rtype: g.rtype, cats: g.cats, p });
        g.phase = 'result';
        break;
      }
      case 'next': {
        if (!host || g.phase !== 'result') return;
        if (g.round >= g.settings.rounds) g.phase = 'final'; else this.nextRound();
        break;
      }
      case 'lobby': if (!host || g.phase !== 'final') return; g.phase = 'lobby'; g.hist = []; g.round = 0; break;
      case 'claimHost': if (this.online().has(g.host)) return; g.host = pid; break;
      case 'leave': {
        g.players = g.players.filter(p => p.id !== pid);
        this.forget(pid);
        ws.serializeAttachment({ pid: null });
        if (host) { const on = this.online(ws); g.host = g.players.find(p => on.has(p.id))?.id || g.players[0]?.id || null; }
        try { ws.close(1000, 'left'); } catch {}
        this.sweep(ws);
        await this.save(); this.broadcast(ws);
        return;
      }
      case 'kick': {
        if (!host || msg.pid === pid) return;
        g.players = g.players.filter(p => p.id !== msg.pid);
        delete g.scores[msg.pid]; delete g.answers[msg.pid]; delete g.submitted[msg.pid];
        for (const w of this.ctx.getWebSockets()) if (w.deserializeAttachment()?.pid === msg.pid) { this.err(w, 'Ведущий убрал вас из комнаты'); try { w.close(4000, 'kicked'); } catch {} }
        break;
      }
      default: return;
    }
    await this.save();
    if (!quiet) this.broadcast();
  }

  async hello(ws, msg) {
    const pid = clean(msg.pid, 64), name = clean(msg.name, 16);
    if (!pid || !name) return this.err(ws, 'Нужно имя');
    if (!this.g) this.g = newGame(clean(msg.code, 8).toUpperCase());
    const g = this.g;
    let p = g.players.find(x => x.id === pid);
    const taken = n => g.players.some(x => x.id !== pid && x.name.toLowerCase() === n.toLowerCase());
    if (!p) {
      if (g.players.length >= MAX_PLAYERS) return this.err(ws, 'Комната заполнена');
      let n = name, i = 2;
      while (taken(n)) n = `${name} ${i++}`;
      p = { id: pid, name: n };
      g.players.push(p);
      if (g.phase !== 'lobby') g.scores[pid] = g.scores[pid] || 0;
    } else if (name !== p.name && !taken(name)) p.name = name;
    if (!g.host || !g.players.some(x => x.id === g.host)) g.host = pid;
    ws.serializeAttachment({ pid, seen: Date.now() });
    if (g.off) delete g.off[pid];
    this.sweep();
    await this.save();
    this.broadcast();
  }

  makeDecks(own = []) {
    return {
      owl: shuffle([...new Set([...own, ...DECKS.owl])]),
      lark: shuffle([...new Set([...own, ...DECKS.lark])]),
      blitz: blitzDeck(),
    };
  }

  nextRound() {
    const g = this.g, S = g.settings;
    g.round++;
    g.rtype = S.mode === 'box' ? BOX[(g.round - 1) % 3] : S.mode === 'mixed' ? BOX[Math.floor(Math.random() * 3)] : S.mode;
    g.rmode = scoring(g.rtype);
    if (!g.decks) g.decks = this.makeDecks();
    if (!g.used) g.used = [];
    if (g.rtype === 'blitz') {
      g.cats = g.decks.blitz[(g.bi++) % g.decks.blitz.length];
    } else {
      // без повторов за игру
      const deck = g.decks[g.rtype];
      let c = deck.find(x => !g.used.includes(x));
      if (!c) { g.used = []; c = deck[0]; }
      g.used.push(c); g.cats = [c];
    }
    g.cat = g.cats.join(' · ');
    g.answers = {}; g.submitted = {}; g.ans = []; g.groups = []; g.auto = [];
    g.deadline = S.timer ? Date.now() + S.timer * 1000 : null;
    g.phase = 'write';
  }

  endWrite() {
    const g = this.g, ans = [];
    for (const p of g.players) {
      const seen = new Set(), blitz = g.rtype === 'blitz';
      (g.answers[p.id] || []).forEach((t, i) => {
        const ci = blitz ? i : 0, k = ci + ':' + t.toLowerCase();
        if (t && !seen.has(k)) { seen.add(k); ans.push({ id: 'a' + ans.length, pid: p.id, text: t, ci }); }
      });
    }
    g.ans = ans; g.groups = autoGroup(ans); g.auto = clone(g.groups);
    g.deadline = null; g.phase = 'group';
  }

  view(pid, on) {
    const g = this.g;
    const v = {
      t: 'state', now: Date.now(), me: pid, code: g.code, host: g.host, phase: g.phase, settings: g.settings,
      players: g.players.map(p => ({ id: p.id, name: p.name, online: on.has(p.id), score: g.scores[p.id] || 0, done: !!g.submitted[p.id] })),
      round: g.round, rtype: g.rtype, rmode: g.rmode, cats: g.cats, deadline: g.deadline, hist: g.hist,
    };
    if (g.phase === 'write') v.mine = g.answers[pid] || [];   // чужие ответы до раскрытия не уходят
    if (g.phase === 'group' || g.phase === 'result') {
      const byId = Object.fromEntries(g.ans.map(a => [a.id, a]));
      v.ans = g.ans; v.groups = g.groups;
      v.gv = g.groups.map(x => groupValue(x, byId, g.rmode));
      v.gci = g.groups.map(x => byId[x[0]]?.ci || 0);
      v.pts = points(g.groups, g.ans, g.rmode);
    }
    return v;
  }

  broadcast(exclude) {
    if (!this.g) return;
    const on = this.online(exclude);
    for (const w of this.ctx.getWebSockets()) {
      if (w === exclude) continue;
      const pid = w.deserializeAttachment()?.pid;
      if (!pid) continue;
      try { w.send(JSON.stringify(this.view(pid, on))); } catch {}
    }
  }
}
