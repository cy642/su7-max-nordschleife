"""Exercise local records, borrowed setup and replies after npm run build."""
from pathlib import Path

from playwright.sync_api import sync_playwright


def run():
    with sync_playwright() as pw:
        browser = pw.chromium.launch(args=['--enable-unsafe-swiftshader'])
        page = browser.new_page(viewport={'width': 844, 'height': 390}, has_touch=True)
        errors = []
        page.on("pageerror", lambda error: errors.append(str(error)))
        page.add_init_script("""
          localStorage.setItem('nordrun.ghost','off');
          localStorage.setItem('nordrun.driveMode','sport');
          localStorage.setItem('nordrun.quality','smooth');
          Object.defineProperty(navigator,'clipboard',{value:{
            writeText:async text=>{window.copied=text;}
          }});
        """)
        page.goto((Path(__file__).resolve().parents[1] / 'index.html').as_uri() + '?qa=1')
        page.wait_for_function('!!window.__qa', timeout=60000)
        for event in ['time', 'practice', 'drift']:
            result = page.evaluate("""event=>{
              const el=id=>document.getElementById(id);
              const click=id=>el(id).click();
              const select=(id,value)=>{
                el(id).value=value;
                el(id).dispatchEvent(new Event('change'));
              };
              const state=__qa.state;
              const run=()=>{
                window.dispatchEvent(new KeyboardEvent('keydown',{code:'KeyW'}));
                __qa.advance(200);
                window.dispatchEvent(new KeyboardEvent('keyup',{code:'KeyW'}));
                if(state().state!=='finished')throw Error('Expected a finish');
                return state().elapsed;
              };
              const records=()=>JSON.stringify(Object.entries(localStorage)
                .filter(([k])=>k!=='nordrun.nick').sort());
              select('route','cyber');
              select('event',event);
              click('startBtn');
              __qa.advance(12);
              const solo=run();
              click('copyChalBtn');
              const invite=window.copied;
              if(!invite.includes('#challenge='))throw Error('Missing invitation');
              click('secondary');
              select('route','duku');
              select('event','race');
              const before=records();
              click('friendsBtn');
              click('chalTab');
              el('chalInput').value=invite;
              click('primary');
              click('primary');
              if(__qa.challenge()?.eventType!==event||state().routeId!=='cyber')
                throw Error('Missing borrowed setup');
              click('modeChip');
              click('ghostToggle');
              click('ghostToggle');
              const challenge=run();
              const banner=!!document.querySelector('.chalVsBanner');
              const saved=!!document.querySelector('.rewardBanner, .unlocked') ||
                /个人最高|个人最佳/.test(el('dialogBody').textContent);
              window.copied='';
              click('copyChalBtn');
              const reply=window.copied;
              click('primary');
              const resetMode=el('modeChip').textContent;
              click('pauseBtn');
              click('tertiary');
              return {solo,challenge,banner,saved,resetMode,
                changed:before!==records(),ghost:el('ghostToggle').getAttribute('aria-pressed'),
                event:state().eventType,route:state().routeId,
                reply:reply.includes('#challenge=')&&reply!==invite};
            }""", event)
            assert result['banner'] and result['reply'], result
            assert not result['saved'] and not result['changed'], result
            assert result['ghost'] == 'false' and result['resetMode'] == 'SPORT', result
            assert result['event'] == 'race' and result['route'] == 'duku', result
            if event == 'time':
                assert result['challenge'] < result['solo'], result
            print(event, result, flush=True)
        assert not errors, errors
        browser.close()


if __name__ == '__main__':
    run()
