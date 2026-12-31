"""Exercise a touch WebView through freeform, split-screen and fullscreen sizes."""
from pathlib import Path

from playwright.sync_api import sync_playwright


def resize(page, w, h, controls):
    page.set_viewport_size({"width": w, "height": h})
    page.wait_for_function("""([w,h]) => {
        const vp=visualViewport;
        return Math.abs(vp.scale*vp.width-w)<2 && Math.abs(vp.scale*vp.height-h)<2 &&
            Math.abs(app.clientWidth-vp.width)<2 && Math.abs(app.clientHeight-vp.height)<2 &&
            Math.abs(vp.scale - Math.min(1, w/(w>h ? 560 : 390), h/(w>h ? 300 : 560))) < .01 &&
            app.clientWidth >= (w>h ? 558 : 388) && app.clientHeight >= (w>h ? 298 : 558);
    }""", arg=[w, h], timeout=6000)
    blocked = page.evaluate("""selectors => selectors.filter(s => {
        const el=document.querySelector(s), r=el.getBoundingClientRect();
        return !r.width || !r.height || r.left < -1 || r.top < -1 ||
            r.right > innerWidth+1 || r.bottom > innerHeight+1 ||
            !el.contains(document.elementFromPoint(r.x+r.width/2,r.y+r.height/2));
    })""", controls)
    assert not blocked, (w, h, blocked)
    print("window", w, h, page.evaluate("[innerWidth,innerHeight,visualViewport.scale]"))


def run():
    errors = []
    garage = ["#startBtn", "#friendsBtn", "#quickAirfield", "#appUpdate"]
    race = ["#pauseBtn", "#steerPad", "[data-key=gas]", "[data-key=brake]",
            "[data-key=handbrake]", "#boostControl", "#modeChip", "#camera"]
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=["--enable-unsafe-swiftshader"])
        page = browser.new_page(viewport={"width": 844, "height": 390}, is_mobile=True, has_touch=True)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script("window.NordrunNative={};window.nordrunUpdate={current:'3.5.0'}")
        page.goto((Path(__file__).resolve().parents[1] / "index.html").as_uri() + "?qa=1")
        page.wait_for_function("!!window.__qa", timeout=60000)
        resize(page, 220, 350, garage)
        page.locator("#friendsBtn").tap()
        page.locator("#joinTab").tap()
        page.locator("#roomInput").fill("ABCD1234")
        resize(page, 364, 210, ["#primary", "#secondary"])
        assert page.locator("#roomInput").input_value() == "ABCD1234"
        page.locator("#secondary").tap()
        resize(page, 844, 390, garage)
        page.locator("#startBtn").tap()
        page.evaluate("__qa.advance(4)")
        for w, h in [(220, 350), (340, 340), (360, 195), (480, 300), (390, 640), (844, 390)]:
            resize(page, w, h, race)
            assert page.evaluate("__qa.state().state") == "race"
        page.locator("#pauseBtn").tap()
        before = page.evaluate("__qa.state().elapsed")
        for w, h in [(270, 440), (410, 270), (844, 390)]:
            resize(page, w, h, ["#primary", "#secondary", "#tertiary"])
            assert page.evaluate("__qa.state().elapsed") == before
        page.locator("#primary").tap()
        page.wait_for_function("t=>__qa.state().elapsed>t", arg=before)
        assert not errors, errors
        browser.close()


if __name__ == "__main__":
    run()
