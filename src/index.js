import { DurableObject } from 'cloudflare:workers';
import { PACKS, PACK_IDS, builtinDeck, NEED, parseSet, pick, autoGroup, groupValue, points } from './game.js';

const VERSION = '2026-12-28.1';

// Воркер: статика из public/, WebSocket /ws/КОД уходит в комнату (Durable Object на код).
export default {
  async fetch(req, env) {
    const url = new URL(req.url);
    const m = url.pathname.match(/^\/ws\/([A-Za-z0-9]{3,8})$/);
    if (m) {
      if (req.headers.get('Upgrade') !== 'websocket') return new Response('Expected WebSocket', { status: 426 });
      // страну игрока передаём в комнату для статистики (её знает только воркер)
      const r = new Request(req);
      r.headers.set('x-sv-country', req.cf?.country || '');
      return env.ROOMS.get(env.ROOMS.idFromName(m[1].toUpperCase())).fetch(r);
    }
    if (url.pathname === '/version') return Response.json({ version: VERSION, colo: req.cf?.colo || null, country: req.cf?.country || null });
    return env.ASSETS.fetch(req);
  },
};

const MAX_PLAYERS = 12;
const ROOM_TTL = 3 * 24 * 3600 * 1000; // запасной предел: комната без активности стирается через 3 дня
const EMPTY_CLOSE = 10 * 60 * 1000;     // все ушли больше 10 минут назад — комната закрыта, старые ссылки ведут на главную
const COUNTDOWN = 3500;                 // отсчёт 3-2-1 перед раундом
const USED_MAX = 3000;                  // сколько сыгранных категорий помнит комната
// Присутствие: клиент шлёт ping раз в 25 с. На него отвечает сам Cloudflare (автоответ),
// не будя комнату и не тратя её время работы. Сокет без пингов и сообщений 60 с считаем мёртвым
// (телефон уснул, сеть пропала, вкладку закрыли без close-фрейма). Проверка — будильником раз в 30 с,
// пока в комнате кто-то есть.
const STALE = 60000;
const CHECK_EVERY = 30000;
const HOST_GRACE = 15000;  // столько ждём ведущего, потом ведущим становится первый игрок в сети
const LOBBY_DROP = 30000;  // в лобби отвалившийся игрок исчезает из списка через это время
const clean = (s, n) => String(s ?? '').replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const clone = x => JSON.parse(JSON.stringify(x));
const MODES = ['box', 'owl', 'lark', 'mixed'];
const BOX = ['owl', 'lark', 'blitz']; // порядок раундов «как в коробке»
const scoring = rtype => rtype === 'lark' ? 'unique' : 'match';
// Включённые встроенные наборы: только известные id и хотя бы один, иначе null
const cleanPacks = a => { const r = Array.isArray(a) ? PACK_IDS.filter(id => a.includes(id)) : []; return r.length ? r : null; };
// Комнаты, сохранённые старой версией, переводим на новые режимы
function migrate(g) {
  if (!g) return g;
  const old = { match: 'owl', unique: 'lark' };
  if (old[g.settings.mode]) g.settings.mode = old[g.settings.mode];
  if (![3, 6, 9, 12].includes(g.settings.rounds)) g.settings.rounds = 6;
  if (!g.rtype) { g.rtype = g.rmode === 'unique' ? 'lark' : 'owl'; g.cats = g.cat ? [g.cat] : []; }
  delete g.decks; delete g.bi;
  if (!Array.isArray(g.used)) g.used = [];
  if (typeof g.settings.onlyOwn !== 'boolean') g.settings.onlyOwn = false;
  g.settings.packs = cleanPacks(g.settings.packs) || [...PACK_IDS];
  return g;
}

function newGame(code) {
  return {
    code, host: null, phase: 'lobby', players: [], scores: {},
    settings: { mode: 'box', rounds: 6, per: 5, timer: 90, custom: '', onlyOwn: false, packs: [...PACK_IDS] },
    used: [], round: 0, rtype: 'owl', rmode: 'match', cats: [], cat: '', deadline: null,
    answers: {}, submitted: {}, ans: [], groups: [], auto: [], hist: [], touched: Date.now(), createdAt: Date.now(), games: 0,
  };
}

export class Room extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.emptyClose = +env.EMPTY_CLOSE_MS || EMPTY_CLOSE; // в тестах можно укоротить
    ctx.setWebSocketAutoResponse(new WebSocketRequestResponsePair('{"t":"ping"}', '{"t":"pong"}'));
    ctx.blockConcurrencyWhile(async () => { this.g = migrate((await ctx.storage.get('g')) || null); });
  }

  async fetch(req) {
    const [client, server] = Object.values(new WebSocketPair());
    this.ctx.acceptWebSocket(server);
    server.serializeAttachment({ country: req.headers.get('x-sv-country') || null });
    return new Response(null, { status: 101, webSocket: client });
  }

  async webSocketMessage(ws, raw) {
    if (typeof raw !== 'string' || raw.length > 60000) return;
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
      if (nh && nh.id !== g.host) { g.host = nh.id; ch = true; this.log('host_changed', { to: nh.name, auto: true }); }
    }
    // комната опустела: засекаем время, через EMPTY_CLOSE она закроется
    if (on.size === 0) { if (!g.emptySince) { g.emptySince = Math.max(...Object.values(this.lastSeen), 0) || now; ch = true; } }
    else if (g.emptySince) { delete g.emptySince; ch = true; }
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
    if (this.sweep()) { await this.ctx.storage.put('g', g); this.broadcast(); }
    if (this.closed()) { await this.close(); return; }
    await this.armAlarm();
  }

  // Комната закрыта: никого нет EMPTY_CLOSE (или очень давно не было активности)
  closed() {
    const g = this.g, now = Date.now();
    if (!g || this.online().size) return false;
    return now - (g.emptySince || g.touched) >= this.emptyClose || now - g.touched >= ROOM_TTL;
  }
  async close() {
    const g = this.g;
    if (g) this.log('room_closed', { minutes: Math.round((Date.now() - (g.createdAt || g.touched)) / 60000), games: g.games || 0, players: g.players.length });
    for (const w of this.ctx.getWebSockets()) { try { w.send('{"t":"gone"}'); w.close(4004, 'closed'); } catch {} }
    await this.ctx.storage.deleteAll();
    this.g = null;
  }

  async armAlarm() {
    const g = this.g, ts = [g.touched + ROOM_TTL];
    if (g.phase === 'write' && g.deadline) ts.push(g.deadline);
    if (g.emptySince) ts.push(g.emptySince + this.emptyClose + 1000);
    if (this.ctx.getWebSockets().length) ts.push(Date.now() + CHECK_EVERY); // проверка присутствия
    await this.ctx.storage.setAlarm(Math.min(...ts));
  }

  // Когда от сокета последний раз что-то было: своё сообщение или пинг, на который ответил автоответ
  seenOf(w) {
    const a = w.deserializeAttachment(), t = this.ctx.getWebSocketAutoResponseTimestamp(w);
    return Math.max(a?.seen || 0, t ? t.getTime() : 0);
  }

  online(exclude) {
    const s = new Set(), now = Date.now();
    this.lastSeen = {};
    for (const w of this.ctx.getWebSockets()) {
      const a = w.deserializeAttachment();
      if (!a?.pid) continue;
      const seen = this.seenOf(w);
      if (w === exclude || now - seen > STALE) {
        this.lastSeen[a.pid] = Math.max(this.lastSeen[a.pid] || 0, seen);
        if (w !== exclude) { try { w.close(4001, 'stale'); } catch {} }
        continue;
      }
      s.add(a.pid);
    }
    return s;
  }

  err(ws, msg) { try { ws.send(JSON.stringify({ t: 'err', msg })); } catch {} }

  // Статистика: одна JSON-строка на событие. В Cloudflare: Workers → sovpadenia → Observability,
  // фильтр по полю ev. Имена — те, что игроки ввели сами.
  log(ev, data = {}) { try { console.log(JSON.stringify({ ev, room: this.g?.code, ...data })); } catch {} }
  byName(obj) {
    const out = {};
    for (const [id, v] of Object.entries(obj || {})) out[this.g.players.find(p => p.id === id)?.name || 'ушёл'] = v;
    return out;
  }
  async save() { this.g.touched = Date.now(); await this.ctx.storage.put('g', this.g); await this.armAlarm(); }

  async handle(ws, msg) {
    if (msg.t === 'hello') return this.hello(ws, msg);
    const att = ws.deserializeAttachment();
    if (att) { att.seen = Date.now(); ws.serializeAttachment(att); }
    // ping сюда обычно не доходит (на него отвечает автоответ), но старые клиенты могут слать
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
        if (Number.isInteger(s.timer) && (s.timer === 0 || (s.timer >= 10 && s.timer <= 900))) S.timer = s.timer;
        if (typeof s.custom === 'string') S.custom = s.custom.slice(0, 30000);
        if (typeof s.onlyOwn === 'boolean') S.onlyOwn = s.onlyOwn;
        S.packs = cleanPacks(s.packs) || S.packs;
        break;
      }
      case 'start': {
        if (!host || !['lobby', 'final'].includes(g.phase)) return;
        if (g.players.length < 3) return this.err(ws, 'Нужно хотя бы три игрока');
        // сыгранные категории (g.used) не сбрасываем: в одной комнате они не повторяются и между играми
        g.gameStartedAt = Date.now();
        {
          const own = parseSet(g.settings.custom), S = g.settings;
          this.log('game_start', { game: (g.games || 0) + 1, mode: S.mode, rounds: S.rounds, per: S.per, timer: S.timer,
            packs: S.packs, onlyOwn: S.onlyOwn, ownSet: { owl: own.owl.length, lark: own.lark.length, blitz: own.blitz.length },
            players: g.players.map(p => p.name), countries: [...new Set(this.ctx.getWebSockets().map(w => w.deserializeAttachment()?.country).filter(Boolean))] });
        }
        g.scores = Object.fromEntries(g.players.map(p => [p.id, 0]));
        g.hist = []; g.round = 0;
        this.nextRound();
        break;
      }
      case 'answers': {
        if (g.phase !== 'write' || (g.startAt && Date.now() < g.startAt - 500)) return;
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
      case 'reroll': {
        // ведущий меняет категорию: в блице одну из шести, иначе единственную
        if (!host || g.phase !== 'write') return;
        const blitz = g.rtype === 'blitz', i = blitz ? msg.i : 0;
        if (!Number.isInteger(i) || i < 0 || i >= g.cats.length) return;
        const d = this.deck(g.rtype), now = new Set(g.cats);
        const to = pick(d.list.filter(x => !now.has(x)), g.used, 1)[0];
        if (!to) return this.err(ws, 'Заменить нечем: другие категории в колоде кончились');
        const from = g.cats[i];
        g.cats = g.cats.map((c, j) => j === i ? to : c);
        g.cat = g.cats.join(' · ');
        g.used = [...g.used.filter(x => x !== to), to].slice(-USED_MAX); // и старую, и новую больше не показываем
        g.rr = (g.rr || 0) + 1; g.rrIdx = blitz ? i : -1;
        if (blitz) {
          // стираем ответы только на заменённую категорию; кто уже сдал, пусть допишет
          for (const k of Object.keys(g.answers)) if (g.answers[k][i]) g.answers[k][i] = '';
          g.submitted = {};
        } else {
          // новая тема — заново отсчёт и таймер
          g.answers = {}; g.submitted = {};
          g.startAt = Date.now() + COUNTDOWN;
          g.deadline = g.settings.timer ? g.startAt + g.settings.timer * 1000 : null;
        }
        this.log('category_reroll', { round: g.round, rtype: g.rtype, from, to });
        break;
      }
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
        this.log('round_end', { round: g.round, rtype: g.rtype, cats: g.cats, rerolls: g.rr || 0, answers: g.ans.length, groups: g.groups.length,
          movedByHost: JSON.stringify(g.groups) !== JSON.stringify(g.auto), points: this.byName(p) });
        g.phase = 'result';
        break;
      }
      case 'next': {
        if (!host || g.phase !== 'result') return;
        if (g.round >= g.settings.rounds) {
          g.phase = 'final'; g.games = (g.games || 0) + 1;
          const top = Math.max(...Object.values(g.scores), 0);
          this.log('game_end', { game: g.games, mode: g.settings.mode, rounds: g.round, minutes: Math.round((Date.now() - (g.gameStartedAt || Date.now())) / 60000),
            scores: this.byName(g.scores), winners: g.players.filter(p => g.scores[p.id] === top).map(p => p.name) });
        } else this.nextRound();
        break;
      }
      case 'lobby': if (!host || g.phase !== 'final') return; g.phase = 'lobby'; g.hist = []; g.round = 0; break;
      case 'claimHost': if (this.online().has(g.host)) return; g.host = pid; break;
      case 'leave': {
        this.log('player_left', { name: g.players.find(p => p.id === pid)?.name, phase: g.phase });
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
        this.log('player_kicked', { name: g.players.find(p => p.id === msg.pid)?.name, phase: g.phase });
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
    if (this.g && this.closed()) await this.close();
    const create = msg.intent === 'create';
    if (!this.g) {
      // по старой ссылке в закрытую комнату не пускаем: новую комнату создаёт только кнопка «Создать»
      if (!create) { try { ws.send('{"t":"gone"}'); ws.close(4004, 'closed'); } catch {} return; }
      this.g = newGame(clean(msg.code, 8).toUpperCase());
      this.log('room_created', { country: ws.deserializeAttachment()?.country || null });
    } else if (create && !this.g.players.some(x => x.id === pid)) {
      // случайный код совпал с чужой живой комнатой — клиент возьмёт другой
      try { ws.send('{"t":"taken"}'); ws.close(4005, 'taken'); } catch {} return;
    }
    const g = this.g;
    let p = g.players.find(x => x.id === pid);
    const taken = n => g.players.some(x => x.id !== pid && x.name.toLowerCase() === n.toLowerCase());
    if (!p) {
      if (g.players.length >= MAX_PLAYERS) return this.err(ws, 'Комната заполнена');
      let n = name, i = 2;
      while (taken(n)) n = `${name} ${i++}`;
      p = { id: pid, name: n };
      g.players.push(p);
      this.log('player_joined', { name: n, country: ws.deserializeAttachment()?.country || null, players: g.players.length, phase: g.phase });
      if (g.phase !== 'lobby') g.scores[pid] = g.scores[pid] || 0;
    } else if (name !== p.name && !taken(name)) p.name = name;
    if (!g.host || !g.players.some(x => x.id === g.host)) g.host = pid;
    ws.serializeAttachment({ ...(ws.deserializeAttachment() || {}), pid, seen: Date.now() });
    if (g.off) delete g.off[pid];
    this.sweep();
    await this.save();
    this.broadcast();
  }

  // Колода для типа раунда: включённые встроенные наборы + свой набор, или только свой набор.
  // Если своих категорий для этого типа не хватает, берём встроенную и помечаем раунд.
  deck(rtype) {
    const S = this.g.settings, own = parseSet(S.custom)[rtype], all = [...new Set([...own, ...builtinDeck(S.packs, rtype)])];
    if (S.onlyOwn && own.length >= NEED[rtype]) return { list: own, builtin: false };
    if (S.onlyOwn) return { list: all, builtin: true };
    return { list: all, builtin: false };
  }

  nextRound() {
    const g = this.g, S = g.settings;
    g.round++;
    g.rtype = S.mode === 'box' ? BOX[(g.round - 1) % 3] : S.mode === 'mixed' ? BOX[Math.floor(Math.random() * 3)] : S.mode;
    g.rmode = scoring(g.rtype);
    // категории, которые в этой комнате ещё не выпадали; кончились — самые давние
    const d = this.deck(g.rtype);
    g.cats = pick(d.list, g.used, NEED[g.rtype]);
    g.used = [...g.used.filter(x => !g.cats.includes(x)), ...g.cats].slice(-USED_MAX);
    g.builtin = d.builtin;
    g.cat = g.cats.join(' · ');
    g.answers = {}; g.submitted = {}; g.ans = []; g.groups = []; g.auto = [];
    g.rr = 0; g.rrIdx = -1;
    g.startAt = Date.now() + COUNTDOWN;
    g.deadline = S.timer ? g.startAt + S.timer * 1000 : null;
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
      round: g.round, rtype: g.rtype, rmode: g.rmode, cats: g.cats, deadline: g.deadline, startAt: g.startAt || 0,
      builtin: !!g.builtin, hist: g.hist, rr: g.rr || 0, rrIdx: g.rrIdx ?? -1,
    };
    if (g.phase === 'lobby' || g.phase === 'final') {
      // сколько категорий в своём наборе, чтобы ведущий видел, хватает ли их
      const own = parseSet(g.settings.custom);
      v.packs = PACKS.map(({ id, t, d }) => ({ id, t, d }));
      v.own = { owl: own.owl.length, lark: own.lark.length, blitz: own.blitz.length };
    }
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
