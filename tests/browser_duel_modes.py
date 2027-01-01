"""Full-length friend races with a desktop host and a resizable touch guest."""
import os
from pathlib import Path
import sys
from playwright.sync_api import sync_playwright


def run(rules):
    def shot(page, name):
        if dest := os.environ.get('NORDRUN_SHOTS'):
            page.screenshot(path=Path(dest)/(name+'.jpg'), quality=90)

    def snapshot(page):
        return page.evaluate("""()=>{
          const f=__qa.friend(),s=__qa.state();
          return [s.state,s.elapsed,s.s,f?.phase,f?.round,f?.error,f?.network.label,f?.trial?.marks,f?.play?.bomb];
        }""")

    with sync_playwright() as pw:
        proxy = os.environ.get('NORDRUN_TEST_PROXY')
        browser = pw.chromium.launch(channel='chromium', proxy={'server':proxy} if proxy else None,
            args=['--enable-gpu','--use-angle=d3d11','--enable-unsafe-swiftshader',
                  '--disable-background-timer-throttling','--disable-renderer-backgrounding',
                  '--disable-backgrounding-occluded-windows'])
        host = browser.new_page(viewport={'width':960,'height':460})
        guest = browser.new_page(viewport={'width':238,'height':380}, has_touch=True, is_mobile=True)
        guest.add_init_script("window.NordrunNative={};window.nordrunUpdate={current:'3.5.5'}")
        pages = [host, guest]
        errors = []
        try:
            ai = rules == ['ai']
            route = 'duku' if ai else 'cyber'
            for p in pages:
                p.set_default_timeout(40000)
                p.on('pageerror',lambda exc: errors.append(str(exc)))
                p.add_init_script("localStorage.setItem('nordrun.quality','smooth')")
                url = os.getenv('GAME_URL')
                if not url:
                    url = ('https://cy642.github.io/su7-max-nordschleife/' if p==host
                           else 'https://appassets.androidplatform.net/game/index.html')
                    p.route(url+'**',lambda r: r.fulfill(path=Path.cwd()/'index.html',content_type='text/html'))
                p.goto(url+('&' if '?' in url else '?')+'qa=1&route='+route)
                p.wait_for_function('!!window.__qa')
                p.locator('#friendsBtn').click()
                p.locator('#relayOnly').check()
            if ai:
                host.locator('#hostAiPick').select_option('club')
            else:
                host.locator('[data-duel-rule="'+rules[0]+'"]').click()
            shot(host,'rules')
            shot(guest,'window-rules')
            host.locator('#primary').click()
            guest.locator('#joinTab').click()
            guest.locator('#roomInput').fill(host.locator('#roomCode').inner_text())
            guest.locator('#primary').tap()
            for p in pages:
                p.wait_for_function("__qa.friend()?.phase==='lobby' && !primary.disabled")
            for i,rule in enumerate(rules):
                if i:
                    host.locator('#duelRule').select_option(rule)
                for p in pages:
                    if ai:
                        p.wait_for_function("__qa.friend()?.aiCount===4")
                    else:
                        p.wait_for_function("r=>__qa.friend()?.setup.rule===r",arg=rule)
                    p.locator('#primary').click()
                for p in pages:
                    p.wait_for_function("__qa.state().state==='race'")
                    assert p.evaluate('__qa.friend().round')==i+1
                    if not ai or p == host:
                        p.keyboard.down('w')
                print('start',rule,[snapshot(p) for p in pages],flush=True)
                host.wait_for_function('__qa.state().elapsed>4.35')
                if ai:
                    # Duku gives the host time to finish ahead of the club pack.
                    host.keyboard.press('b')
                    host.wait_for_function("__qa.state().state==='friendWait'", timeout=135000)
                    guest.wait_for_function("__qa.friend().theirs!==null")
                    mark=host.evaluate("__qa.state().elapsed")
                    before=guest.evaluate("__qa.state().rivals.map(r=>r.s)")
                    host.wait_for_timeout(2600)
                    after=guest.evaluate("__qa.state().rivals.map(r=>r.s)")
                    print('post-finish AI',mark,before,after,flush=True)
                    assert host.evaluate("__qa.state().elapsed") == mark
                    assert any(b>a+12 for a,b in zip(before,after))
                    assert not errors, errors
                    return
                if rule=='bomb':
                    guest.wait_for_function('__qa.friend().play.bomb.owner!==null')
                    shot(guest,'fuse')
                    guest.locator('#boostControl').tap()
                    host.wait_for_function('__qa.friend().play.cars[1].uses===1')
                    host.wait_for_function('__qa.friend().play.bomb.bursts.some(Boolean)')
                else:
                    guest.wait_for_function('__qa.state().gateIndex>0')
                    shot(guest,rule+'-gate')
                    guest.set_viewport_size({'width':740,'height':340})
                    guest.wait_for_timeout(600)
                    guest.set_viewport_size({'width':238,'height':380})
                shot(host,rule+'-host')
                print('driving', [snapshot(p) for p in pages],flush=True)
                for p in pages:
                    p.wait_for_function("__qa.friend()?.phase==='result'",timeout=150000)
                    p.keyboard.up('w')
                a,b=[p.evaluate("__qa.friend().board.map(r=>[r.rank,r.slot,r.finish,r.points,r.marks])") for p in pages]
                assert a==b and all(row[2] for row in a),(a,b)
                if rule!='bomb':
                    assert all(len(row[4])=={'radar':3,'sectors':5,'slalom':7}[rule] for row in a)
                shot(guest,rule+'-result')
                print('done',rule,a,flush=True)
            guest.locator('#secondary').click()
            host.wait_for_function("__qa.friend()?.phase==='error'")
            assert not errors,errors
        except Exception:
            print('failure',errors,[snapshot(p) for p in pages],flush=True)
            for idx,p in enumerate(pages):
                shot(p,'fail'+str(idx))
            raise
        finally:
            browser.close()


if __name__ == '__main__':
    run(sys.argv[1:] or ['radar','slalom','sectors','bomb'])
