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

// Pooled 3D tyre smoke, asphalt skidmarks, collision sparks, camera-locked rain, and dynamic speed-reactive racing line.
export function createFX(parent){
  const group=new T.Group();
  group.name='Dynamic racing FX';
  parent.add(group);

  // 1. Tyre Smoke Pool
  const SMOKE_COUNT=46;
  const puffGeo=new T.PlaneGeometry(1,1);
  const tex=smokeTexture();
  const puffs=Array.from({length:SMOKE_COUNT},()=>{
    const mat=new T.MeshBasicMaterial({map:tex,transparent:true,opacity:0,depthWrite:false,side:T.DoubleSide});
    const mesh=new T.Mesh(puffGeo,mat);
    mesh.visible=false;
    group.add(mesh);
    return {mesh,mat,life:0,max:1,vx:0,vy:0,vz:0,size:1};
  });
  let cursor=0,emitAcc=0;

  const wheelLocal=new T.Vector3();
  function spawnPuff(carObj,side,intensity,wet){
    const p=puffs[cursor];cursor=(cursor+1)%SMOKE_COUNT;
    wheelLocal.set(side*.86,.22,-1.52).applyQuaternion(carObj.quaternion).add(carObj.position);
    p.mesh.position.copy(wheelLocal);
    p.vx=(Math.random()-.5)*1.4;p.vy=.85+Math.random()*.95;p.vz=(Math.random()-.5)*1.4;
    p.max=.55+Math.random()*.35;p.life=p.max;p.size=.65+intensity*.55;
    p.mat.color.setHex(wet?0xc6e2ee:0xeef4f7);
    p.mesh.visible=true;
  }

  // 2. Persistent Asphalt Skidmarks (Ring Buffer)
  const SKID_COUNT=220;
  const skidGeo=new T.PlaneGeometry(.34,1.25);
  skidGeo.rotateX(-Math.PI/2);
  const skidMat=new T.MeshBasicMaterial({color:0x0b0e12,transparent:true,opacity:.44,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-2});
  const skids=Array.from({length:SKID_COUNT},()=>{
    const m=new T.Mesh(skidGeo,skidMat);
    m.visible=false;
    group.add(m);
    return m;
  });
  let skidCursor=0,skidAcc=0;
  const skidPos=new T.Vector3();
  function stampSkid(carObj,side){
    const m=skids[skidCursor];skidCursor=(skidCursor+1)%SKID_COUNT;
    skidPos.set(side*.86,.045,-1.52).applyQuaternion(carObj.quaternion).add(carObj.position);
    m.position.copy(skidPos);
    m.quaternion.copy(carObj.quaternion);
    m.visible=true;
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

  // 4. 3D Dynamic Speed-Reactive Racing Line (Braking / Apex Guide)
  const LINE_SEGS=34;
  const lineGeo=new T.PlaneGeometry(.46,2.8);
  lineGeo.rotateX(-Math.PI/2);
  const lineNodes=Array.from({length:LINE_SEGS},()=>{
    const mat=new T.MeshBasicMaterial({color:0x4ceee6,transparent:true,opacity:.55,depthWrite:false,polygonOffset:true,polygonOffsetFactor:-3});
    const m=new T.Mesh(lineGeo,mat);
    m.visible=false;
    group.add(m);
    return {m,mat};
  });
  const lineColor=new T.Color();
  const cAqua=new T.Color(0x4ceee6),cAmber=new T.Color(0xffb84d),cRed=new T.Color(0xff4242);

  function updateRacingLine(enabled,sNow,speed,sampleFn,curvFn){
    if(!enabled||!sampleFn||!curvFn){
      for(const n of lineNodes)n.m.visible=false;
      return;
    }
    for(let i=0;i<LINE_SEGS;i++){
      const ahead=14+i*4.4;
      const p=sampleFn(sNow+ahead);
      // Look slightly further ahead for bend severity to warn before turn-in
      const kAhead=Math.max(Math.abs(curvFn(sNow+ahead+14,22)),Math.abs(curvFn(sNow+ahead+34,26)));
      const bendDir=Math.sign(curvFn(sNow+ahead+18,22));
      // Suggest slight inside-apex bias through curves
      const idealLane=Math.abs(kAhead)>.005?-bendDir*Math.min(2.6,kAhead*145):0;
      const safeV=kAhead>.002?Math.sqrt(12.2/Math.max(kAhead,.002)):140;
      const excess=(speed-safeV)/Math.max(14,safeV*.45);
      const node=lineNodes[i];
      node.m.position.set(p.x-p.tz*idealLane,p.y+.07,p.z+p.tx*idealLane);
      node.m.rotation.set(0,Math.atan2(p.tx,p.tz),0);
      if(excess<=0){
        lineColor.copy(cAqua);
        node.mat.opacity=.36*(1-i/LINE_SEGS*.55);
      }else if(excess<.65){
        lineColor.copy(cAqua).lerp(cAmber,excess/.65);
        node.mat.opacity=.58*(1-i/LINE_SEGS*.4);
      }else{
        lineColor.copy(cAmber).lerp(cRed,Math.min(1,(excess-.65)/.75));
        node.mat.opacity=.78*(1-i/LINE_SEGS*.35);
      }
      node.mat.color.copy(lineColor);
      node.m.visible=true;
    }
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
    for(const p of puffs){p.life=0;p.mesh.visible=false;}
    for(const m of skids)m.visible=false;
    for(const s of sparks)s.life=0;
    for(const n of lineNodes)n.m.visible=false;
    sparkLines.visible=false;
    rainLines.visible=false;
  }

  function update(dt,camera,carObj,{emitting,skidding,intensity,wet,raining,tunnelCover,speed,showLine,sNow,sampleFn,curvFn}){
    if(emitting&&dt>0){
      emitAcc+=dt*(14+intensity*24);
      while(emitAcc>=1){
        emitAcc-=1;
        spawnPuff(carObj,-1,intensity,wet);
        spawnPuff(carObj,1,intensity,wet);
      }
    }else emitAcc=0;

    if(skidding&&dt>0&&Math.abs(speed)>6){
      skidAcc+=Math.abs(speed)*dt;
      if(skidAcc>=1.1){
        skidAcc=0;
        stampSkid(carObj,-1);
        stampSkid(carObj,1);
      }
    }

    for(const p of puffs){
      if(p.life<=0)continue;
      p.life-=dt;
      if(p.life<=0){p.mesh.visible=false;continue;}
      const t=1-p.life/p.max;
      p.mesh.position.x+=p.vx*dt;p.mesh.position.y+=p.vy*dt;p.mesh.position.z+=p.vz*dt;
      const s=p.size*(1+t*2.6);
      p.mesh.scale.set(s,s,1);
      p.mesh.quaternion.copy(camera.quaternion);
      p.mat.opacity=(1-t)*(1-t)*.55;
    }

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

    updateRacingLine(Boolean(showLine),sNow||0,Math.abs(speed||0),sampleFn,curvFn);

    const showRain=Boolean(raining&&tunnelCover<.55);
    rainLines.visible=showRain;
    if(showRain){
      rainMat.opacity=.38*(1-tunnelCover);
      const cx=camera.position.x,cy=camera.position.y,cz=camera.position.z;
      const streak=Math.min(2.6,.75+Math.abs(speed)*.022);
      const fwd=new T.Vector3(0,0,-1).applyQuaternion(camera.quaternion);
      const windX=fwd.x*Math.min(10,Math.abs(speed)*.14);
      const windZ=fwd.z*Math.min(10,Math.abs(speed)*.14);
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
