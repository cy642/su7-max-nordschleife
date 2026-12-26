import * as T from 'three';

// Lens centres in the local coordinates of the five player models.
const lenses = {
  su7:[.76,.630,2.203,.76], max:[.76,.630,2.203,.76], ultra:[.76,.630,2.203,.76],
  yu7gt:[.776,.681,2.211,.76], visiongt:[.874,.541,2.355,.40]
};

export function createTestDriveControls(carRoot) {
  const lights = new T.Group();
  lights.name = 'Test drive low beams';
  carRoot.add(lights);
  // A single shadow-free light covers the overlapping road footprints of the two lenses.
  const beam = new T.SpotLight(0xf1f6ff, 1950, 43, .47, .70, 2);
  const aim = new T.Object3D();
  aim.position.set(0, .055, 17);
  beam.target = aim;
  lights.add(beam, aim);
  const bulb = new T.SphereGeometry(1, 12, 8);
  const litGlass = new T.MeshBasicMaterial({color:0xf2fbff, toneMapped:false});
  const emitters = [-1,1].map(() => {
    const mesh = new T.Mesh(bulb,litGlass);
    lights.add(mesh);
    return mesh;
  });
  function setVehicle(id) {
    const [x,y,z,angle] = lenses[id] || lenses.max;
    emitters.forEach((mesh,i) => {
      const side = i ? 1 : -1;
      mesh.position.set(x*side,y,z);
      mesh.rotation.set(0,angle*side,id==='visiongt'?.24*side:0,'YXZ');
      mesh.scale.set(id==='visiongt'?.026:.047,id==='visiongt'?.008:.018,.014);
    });
    beam.position.set(0,y,z+.19);
  }

  let hiddenHost;
  const panel = document.createElement('span');
  panel.style.gap = '5px';
  function button(label) {
    const b = document.createElement('button');
    b.type = 'button';b.className = 'small';b.textContent = label;
    panel.append(b);return b;
  }
  const lampButton = button('近光灯'), hornButton = button('鸣笛');
  let active = false, enabled = false, raceBeam = false, audible = false;
  let audio;
  let honking=false,hornTimer;

  function sync() {
    if (hiddenHost) hiddenHost.hidden=!active;
    panel.style.display = active?'inline-flex':'none';
    lights.visible = (active && enabled) || raceBeam;
    lampButton.textContent = '近光 · '+(lights.visible?'开':'关');
    lampButton.setAttribute('aria-pressed',String(lights.visible));
    lampButton.title = '切换近光灯（L）';
    hornButton.disabled = !audible;
    hornButton.textContent = !audible?'鸣笛 · 静音':honking?'鸣笛中':'鸣笛';
    hornButton.title = audible?'短鸣一声（H）':'请先打开游戏声音';
  }
  function setRaceBeam(on) {
    raceBeam = Boolean(on);
    enabled = raceBeam;
    sync();
  }
  function getBeam() { return lights.visible; }
  function quiet() {
    clearTimeout(hornTimer);
    honking=false;
  }
  function toggle() {
    if (!active) return;
    enabled=!enabled;raceBeam=false;sync();
  }
  function honk() {
    if (!active || !audio?.active || honking) return;
    if(!audio.play('horn',{group:'drive',level:.49,cooldown:.45}))return;
    honking=true;sync();
    hornTimer=setTimeout(()=>{honking=false;sync();},530);
  }
  lampButton.onclick=toggle;hornButton.onclick=honk;
  window.addEventListener('keydown',e=>{
    if (!active || e.repeat || e.altKey || e.ctrlKey || e.metaKey ||
        e.target?.closest?.('input,select,textarea,[contenteditable=true]')) return;
    if(e.code==='KeyL'){e.preventDefault();toggle();}
    if(e.code==='KeyH'){e.preventDefault();honk();}
  });
  function update(nextActive) {
    const nextAudible=Boolean(audio?.active);
    if (active===nextActive && audible===nextAudible) return;
    active=nextActive;audible=nextAudible;
    if(!active || !audible) quiet();
    sync();
  }
  function reset() {
    active=false;enabled=false;raceBeam=false;quiet();sync();
  }
  function bindPanel(container,engine) {
    hiddenHost=container.hidden?container:null;
    container.append(panel);
    audio=engine;audible=engine.active;sync();
  }
  setVehicle('max');sync();
  return {setVehicle, bindPanel, update, reset, setRaceBeam, getBeam};
}
