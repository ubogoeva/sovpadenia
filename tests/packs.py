# Встроенные наборы «Классика» и «Категории-множества»: выбор в лобби и состав раундов
import re, time, pathlib, tempfile
from playwright.sync_api import sync_playwright
ROOT = pathlib.Path(__file__).resolve().parent.parent
OUT = pathlib.Path(tempfile.gettempdir())
U='http://localhost:8787/'
ok=lambda c,m: print(('PASS ' if c else 'FAIL ')+m)
read=lambda f: {l.strip() for l in (ROOT/f).read_text(encoding='utf-8').splitlines() if l.strip() and not l.startswith('#')}
CLASSIC,SETS=read('categories_default.txt'),read('categories_sets.txt')
ok(not CLASSIC & SETS, 'наборы не пересекаются')
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pgs=[]; code=None
    for i,n in enumerate(['Аня','Боря','Вика']):
        pg=b.new_context(viewport={'width':430,'height':900}).new_page(); pg.on('pageerror',lambda e:errs.append(str(e)))
        pg.goto(U+('?r='+code if i else '')); pg.fill('#nm',n); pg.click('[data-act=create]' if i==0 else '[data-act=join]')
        if i==0: pg.wait_for_selector('.bigcode'); code=pg.inner_text('.bigcode')
        pgs.append(pg)
    A,B,C=pgs; A.wait_for_function("document.querySelectorAll('.prow').length===3")
    on=lambda: [e.get_attribute('data-pack') for e in A.query_selector_all('.pack.on')]
    has=lambda t: B.wait_for_function("t=>document.querySelector('.summary').innerText.includes(t)",arg=t)
    ok(on()==['classic','sets'], 'по умолчанию включены оба')
    has('Наборы: Классика, Категории-множества'); ok(B.query_selector('[data-pack]') is None, 'игрок видит наборы, но не меняет')
    A.screenshot(path=str(OUT/'p_lobby.png'),full_page=True)
    def game():
        A.click('[data-act=start]'); got=set()
        for r in range(3):
            A.wait_for_selector('.ans',timeout=10000)
            t=A.inner_text('.cat .badge')
            got|={l.inner_text() for l in A.query_selector_all('label.bl')} if t=='Блиц' else {A.inner_text('.cat h2')}
            A.click('[data-act=reroll] >> nth=0'); time.sleep(0.5); A.wait_for_selector('.ans',timeout=10000)
            got|={l.inner_text() for l in A.query_selector_all('label.bl')} if t=='Блиц' else {A.inner_text('.cat h2')}
            A.click('[data-act=endWrite]'); A.click('[data-act=score]'); A.click('[data-act=next]')
        A.wait_for_selector('.win'); A.click('[data-act=lobby]'); A.wait_for_selector('.pack'); return got
    A.click('[data-set=timer][data-v="0"]'); A.click('[data-set=rounds][data-v="3"]'); time.sleep(0.5)
    A.click('[data-pack=classic]'); has('Наборы: Категории-множества')
    A.wait_for_function("document.querySelectorAll('.pack.on').length===1")  # ведущему состояние приходит отдельным сообщением
    ok(on()==['sets'], 'классика выключена')
    A.click('[data-pack=sets]'); A.wait_for_function("document.querySelector('.go .err').innerText.includes('Хотя бы один')")
    ok(on()==['sets'], 'последний набор выключить нельзя')
    g=game(); ok(len(g)==11 and g<=SETS, f'только множества, вместе с заменами: {len(g)} категорий')
    ok(on()==['sets'], 'выбор сохранился после игры')
    A.click('[data-pack=classic]'); has('Классика, Категории-множества'); A.click('[data-pack=sets]'); B.wait_for_function("document.querySelector('.summary').innerText.includes('Наборы: Классика') && !document.querySelector('.summary').innerText.includes('множества')")
    g=game(); ok(len(g)==11 and g<=CLASSIC, f'только классика, вместе с заменами: {len(g)} категорий')
    print('errors:',errs); b.close()
