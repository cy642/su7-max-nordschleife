"""Opt-in two-browser checks. Uses the real room services with temporary codes."""
import os
from pathlib import Path
import argparse
from playwright.sync_api import sync_playwright


def check_contact(host, guest, shot, rear):
    host.wait_for_function('__qa.state().speed>24')
    for p in (host, guest):
        p.evaluate("""()=>{
            window.closeFrames=window.hiddenFrames=0;
            function measure(){
                const f=__qa.friend(), s=__qa.state(), o=f?.remote;
                if(!o || s.state!=='race')return;
                if(Math.abs(o.lane-s.lane)<3.2 && Math.abs(o.s-s.s)<6.6){
                    closeFrames++;
                    if(!f.visible || f.opacity<.99)hiddenFrames++;
                }
                requestAnimationFrame(measure);
            }
            measure();
        }""")
    host.keyboard.down('d')
    host.wait_for_function('__qa.state().lane>0.05 || __qa.friend().contacts>0', polling=10, timeout=4500)
    host.keyboard.up('d')
    if rear:
        guest.wait_for_function('__qa.state().elapsed>4.5')
        guest.keyboard.up('w')
        guest.keyboard.down('s')
    for p in (host, guest):
        p.wait_for_function('__qa.friend().contacts>0', timeout=6000)
    shot(host, 'rear-impact' if rear else 'side-impact')
    if rear:
        guest.keyboard.up('s')
        guest.keyboard.down('w')
    for p in (host, guest):
        p.wait_for_function('__qa.state().elapsed>__qa.friend().lastContact.t+1.15')
        frames, hidden, count = p.evaluate('[closeFrames,hiddenFrames,__qa.friend().contacts]')
        print('close frames', frames, 'hidden', hidden, 'hits', count, flush=True)
        assert frames and not hidden and count == 1
    axis = 'nz' if rear else 'nx'
    a, b = [p.evaluate('__qa.friend().lastContact') for p in (host, guest)]
    assert a[axis] > .65 and a[axis] == -b[axis]
    if rear:
        assert host.evaluate('__qa.friend().remote.s > __qa.state().s')
    else:
        assert host.evaluate('__qa.friend().remote.lane - __qa.state().lane > 1.96')


def run(mode, rule, contact=None):
    url = os.environ.get('GAME_URL') or (Path.cwd()/'index.html').as_uri()
    url += ('&' if '?' in url else '?') + 'qa=1&route=cyber'
    errors = []
    with sync_playwright() as pw:
        px = os.environ.get('NORDRUN_TEST_PROXY')
        browser = pw.chromium.launch(
            headless=True, channel='chromium', proxy={'server': px} if px else None,
            args=['--enable-gpu', '--use-angle=d3d11', '--enable-unsafe-swiftshader',
                  '--disable-background-timer-throttling', '--disable-renderer-backgrounding',
                  '--disable-backgrounding-occluded-windows'])
        host = browser.new_page(viewport={'width': 960, 'height': 460})
        guest = browser.new_page(viewport={'width': 780, 'height': 365}, has_touch=True)
        drivers = [host, guest]

        def shot(page, label):
            path = os.environ.get('NORDRUN_SHOTS')
            if path:
                page.screenshot(path=Path(path)/(mode+'-'+rule+'-'+label+'.jpg'), quality=90)

        def report(label):
            for p in drivers:
                print(label, p.evaluate("""()=>{
                  const f=__qa.friend(),s=__qa.state();
                  return [s.state,f?.phase,f?.error,f?.transport,f?.network,f?.rtt,
                    Math.round(s.s),f?.play?.seq,f?.play?.cars.map(c=>[c.item,c.hits,c.uses])];
                }"""), flush=True)
        try:
            for p in drivers:
                p.set_default_timeout(55000)
                p.on('pageerror', lambda e: errors.append(str(e)))
                p.add_init_script("localStorage.setItem('nordrun.quality','smooth')")
                if mode == 'shortcut':
                    # Deny PeerJS signalling, but allow both WebRTC and the relay.
                    p.add_init_script("""window.RTCPeerConnection=class extends RTCPeerConnection{
                      createDataChannel(label,opts){
                        const dc=super.createDataChannel(label,opts);
                        if(label==='nordrun-fast')window.testDirect=dc;
                        return dc;
                      }
                    };
                    window.WebSocket=class extends WebSocket{
                      constructor(url,...args){
                        if(new URL(url).hostname.endsWith('peerjs.com'))throw new Error('no signalling');
                        super(url,...args);
                      }
                    };""")
                if os.environ.get('BLOCK_GZ_HOST') and p == host:
                    p.add_init_script("""window.WebSocket=class extends WebSocket{
                      constructor(url,proto){
                        if(proto==='nordrun.v1')throw new Error('regional service unreachable');
                        super(url,proto);
                      }
                    }""")
                if mode == 'relay':
                    p.add_init_script("""window.RTCPeerConnection=class extends RTCPeerConnection{
                      setRemoteDescription(d){window.rtcTried=true;return super.setRemoteDescription(d);}
                      setLocalDescription(d){window.rtcTried=true;return super.setLocalDescription(d);}
                    };""")
                if os.environ.get('NORDRUN_PREVIEW'):
                    # Only the local game file is intercepted. The two
                    # production origins and live WebSockets exercise the relay.
                    origin = ('https://cy642.github.io/su7-max-nordschleife/' if p == host
                              else 'https://appassets.androidplatform.net/game/index.html')
                    p.route(origin + '**', lambda route: route.fulfill(
                        path=Path.cwd()/'index.html', content_type='text/html'))
                    p.goto(origin + '?qa=1&route=cyber')
                else:
                    p.goto(url)
                p.wait_for_function('!!window.__qa')
                p.locator('#friendsBtn').click()
                if mode == 'relay':
                    p.locator('#relayOnly').check()
            host.locator('[data-duel-rule="'+rule+'"]').click()
            if rule in ['items', 'bumper', 'bomb']:
                assert host.locator('#hostAiPick').is_disabled()
                assert host.locator('[data-duel-max="2"]').is_disabled()
            else:
                host.locator('[data-duel-max="2"]').click()
            shot(host, 'room')
            host.locator('#primary').click()
            code = host.locator('#roomCode').inner_text()
            guest.locator('#joinTab').click()
            guest.locator('#roomInput').fill(code)
            guest.locator('#primary').click()
            for p in drivers:
                p.wait_for_function("__qa.friend()?.phase==='lobby'")
                assert p.evaluate("__qa.friend().setup.rule||'race'") == rule
                assert p.evaluate('__qa.friend().aiCount') == 0
            report('lobby')
            if mode == 'shortcut':
                for p in drivers:
                    p.wait_for_function("__qa.friend().network.label==='直连加速'",timeout=20000)
                    assert p.evaluate('__qa.friend().transport') == 'relay'
            for p in drivers:
                p.locator('#primary').click()
            for p in drivers:
                p.wait_for_function("__qa.state().state==='race'")
            if contact == 'rear':
                guest.keyboard.down('w')
                guest.wait_for_function('__qa.state().elapsed>.54')
                host.keyboard.down('w')
            else:
                for p in drivers:
                    p.keyboard.down('w')
            report('race')
            if mode == 'relay' and os.environ.get('EXPECT_RELAY'):
                for p in drivers:
                    assert p.evaluate('__qa.friend().network.label') == os.environ['EXPECT_RELAY']
            if contact or rule in ['race','drift']:
                check_contact(host, guest, shot, contact == 'rear')
            elif rule == 'items':
                host.wait_for_function('__qa.state().s>22')
                shot(host,'gate')
                for p in drivers:
                    p.wait_for_function('__qa.friend().play.cars.every(c=>c.next>0)')
                report('pickup')
                assert guest.evaluate('__qa.friend().play.cars[1].item') == 'shield'
                host.keyboard.press('e')
                guest.wait_for_function('__qa.friend().play.cars[1].incoming>0')
                guest.locator('#boostControl').tap()
                shot(guest,'shield')
                for p in drivers:
                    p.wait_for_function('__qa.friend().play.cars[1].incoming===0 && __qa.friend().play.cars[1].uses===1')
                    assert p.evaluate('__qa.friend().play.cars[1].slow') == 0
                    assert p.evaluate('__qa.friend().play.cars[0].hits') == 0
                for p in drivers:
                    p.wait_for_function('__qa.friend().play.cars[1].item==="pulse"')
                guest.locator('#boostControl').tap()
                for p in drivers:
                    p.wait_for_function('__qa.friend().play.cars[1].hits===1')
            else:
                host.wait_for_function('__qa.state().speed>22')
                if rule == 'bomb':
                    for p in drivers:
                        p.wait_for_function('__qa.friend().play.bomb.owner!==null')
                    initial = host.evaluate('__qa.friend().play.bomb')
                    assert initial == guest.evaluate('__qa.friend().play.bomb')
                host.keyboard.down('d')
                host.wait_for_function('__qa.state().lane>0.05 || __qa.friend().contacts>0', polling=12)
                host.keyboard.up('d')
                for p in drivers:
                    p.wait_for_function('__qa.friend().play.contactAt>0',timeout=5000)
                guest.locator('#boostControl').tap()
                for p in drivers:
                    p.wait_for_function('__qa.friend().play.cars[1].uses===1')
                shot(guest,'dash')
                if rule == 'bomb':
                    for p in drivers:
                        b = p.evaluate('__qa.friend().play.bomb')
                        assert b['owner'] != initial['owner'] and b['at'] == initial['at'], b
                        assert sum(b['passes']) == 1
                    for p in drivers:
                        p.wait_for_function('__qa.friend().play.bomb.bursts.some(Boolean)')
                    assert host.evaluate('__qa.friend().play.bomb') == guest.evaluate('__qa.friend().play.bomb')
                    shot(host,'burst')
            report('powers')
            for p in drivers:
                assert p.evaluate('__qa.friend().remote.s>0')
                if mode == 'relay':
                    assert not p.evaluate('!!window.rtcTried')
            if mode == 'shortcut':
                host.evaluate('window.testDirect.close()')
                for p in drivers:
                    p.wait_for_function("__qa.friend().network.label.endsWith('中继')")
                    before = p.evaluate('__qa.friend().remote.s')
                    p.wait_for_function('s=>__qa.friend().remote.s>s+70', arg=before, timeout=10000)
                report('restored relay')
            host.keyboard.press('Escape')
            host.keyboard.press('Escape')
            guest.wait_for_function("__qa.friend()?.phase==='error'")
            guest.locator('#secondary').click()
            assert not errors, errors
            print(mode, rule, 'PASS', flush=True)
        except Exception:
            print('Page errors',errors,flush=True)
            report('failure')
            shot(host, 'fail-host')
            shot(guest, 'fail-guest')
            raise
        finally:
            browser.close()


if __name__ == '__main__':
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('mode', choices=['auto', 'relay', 'shortcut'])
    parser.add_argument('rule', choices=['race', 'drift', 'items', 'bumper', 'bomb'])
    parser.add_argument('--contact', choices=['side', 'rear'])
    run(**vars(parser.parse_args()))
