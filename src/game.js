// Чистая логика игры: категории, сопоставление ответов, подсчёт очков.

// Колоды категорий. match — где есть очевидные ответы (играть на совпадение),
// unique — где вариантов много (играть на редкие ответы), both — годятся в обе колоды.
export const DECKS = {
  match: ['Фрукт','Столица Европы','Животное в зоопарке','Что берут на пляж','Марка машины','Предмет на кухне','Блюдо на завтрак','Часть тела','Предмет одежды','Вещь в ванной','Ягода','Транспорт','Школьный предмет','Сладость','Что лежит в сумке','Новогоднее блюдо','Суп','Что покупают в аптеке','Источник кофеина','Что можно найти в лесу','Достопримечательность Италии','Овощ для салата','Слово, которое говорят по телефону','Что берут в поход','Что есть в холодильнике','Домашнее животное','Начинка для пиццы','Что едят в кино','Что есть в любом офисе','Праздник','Что бывает в цирке','Что носят зимой','Что есть на детской площадке','Что делают утром'],
  unique: ['Профессия','Город России','Музыкальный инструмент','Порода собак','Цветок','Настольная игра','Страна в Азии','Рыба','Насекомое','Специя или приправа','Сыр','Дерево','Мебель','Инструмент в гараже','Язык программирования','Гриб','Морское животное','Танец','Жанр музыки','Химический элемент','Комнатное растение','Что пахнет приятно','Животное с рогами','Что бывает круглым','Что делают на даче','Вещь, которую часто теряют','Орех','Хищник','Вид пасты','Хобби','Что бывает полосатым','Что можно найти на чердаке','Что нельзя брать в самолёт','Что можно подарить коллеге','Предмет, который пищит','Повод опоздать на работу','Причина поссориться с соседями','Что бывает в кармане','Что можно сломать'],
  both: ['Овощ','Вид спорта','Напиток','Птица','Итальянское блюдо','Летнее занятие','Зимний вид спорта','Что делают в отпуске','Город у моря','Цвет','Предмет в школьном пенале'],
};
export const CATS = [...DECKS.match, ...DECKS.unique, ...DECKS.both];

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
