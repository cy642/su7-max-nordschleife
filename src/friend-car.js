import {presentFriend} from './friend-contact.mjs';
import * as T from 'three';
import {animateSpoiler,place} from './scene.js';
import {getVehicle} from './vehicles.mjs';

const {clamp,smoothstep}=T.MathUtils;

function friendTag(initialLabel='好友',initialAccent='#6ef8eb'){
  const canvas=document.createElement('canvas');
  canvas.width=288;canvas.height=112;
  const c=canvas.getContext('2d');
  const map=new T.CanvasTexture(canvas);map.colorSpace=T.SRGBColorSpace;
  let lastKey='';
  function paintTag(label,accent){
    const safe=String(label||'好友').slice(0,12);
    const col=/^#[0-9a-f]{6}$/i.test(accent)?accent:'#6ef8eb';
    const key=safe+'|'+col;
    if(key===lastKey)return;
    lastKey=key;
    c.clearRect(0,0,288,112);
    c.beginPath();c.moveTo(23,5);c.lineTo(265,5);
    c.quadraticCurveTo(282,5,282,22);c.lineTo(282,64);
    c.quadraticCurveTo(282,81,265,81);c.lineTo(23,81);
    c.quadraticCurveTo(6,81,6,64);c.lineTo(6,22);c.quadraticCurveTo(6,5,23,5);
    c.fillStyle='rgba(7,25,37,.93)';c.fill();
    c.lineWidth=4;c.strokeStyle=col;c.stroke();
    c.fillStyle=col;
    c.beginPath();c.moveTo(127,89);c.lineTo(161,89);c.lineTo(144,108);c.fill();
    c.beginPath();c.arc(42,30,10,0,2*Math.PI);c.fill();
    c.beginPath();c.arc(42,63,18,Math.PI,2*Math.PI);c.fill();
    c.font='bold 40px "Microsoft YaHei", sans-serif';
    c.fillStyle='#f2fffd';c.textAlign='center';c.textBaseline='middle';
    c.fillText(safe,168,45,196);
    map.needsUpdate=true;
  }
  paintTag(initialLabel,initialAccent);
  const sprite=new T.Sprite(new T.SpriteMaterial({
    map,depthWrite:false,fog:false,toneMapped:false,sizeAttenuation:false
  }));
  sprite.center.set(.5,0);sprite.renderOrder=5;
  const viewport=new T.Vector2();
  sprite.onBeforeRender=(renderer,scene,camera)=>{
    const h=renderer.getSize(viewport).y;
    const width=2*clamp(h*.105,64,98)/(h*camera.projectionMatrix.elements[5]);
    if(sprite.scale.x!==width){
      sprite.scale.set(width,width*(112/288),1);
      sprite.updateMatrixWorld();
    }
  };
  sprite.userData.paintTag=paintTag;
  return sprite;
}

// Use the same screen-space mask on every panel. A simple opacity fade would
// expose the interior, and dozens of transparent surfaces would still hide
// the player's car as the two models pass through each other.
function ghostMaterial(original,visibility){
  const m=original.clone();
  m.onBeforeCompile=shader=>{
    shader.uniforms.friendVisibility=visibility;
    shader.fragmentShader='uniform float friendVisibility;\n'+shader.fragmentShader.replace(
      '#include <clipping_planes_fragment>',
      `#include <clipping_planes_fragment>
      if(friendVisibility<1.0){
        float threshold=fract(52.982*fract(dot(gl_FragCoord.xy,vec2(.06711056,.00583715))));
        if(threshold>friendVisibility)discard;
      }`
    );
  };
  return m;
}

// Clone transforms and materials only. Geometry, textures and their lifetime
// belong to the cached showroom rig, even when the player switches vehicle.
function copyRig(source,vehicle){
  const rig=source.exterior||source;
  const visibility={value:1},parts=new Map(),materials=new Map();
  function copyMaterial(m){
    if(!materials.has(m))materials.set(m,ghostMaterial(m,visibility));
    return materials.get(m);
  }
  function clone(part){
    const copy=part.clone(false);
    parts.set(part,copy);
    if(part.isMesh)copy.material=Array.isArray(part.material)?part.material.map(copyMaterial):copyMaterial(part.material);
    if(rig.show?.includes(part))copy.visible=true;
    for(const child of part.children)if(!rig.omit?.includes(child))copy.add(clone(child));
    return copy;
  }
  const object=clone(source.object);
  for(const glass of source.windows||[])copyMaterial(glass).opacity=.87;
  const paints=source.paints.map(copyMaterial);
  const tail=copyMaterial(rig.tail),body=parts.get(rig.body);
  const wheels=rig.wheelPivots.map(w=>({hub:parts.get(w.hub),spin:parts.get(w.spin),front:w.front}));
  const radius=vehicle.id==='yu7gt'?.374:vehicle.id==='visiongt'?.419:.351;
  const setWing=vehicle.wing==='active'?animateSpoiler(object.getObjectByName('Rear aero assembly')):null;
  return {
    object,visibility,
    paint(color){for(const m of paints)m.color.copy(color);},
    move(pose){
      body.rotation.set(pose.pitch||0,0,pose.roll||0,'YXZ');
      for(const {hub,spin,front} of wheels){
        spin.rotation.x=pose.s/radius;
        if(front)hub.rotation.y=-clamp(pose.steer||0,-1,1)*.34;
      }
      tail.emissiveIntensity=pose.brake?2.9:.55;
      setWing?.(clamp(pose.wing||0,0,1));
    },
    dispose(){
      object.removeFromParent();
      for(const m of materials.values())m.dispose();
    }
  };
}

export function createFriendCar(model,{alwaysGhost=false,label='好友',accent='#6ef8eb'}={}){
  const object=new T.Group(),tag=friendTag(label,accent);
  object.name=alwaysGhost?'Challenge ghost':'Friend racer';
  object.visible=false;object.add(tag);
  let vehicle,rig,previous=null;
  function setLabel(nextLabel,nextAccent=accent){
    tag.userData.paintTag(nextLabel,nextAccent);
  }
  function setVehicle(vehicleId,paintHex,{allowSamePaint=alwaysGhost}={}){
    const next=getVehicle(vehicleId),source=model.vehicleRig(next.id);
    if(vehicle!==next){
      rig?.dispose();
      vehicle=next;rig=copyRig(source,next);
      object.add(rig.object);object.visible=false;
      tag.position.y=next.height+.23;
    }
    const valid=Number.isInteger(paintHex)&&paintHex>=0&&paintHex<=0xffffff ||
      typeof paintHex==='string'&&/^#[0-9a-f]{6}$/i.test(paintHex);
    const paint=new T.Color(valid?paintHex:next.color),local=source.paints[0].color;
    if(!allowSamePaint&&Math.hypot(local.r-paint.r,local.g-paint.g,local.b-paint.b)<.12)
      paint.setHex(local.r>.45?0x2bcdda:0xff853e);
    rig.paint(paint);
  }
  function update(pose,player,viewMode=0,lookingBack=false){
    object.visible=false;
    if(!rig||!Number.isFinite(pose?.s)||!Number.isFinite(pose.lane)){previous=null;return;}
    const relative=Number.isFinite(player?.s)&&Number.isFinite(player.lane);
    const dz=relative?pose.s-player.s:Math.abs(player??12);
    const dx=relative?Math.abs(pose.lane-player.lane):0;
    const distance=Math.hypot(dz,dx);
    if(distance>420){previous=null;return;}
    if(relative&&!alwaysGhost){
      pose=presentFriend(player,pose,vehicle,previous);
      previous={x:pose.lane-player.lane,z:pose.s-player.s};
    }
    let visibility=1;
    if(alwaysGhost){
      const gap=Math.max(Math.abs(dz)/vehicle.length,dx/vehicle.width);
      visibility=smoothstep(gap,.5,1.25);
      if(!lookingBack&&viewMode<=1&&dz<0)visibility*=smoothstep(dx,1.3,2.75);
      visibility=Math.max(viewMode<=1?.22:0,visibility*.64);
      if(visibility<=.005)return;
    }
    object.visible=true;
    rig.visibility.value=visibility*(1-smoothstep(distance,340,420));
    tag.material.opacity=Math.min(1,(alwaysGhost?visibility*1.45:visibility))*(1-smoothstep(distance,95,155));
    tag.visible=tag.material.opacity>.01;
    place(object,pose.s,pose.lane,.018,pose.h||0);
    rig.move(pose);
  }
  function dispose(){
    object.removeFromParent();object.visible=false;
    rig?.dispose();rig=null;vehicle=null;
    tag.material.map.dispose();tag.material.dispose();
  }
  return {object,setVehicle,setLabel,update,dispose,get opacity(){return object.visible?rig.visibility.value:0;}};
}
