from playwright.sync_api import sync_playwright
import pathlib, tempfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
GAME = ROOT / 'src' / 'game.js'
OUT = pathlib.Path(tempfile.gettempdir())
SETFILE = OUT / 'sovpadenia-set.txt'
with sync_playwright() as p:
    b=p.chromium.launch(); pg=b.new_page(viewport={'width':820,'height':1180}); errs=[]
    pg.on('pageerror',lambda e:errs.append(str(e)))
    pg.goto('http://localhost:8787/diag'); print(pg.url)
    pg.wait_for_function("document.getElementById('rep').value.includes('Итог')",timeout=30000)
    print(pg.input_value('#rep')); pg.screenshot(path=str(OUT/'diag.png'),full_page=True)
    # waiting-screen: join room while server-side err (simulate long wait by blocking ws)
    pg2=b.new_page(); pg2.route('**/ws/**', lambda r: r.abort())
    pg2.goto('http://localhost:8787/'); pg2.fill('#nm','Тест'); pg2.fill('#cd','ABCD'); pg2.click('[data-act=join]')
    pg2.wait_for_timeout(11000); print('WAIT:', pg2.inner_text('#app'))
    print(errs); b.close()
