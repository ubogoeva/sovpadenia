import time, subprocess, json
from playwright.sync_api import sync_playwright
import pathlib, tempfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(tempfile.gettempdir())
SETFILE = OUT / 'sovpadenia-set.txt'
U='http://localhost:8787/'
# Встроенные наборы читаем из categories_*.txt так же, как parseSet в src/game.js
def read_decks(path):
    heads=[('несовпад','lark'),('совпад','owl'),('сов','owl'),('жаворон','lark'),('блиц','blitz')]
    out={'owl':[],'lark':[],'blitz':[]}; cur=None
    for line in path.read_text(encoding='utf-8').splitlines():
        line=line.strip()
        if not line: continue
        if line.startswith('#'):
            h=line.lstrip('#').strip().lower().replace('ё','е')
            hit=[k for pre,k in heads if h.startswith(pre)]
            if hit: cur=hit[0]
            continue
        for k in ([cur] if cur else ['owl','lark']):
            if line[:80] not in out[k]: out[k].append(line[:80])
    return out
PACKS=[read_decks(ROOT / f) for f in ('categories_default.txt','categories_sets.txt')]
DECKS={k:PACKS[0][k]+PACKS[1][k] for k in PACKS[0]}
ok=lambda c,m: print(('PASS ' if c else 'FAIL ')+m)
for n,d in zip(('categories_default.txt','categories_sets.txt'),PACKS): ok(len(d['owl'])>=1 and len(d['lark'])>=1 and len(d['blitz'])>=6, f"{n}: совпадений {len(d['owl'])}, несовпадений {len(d['lark'])}, блица {len(d['blitz'])}")
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]
    def page(n=None):
        c=b.new_context(viewport={'width':430,'height':900}); pg=c.new_page(); pg.on('pageerror',lambda e:errs.append(str(e))); return pg
    def room(names, setup=None):
        pgs=[]; code=None
        for i,n in enumerate(names):
            pg=page(); pg.goto(U+('?r='+code if i else '')); pg.fill('#nm',n)
            pg.click('[data-act=create]' if i==0 else '[data-act=join]')
            if i==0: pg.wait_for_selector('.bigcode'); code=pg.inner_text('.bigcode')
            pgs.append(pg)
        pgs[0].wait_for_function(f"document.querySelectorAll('.prow').length==={len(names)}")
        return code,pgs
    def cat(pg): return pg.inner_text('.cat h2')
    def play_round(pgs):
        A=pgs[0]; A.wait_for_selector('.ans',timeout=10000)
        t=A.inner_text('.cat .badge'); c=[l.inner_text() for l in A.query_selector_all('label.bl')] if t=='Блиц' else [cat(A)]
        note=A.query_selector('.cat .note') is not None
        A.click('[data-act=endWrite]'); A.wait_for_selector('[data-act=score]'); A.click('[data-act=score]'); A.wait_for_selector('[data-act=next]'); A.click('[data-act=next]')
        return t,c,note

    # 1. ссылка на несуществующую комнату
    X=page(); X.goto(U+'?r=ZZZZ'); X.fill('#nm','Гость'); X.click('[data-act=join]')
    X.wait_for_selector('#homef'); X.wait_for_function("document.querySelector('.err').innerText.includes('закрыта')")
    ok('?r=' not in X.url and 'уже закрыта' in X.inner_text('.err'), '1a: несуществующая комната -> главная: '+X.inner_text('.err'))
    # 1b. комната опустела -> через 6 с закрыта
    code,(A,B,C)=room(['Аня','Боря','Вика'])
    for pg in (A,B,C): pg.click('[data-act=leave]')
    time.sleep(8)
    Y=page(); Y.goto(U+'?r='+code); Y.fill('#nm','Поздний'); Y.click('[data-act=join]')
    Y.wait_for_function("document.querySelector('.err') && document.querySelector('.err').innerText.includes('закрыта')",timeout=10000)
    ok(True,'1b: пустая комната закрылась, старая ссылка ведёт на главную')
    # 1c. живая комната: старый игрок перезагружается и возвращается
    code,(A,B,C)=room(['Аня','Боря','Вика'])
    B.reload(); B.wait_for_selector('.bigcode'); ok(B.inner_text('.bigcode')==code,'1c: перезагрузка внутри живой комнаты')
    # 1d. совпадение кода при создании -> другой код
    Z=page(); Z.goto(U); Z.fill('#nm','Зоя')
    alph='ABCDEFGHJKLMNPQRSTUVWXYZ23456789'; seq=[(alph.index(ch)+0.5)/32 for ch in code]
    Z.evaluate(f"(()=>{{const q={seq}; const r=Math.random; Math.random=()=>q.length?q.shift():r();}})()")
    Z.click('[data-act=create]'); Z.wait_for_selector('.bigcode')
    ok(Z.inner_text('.bigcode')!=code and len(A.query_selector_all('.prow'))==3, f'1d: занятый код {code} -> новый {Z.inner_text(".bigcode")}, чужая комната не тронута')

    # 3+5+6. свой набор, только своё, отсчёт, своё время
    A.fill('#timerC','45'); time.sleep(1.2)
    B.wait_for_function("document.body.innerText.includes('45 с')"); ok(True,'6: своё время 45 с видно игрокам')
    own="# совы\nКот\nПёс\nСова1\nСова2\nСова3\n# блиц\nб1\nб2\nб3\nб4\nб5\nб6\nб7"
    open(str(SETFILE),'w').write(own)
    A.set_input_files('#file',str(SETFILE)); time.sleep(1.2)
    A.click('[data-set=onlyOwn][data-v=true]'); A.click('[data-set=rounds][data-v="3"]'); A.click('[data-set=timer][data-v="0"]')
    A.wait_for_selector('.warn'); print('   лобби:', A.inner_text('.hint >> nth=-1'), '|', A.inner_text('.warn'))
    ok('несовпадений' in A.inner_text('.warn') and 'блица' not in A.inner_text('.warn'), '3: предупреждение только про жаворонков')
    A.click('[data-act=start]')
    A.wait_for_selector('#cdn',timeout=3000); n1=A.inner_text('#cdn'); has_inputs=A.query_selector('.ans') is not None
    A.screenshot(path=str(OUT/'w_cd.png'))
    t0=time.time(); A.wait_for_selector('.ans',timeout=6000)
    ok(n1 in '123' and not has_inputs and 2.0<time.time()-t0+0.3<4.5, f'5: отсчёт {n1}, поля появились через ~{time.time()-t0:.1f} с')
    res=[]
    for r in range(3): res.append(play_round([A,B,C]))
    for t,c,note in res: print('   ',t,c,'(встроенная)' if note else '')
    owl=[x for x in res if x[0]=='Совпадения'][0]; lark=[x for x in res if x[0]=='Несовпадения'][0]; bl=[x for x in res if x[0]=='Блиц'][0]
    ok(owl[1][0] in ['Кот','Пёс','Сова1','Сова2','Сова3'] and not owl[2], '3: совы из своего набора')
    ok(lark[1][0] in DECKS['lark'] and lark[2], '3: жаворонкам своих не хватило -> встроенная колода с пометкой')
    ok(set(bl[1])<=set(['б1','б2','б3','б4','б5','б6','б7']) and len(bl[1])==6 and not bl[2], '3: блиц из своего набора, 6 категорий')

    # 7. без повторов между играми + 2. блиц перемешан
    A.wait_for_selector('.win'); A.click('[data-act=lobby]'); A.wait_for_selector('[data-set=onlyOwn]')
    A.click('[data-set=onlyOwn][data-v=false]'); A.click('[data-act=clearSet]'); A.click('[data-set=mode][data-v=box]'); A.click('[data-set=rounds][data-v="6"]'); time.sleep(1)
    seen=[]
    for game in range(2):
        A.click('[data-act=start]')
        for r in range(6): t,c,_=play_round([A,B,C]); seen.append((game,t,c))
        A.wait_for_selector('.win')
    allc=[x for _,_,c in seen for x in c]
    ok(len(allc)==len(set(allc)), f'7: за две игры подряд {len(allc)} категорий, повторов нет')
    bl=[c for _,t,c in seen if t=='Блиц']
    cards=[DECKS['blitz'][i:i+6] for i in range(0,36,6)]
    ok(all(set(x)<=set(DECKS['blitz']) for x in bl) and not any(set(x)==set(cd) for x in bl for cd in cards), f'2: блиц собран из общего запаса, не готовой карточкой: {bl[0]}')
    print('errors:',errs); b.close()
