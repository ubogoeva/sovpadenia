import time
from playwright.sync_api import sync_playwright
import pathlib, tempfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
GAME = ROOT / 'src' / 'game.js'
OUT = pathlib.Path(tempfile.gettempdir())
SETFILE = OUT / 'sovpadenia-set.txt'
U='http://localhost:8787/'
ok=lambda c,m: print(('PASS ' if c else 'FAIL ')+m)
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pgs=[]; code=None
    for i,n in enumerate(['Аня','Боря','Вика']):
        pg=b.new_context(viewport={'width':430,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(U+('?r='+code if i else '')); pg.fill('#nm',n); pg.click('[data-act=create]' if i==0 else '[data-act=join]')
        if i==0: pg.wait_for_selector('.bigcode'); code=pg.inner_text('.bigcode')
        pgs.append(pg)
    A,B,C=pgs; A.wait_for_function("document.querySelectorAll('.prow').length===3")
    ok('По кругу' in A.inner_text('.modes') and 'Только несовпадения' in A.inner_text('.modes'), 'названия режимов')
    A.click('[data-set=timer][data-v="0"]'); A.click('[data-set=rounds][data-v="3"]'); time.sleep(0.5)
    A.click('[data-act=start]'); A.wait_for_selector('.ans')
    ok(A.inner_text('.cat .badge')=='Совпадения', 'бейдж раунда: '+A.inner_text('.cat .badge'))
    ok(B.query_selector('[data-act=reroll]') is None, 'у игрока нет кнопки замены')
    c1=A.inner_text('.cat h2'); B.wait_for_selector('.ans'); B.fill('#ans0','черновик'); time.sleep(0.8)
    A.click('[data-act=reroll]'); B.wait_for_selector('#cdn',timeout=3000)
    B.wait_for_selector('.ans',timeout=6000); c2=A.inner_text('.cat h2')
    ok(c1!=c2 and B.input_value('#ans0')=='' , f'совпадения: «{c1}» -> «{c2}», снова отсчёт, черновик Бори стёрт')
    A.screenshot(path=str(OUT/'r_owl.png'))
    for pg in pgs: pg.fill('#ans0','x'); pg.click('#ansf .btn')
    A.wait_for_selector('[data-act=score]'); A.click('[data-act=score]'); A.wait_for_selector('[data-act=next]'); A.click('[data-act=next]')
    A.wait_for_selector('.ans'); A.click('[data-act=endWrite]'); A.wait_for_selector('[data-act=score]'); A.click('[data-act=score]'); A.wait_for_selector('[data-act=next]'); A.click('[data-act=next]')
    A.wait_for_selector('label.bl'); B.wait_for_selector('label.bl')
    before=[l.inner_text() for l in A.query_selector_all('label.bl')]
    for i in range(6): B.fill(f'#ans{i}', f'ответ{i}')
    time.sleep(0.8)
    A.click('[data-act=reroll][data-i="2"]'); B.wait_for_function(f"document.querySelectorAll('label.bl')[2].innerText !== {before[2]!r}")
    after=[l.inner_text() for l in B.query_selector_all('label.bl')]
    vals=[B.input_value(f'#ans{i}') for i in range(6)]
    ok(after[2]!=before[2] and after[:2]+after[3:]==before[:2]+before[3:] and vals[2]=='' and vals[0]=='ответ0' and vals[5]=='ответ5', f'блиц: заменена только 3-я «{before[2]}» -> «{after[2]}», остальные ответы Бори на месте')
    B.screenshot(path=str(OUT/'r_blitz.png'),full_page=True)
    print('errors',errs); b.close()
