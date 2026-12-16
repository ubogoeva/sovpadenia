import { DurableObject } from 'cloudflare:workers';
import { DECKS, autoGroup, groupValue, points, shuffle } from './game.js';

// Воркер: статика из public/, WebSocket /ws/КОД уходит в комнату (Durable Object на код).
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/ws\/([A-Za-z0-9]{3,8})$/);
    if (m) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      return env.ROOMS.get(env.ROOMS.idFromName(m[1].toUpperCase())).fetch(req);
    }
    return env.ASSETS.fetch(req);
  },
};

const MAX_PLAYERS = 12;
const ROOM_TTL = 3 * 24 * 3600 * 1000; // комната без активности стирается через 3 дня
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const clone = x => JSON.parse(JSON.stringify(x));
const MODES = ['match', 'unique', 'mixed'];

function newGame(code) {
  return {
    code, host: null, phase: 'lobby', players: [], scores: {},
    settings: { mode: 'match', rounds: 5, per: 5, timer: 90, custom: '' },
    decks: null, used: [], round: 0, rmode: 'match', cat: '', deadline: null,
    answers: {}, submitted: {}, ans: [], groups: [], auto: [], hist: [], touched: Date.now(),
  };
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    ctx.blockConcurrencyWhile(async () => { this.g = (await ctx.storage.get('g')) || null; });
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
  async webSocketClose(ws, code, reason) { try { ws.close(code, reason); } catch {} this.broadcast(ws); }
  async webSocketError(ws) { this.broadcast(ws); }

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
    const s = new Set();
    for (const w of this.ctx.getWebSockets()) {
      if (w === exclude) continue;
      const a = w.deserializeAttachment();
      if (a?.pid) s.add(a.pid);
    }
    return s;
  }

  err(ws, msg) { try { ws.send(JSON.stringify({ t: 'err', msg })); } catch {} }
  async save() { this.g.touched = Date.now(); await this.ctx.storage.put('g', this.g); await this.armAlarm(); }

  async handle(ws, msg) {
    if (msg.t === 'hello') return this.hello(ws, msg);
    const g = this.g, pid = ws.deserializeAttachment()?.pid;
    if (!g || !pid || !g.players.some(p => p.id === pid)) return;
    const host = g.host === pid;
    let quiet = false;

    switch (msg.t) {
      case 'settings': {
        if (!host || g.phase !== 'lobby') return;
        const s = msg.settings || {}, S = g.settings;
        if (MODES.includes(s.mode)) S.mode = s.mode;
        if ([3, 5, 8, 10].includes(s.rounds)) S.rounds = s.rounds;
        if ([1, 3, 5].includes(s.per)) S.per = s.per;
        if ([0, 60, 90, 120].includes(s.timer)) S.timer = s.timer;
        if (typeof s.custom === 'string') S.custom = s.custom.slice(0, 4000);
        break;
      }
      case 'start': {
        if (!host || !['lobby', 'final'].includes(g.phase)) return;
        if (g.players.length < 3) return this.err(ws, 'Нужно хотя бы три игрока');
        const own = g.settings.custom.split('\n').map(s => clean(s, 80)).filter(Boolean);
        g.decks = {
          match: shuffle([...new Set([...own, ...DECKS.match, ...DECKS.both])]),
          unique: shuffle([...new Set([...own, ...DECKS.unique, ...DECKS.both])]),
        };
        g.used = [];
        g.scores = Object.fromEntries(g.players.map(p => [p.id, 0]));
        g.hist = []; g.round = 0;
        this.nextRound();
        break;
      }
      case 'answers': {
        if (g.phase !== 'write') return;
        const list = (Array.isArray(msg.list) ? msg.list : []).slice(0, g.settings.per).map(s => clean(s, 40));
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
        if (!g.ans.some(a => a.id === id)) return;
        const gs = g.groups.map(x => x.filter(y => y !== id));
        if (msg.to === 'new') gs.push([id]);
        else if (Number.isInteger(msg.to) && gs[msg.to]) gs[msg.to].push(id);
        else return;
        g.groups = gs.filter(x => x.length);
        break;
      }
      case 'reset': if (!host || g.phase !== 'group') return; g.groups = clone(g.auto); break;
      case 'score': {
        if (!host || g.phase !== 'group') return;
        const p = points(g.groups, g.ans, g.rmode);
        for (const [id, v] of Object.entries(p)) if (id in g.scores) g.scores[id] += v;
        g.hist.push({ r: g.round, cat: g.cat, mode: g.rmode, p });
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
    ws.serializeAttachment({ pid });
    await this.save();
    this.broadcast();
  }

  nextRound() {
    const g = this.g, S = g.settings;
    g.round++;
    g.rmode = S.mode === 'mixed' ? (Math.random() < 0.5 ? 'match' : 'unique') : S.mode;
    // категория из колоды под режим раунда, без повторов за игру
    if (!g.decks) g.decks = { match: shuffle([...DECKS.match, ...DECKS.both]), unique: shuffle([...DECKS.unique, ...DECKS.both]) };
    if (!g.used) g.used = [];
    const deck = g.decks[g.rmode];
    let c = deck.find(x => !g.used.includes(x));
    if (!c) { g.used = []; c = deck[0]; }
    g.used.push(c); g.cat = c;
    g.answers = {}; g.submitted = {}; g.ans = []; g.groups = []; g.auto = [];
    g.deadline = S.timer ? Date.now() + S.timer * 1000 : null;
    g.phase = 'write';
  }

  endWrite() {
    const g = this.g, ans = [];
    for (const p of g.players) {
      const seen = new Set();
      for (const t of g.answers[p.id] || []) {
        const k = t.toLowerCase();
        if (t && !seen.has(k)) { seen.add(k); ans.push({ id: 'a' + ans.length, pid: p.id, text: t }); }
      }
    }
    g.ans = ans; g.groups = autoGroup(ans); g.auto = clone(g.groups);
    g.deadline = null; g.phase = 'group';
  }

  view(pid, on) {
    const g = this.g;
    const v = {
      t: 'state', now: Date.now(), me: pid, code: g.code, host: g.host, phase: g.phase, settings: g.settings,
      players: g.players.map(p => ({ id: p.id, name: p.name, online: on.has(p.id), score: g.scores[p.id] || 0, done: !!g.submitted[p.id] })),
      round: g.round, rmode: g.rmode, cat: g.cat, deadline: g.deadline, hist: g.hist,
    };
    if (g.phase === 'write') v.mine = g.answers[pid] || [];   // чужие ответы до раскрытия не уходят
    if (g.phase === 'group' || g.phase === 'result') {
      const byId = Object.fromEntries(g.ans.map(a => [a.id, a]));
      v.ans = g.ans; v.groups = g.groups;
      v.gv = g.groups.map(x => groupValue(x, byId, g.rmode));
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
