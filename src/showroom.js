import * as T from 'three';

const STUDIO_MOODS = {
  night:  {bg:0x09131b, fog:.022, hemiSky:0xdbf3ff, hemiGround:0x2b3d4a, hemiInt:1.85, key:0xf2fbff, keyInt:3.3, rim:0x5ce6ff, rimInt:2.8, floor:0x16242e, floorRough:.26, dustOpacity:.42},
  studio: {bg:0x1d2d38, fog:.016, hemiSky:0xf4fbff, hemiGround:0x6d818c, hemiInt:2.45, key:0xffffff, keyInt:3.5, rim:0x8beeff, rimInt:2.4, floor:0x2b3d47, floorRough:.32, dustOpacity:.26},
  sunset: {bg:0x1b141c, fog:.020, hemiSky:0xffd8b8, hemiGround:0x4a3038, hemiInt:2.0,  key:0xffe2be, keyInt:3.4, rim:0xff8552, rimInt:2.9, floor:0x241c24, floorRough:.28, dustOpacity:.46}
};

function turntableTexture() {
  const size = 1024;
  const c = document.createElement('canvas');
  c.width = c.height = size;
  const ctx = c.getContext('2d');
  const mid = size / 2;

  const grad = ctx.createRadialGradient(mid, mid, 20, mid, mid, mid);
  grad.addColorStop(0, '#1e313d');
  grad.addColorStop(0.54, '#162530');
  grad.addColorStop(0.78, '#0f1b24');
  grad.addColorStop(1, 'rgba(11,20,27,0)');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, size, size);

  // Brushed concentric machining rings
  for (const [r, alpha, w] of [[168, .18, 1.5], [272, .26, 2], [326, .42, 2.5], [344, .16, 1], [442, .24, 1.5], [478, .12, 1]]) {
    ctx.beginPath();
    ctx.arc(mid, mid, r, 0, Math.PI * 2);
    ctx.strokeStyle = `rgba(165, 224, 236, ${alpha})`;
    ctx.lineWidth = w;
    ctx.stroke();
  }

  // Precision degree ticks around the podium perimeter
  ctx.save();
  ctx.translate(mid, mid);
  for (let deg = 0; deg < 360; deg += 3) {
    const rad = deg * Math.PI / 180;
    const major = deg % 30 === 0, med = deg % 15 === 0;
    const r0 = 330, r1 = major ? 352 : med ? 344 : 337;
    ctx.beginPath();
    ctx.moveTo(Math.cos(rad) * r0, Math.sin(rad) * r0);
    ctx.lineTo(Math.cos(rad) * r1, Math.sin(rad) * r1);
    ctx.strokeStyle = major ? 'rgba(130, 240, 244, .65)' : 'rgba(150, 205, 215, .24)';
    ctx.lineWidth = major ? 2.4 : 1.2;
    ctx.stroke();
  }
  ctx.restore();

  const tex = new T.CanvasTexture(c);
  tex.colorSpace = T.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

function bokehTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 64;
  const ctx = c.getContext('2d');
  const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.45, 'rgba(200,245,255,.45)');
  g.addColorStop(1, 'rgba(200,245,255,0)');
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, 64, 64);
  return new T.CanvasTexture(c);
}

export function buildShowroom(garage) {
  const bg = new T.Color(STUDIO_MOODS.night.bg);
  garage.background = bg;
  garage.fog = new T.FogExp2(STUDIO_MOODS.night.bg, STUDIO_MOODS.night.fog);

  const hemi = new T.HemisphereLight(0xdbf3ff, 0x2b3d4a, 1.85);
  const key = new T.DirectionalLight(0xf2fbff, 3.3);
  key.position.set(4.5, 8.5, 5.2);
  const rim = new T.DirectionalLight(0x5ce6ff, 2.8);
  rim.position.set(-4.8, 3.4, -4.6);
  const fill = new T.DirectionalLight(0xa8dcff, 1.15);
  fill.position.set(-5.5, 2.2, 4.5);
  garage.add(hemi, key, rim, fill);

  // Expansive polished studio floor
  const floorMat = new T.MeshStandardMaterial({
    color: 0x16242e, roughness: 0.26, metalness: 0.26, envMapIntensity: .28
  });
  const ground = new T.Mesh(new T.PlaneGeometry(280, 280), floorMat);
  ground.rotation.x = -Math.PI / 2;
  ground.position.y = -0.026;
  garage.add(ground);

  // A continuous curved cyclorama with a backlit band at floor level.
  const wallCanvas = document.createElement('canvas');
  wallCanvas.width = 1024; wallCanvas.height = 512;
  const ctx = wallCanvas.getContext('2d');
  const wash = ctx.createLinearGradient(0, 0, 0, 512);
  for (const [stop, color] of [[0, '#060d18'], [.44, '#112130'], [.73, '#233d50'],
                              [.89, '#4d8194'], [.95, '#96d9dc'], [.96, '#0c1622'], [1, '#293e48']]) {
    wash.addColorStop(stop, color);
  }
  ctx.fillStyle = wash; ctx.fillRect(0, 0, 1024, 512);
  for (let i = 0; i < 16; i++) {
    const x = i * 64;
    const slat = ctx.createLinearGradient(x, 0, x + 64, 0);
    slat.addColorStop(0, '#05112a50');
    slat.addColorStop(1, '#bdeaff0a');
    ctx.fillStyle = slat; ctx.fillRect(x, 0, 64, 485);
    ctx.fillStyle = '#02121f66'; ctx.fillRect(x, 0, 2, 485);
  }
  ctx.fillStyle = '#eaffff'; ctx.fillRect(0, 484, 1024, 3);
  const wallMap = new T.CanvasTexture(wallCanvas);
  wallMap.colorSpace = T.SRGBColorSpace;
  wallMap.wrapS = T.RepeatWrapping; wallMap.repeat.x = 5;
  const backdrop = new T.Mesh(new T.CylinderGeometry(14, 14, 14, 96, 1, true),
    new T.MeshBasicMaterial({map:wallMap, side:T.BackSide, toneMapped:false, fog:false}));
  backdrop.position.y = 6.96;
  garage.add(backdrop);

  // Precision radial turntable decal
  const podium = new T.Mesh(
    new T.PlaneGeometry(11.6, 11.6),
    new T.MeshBasicMaterial({map: turntableTexture(), transparent: true, depthWrite: false})
  );
  podium.renderOrder = -2;
  podium.rotation.x = -Math.PI / 2;
  podium.position.y = -0.012;
  garage.add(podium);

  // Accent-reactive floor & ceiling light rings
  const accentMat = new T.MeshBasicMaterial({color: 0x6be8e7, side: T.DoubleSide, toneMapped: false});
  const subRingMat = new T.MeshBasicMaterial({color: 0x487682, side: T.DoubleSide, transparent: true, opacity: 0.55});
  for (const [r, w, mat] of [[3.22, .022, accentMat], [3.32, .01, subRingMat], [5.45, .014, subRingMat]]) {
    const ring = new T.Mesh(new T.RingGeometry(r, r + w, 160), mat);
    ring.rotation.x = -Math.PI / 2;
    ring.position.y = -0.008;
    garage.add(ring);
  }

  // Overhead studio softbox canopy & halo
  const canopy = new T.Group();
  canopy.position.y = 4.55;
  const frameMat = new T.MeshStandardMaterial({color: 0x17232c, metalness: 0.7, roughness: 0.35});
  const softboxMat = new T.MeshBasicMaterial({color: 0xeefbff, side: T.DoubleSide, toneMapped: false});
  for (const x of [-1.45, 0, 1.45]) {
    const bar = new T.Mesh(new T.PlaneGeometry(x === 0 ? 0.72 : 0.32, 6.2), softboxMat);
    bar.rotation.x = Math.PI / 2;
    bar.position.set(x, 0, 0);
    canopy.add(bar);
    const housing = new T.Mesh(new T.BoxGeometry(x === 0 ? 0.82 : 0.4, 0.08, 6.35), frameMat);
    housing.position.set(x, 0.05, 0);
    canopy.add(housing);
  }
  const upperHalo = new T.Mesh(new T.RingGeometry(3.85, 3.93, 128), accentMat);
  upperHalo.rotation.x = Math.PI / 2;
  upperHalo.position.y = -0.02;
  canopy.add(upperHalo);
  garage.add(canopy);

  // A rim under the platform catches the accent without a reflection pass.
  const halo = new T.Mesh(new T.RingGeometry(3.18, 3.24, 192), subRingMat);
  halo.rotation.x = -Math.PI / 2;
  halo.position.y = -.009;
  garage.add(halo);

  // Volumetric floating studio bokeh motes
  const DUST_COUNT = 120;
  const dustPos = new Float32Array(DUST_COUNT * 3);
  const dustSeeds = [];
  for (let i = 0; i < DUST_COUNT; i++) {
    const a = Math.random() * Math.PI * 2;
    const rad = 1.4 + Math.random() * 7.8;
    const y = 0.2 + Math.random() * 4.2;
    dustPos[i * 3] = Math.cos(a) * rad;
    dustPos[i * 3 + 1] = y;
    dustPos[i * 3 + 2] = Math.sin(a) * rad;
    dustSeeds.push({a, rad, y, speed: 0.08 + Math.random() * 0.14, phase: Math.random() * 6.28});
  }
  const dustGeo = new T.BufferGeometry();
  dustGeo.setAttribute('position', new T.BufferAttribute(dustPos, 3));
  const dustMat = new T.PointsMaterial({
    map: bokehTexture(), color: 0x9ef6ff, size: 0.11,
    transparent: true, opacity: 0.42, depthWrite: false, blending: T.AdditiveBlending
  });
  const dust = new T.Points(dustGeo, dustMat);
  garage.add(dust);

  let currentMood = 'night';
  function setAccent(hex) {
    if (!hex) return;
    accentMat.color.set(hex);
    dustMat.color.set(hex).lerp(new T.Color(0xffffff), 0.45);
    if (currentMood !== 'sunset') rim.color.set(hex).lerp(new T.Color(0xffffff), 0.35);
  }

  function setMood(id) {
    const m = STUDIO_MOODS[id] || STUDIO_MOODS.night;
    currentMood = Object.hasOwn(STUDIO_MOODS, id) ? id : 'night';
    backdrop.material.color.setHex(currentMood === 'sunset' ? 0xffb082 : currentMood === 'studio' ? 0xffffff : 0xa4c9de);
    bg.setHex(m.bg);
    garage.fog.color.setHex(m.bg);
    garage.fog.density = m.fog;
    hemi.color.setHex(m.hemiSky);
    hemi.groundColor.setHex(m.hemiGround);
    hemi.intensity = m.hemiInt;
    key.color.setHex(m.key);
    key.intensity = m.keyInt;
    rim.color.setHex(m.rim);
    rim.intensity = m.rimInt;
    floorMat.color.setHex(m.floor);
    floorMat.roughness = m.floorRough;
    dustMat.opacity = m.dustOpacity;
  }

  function update(dt, time) {
    podium.rotation.z = time * 0.025;
    for (let i = 0; i < DUST_COUNT; i++) {
      const s = dustSeeds[i];
      s.y += s.speed * dt;
      if (s.y > 4.4) s.y = 0.15;
      const sway = s.a + Math.sin(time * 0.3 + s.phase) * 0.08;
      dustPos[i * 3] = Math.cos(sway) * s.rad;
      dustPos[i * 3 + 1] = s.y;
      dustPos[i * 3 + 2] = Math.sin(sway) * s.rad;
    }
    dustGeo.attributes.position.needsUpdate = true;
  }

  setMood('night');
  return {setAccent, setMood, update};
}
