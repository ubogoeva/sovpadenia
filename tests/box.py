from playwright.sync_api import sync_playwright
import pathlib, tempfile
ROOT = pathlib.Path(__file__).resolve().parent.parent
GAME = ROOT / 'src' / 'game.js'
OUT = pathlib.Path(tempfile.gettempdir())
SETFILE = OUT / 'sovpadenia-set.txt'
U='http://localhost:8787/'
with sync_playwright() as p:
    b=p.chromium.launch(); errs=[]; pgs=[]
    for i,n in enumerate(['Аня','Боря','Вика']):
        c=b.new_context(viewport={'width':390,'height':844}); pg=c.new_page(); pg.on('pageerror',lambda e,n=n:errs.append((n,str(e))))
        pg.goto(U+('?r='+code if i else '')); pg.fill('#nm',n); pg.click('[data-act=create]' if i==0 else '[data-act=join]')
        if i==0: pg.wait_for_selector('.bigcode'); code=pg.inner_text('.bigcode')
        pgs.append(pg)
    A,B,C=pgs; A.wait_for_function("document.querySelectorAll('.prow').length===3")
    A.click('[data-set=per][data-v="3"]'); A.click('[data-set=rounds][data-v="3"]'); A.click('[data-set=timer][data-v="0"]')
    B.wait_for_function("document.body.innerText.includes('По кругу')")
    A.screenshot(path=str(OUT/'b_lobby.png'),full_page=True)
    A.click('[data-act=start]')
    for r in range(3):
        for pg in pgs: pg.wait_for_selector('.ans')
        badge=A.inner_text('.cat .badge'); n=len(A.query_selector_all('.ans'))
        labels=[l.inner_text() for l in A.query_selector_all('label.bl')]
        print(r+1,badge,A.inner_text('.cat h2'),n,labels)
        if badge=='Блиц':
            for pg,ans in zip(pgs,[['А','Б','В','Г','Д','Е'],['а','б','x','г','','е'],['а','y','в','','д','z']]):
                for i,t in enumerate(ans): pg.fill(f'#ans{i}',t)
            B.screenshot(path=str(OUT/'b_write.png'),full_page=True)
        else:
            for pg,t in zip(pgs,['кот','Кот','ёж']): pg.fill('#ans0',t)
        for pg in pgs: pg.click('#ansf .btn')
        A.wait_for_selector('.grp')
        if badge=='Блиц':
            heads=[h.inner_text() for h in A.query_selector_all('.ghd')]
            print('heads',heads)
            # try cross-category move: select first chip of cat0, click chip from cat1 -> should not move
            A.click('.chip >> nth=0'); print('targets same-cat:',len(A.query_selector_all('.grp.target')))
            A.click('.chip:has-text("Б")'); 
            print('groups after cross click:',[g.inner_text().replace('\n',' ') for g in A.query_selector_all('.grp')][:4])
            A.screenshot(path=str(OUT/'b_group.png'),full_page=True)
            print('pts', A.inner_text('.prev').replace('\n',' '))
        A.click('[data-act=score]'); A.wait_for_selector('[data-act=next]'); A.click('[data-act=next]')
    A.wait_for_selector('.win'); print(A.inner_text('table').replace('\t',' | ')[:400])
    print('errs',errs); b.close()
