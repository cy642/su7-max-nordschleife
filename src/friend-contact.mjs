import {getVehicle} from './vehicles.mjs';

const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,v));
const forward=p=>p.v*Math.cos(p.h||0);
const across=p=>p.v*Math.sin(p.h||0);

// Project both oriented car bodies onto each car's two axes in track space.
// Sweep relative motion between confirmed samples, so a fast rear impact
// cannot be skipped just because neither endpoint has overlapping boxes.
export function carContact(a,b,vehicle,prev=null){
  const x=b.lane-a.lane,z=b.s-a.s;
  const x0=prev?.x??x,z0=prev?.z??z;
  if(Math.min(x,x0)>6||Math.max(x,x0)<-6||Math.min(z,z0)>6||Math.max(z,z0)<-6)return null;
  const h1=a.h||0,h2=b.h||0;
  const {length,width}=vehicle;
  const c=Math.abs(Math.cos(h1-h2)),s=Math.abs(Math.sin(h1-h2));
  const w=(width*(1+c)+length*s)*.5,l=(length*(1+c)+width*s)*.5;
  let entry=-Infinity,exit=Infinity,nx=0,nz=0,depth=Infinity,dx=0,dz=0;
  for(const h of [h1,h2]){
    const f=Math.sin(h),r=Math.cos(h);
    for(const [u,v,radius] of [[r,-f,w],[f,r,l]]){
      const start=x0*u+z0*v,end=x*u+z*v,delta=end-start;
      const overlap=radius-Math.abs(end);
      if(overlap<depth){
        depth=overlap;
        const sign=Math.sign(end)||Math.sign(start)||1;
        dx=u*sign;dz=v*sign;
      }
      if(Math.abs(delta)<1e-7){
        if(overlap<0)return null;
        continue;
      }
      const low=(-radius-start)/delta,high=(radius-start)/delta;
      const enter=Math.min(low,high);
      if(enter>entry){
        entry=enter;
        const sign=delta>0?-1:1;
        nx=sign*u;nz=sign*v;
      }
      exit=Math.min(exit,Math.max(low,high));
      if(Math.max(0,entry)>Math.min(1,exit))return null;
    }
  }
  if(entry<0){nx=dx;nz=dz;}
  const closing=clamp((forward(a)-forward(b))*nz+(across(a)-across(b))*nx,0,70);
  return {nx,nz,closing,depth:Math.max(0,depth)};
}

// Rendering alone can anticipate a contact. Keep the model on the surface
// of the viewer's car while waiting for the next authoritative frame.
export function presentFriend(player,pose,vehicle,previous){
  if(Math.abs(player.s-pose.s)>6||Math.abs(player.lane-pose.lane)>6)return pose;
  const hit=carContact(player,pose,vehicle);
  if(!hit)return pose;
  let {nx,nz,depth}=hit;
  // A delayed front car may have already moved deep enough into the local
  // bonnet for the shallowest axis to switch. Keep the original end face.
  if(previous&&Math.abs(previous.z)>vehicle.length-.22&&Math.abs(previous.x)<vehicle.width*.92&&
    Math.abs(pose.lane-player.lane)<vehicle.width){
    const sign=Math.sign(previous.z);
    return {...pose,s:player.s+sign*Math.max(vehicle.length,Math.abs(pose.s-player.s))};
  }
  // Don't flip sides during brief overlap when the two centres cross.
  if(previous&&Math.abs(previous.x)<6&&Math.abs(previous.z)<6){
    const along=nx*previous.x+nz*previous.z;
    if(along<-.3){
      depth+=2*Math.abs((pose.lane-player.lane)*nx+(pose.s-player.s)*nz);
      nx=-nx;nz=-nz;
    }
  }
  return {...pose,s:pose.s+nz*depth,lane:pose.lane+nx*depth};
}

// Impulses are in the local driver's axes. Only velocity changes, never an
// instant gain in station or an artificial finish at the line.
export function impactDriver(p,hit,bumper=false){
  const {nx,nz,closing}=hit;
  const side=Math.abs(nx)>.65;
  const force=clamp(closing*.96,0,95);
  const cap=getVehicle(p.vehicleId).topSpeed/3.6;
  const delta=side?-Math.min(3,.65+closing*.16):nz>0?-force:Math.min(5,force*.4);
  if(p.gear!==-1)p.v=clamp(p.v+delta,0,Math.max(p.v,cap));
  if(side){
    if(p.h*nx>0){p.h*=-.18;p.yawRate=0;}
    if(p.slip*nx>0)p.slip=0;
    if(!bumper)p.friendPush=clamp((p.friendPush||0)-nx*(3.6+Math.min(5,closing*.6)),-11,11);
  }
  p.friendTouch=.12;
  p.contactLock={slot:hit.slot,nx,nz,life:1.15};
}

// One impulse per contact; decay in simulation time, not display frames.
export function stepContact(p,dt){
  if(Math.abs(p.friendPush)>.015){
    const k=Math.exp(-6*dt);
    p.lane+=p.friendPush*(1-k)/6;
    p.friendPush*=k;
  }
  p.friendTouch=Math.max(0,(p.friendTouch||0)-dt);
}

// Only after a confirmed hit, keep the cars on their original sides while
// impulses propagate. Lose the constraint as soon as the passing lane opens.
// Never advance station or pull the leading driver back toward a follower.
export function holdContact(p,other,dt){
  const lock=p.contactLock;
  if(!lock)return;
  lock.life-=dt;
  if(!other||lock.life<=0){p.contactLock=null;return;}
  const {length,width}=getVehicle(p.vehicleId);
  const x=other.lane-p.lane,z=other.s-p.s;
  if(Math.abs(x)>width+.75||Math.abs(z)>length+1.6){p.contactLock=null;return;}
  if(Math.abs(lock.nx)>.65){
    if(Math.abs(z)>length){p.contactLock=null;return;}
    const dir=Math.sign(lock.nx),overlap=width+.03-x*dir;
    if(overlap>0){
      p.lane-=dir*Math.min(dt*6,overlap*(1-Math.exp(-18*dt)));
      if(p.slip*dir>0)p.slip=0;
    }
  }else if(lock.nz>0){
    if(Math.abs(x)>=width){p.contactLock=null;return;}
    const overlap=length+.10-z;
    if(overlap<=0)return;
    p.v=Math.min(p.v,Math.max(0,forward(other)-Math.min(5,overlap*3)));
    p.s-=Math.min(12*dt,overlap*(1-Math.exp(-12*dt)));
  }
}
