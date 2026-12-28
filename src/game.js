// Чистая логика игры: категории, сопоставление ответов, подсчёт очков.

// Встроенные наборы лежат в categories_*.txt в корне репозитория, в формате своего набора
// (см. parseSet ниже). Wrangler подключает .txt как строку. owl — Совпадения, lark — Несовпадения,
// blitz — общий запас для блица: раунд берёт из него 6 случайных категорий.
import CLASSIC_TEXT from '../categories_default.txt';
import SETS_TEXT from '../categories_sets.txt';

export const NEED = { owl: 1, lark: 1, blitz: 6 }; // сколько категорий берёт один раунд

// Свой набор: текст по категории на строку. Необязательные заголовки «# совпадения», «# несовпадения»,
// «# блиц» переключают колоду. Строки до первого заголовка идут и в совпадения, и в несовпадения.
// Прочие строки, начинающиеся с «#», — комментарии.
// Новые названия («совпадения», «несовпадения») и старые («совы», «жаворонки») — оба варианта работают
const HEADS = [[/^несовпад/, 'lark'], [/^совпад/, 'owl'], [/^сов/, 'owl'], [/^жаворон/, 'lark'], [/^блиц/, 'blitz'], [/^owl/, 'owl'], [/^lark/, 'lark'], [/^blitz/, 'blitz']];
export function parseSet(text, max = 500) {
  const out = { owl: [], lark: [], blitz: [] };
  let cur = null, n = 0;
  for (const raw of String(text || '').split(/\r?\n/)) {
    const line = raw.replace(/[\u0000-\u001f]/g, ' ').trim();
    if (!line) continue;
    if (line.startsWith('#')) {
      const h = line.replace(/^#+/, '').trim().toLowerCase().replace(/ё/g, 'е');
      const hit = HEADS.find(([re]) => re.test(h));
      if (hit) cur = hit[1];
      continue;
    }
    if (++n > max) break;
    const c = line.slice(0, 80);
    for (const k of cur ? [cur] : ['owl', 'lark']) if (!out[k].includes(c)) out[k].push(c);
  }
  return out;
}

// Взять n категорий из колоды: сначала те, что в комнате ещё не выпадали, в случайном порядке;
// если таких не хватает — самые давние из сыгранных (used идёт от старых к новым).
export function pick(deck, used, n) {
  const was = new Set(used), fresh = shuffle(deck.filter(x => !was.has(x)));
  const out = fresh.slice(0, n);
  if (out.length < n) {
    const inDeck = new Set(deck);
    for (const x of used) { if (out.length >= n) break; if (inDeck.has(x) && !out.includes(x)) out.push(x); }
  }
  return out;
}

// Встроенные наборы, ведущий включает в лобби один или несколько. Новый набор — это файл и строка здесь.
// В каждом наборе должны быть все три колоды, в блице не меньше 6 категорий. id менять нельзя: он хранится в комнатах.
export const PACKS = [
  { id: 'classic', t: 'Классика', d: 'Широкие темы и ассоциации: «Кухня», «Море», «Хобби»', decks: parseSet(CLASSIC_TEXT, Infinity) },
  { id: 'sets', t: 'Категории-множества', d: 'Темы с конкретными элементами: «Галогены», «Смертные грехи», «Созвездия»', decks: parseSet(SETS_TEXT, Infinity) },
];
export const PACK_IDS = PACKS.map(p => p.id);

// Встроенная колода для типа раунда из включённых наборов
export const builtinDeck = (ids, rtype) => [...new Set(PACKS.filter(p => ids.includes(p.id)).flatMap(p => p.decks[rtype]))];

export const shuffle = a => { a = a.slice(); for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(Math.random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; } return a; };

const ENDS = ['ами','ями','ого','его','ому','ему','ыми','ими','ах','ях','ам','ям','ов','ев','ей','ой','ый','ий','ая','яя','ое','ее','ые','ие','ом','ем','а','я','о','е','ы','и','у','ю','ь','й'];
export const norm = s => s.toLowerCase().replace(/ё/g, 'е').replace(/[^\p{L}\p{N} ]+/gu, ' ').replace(/\s+/g, ' ').trim();
const stem = w => { if (!/[а-я]/.test(w) || w.length < 4) return w; for (const e of ENDS) if (w.endsWith(e) && w.length - e.length >= 3) return w.slice(0, -e.length); return w; };
const keyOf = s => norm(s).split(' ').map(stem).join(' ');
function lev(a, b) { let p = Array.from({ length: b.length + 1 }, (_, j) => j); for (let i = 1; i <= a.length; i++) { const c = [i]; for (let j = 1; j <= b.length; j++) c[j] = Math.min(p[j] + 1, c[j - 1] + 1, p[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1)); p = c; } return p[b.length]; }
function sim(a, b) {
  if (!a.n || !b.n) return false;
  if (a.n === b.n || a.k === b.k) return true;
  const L = Math.min(a.k.length, b.k.length), t = L >= 8 ? 2 : L >= 4 ? 1 : 0;
  return t > 0 && a.k[0] === b.k[0] && lev(a.k, b.k) <= t;
}

// ans: [{id, pid, text}] → группы id ответов, крупные первыми
export function autoGroup(ans) {
  const cis = [...new Set(ans.map(a => a.ci || 0))].sort((a, b) => a - b);
  if (cis.length > 1) return cis.flatMap(ci => autoGroup(ans.filter(a => (a.ci || 0) === ci)));
  const A = ans.map(a => ({ id: a.id, n: norm(a.text), k: keyOf(a.text) }));
  const par = A.map((_, i) => i), f = i => par[i] === i ? i : (par[i] = f(par[i]));
  for (let i = 0; i < A.length; i++) for (let j = i + 1; j < A.length; j++) if (sim(A[i], A[j])) par[f(i)] = f(j);
  const m = new Map();
  A.forEach((a, i) => { const r = f(i); if (!m.has(r)) m.set(r, []); m.get(r).push(a.id); });
  return [...m.values()].sort((x, y) => y.length - x.length);
}

// Сколько очков даёт группа каждому её игроку
export function groupValue(group, byId, mode) {
  const k = new Set(group.map(id => byId[id]?.pid)).size;
  return mode === 'match' ? k - 1 : (k === 1 ? 1 : 0);
}

export function points(groups, ans, mode) {
  const byId = Object.fromEntries(ans.map(a => [a.id, a])), p = {};
  for (const g of groups) {
    const v = groupValue(g, byId, mode);
    for (const pid of new Set(g.map(id => byId[id]?.pid))) if (pid) p[pid] = (p[pid] || 0) + v;
  }
  return p;
}
