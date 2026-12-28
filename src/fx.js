import * as T from 'three';

function smokeTexture(){
  const c=document.createElement('canvas');c.width=64;c.height=64;
  const ctx=c.getContext('2d');
  const g=ctx.createRadialGradient(32,32,4,32,32,30);
  g.addColorStop(0,'rgba(240,248,252,.55)');
  g.addColorStop(.5,'rgba(220,232,238,.28)');
  g.addColorStop(1,'rgba(220,232,238,0)');
  ctx.fillStyle=g;ctx.fillRect(0,0,64,64);
  return new T.CanvasTexture(c);
}

// Pooled 1-draw-call instanced tyre smoke, asphalt skidmarks, collision sparks, camera-locked rain, and dynamic racing line.
export function createFX(parent){
  const group=new T.Group();
  group.name='Dynamic racing FX';
  parent.add(group);

  // 1. Single-Draw-Call Instanced Tyre Smoke Pool (46 particles -> 1 draw call)
  const SMOKE_COUNT=46;
  const puffGeo=new T.PlaneGeometry(1,1);
  const smokeAlphas=new Float32Array(SMOKE_COUNT);
  const alphaAttr=new T.InstancedBufferAttribute(smokeAlphas,1);
  alphaAttr.setUsage(T.DynamicDrawUsage);
  puffGeo.setAttribute('smokeAlpha',alphaAttr);

  const smokeMat=new T.MeshBasicMaterial({
    map:smokeTexture(),transparent:true,depthWrite:false,side:T.DoubleSide,forceSinglePass:true
  });
  smokeMat.onBeforeCompile=shader=>{
    shader.vertexShader=shader.vertexShader
      .replace('#include <common>','#include <common>\nattribute float smokeAlpha;\nvarying float vSmokeAlpha;')
      .replace('#include <uv_vertex>','#include <uv_vertex>\nvSmokeAlpha = smokeAlpha;');
    shader.fragmentShader=shader.fragmentShader
      .replace('#include <common>','#include <common>\nvarying float vSmokeAlpha;')
      .replace('#include <map_fragment>','#include <map_fragment>\ndiffuseColor.a *= vSmokeAlpha;');
  };
  const smokeMesh=new T.InstancedMesh(puffGeo,smokeMat,SMOKE_COUNT);
  smokeMesh.frustumCulled=false;smokeMesh.visible=false;
  smokeMesh.instanceMatrix.setUsage(T.DynamicDrawUsage);
  group.add(smokeMesh);

  const puffs=Array.from({length:SMOKE_COUNT},()=>({x:0,y:0,z:0,life:0,max:1,vx:0,vy:0,vz:0,size:1}));
  const dryTint=new T.Color(0xeef4f7),wetTint=new T.Color(0xc6e2ee),puffDummy=new T.Object3D();
  for(let i=0;i<SMOKE_COUNT;i++){
    puffDummy.scale.set(0,0,0);puffDummy.updateMatrix();
    smokeMesh.setMatrixAt(i,puffDummy.matrix);
    smokeMesh.setColorAt(i,dryTint);
  }
  let cursor=0,emitAcc=0;

  const wheelLocal=new T.Vector3(),rainFwd=new T.Vector3();
  function spawnPuff(carObj,side,intensity,wet){
    const idx=cursor,p=puffs[idx];cursor=(cursor+1)%SMOKE_COUNT;
    wheelLocal.set(side*.86,.22,-1.52).applyQuaternion(carObj.quaternion).add(carObj.position);
    p.x=wheelLocal.x;p.y=wheelLocal.y;p.z=wheelLocal.z;
    p.vx=(Math.random()-.5)*1.4;p.vy=.85+Math.random()*.95;p.vz=(Math.random()-.5)*1.4;
    p.max=.55+Math.random()*.35;p.life=p.max;p.size=.65+intensity*.55;
    smokeMesh.setColorAt(idx,wet?wetTint:dryTint);
    if(smokeMesh.instanceColor)smokeMesh.instanceColor.needsUpdate=true;
  }

  // 2. Persistent Asphalt Skidmarks (Ring Buffer)
  const SKID_COUNT=220;
  const skidGeo=new T.PlaneGeometry(.31,1);
  skidGeo.rotateX(-Math.PI/2);
  const skidMat=new T.MeshBasicMaterial({color:0x0b0e12,transparent:true,opacity:.44,
    depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2,side:T.DoubleSide,forceSinglePass:true});
  const skids=new T.InstancedMesh(skidGeo,skidMat,SKID_COUNT);
  skids.frustumCulled=false;skids.count=0;
  skids.instanceMatrix.setUsage(T.DynamicDrawUsage);
  group.add(skids);
  let skidCursor=0,tracking=false;
  const stamp=new T.Object3D(),prevTyres=[new T.Vector3(),new T.Vector3()];
  function stampSkids(carObj){
    for(let i=0;i<2;i++){
      const prev=prevTyres[i];
      wheelLocal.set(i?.86:-.86,.035,-1.52).applyQuaternion(carObj.quaternion).add(carObj.position);
      const length=prev.distanceTo(wheelLocal);
      if(tracking&&length<.48)continue;
      if(tracking&&length<10){
        stamp.position.lerpVectors(prev,wheelLocal,.5);
        stamp.lookAt(wheelLocal);
        stamp.scale.set(1,1,length+.035);
        stamp.updateMatrix();
        skids.setMatrixAt(skidCursor,stamp.matrix);
        skidCursor=(skidCursor+1)%SKID_COUNT;
        skids.count=Math.min(SKID_COUNT,skids.count+1);
        skids.instanceMatrix.needsUpdate=true;
      }
      prev.copy(wheelLocal);
    }
    tracking=true;
  }

  // 3. Collision & Guardrail Metal Sparks (LineSegments with gravity)
  const SPARK_COUNT=64;
  const sparkPos=new Float32Array(SPARK_COUNT*6);
  const sparks=Array.from({length:SPARK_COUNT},()=>({x:0,y:0,z:0,vx:0,vy:0,vz:0,life:0,max:.4}));
  const sparkGeo=new T.BufferGeometry();
  sparkGeo.setAttribute('position',new T.BufferAttribute(sparkPos,3));
  const sparkMat=new T.LineBasicMaterial({color:0xffb84d,transparent:true,opacity:.95,depthWrite:false});
  const sparkLines=new T.LineSegments(sparkGeo,sparkMat);
  sparkLines.frustumCulled=false;sparkLines.visible=false;
  group.add(sparkLines);
  let sparkCursor=0;

  function burstSparks(worldPos,count=20){
    const n=Math.min(SPARK_COUNT,count);
    for(let i=0;i<n;i++){
      const s=sparks[sparkCursor];sparkCursor=(sparkCursor+1)%SPARK_COUNT;
      s.x=worldPos.x+(Math.random()-.5)*.9;
      s.y=worldPos.y+.45+Math.random()*.4;
      s.z=worldPos.z+(Math.random()-.5)*.9;
      const ang=Math.random()*Math.PI*2,spd=5+Math.random()*13;
      s.vx=Math.cos(ang)*spd;
      s.vy=2.5+Math.random()*6.5;
      s.vz=Math.sin(ang)*spd;
      s.max=.28+Math.random()*.32;
      s.life=s.max;
    }
    sparkLines.visible=true;
  }

  // 4. One instanced strip of open chevrons. Local +Z follows the road.
  const lineGeo=new T.BufferGeometry();
  lineGeo.setAttribute('position',new T.Float32BufferAttribute([
    -.61,0,-1.25, 0,0,.33, .61,0,-1.25, .61,0,-.38, 0,0,1.24, -.61,0,-.38
  ],3));
  lineGeo.setIndex([0,1,5, 5,1,4, 1,2,3, 1,3,4]);
  const lineMat=new T.MeshBasicMaterial({transparent:true,opacity:.74,depthWrite:false,toneMapped:false,
    polygonOffset:true,polygonOffsetFactor:-3,side:T.DoubleSide,forceSinglePass:true});
  const arrows=new T.InstancedMesh(lineGeo,lineMat,42);
  arrows.frustumCulled=false;arrows.visible=false;
  arrows.instanceMatrix.setUsage(T.DynamicDrawUsage);
  group.add(arrows);
  const arrow=new T.Object3D(),lineColor=new T.Color();
  const aqua=new T.Color(0x40ffdd),amber=new T.Color(0xffbd3f),red=new T.Color(0xff3525);
  let lastGuide;
  function updateRacingLine(guide,speed){
    arrows.visible=Boolean(guide?.nodes.length);
    if(!arrows.visible||lastGuide===guide)return;
    lastGuide=guide;
    arrows.count=guide.nodes.length;
    for(let i=0;i<arrows.count;i++){
      const {point:p,allowed,distance}=guide.nodes[i];
      arrow.position.set(p.x,p.y,p.z);
      arrow.rotation.set(p.pitch,p.yaw,0,'YXZ');
      arrow.updateMatrix();
      arrows.setMatrixAt(i,arrow.matrix);
      const v=speed-allowed;
      if(v<-4)lineColor.copy(aqua).lerp(amber,T.MathUtils.clamp((v+11)/7,0,1));
      else lineColor.copy(amber).lerp(red,T.MathUtils.clamp((v+4)/4,0,1));
      arrows.setColorAt(i,lineColor.multiplyScalar(Math.max(.15,1-distance*.002)));
    }
    arrows.instanceMatrix.needsUpdate=true;
    arrows.instanceColor.needsUpdate=true;
  }

  // 5. 3D Rain streak field anchored around camera
  const DROPS=280;
  const rainPos=new Float32Array(DROPS*6);
  const rainSeeds=Array.from({length:DROPS},()=>({
    x:(Math.random()-.5)*36,y:Math.random()*18,z:(Math.random()-.5)*36,speed:18+Math.random()*10
  }));
  const rainGeo=new T.BufferGeometry();
  rainGeo.setAttribute('position',new T.BufferAttribute(rainPos,3));
  const rainMat=new T.LineBasicMaterial({color:0xcce6f5,transparent:true,opacity:.36,depthWrite:false});
  const rainLines=new T.LineSegments(rainGeo,rainMat);
  rainLines.frustumCulled=false;rainLines.visible=false;
  group.add(rainLines);

  function reset(){
    puffDummy.scale.set(0,0,0);puffDummy.updateMatrix();
    for(let i=0;i<SMOKE_COUNT;i++){
      puffs[i].life=0;
      smokeAlphas[i]=0;
      smokeMesh.setMatrixAt(i,puffDummy.matrix);
    }
    smokeMesh.visible=false;
    alphaAttr.needsUpdate=true;
    smokeMesh.instanceMatrix.needsUpdate=true;
    skids.count=0;skidCursor=0;tracking=false;
    for(const s of sparks)s.life=0;
    arrows.visible=false;lastGuide=null;
    sparkLines.visible=false;
    rainLines.visible=false;
  }

  function update(dt,camera,carObj,{emitting,skidding,intensity,wet,raining,tunnelCover,speed,guide}){
    if(emitting&&dt>0){
      emitAcc+=dt*(14+intensity*24);
      while(emitAcc>=1){
        emitAcc-=1;
        spawnPuff(carObj,-1,intensity,wet);
        spawnPuff(carObj,1,intensity,wet);
      }
    }else emitAcc=0;

    if(skidding&&dt>0&&Math.abs(speed)>6)stampSkids(carObj);
    else tracking=false;

    let anySmoke=false;
    for(let i=0;i<SMOKE_COUNT;i++){
      const p=puffs[i];
      if(p.life<=0){
        if(smokeAlphas[i]!==0){
          smokeAlphas[i]=0;
          puffDummy.scale.set(0,0,0);puffDummy.updateMatrix();
          smokeMesh.setMatrixAt(i,puffDummy.matrix);
        }
        continue;
      }
      p.life-=dt;
      if(p.life<=0){
        smokeAlphas[i]=0;
        puffDummy.scale.set(0,0,0);puffDummy.updateMatrix();
        smokeMesh.setMatrixAt(i,puffDummy.matrix);
        continue;
      }
      anySmoke=true;
      const t=1-p.life/p.max;
      p.x+=p.vx*dt;p.y+=p.vy*dt;p.z+=p.vz*dt;
      const s=p.size*(1+t*2.6);
      puffDummy.position.set(p.x,p.y,p.z);
      puffDummy.quaternion.copy(camera.quaternion);
      puffDummy.scale.set(s,s,1);
      puffDummy.updateMatrix();
      smokeMesh.setMatrixAt(i,puffDummy.matrix);
      smokeAlphas[i]=(1-t)*(1-t)*.55;
    }
    if(anySmoke||smokeMesh.visible){
      alphaAttr.needsUpdate=true;
      smokeMesh.instanceMatrix.needsUpdate=true;
    }
    smokeMesh.visible=anySmoke;

    // Update sparks
    let anySpark=false;
    for(let i=0;i<SPARK_COUNT;i++){
      const s=sparks[i],j=i*6;
      if(s.life<=0){
        sparkPos[j]=sparkPos[j+1]=sparkPos[j+2]=sparkPos[j+3]=sparkPos[j+4]=sparkPos[j+5]=0;
        continue;
      }
      anySpark=true;
      s.life-=dt;
      s.vy-=19.5*dt;
      s.x+=s.vx*dt;s.y+=s.vy*dt;s.z+=s.vz*dt;
      sparkPos[j]=s.x;sparkPos[j+1]=s.y;sparkPos[j+2]=s.z;
      sparkPos[j+3]=s.x-s.vx*.042;sparkPos[j+4]=s.y-s.vy*.042;sparkPos[j+5]=s.z-s.vz*.042;
    }
    sparkLines.visible=anySpark;
    if(anySpark)sparkGeo.attributes.position.needsUpdate=true;

    updateRacingLine(guide,speed);

    const showRain=Boolean(raining&&tunnelCover<.55);
    rainLines.visible=showRain;
    if(showRain){
      rainMat.opacity=.38*(1-tunnelCover);
      const cx=camera.position.x,cy=camera.position.y,cz=camera.position.z;
      const streak=Math.min(2.6,.75+Math.abs(speed)*.022);
      rainFwd.set(0,0,-1).applyQuaternion(camera.quaternion);
      const windX=rainFwd.x*Math.min(10,Math.abs(speed)*.14);
      const windZ=rainFwd.z*Math.min(10,Math.abs(speed)*.14);
      for(let i=0;i<DROPS;i++){
        const d=rainSeeds[i];
        d.y-=d.speed*dt;
        if(d.y<-2){d.y=16+Math.random()*3;d.x=(Math.random()-.5)*34;d.z=(Math.random()-.5)*34;}
        const wx=cx+d.x,wy=cy-2+d.y,wz=cz+d.z;
        const j=i*6;
        rainPos[j]=wx;rainPos[j+1]=wy;rainPos[j+2]=wz;
        rainPos[j+3]=wx-windX*.08;rainPos[j+4]=wy-streak;rainPos[j+5]=wz-windZ*.08;
      }
      rainGeo.attributes.position.needsUpdate=true;
    }
  }

  return {group,update,reset,burstSparks};
}
