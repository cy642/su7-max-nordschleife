"""Opt-in online smoke test. Opens a temporary PeerJS room in two Chromium contexts."""
import os
from pathlib import Path

from playwright.sync_api import sync_playwright


def run():
    errors = []
    url = (Path(__file__).resolve().parents[1] / 'index.html').as_uri() + '?qa=1'
    with sync_playwright() as pw:
        proxy = os.getenv('NORDRUN_TEST_PROXY')
        browser = pw.chromium.launch(
            proxy={'server': proxy} if proxy else None,
            args=['--enable-unsafe-swiftshader', '--disable-background-timer-throttling',
                  '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'])
        host = browser.new_page(viewport={'width': 900, 'height': 460})
        guest = browser.new_page(viewport={'width': 812, 'height': 375}, has_touch=True)
        players = (host, guest)
        for page in players:
            page.set_default_timeout(45000)
            page.on('pageerror', lambda error: errors.append(str(error)))
            page.add_init_script("localStorage.setItem('nordrun.quality','smooth')")
        host.goto(url + '&route=cyber')
        host.wait_for_function('!!window.__qa')
        host.locator('[data-vid=ultra]').click()
        host.locator('#friendsBtn').click()
        host.locator('#primary').click()
        code = host.locator('#roomCode').inner_text()
        guest.goto(url + '&route=duku#room=' + code)
        assert guest.locator('#roomInput').input_value() == code
        assert guest.evaluate('__qa.friend()') is None
        guest.locator('#primary').click()
        for page in players:
            page.wait_for_function("__qa.friend()?.phase==='lobby'")
        host.locator('#primary').click()
        guest.wait_for_function('__qa.friend().phase==="lobby" && document.querySelector(".duelPair")')
        guest.locator('#primary').click()
        for page in players:
            page.wait_for_function("__qa.state().state==='race'")
            s = page.evaluate('__qa.state()')
            assert s['vehicleId'] == 'ultra' and s['routeId'] == 'cyber'
            assert s['eventType'] == 'duel' and not s['rivals']
            assert page.evaluate('__qa.friend().visible')
            assert page.locator('#rewindBtn').is_hidden()
        assert host.evaluate('__qa.state().lane') == -guest.evaluate('__qa.state().lane')
        for page in players:
            page.keyboard.down('w')
        for page in players:
            page.wait_for_function('__qa.friend().remote.s>5')
            page.keyboard.up('w')
            page.keyboard.press('Backspace')
            page.keyboard.press('f')
            assert page.evaluate("__qa.state().state==='race' && __qa.state().rewinds===3")
        host.keyboard.press('Escape')
        assert host.evaluate("__qa.state().state==='race'")
        host.keyboard.press('Escape')
        guest.wait_for_function("__qa.friend()?.phase==='error'")
        guest.locator('#secondary').click()
        for page in players:
            assert page.evaluate("__qa.state().state==='garage' && !__qa.friend()")
        restored = guest.evaluate('__qa.state()')
        assert restored['vehicleId'] == 'max' and restored['routeId'] == 'duku'
        assert not errors, errors
        browser.close()
        print('Two-player connection, driving, disconnect and garage restore passed.')


if __name__ == '__main__':
    run()
