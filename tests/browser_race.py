"""Run after npm run build with Python Playwright and Chromium installed."""
from pathlib import Path

from playwright.sync_api import sync_playwright


def run():
    errors = []
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--enable-unsafe-swiftshader'])
        page = browser.new_page(viewport={'width': 844, 'height': 390}, has_touch=True)
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.on("console", lambda msg: errors.append(msg.text) if msg.type == "error" else None)
        page.goto((Path(__file__).resolve().parents[1] / 'index.html').as_uri() + '?qa=1')
        page.wait_for_function('!!window.__qa', timeout=60000)
        assert page.evaluate("__qa.sound().context") == 'idle'
        page.locator('#mixBtn').click()
        page.wait_for_function("__qa.sound().context==='running' && __qa.sound().clips.length===14")
        page.locator('[data-mix=traffic]').fill('47')
        page.locator('#mixMute').click()
        assert page.locator('#audio').get_attribute('aria-pressed') == 'false'
        page.reload()
        page.wait_for_function('!!window.__qa')
        page.locator('#mixBtn').click()
        assert page.locator('[data-mix=traffic]').input_value() == '47'
        assert page.evaluate("__qa.sound().context") == 'idle'
        page.locator('#mixReset').click()
        page.wait_for_function("__qa.sound().context==='running' && __qa.sound().clips.length===14")
        page.locator('#primary').click()
        page.locator('[data-weather=rain]').click()
        page.locator('#startBtn').click()
        page.keyboard.down('w')
        page.evaluate("__qa.advance(5.1)")
        page.wait_for_function("__qa.sound().voices.includes('motor')")
        voices = page.evaluate("__qa.sound().voices")
        assert 'rain' in voices and any(k.startswith('car') for k in voices), voices
        page.keyboard.press('m')
        assert page.evaluate("__qa.sound().voices.length===0 && __qa.sound().shots===0")
        page.keyboard.press('m')
        page.wait_for_function("__qa.sound().voices.includes('motor')")
        page.keyboard.up('w')
        page.keyboard.press('Escape')
        assert page.evaluate("__qa.sound().voices.length===0 && __qa.sound().shots===0")
        page.locator('#tertiary').click()
        page.locator('[data-weather=clear]').click()
        page.evaluate("""() => {
          window.clickId=id=>document.getElementById(id).click();
          window.key=(code,down)=>window.dispatchEvent(new KeyboardEvent(down?'keydown':'keyup',{code}));
          window.setup=(route,event)=>{
            if (__qa.state().state==='race') clickId('pauseBtn');
            if (__qa.state().state==='paused') clickId('tertiary');
            if (__qa.state().state==='finished') clickId('secondary');
            const select=(id,value)=>{
              const control=document.getElementById(id);
              control.value=value;
              control.dispatchEvent(new Event('change'));
            };
            select('event',event); select('route',route); select('difficulty','club');
            clickId('startBtn');
            key('KeyW',true);
            __qa.advance(4.01);
          };
        }""")
        # In one JS turn so animation frames cannot add ticks between checkpoints.
        for event in ['time', 'racingline', 'speedtrap', 'checkpoint', 'elimination']:
            result = page.evaluate("""event=>{
              setup('nord',event);
              const state=__qa.state;
              const crossed=()=>event==='time'?state().splits.length:state().gateIndex;
              while(state().state==='race'&&!crossed()&&state().elapsed<90) __qa.advance(.2);
              const before=state();
              if(!crossed()||before.state!=='race')return {error:'no crossing',before};
              __qa.advance(.5);
              const at=state(), line=__qa.club().line;
              clickId('rewindBtn');
              const back=state();
              if(crossed()||back.rewinds!==2||Math.abs(at.elapsed-back.elapsed-3)>.051)
                return {error:'invalid rewind',at,back};
              if(event==='elimination'&&back.rivals.length!==5)return {error:'lost rivals',back};
              __qa.advance(3);
              const replay=state();
              for(const k of ['s','speed','lane','elapsed','score','gateIndex','deadline','splits','rank',
                'radarSpeeds','rivals','boost','drift','traceCount','ghostCount','kers']){
                if(JSON.stringify(replay[k])!==JSON.stringify(at[k]))
                  return {error:'mismatch: '+k,at:at[k],replay:replay[k]};
              }
              if(JSON.stringify(__qa.club().line)!==JSON.stringify(line))return {error:'gate drift'};
              return {distance:Math.round(at.s),rivals:replay.rivals.length};
            }""", event)
            assert 'error' not in result, (event, result)
            print(event, result, flush=True)
        result = page.evaluate("""()=>{
          setup('nord','time');
          __qa.advance(5);
          clickId('boostControl');__qa.advance(1);
          const used=__qa.state().boost.uses;
          clickId('rewindBtn');
          const undone=__qa.state().boost.uses;
          clickId('rewindBtn');__qa.advance(4);clickId('rewindBtn');
          const last=__qa.state();
          key('Backspace',true);
          const stop=__qa.state();
          return [used,undone,last.rewinds,last.s===stop.s];
        }""")
        assert result == [1, 0, 0, True], result
        for route in ['duku', 'subsea', 'canyon', 'harbor', 'fuji', 'sakura', 'cyber', 'volcano', 'nord']:
            status = page.evaluate("""route=>{
              setup(route,'practice');
              __qa.advance(5);
              __qa.render();
              return [__qa.state().routeId, __qa.info().calls, __qa.state().speed];
            }""", route)
            assert status[0] == route and status[1] > 0 and status[2] > 0, status
            print(route, 'OK', flush=True)
        page.evaluate("""()=>{setup('nord','time');__qa.advance(320);__qa.render()}""")
        assert page.evaluate("__qa.state().state") == 'finished'
        assert page.locator('.unlocked').is_visible()
        page.locator('#primary').click()
        assert page.evaluate("__qa.state().state") == 'countdown'
        page.keyboard.down('q')
        assert page.evaluate("__qa.state().lookingBack")
        page.keyboard.up('q')
        assert not page.evaluate("__qa.state().lookingBack")
        page.keyboard.press('Escape')
        assert page.evaluate("__qa.state().state") == 'paused'
        page.locator('#tertiary').click()
        assert page.evaluate("__qa.state().state") == 'garage'
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    run()
