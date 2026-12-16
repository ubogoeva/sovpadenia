// Чистая логика игры: категории, сопоставление ответов, подсчёт очков.

export const CATS = ['Фрукт','Столица Европы','Животное в зоопарке','Что берут на пляж','Марка машины','Предмет на кухне','Профессия','Вид спорта','Овощ','Птица','Цвет','Город России','Музыкальный инструмент','Напиток','Что есть в любом офисе','Праздник','Блюдо на завтрак','Часть тела','Предмет одежды','Порода собак','Цветок','Настольная игра','Вещь в ванной','Страна в Азии','Ягода','Рыба','Насекомое','Транспорт','Школьный предмет','Специя или приправа','Сыр','Дерево','Планета','Время года','Мебель','Инструмент в гараже','Сладость','Летнее занятие','Зимний вид спорта','Что лежит в сумке','Язык программирования','Гриб','Морское животное','Итальянское блюдо','Танец','Жанр музыки','Химический элемент','Месяц года','Шахматная фигура','Что делают в отпуске','Повод опоздать на работу','Что покупают в аптеке','Достопримечательность Италии','Овощ для салата','Комнатное растение','Что пахнет приятно','Животное с рогами','Красная вещь','Что бывает круглым','Город у моря','Предмет в школьном пенале','Что делают на даче','Вещь, которую часто теряют','Суп','Орех','Хищник','Вид пасты','Новогоднее блюдо','Что можно найти в лесу','Источник кофеина','Слово, которое говорят по телефону'];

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
