import time
from playwright.sync_api import sync_playwright
import pathlib, tempfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
GAME = ROOT / 'src' / 'game.js'
OUT = pathlib.Path(tempfile.gettempdir())
SETFILE = OUT / 'sovpadenia-set.txt'
U='http://localhost:8787/'
def room(b,names):
    pgs=[];code=None
    for i,n in enumerate(names):
        c=b.new_context(); pg=c.new_page()
        pg.goto(U+('?r='+code if i else '')); pg.fill('#nm',n); pg.click('[data-act=create]' if i==0 else '[data-act=join]')
        if i==0: pg.wait_for_selector('.bigcode'); code=pg.inner_text('.bigcode')
        pgs.append(pg)
    pgs[0].wait_for_function(f"document.querySelectorAll('.prow').length==={len(names)}")
    return pgs
host_of=lambda pg: pg.evaluate("[...document.querySelectorAll('.prow')].filter(r=>r.innerText.includes('ведущий')).map(r=>r.querySelector('.nm').innerText)")
with sync_playwright() as p:
    b=p.chromium.launch()
    # 1. host clicks Выйти
    A,B,C=room(b,['Жож','Сус','Вика'])
    A.click('[data-act=leave]'); t=time.time()
    B.wait_for_function("document.querySelectorAll('.prow').length===2")
    print('1) leave: players', B.evaluate("document.querySelectorAll('.prow').length"), 'host', host_of(B), 'B has start btn', B.query_selector('[data-act=start]') is not None, f'{time.time()-t:.1f}s')
    # 2. host goes silent (dead connection)
    A,B,C=room(b,['Жож','Сус','Вика'])
    A.evaluate("WebSocket.prototype.send=function(){}"); t=time.time()
    B.wait_for_function("document.querySelectorAll('.prow').length===2", timeout=130000)
    print('2) silent host dropped after', f'{time.time()-t:.0f}s', 'host', host_of(B))
    # 3. host closes tab mid-game
    A,B,C=room(b,['Жож','Сус','Вика'])
    A.click('[data-set=timer][data-v="0"]'); A.click('[data-act=start]'); B.wait_for_selector('.ans')
    A.context.close(); t=time.time()
    B.wait_for_selector('[data-act=endWrite]', timeout=60000)
    print('3) mid-game close: Сус host after', f'{time.time()-t:.0f}s', '| Жож shown:', B.inner_text('.done').replace('\n',' '))
    b.close()
