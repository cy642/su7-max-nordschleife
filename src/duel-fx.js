import * as T from 'three';
import {place} from './scene.js';
import {gateAt} from './duel-play.mjs';

// A single reusable pickup gate and two road-aligned sets of effects.
export function duelEffects(parent){
  const root=new T.Group(),gate=new T.Group();
  parent.add(root);root.add(gate);
  const mesh=(obj,geometry,color,opacity=1)=>{
    const m=new T.Mesh(geometry,new T.MeshBasicMaterial({
      color,transparent:true,opacity,depthWrite:false,side:T.DoubleSide,toneMapped:false
    }));
    obj.add(m);return m;
  };
  const canvas=document.createElement('canvas');canvas.width=canvas.height=128;
  const ctx=canvas.getContext('2d');
  ctx.translate(64,64);
  ctx.beginPath();ctx.moveTo(0,-59);ctx.lineTo(58,0);ctx.lineTo(0,59);ctx.lineTo(-58,0);ctx.closePath();
  ctx.fillStyle='#5335aa';ctx.fill();ctx.lineWidth=6;ctx.strokeStyle='#edcaff';ctx.stroke();
  ctx.fillStyle='#fff';ctx.textAlign='center';ctx.font='900 78px sans-serif';ctx.fillText('?',0,27);
  const badge=new T.CanvasTexture(canvas);badge.colorSpace=T.SRGBColorSpace;
  const icons=[];
  for(const x of [-3.65,0,3.65]){
    const sprite=new T.Sprite(new T.SpriteMaterial({map:badge,depthWrite:false,toneMapped:false}));
    sprite.scale.setScalar(1.55);sprite.position.set(x,1.45,0);gate.add(sprite);icons.push(sprite);
  }
  const band=mesh(gate,new T.BoxGeometry(11,.04,2.6),0x9f64ff,.36);
  for(const z of [-1.32,1.32])mesh(gate,new T.BoxGeometry(11,.045,.12),0xe7c2ff).position.z=z;
  const cars=[0,1].map(()=>{
    const rig=new T.Group();root.add(rig);
    const shield=mesh(rig,new T.SphereGeometry(1,20,10),0x2ecaff,.19);
    shield.scale.set(1.52,1.57,2.98);shield.position.y=.7;
    const ring=mesh(rig,new T.RingGeometry(1.52,1.67,40),0x69ddff,.93);
    ring.rotation.x=-Math.PI/2;ring.scale.y=1.69;
    const burst=mesh(rig,new T.RingGeometry(.9,1,32),0xffc170,.9);
    burst.rotation.x=-Math.PI/2;
    return {rig,shield,ring,burst};
  });
  let pulse=-2,accent=0xff994b,burstSlot=null;
  function update(play,poses,local,t){
    const at=gateAt(play.cars[local].next);
    const gap=at-poses[local].s;
    gate.visible=play.rule==='items'&&gap>-3&&gap<210&&at<play.total;
    if(gate.visible){
      place(gate,at,0,.09);
      band.material.opacity=.32+.14*Math.sin(t*6);
      icons.forEach((s,i)=>{s.position.y=1.45+.16*Math.sin(4*t+i);});
    }
    for(const [i,{rig,shield,ring,burst}] of cars.entries()){
      const pose=poses[i],p=play.cars[i],age=t-pulse;
      shield.visible=p.shield>t;
      const armed=play.bomb?.owner===i;
      ring.visible=armed||shield.visible||p.incoming>0||p.boost>t||p.slow>t;
      ring.material.opacity=armed?.64+.34*Math.sin(t*(play.bomb.at-t<3?16:7)):.93;
      burst.visible=(burstSlot===null||burstSlot===i)&&age>=0&&age<.48;
      rig.visible=!!pose&&(ring.visible||burst.visible);
      if(!rig.visible)continue;
      place(rig,pose.s,pose.lane,.082,pose.h);
      ring.material.color.setHex(armed?0xff263b:p.slow>t||p.incoming?0xff5887:shield.visible?0x4beaff:0xffb34f);
      if(burst.visible){
        burst.scale.setScalar(1.3+age*9);burst.material.opacity=1-age/.48;
        burst.material.color.setHex(accent);
      }
    }
  }
  return {
    update,
    flash(t,blocked,slot=null){pulse=t;burstSlot=slot;accent=blocked?0x6fffee:0xff9463;},
    dispose(){
      root.removeFromParent();
      root.traverse(o=>{if(o.isMesh)o.geometry.dispose();o.material?.dispose();});
      badge.dispose();
    }
  };
}
