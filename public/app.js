{
const $ = s => document.querySelector(s);
const app = $('#app'), top = $('#st'), banner = $('#banner');
const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const pl = (n, a, b, c) => { const m = n % 10, h = n % 100; return m === 1 && h !== 11 ? a : m >= 2 && m <= 4 && (h < 12 || h > 14) ? b : c; };
const MODES = {
  box: { t: 'По кругу', d: 'Совпадения, несовпадения и блиц по очереди' },
  owl: { t: 'Только совпадения', d: 'Каждый раунд пишем самые очевидные ответы' },
  lark: { t: 'Только несовпадения', d: 'Каждый раунд пишем то, до чего другие не додумаются' },
  mixed: { t: 'Вперемешку', d: 'Тип раунда выпадает случайно и виден до ответа' },
};
const RT = {
  owl: { t: 'Совпадения', d: 'Пиши самое очевидное: +1 за каждого, у кого есть такой же ответ' },
  lark: { t: 'Несовпадения', d: 'Пиши то, до чего другие не додумаются: +1 за каждый ответ, которого больше ни у кого нет' },
  blitz: { t: 'Блиц', d: 'Шесть категорий, на каждую один ответ. +1 за каждого, кто ответил так же' },
};
const rtOf = r => r.rtype || (r.mode === 'unique' || r.rmode === 'unique' ? 'lark' : 'owl');
const catsOf = r => r.cats || (r.cat ? [r.cat] : []);
const LS = {
  get(k, d) { try { return localStorage.getItem(k) ?? d; } catch { return d; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch {} },
};
const ALPH = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
const newCode = () => Array.from({ length: 4 }, () => ALPH[Math.floor(Math.random() * ALPH.length)]).join('');
const codeFromUrl = () => (new URLSearchParams(location.search).get('r') || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, 8);

let pid = LS.get('sv-pid', null);
if (!pid) { pid = crypto.randomUUID ? crypto.randomUUID() : Date.now() + '-' + Math.random().toString(36).slice(2); LS.set('sv-pid', pid); }
let myName = LS.get('sv-name', '');
let lastRx = 0, intent = 'join';
let code = null, ws = null, S = null, offset = 0, retry = 0, sel = null, err = '', lastKey = '', stopped = false, flushed = false, draftT = null, errT = null;

/* соединение */
function connect() {
  if (!code) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  if (!S && !waitSince) waitSince = Date.now();
  tries++;
  const sock = new WebSocket(`${proto}://${location.host}/ws/${code}`);
  ws = sock;
  sock.onopen = () => { retry = 0; lastRx = Date.now(); send({ t: 'hello', pid, name: myName, code, intent }); render(); };
  sock.onmessage = e => {
    let m; try { m = JSON.parse(e.data); } catch { return; }
    lastRx = Date.now();
    if (m.t === 'rehello') { send({ t: 'hello', pid, name: myName, code, intent: 'join' }); return; }
    if (m.t === 'gone') { stopped = true; err = `Комната ${code} уже закрыта. Создай новую или проверь код.`; leave(); return; }
    if (m.t === 'taken') { code = newCode(); history.replaceState(null, '', `?r=${code}`); reconnectNow(); return; }
    if (m.t === 'state') {
      offset = m.now - Date.now();
      if (S && (S.phase !== m.phase || S.round !== m.round)) sel = null;
      const rrHit = S && m.round === S.round && m.rr > S.rr && m.rrIdx >= 0 ? m.rrIdx : -1;
      S = m; intent = 'join'; waitSince = 0; tries = 0; render();
      if (rrHit >= 0) { const el = $('#ans' + rrHit); if (el) { el.value = ''; el.classList.add('fresh'); } }
    } else if (m.t === 'err') showErr(m.msg);
  };
  sock.onclose = e => {
    if (ws !== sock) return;
    if (e.code === 4000) { stopped = true; leave(); return; }
    if (e.code === 4004 || e.code === 4005) return;
    if (stopped) return;
    render();
    setTimeout(connect, Math.min(8000, 400 * 2 ** retry++));
  };
}
const send = o => { if (ws && ws.readyState === 1) ws.send(JSON.stringify(o)); };
function showErr(m) { err = m; render(); clearTimeout(errT); errT = setTimeout(() => { err = ''; render(); }, 4500); }
function leave() { const keep = err; code = null; S = null; if (ws) { const w = ws; ws = null; try { w.close(); } catch {} } history.replaceState(null, '', location.pathname); err = keep; render(); }

/* звук: браузеры пускают звук только после нажатия, поэтому включаем его на первом касании */
let actx = null, sound = LS.get('sv-sound', '1') === '1';
function unlockAudio() {
  if (!actx) { try { actx = new (window.AudioContext || window.webkitAudioContext)(); } catch { return; } }
  if (actx.state === 'suspended') actx.resume().catch(() => {});
}
document.addEventListener('pointerdown', unlockAudio, true);
document.addEventListener('keydown', unlockAudio, true);
function beep(f, d) {
  if (!sound || !actx) return;
  try {
    const t = actx.currentTime, o = actx.createOscillator(), g = actx.createGain();
    o.type = 'sine'; o.frequency.value = f;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(0.35, t + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(actx.destination); o.start(t); o.stop(t + d + 0.05);
  } catch {}
}
const counting = () => S && S.phase === 'write' && S.startAt && Date.now() + offset < S.startAt;
const cdNum = () => Math.min(3, Math.max(1, Math.ceil((S.startAt - (Date.now() + offset)) / 1000)));

/* общие кусочки */
const me = () => S.players.find(p => p.id === S.me);
const isHost = () => S && S.host === S.me;
const hostName = () => esc(S.players.find(p => p.id === S.host)?.name || '?');
const pname = id => esc(S.players.find(p => p.id === id)?.name || 'ушёл');
const left = () => S.deadline ? Math.max(0, Math.ceil((S.deadline - (Date.now() + offset)) / 1000)) : null;
const catCard = () => `<div class="cat"><span class="badge m-${rtOf(S)}">${RT[rtOf(S)].t}</span><h2>${rtOf(S) === 'blitz' ? 'Блиц' : esc(catsOf(S)[0])}</h2><p>${RT[rtOf(S)].d}</p>${S.builtin ? '<p class="note">Своих категорий для этого раунда не хватило, взяли из встроенной колоды</p>' : ''}${S.phase === 'write' && S.deadline ? `<div class="timer" id="timer"><span id="tleft">${left()}</span> с</div>` : ''}</div>`;
const rows = p => `<div class="rows">${S.players.map(x => [x.name, p[x.id] || 0]).sort((a, b) => b[1] - a[1]).map(([n, v]) => `<span>${esc(n)}<b>+${v}</b></span>`).join('')}</div>`;
function board() {
  const arr = S.players.map(p => [p.name, p.score]).sort((a, b) => b[1] - a[1]), mx = Math.max(1, ...arr.map(a => a[1]));
  return `<div class="bars">${arr.map(([n, v]) => `<div class="bar"><span class="bn">${esc(n)}</span><span class="bt"><i style="width:${v / mx * 100}%"></i></span><b>${v}</b></div>`).join('')}</div>`;
}
const segBtns = (name, opts, cur) => opts.map(([v, l]) => `<button data-set="${name}" data-v="${v}" class="${String(cur) === String(v) ? 'on' : ''}" aria-pressed="${String(cur) === String(v)}">${l}</button>`).join('');
const seg = (name, opts, cur) => `<div class="seg">${segBtns(name, opts, cur)}</div>`;
const hostOnly = (yes, no) => isHost() ? yes : `<p class="wait">${no}</p>`;

/* экраны */
function vHome() {
  const c = codeFromUrl();
  return `
<section class="hero">
  <div><h2>Пиши то же, что и все. Или ровно наоборот.</h2>
  <p>Каждый отвечает со своего телефона, ответы скрыты до конца раунда. Потом ведущий собирает совпадения в группы, а очки считаются сами.</p></div>
  <div class="art" aria-hidden="true">
    <div class="sg"><span class="tc t1">кот</span><span class="tc t2">Кошка</span><span class="tc t3">котик</span><b class="pts">+2 каждому</b></div>
    <div class="sg"><span class="tc t4">ёж</span><b class="pts pk">+1 за уникальность</b></div>
  </div>
</section>
<form class="card homec" id="homef">
  <label for="nm">Твоё имя</label>
  <input id="nm" data-keep maxlength="16" autocomplete="nickname" value="${esc(myName)}" placeholder="Как тебя показывать">
  ${c ? `<button class="btn big" data-act="join">Войти в комнату ${esc(c)}</button>` : `
  <button class="btn big" data-act="create" type="button">Создать комнату</button>
  <p class="or">или войти по коду</p>
  <div class="addrow"><input id="cd" data-keep maxlength="6" placeholder="Код, например K7QX" autocapitalize="characters" autocomplete="off"><button class="ghost" data-act="join">Войти</button></div>`}
  <p class="err">${esc(err)}</p>
</form>`;
}

let waitSince = 0, tries = 0;
function vWait() {
  const long = waitSince && Date.now() - waitSince > 8000;
  return `<div class="cat"><h2>Подключаемся к комнате ${esc(code)}…</h2>
  ${err ? `<p class="err" style="margin-top:12px">${esc(err)}</p>` : ''}
  ${long ? `<p style="margin-top:16px">Что-то долго. Попыток: ${tries}. <a href="/diag" style="color:var(--y)">Проверить связь</a> или <a href="#" data-act="leave" style="color:var(--y)">вернуться на главную</a>.</p>` : ''}</div>`;
}
setInterval(() => { if (code && !S) render(); }, 3000);

// Сколько своих категорий и хватит ли их на выбранный режим
function setInfo(s) {
  const o = S.own || { owl: 0, lark: 0, blitz: 0 };
  if (!o.owl && !o.lark && !o.blitz && !s.onlyOwn) return '';
  const types = s.mode === 'owl' ? ['owl'] : s.mode === 'lark' ? ['lark'] : ['owl', 'lark', 'blitz'];
  const need = { owl: 1, lark: 1, blitz: 6 }, name = { owl: 'совпадений', lark: 'несовпадений', blitz: 'блица' };
  const short = types.filter(t => o[t] < need[t]);
  const warn = s.onlyOwn && short.length
    ? `<p class="warn">Для ${short.map(t => name[t]).join(' и ')} своих категорий не хватает${short.includes('blitz') ? ' (блицу нужно хотя бы 6)' : ''}: эти раунды возьмут категории из встроенной колоды.</p>` : '';
  return `<p class="hint">В наборе: совпадения ${o.owl}, несовпадения ${o.lark}, блиц ${o.blitz}.</p>${warn}`;
}

const packsOn = s => s.packs || [];

function vLobby() {
  const s = S.settings, h = isHost(), link = `${location.origin}${location.pathname}?r=${S.code}`;
  const hostOn = S.players.find(p => p.id === S.host)?.online;
  return `<section class="lobby">
  <div class="card"><h3>Комната</h3>
    <div class="bigcode">${esc(S.code)}</div>
    <p class="hint">Пусть остальные откроют ссылку или введут код на главной.</p>
    <div class="share"><code id="link">${esc(link)}</code><button class="btn" data-act="copy">Скопировать</button></div>
  </div>
  <div class="card"><h3>Игроки · ${S.players.length}</h3>
    <div class="plist">${S.players.map(p => `<div class="prow"><span class="dot ${p.online ? '' : 'off'}"></span><span class="nm">${esc(p.name)}${p.id === S.me ? ' (ты)' : ''}</span>${p.id === S.host ? '<small>ведущий</small>' : ''}${h && p.id !== S.me ? `<button class="x" data-kick="${esc(p.id)}" aria-label="Убрать ${esc(p.name)}">×</button>` : ''}</div>`).join('')}</div>
    ${!hostOn && !h ? `<p class="hint">Ведущий не в сети.</p><button class="ghost" style="color:var(--ink)" data-act="claimHost">Стать ведущим</button>` : ''}
    <p class="hint">Нужно минимум 3 игрока, лучше 4–8.</p>
  </div>
  <div class="card wide"><h3>Настройки</h3>
    ${h ? `
    <div class="modes">${Object.entries(MODES).map(([k, m]) => `<button class="mode ${s.mode === k ? 'on' : ''}" data-set="mode" data-v="${k}" aria-pressed="${s.mode === k}"><b>${m.t}</b><span>${m.d}</span></button>`).join('')}</div>
    <div class="opts">
      <label>Раундов</label>${seg('rounds', [[3, '3'], [6, '6'], [9, '9'], [12, '12']], s.rounds)}
      <label>Ответов за раунд (кроме блица)</label>${seg('per', [[1, '1'], [3, '3'], [5, '5']], s.per)}
      <label>Время на ответы</label><div class="seg">${segBtns('timer', [[0, 'Без таймера'], [60, '60 с'], [90, '90 с'], [120, '2 мин']], s.timer)}<input id="timerC" data-keep class="tnum ${[0, 60, 90, 120].includes(s.timer) ? '' : 'on'}" type="number" inputmode="numeric" min="10" max="900" placeholder="своё, с" aria-label="Своё время в секундах" value="${[0, 60, 90, 120].includes(s.timer) ? '' : s.timer}"></div>
    </div>
    <h3 style="margin-top:20px">Встроенные наборы</h3>
    <div class="modes">${(S.packs || []).map(p => { const on = packsOn(s).includes(p.id); return `<button class="mode pack ${on ? 'on' : ''}" data-pack="${esc(p.id)}" aria-pressed="${on}"><b>${on ? '✓ ' : ''}${esc(p.t)}</b><span>${esc(p.d)}</span></button>`; }).join('')}</div>
    <p class="hint">Можно включить один или оба. Хотя бы один всегда включён.</p>
    <h3 style="margin-top:20px">Свой набор категорий</h3>
    ${seg('onlyOwn', [[false, 'Встроенные + свои'], [true, 'Только свой набор']], s.onlyOwn)}
    <textarea id="custom" data-keep rows="6" maxlength="30000" style="margin-top:10px" placeholder="По одной категории на строку.\n# совпадения\nКухня\n# несовпадения\nПороды собак\n# блиц\nФрукт">${esc(s.custom)}</textarea>
    <div class="bar2"><label class="ghost filebtn">Загрузить .txt<input type="file" id="file" accept=".txt,text/plain" hidden></label>${s.custom.trim() ? '<button class="ghost" data-act="clearSet">Очистить</button>' : ''}</div>
    <p class="hint">Заголовки <b># совпадения</b>, <b># несовпадения</b>, <b># блиц</b> не обязательны: строки без заголовка идут и в совпадения, и в несовпадения. До 500 категорий.</p>
    ${setInfo(s)}` : `
    <ul class="summary"><li>Режим: <b>${MODES[s.mode].t}</b>. ${MODES[s.mode].d}</li><li>Раундов: <b>${s.rounds}</b>, ответов за раунд: <b>${s.per}</b>, в блице по одному на категорию</li><li>Время на ответы: <b>${s.timer ? s.timer + ' с' : 'без таймера'}</b></li>${s.onlyOwn ? '' : `<li>Наборы: <b>${(S.packs || []).filter(p => packsOn(s).includes(p.id)).map(p => esc(p.t)).join(', ')}</b></li>`}${S.own && (S.own.owl + S.own.lark + S.own.blitz) ? `<li>${s.onlyOwn ? 'Играем только своим набором' : 'Есть свой набор'}: совпадения ${S.own.owl}, несовпадения ${S.own.lark}, блиц ${S.own.blitz}</li>` : ''}</ul>
    <p class="hint">Настройки меняет ведущий (${hostName()}).</p>`}
  </div></section>
  <div class="go"><p class="err">${esc(err)}</p>${hostOnly(`<button class="btn big" data-act="start" ${S.players.length < 3 ? 'disabled' : ''}>Начать игру</button>`, `Ждём, когда ${hostName()} начнёт игру`)}</div>`;
}

function vCountdown() {
  const t = rtOf(S);
  return `<section><div class="cdbox"><span class="badge m-${t}">${RT[t].t}</span><div class="cdn" id="cdn" aria-live="assertive">${cdNum()}</div><p>${RT[t].d}</p></div></section>`;
}

function vWrite() {
  if (counting()) return vCountdown();
  const m = me(), done = m?.done, blitz = rtOf(S) === 'blitz', per = blitz ? S.cats.length : S.settings.per;
  const vals = S.mine || [];
  const field = i => `<input class="ans" id="ans${i}" data-keep maxlength="40" autocomplete="off" placeholder="${blitz ? 'Ответ' : per > 1 ? 'Ответ ' + (i + 1) : 'Ответ'}" aria-label="${blitz ? esc(S.cats[i]) : 'Ответ ' + (i + 1)}" value="${esc(vals[i] || '')}" ${done ? 'disabled' : ''}>`;
  const ready = S.players.filter(p => p.done).length;
  const rr = isHost() && !blitz ? `<div class="rrb"><button class="ghost" data-act="reroll" data-i="0">Сменить категорию</button></div>` : '';
  return `<section>${catCard().replace(/<\/div>$/, rr + '</div>')}
  <div class="wr">
    <form class="card af" id="ansf"><h3>${done ? 'Ответы сданы' : blitz ? 'По одному ответу на категорию' : per > 1 ? `Напиши ${per} ${pl(per, 'ответ', 'ответа', 'ответов')}` : 'Твой ответ'}</h3>
      ${Array.from({ length: per }, (_, i) => blitz ? `<div class="blrow"><label class="bl" for="ans${i}">${esc(S.cats[i])}</label>${isHost() ? `<button type="button" class="mini" data-act="reroll" data-i="${i}" aria-label="Заменить категорию ${esc(S.cats[i])}">Заменить</button>` : ''}</div>${field(i)}` : field(i)).join('')}
      ${done ? `<button class="ghost" type="button" data-act="unsubmit">Изменить ответы</button>` : `<button class="btn big">Готово</button>`}
      <p class="hint">Остальные не видят твои ответы до конца раунда.${S.deadline ? ' Когда время выйдет, засчитается то, что успел написать.' : ''}</p>
    </form>
    <div class="card"><h3>Сдали ${ready} из ${S.players.length}</h3>
      <div class="done">${S.players.map(p => `<span class="${p.done ? 'y' : ''}">${p.done ? '✓ ' : ''}${esc(p.name)}${p.online ? '' : ' · не в сети'}</span>`).join('')}</div>
      ${isHost() ? `<button class="ghost" style="color:var(--ink);margin-top:16px" data-act="endWrite">Закончить приём ответов</button>` : ''}
    </div>
  </div></section>`;
}

function vGroup() {
  const h = isHost(), byId = Object.fromEntries(S.ans.map(a => [a.id, a]));
  const blitz = rtOf(S) === 'blitz', selCi = sel ? byId[sel]?.ci || 0 : null;
  const gs = S.groups.map((g, gi) => {
    const k = new Set(g.map(id => byId[id].pid)).size, v = S.gv[gi], ci = S.gci ? S.gci[gi] : 0;
    const head = blitz && (gi === 0 || S.gci[gi - 1] !== ci) ? `<h3 class="ghd">${esc(S.cats[ci])}</h3>` : '';
    const can = h && sel && !g.includes(sel) && ci === selCi;
    return `${head}<div class="grp ${can ? 'target' : ''}" data-g="${gi}" ${can ? 'tabindex="0" role="button"' : ''}>
      <div class="gh"><span>${k} ${pl(k, 'игрок', 'игрока', 'игроков')}</span><b class="${v ? 'plus' : 'zero'}">${v ? '+' + v : '0'}</b></div>
      <div class="chips">${g.map(id => `<button class="chip ${h ? '' : 'ro'} ${sel === id ? 'sel' : ''}" ${h ? `data-a="${esc(id)}" aria-pressed="${sel === id}"` : 'tabindex="-1"'}><span>${esc(byId[id].text)}</span><small>${pname(byId[id].pid)}</small></button>`).join('')}</div></div>`;
  }).join('');
  return `<section>${catCard()}
  <div class="card ghelp">${h
    ? `<b>${sel ? 'Теперь нажми на группу, куда перенести ответ, или на «Отдельно».' : 'Проверьте группы вместе. Нажми на ответ, чтобы перенести его.'}</b>Похожие написания склеены автоматически: регистр, ё, окончания, опечатки. Синонимы решаете вы, все видят изменения сразу.`
    : `<b>${hostName()} собирает совпадения.</b>Спорьте вслух, изменения видны всем сразу.`}</div>
  <div class="groups">${gs}${h && sel ? `<button class="grp newg" data-g="new">Отдельно, новая группа</button>` : ''}</div>
  ${S.ans.length ? '' : '<p>В этом раунде никто ничего не написал.</p>'}
  <div class="card prev"><h3>Очки за раунд</h3>${rows(S.pts)}</div>
  <div class="go">${hostOnly(`<button class="ghost" data-act="reset">Вернуть авто-группы</button><button class="btn big" data-act="score">Засчитать раунд</button>`, 'Раунд засчитает ведущий')}</div></section>`;
}

function vResult() {
  const last = S.round >= S.settings.rounds;
  return `<section>${catCard()}
  <div class="res"><div class="card"><h3>Раунд ${S.round}</h3>${rows(S.hist[S.hist.length - 1]?.p || {})}</div><div class="card"><h3>Общий счёт</h3>${board()}</div></div>
  <div class="go">${hostOnly(`<button class="btn big" data-act="next">${last ? 'Итоги игры' : 'Следующий раунд'}</button>`, last ? 'Сейчас будут итоги' : 'Следующий раунд запустит ведущий')}</div></section>`;
}

function vFinal() {
  const arr = S.players.map(p => [p.name, p.score]).sort((a, b) => b[1] - a[1]), topS = arr.length ? arr[0][1] : 0;
  const win = arr.filter(a => a[1] === topS).map(a => esc(a[0]));
  return `<section class="final">
  <div class="win"><p>${win.length > 1 ? 'Ничья' : 'Победа'}</p><h2>${win.join(' и ')}</h2><p>${topS} ${pl(topS, 'очко', 'очка', 'очков')}</p></div>
  <div class="card"><h3>Итоговый счёт</h3>${board()}</div>
  <div class="card"><h3>По раундам</h3><div class="scroll"><table><thead><tr><th>Раунд</th><th>Категория</th>${S.players.map(p => `<th>${esc(p.name)}</th>`).join('')}</tr></thead>
  <tbody>${S.hist.map(r => `<tr><td>${r.r}<span class="badge sm m-${rtOf(r)}">${RT[rtOf(r)].t}</span></td><td>${esc(rtOf(r) === 'blitz' ? catsOf(r).join(', ') : catsOf(r)[0])}</td>${S.players.map(p => `<td>${r.p[p.id] || 0}</td>`).join('')}</tr>`).join('')}</tbody></table></div></div>
  <div class="go">${hostOnly(`<button class="ghost" data-act="lobby">В лобби</button><button class="btn big" data-act="start">Сыграть ещё</button>`, 'Новую игру запустит ведущий')}</div></section>`;
}

function vTop() {
  if (!code) return '';
  const on = ws && ws.readyState === 1;
  return `<span><span class="dot ${on ? '' : 'off'}"></span><span class="code">${esc(code)}</span></span>${S && S.round && S.phase !== 'lobby' ? `<span>Раунд ${S.round} из ${S.settings.rounds}</span>` : ''}<button class="ghost" data-act="sound" aria-pressed="${sound}" style="min-height:40px;padding:6px 14px">Звук ${sound ? 'вкл' : 'выкл'}</button><button class="ghost" data-act="leave" style="min-height:40px;padding:6px 14px">Выйти</button>`;
}

/* отрисовка с сохранением набранного текста */
function snapshot() {
  const vals = {};
  app.querySelectorAll('[data-keep]').forEach(el => { vals[el.id] = el.value; });
  const a = document.activeElement;
  return { vals, focus: a && a.id && app.contains(a) ? a.id : null, s: a?.selectionStart, e: a?.selectionEnd };
}
function restore(k) {
  for (const [id, v] of Object.entries(k.vals)) { const el = document.getElementById(id); if (el && !el.disabled) el.value = v; }
  if (k.focus) { const el = document.getElementById(k.focus); if (el && !el.disabled) { el.focus(); try { el.setSelectionRange(k.s, k.e); } catch {} } }
}
function render() {
  const key = !code ? 'home' : !S ? 'wait' : S.phase + ':' + S.round + ':' + (S.phase === 'write' ? !!me()?.done + (counting() ? 'cd' : 'go') : '') + ':' + isHost();
  const keep = key === lastKey ? snapshot() : null;
  app.innerHTML = !code ? vHome() : !S ? vWait() : ({ lobby: vLobby, write: vWrite, group: vGroup, result: vResult, final: vFinal }[S.phase] || vWait)();
  if (keep) restore(keep);
  top.innerHTML = vTop();
  const hostOff = S && !isHost() && !S.players.find(p => p.id === S.host)?.online;
  banner.innerHTML = code && S && !(ws && ws.readyState === 1) ? '<div class="banner">Связь потерялась, переподключаемся…</div>'
    : hostOff && S.phase !== 'lobby' ? `<div class="banner">Ведущий не в сети. <button class="btn" data-act="claimHost" style="min-height:36px;padding:4px 14px;margin-left:8px">Стать ведущим</button></div>` : '';
  if (key !== lastKey) {
    const phaseChanged = lastKey.split(':')[0] !== key.split(':')[0] || lastKey.split(':')[1] !== key.split(':')[1];
    lastKey = key;
    if (phaseChanged) { window.scrollTo(0, 0); flushed = false; }
    if (S && S.phase === 'write' && !me()?.done) app.querySelector('.ans')?.focus();
  }
}

/* действия */
const answersNow = () => [...app.querySelectorAll('.ans')].map(i => i.value.trim());
function sendDraft() { clearTimeout(draftT); if (S?.phase === 'write' && !me()?.done) send({ t: 'answers', list: answersNow(), final: false }); }
function setSetting(k, v) { send({ t: 'settings', settings: { ...S.settings, [k]: v } }); }
function enter(create) {
  const n = ($('#nm')?.value || '').trim().slice(0, 16);
  if (!n) { showErr('Напиши имя'); $('#nm')?.focus(); return; }
  let c = create ? newCode() : (codeFromUrl() || ($('#cd')?.value || '').toUpperCase().replace(/[^A-Z0-9]/g, ''));
  if (!create && c.length < 3) { showErr('Введи код комнаты'); $('#cd')?.focus(); return; }
  myName = n; LS.set('sv-name', n);
  code = c; stopped = false; err = ''; S = null; intent = create ? 'create' : 'join';
  history.replaceState(null, '', `?r=${c}`);
  render(); connect();
}
const ACT = {
  create: () => enter(true),
  join: () => enter(false),
  leave() { send({ t: 'leave' }); stopped = true; leave(); },
  copy() {
    const t = $('#link')?.textContent || '';
    const b = app.querySelector('[data-act=copy]');
    Promise.resolve(navigator.clipboard?.writeText(t)).then(() => { if (b) b.textContent = 'Скопировано'; }, () => { getSelection().selectAllChildren($('#link')); if (b) b.textContent = 'Выделено, скопируй'; });
  },
  start: () => send({ t: 'start' }),
  claimHost: () => send({ t: 'claimHost' }),
  unsubmit: () => send({ t: 'answers', list: S.mine || answersNow(), final: false }),
  endWrite: () => { sendDraft(); send({ t: 'endWrite' }); },
  reset: () => { sel = null; send({ t: 'reset' }); },
  score: () => send({ t: 'score' }),
  next: () => send({ t: 'next' }),
  lobby: () => send({ t: 'lobby' }),
  sound() { sound = !sound; LS.set('sv-sound', sound ? '1' : '0'); unlockAudio(); if (sound) beep(880, 0.15); render(); },
  reroll(el) { send({ t: 'reroll', i: +el.dataset.i || 0 }); },
  clearSet() { const t = $('#custom'); if (t) t.value = ''; setSetting('custom', ''); },
};

document.addEventListener('click', e => {
  const t = e.target; let el;
  if ((el = t.closest('[data-kick]'))) { send({ t: 'kick', pid: el.dataset.kick }); return; }
  if ((el = t.closest('[data-set]'))) { const v = el.dataset.v; setSetting(el.dataset.set, v === 'true' ? true : v === 'false' ? false : isNaN(+v) ? v : +v); if (el.dataset.set === 'timer') { const c = $('#timerC'); if (c) c.value = ''; } return; }
  if ((el = t.closest('[data-pack]'))) {
    const id = el.dataset.pack, on = packsOn(S.settings);
    const next = on.includes(id) ? on.filter(x => x !== id) : [...on, id];
    if (next.length) setSetting('packs', next); else showErr('Хотя бы один встроенный набор должен быть включён');
    return;
  }
  if ((el = t.closest('[data-a]'))) {
    // ответ уже выбран, а нажали на ответ в другой группе — значит, переносим туда
    const gi = S.groups.findIndex(g => g.includes(el.dataset.a));
    const ciOf = id => S.ans.find(a => a.id === id)?.ci || 0;
    if (sel && !S.groups[gi].includes(sel) && ciOf(sel) === ciOf(el.dataset.a)) { send({ t: 'move', aid: sel, to: gi }); sel = null; render(); return; }
    sel = sel === el.dataset.a ? null : el.dataset.a; render(); return;
  }
  if ((el = t.closest('[data-g]')) && sel && isHost() && (el.dataset.g === 'new' || el.classList.contains('target'))) { const to = el.dataset.g === 'new' ? 'new' : +el.dataset.g; send({ t: 'move', aid: sel, to }); sel = null; render(); return; }
  if ((el = t.closest('[data-act]')) && ACT[el.dataset.act]) { e.preventDefault(); ACT[el.dataset.act](el); }
});
document.addEventListener('keydown', e => {
  const t = e.target;
  if ((e.key === 'Enter' || e.key === ' ') && t.matches('.grp[data-g]:not(button)')) { e.preventDefault(); t.click(); }
  if (e.key === 'Enter' && t.classList.contains('ans')) {
    const all = [...app.querySelectorAll('.ans')], i = all.indexOf(t);
    if (i < all.length - 1) { e.preventDefault(); all[i + 1].focus(); }
  }
});
document.addEventListener('submit', e => {
  e.preventDefault();
  if (e.target.id === 'homef') enter(false);
  if (e.target.id === 'ansf') { clearTimeout(draftT); send({ t: 'answers', list: answersNow(), final: true }); }
});
let customT = null;
document.addEventListener('input', e => {
  if (e.target.classList.contains('ans')) { clearTimeout(draftT); draftT = setTimeout(sendDraft, 500); }
  if (e.target.id === 'custom' && isHost()) { clearTimeout(customT); customT = setTimeout(() => setSetting('custom', $('#custom').value), 600); }
  if (e.target.id === 'timerC' && isHost()) {
    clearTimeout(customT);
    customT = setTimeout(() => { const v = parseInt($('#timerC')?.value, 10); if (v >= 10 && v <= 900) setSetting('timer', v); else if ($('#timerC')?.value) showErr('Время: от 10 до 900 секунд'); }, 700);
  }
});
document.addEventListener('change', async e => {
  if (e.target.id !== 'file' || !isHost()) return;
  const f = e.target.files && e.target.files[0];
  e.target.value = '';
  if (!f) return;
  if (f.size > 100000) { showErr('Файл больше 100 КБ, это слишком много категорий'); return; }
  const text = await f.text();
  const t = $('#custom'); if (t) t.value = text;
  setSetting('custom', text.slice(0, 30000));
});
// отсчёт 3-2-1: обновляем цифру, пищим на каждой и даём сигнал на старте
let lastCd = null;
setInterval(() => {
  if (!S || S.phase !== 'write' || !S.startAt) { lastCd = null; return; }
  const cnt = counting(), n = cnt ? cdNum() : 0;
  if (n === lastCd) return;
  if (cnt && lastCd === null && n < 3) { lastCd = n; render(); return; } // зашли посреди отсчёта: без писка
  lastCd = n;
  if (cnt) { const el = $('#cdn'); if (el) { el.textContent = n; el.style.animation = 'none'; void el.offsetWidth; el.style.animation = ''; } else render(); beep(660, 0.12); }
  else { beep(990, 0.35); render(); }
}, 100);
setInterval(() => {
  if (!S || S.phase !== 'write' || !S.deadline) return;
  const l = left(), el = $('#tleft');
  if (el) { el.textContent = l; $('#timer')?.classList.toggle('low', l <= 10); }
  if (l <= 2 && !flushed) { flushed = true; sendDraft(); }
}, 250);
// пульс раз в 25 с: на него отвечает автоответ Cloudflare, не будя комнату; молчащий сервер — повод переподключиться
function reconnectNow() { const old = ws; ws = null; try { old && old.close(); } catch {} retry = 0; connect(); }
setInterval(() => {
  if (!code || stopped || !ws) return;
  if (ws.readyState === 1) {
    if (Date.now() - lastRx > 60000) reconnectNow(); else send({ t: 'ping' });
  }
}, 25000);
document.addEventListener('visibilitychange', () => { if (!document.hidden && code && !stopped && (!ws || ws.readyState > 1 || Date.now() - lastRx > 40000)) reconnectNow(); });

render();
if (codeFromUrl() && myName) enter(false);
}
