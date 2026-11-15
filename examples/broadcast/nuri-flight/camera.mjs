import {NURI_PHASES} from './mission.mjs';

// A single editorial time axis drives framing, atmosphere and detached parts.
// Time is compressed for news explanation; neither positions nor attitude are telemetry.
const nuriStarts=NURI_PHASES.map((_,i)=>NURI_PHASES.slice(0,i).reduce((s,p)=>s+p.duration,0));
export const nuriStoryTime=(phase,p)=>nuriStarts[phase]+NURI_PHASES[phase].duration*p;
const nuriEase=x=>{x=Math.max(0,Math.min(1,x));return x*x*(3-2*x);};
// targetY, camera offset xyz, bank, lift, horizon, space, map, focus pixel xy
const nuriPad=[5.6,6,3.2,48,0,0,0,0,0,240,690];
const nuriShotKeys=[
  [0,nuriPad],
  [nuriStoryTime(2,0),nuriPad],
  [nuriStoryTime(2,1),[5.8,10,0,90,Math.PI/2,32,0,.18,0,560,940]],
  [nuriStoryTime(3,1),[7.8,9,0,55,Math.PI/2,36,0,.36,0,650,940]],
  [nuriStoryTime(4,1),[8.6,8,0,46,Math.PI/2,42,1,.8,0,700,940]],
  [nuriStoryTime(5,1),[9.8,6,0,30,Math.PI/2,47,1,1,0,750,940]],
  [nuriStoryTime(6,1),[9.8,8,0,32,Math.PI/2,54,1,1,0,750,940]],
  [nuriStoryTime(7,1),[9.8,8,0,32,Math.PI/2,57,1,1,0,750,940]],
  [nuriStoryTime(8,1),[10.7,6,0,28,Math.PI/2,60,1,1,0,800,940]],
  [nuriStoryTime(9,1),[11.4,8,0,32,Math.PI/2,64,1,1,0,800,940]],
  [nuriStoryTime(10,.24),[12.1,8,0,38,Math.PI/2,66,1,1,0,790,940]],
  [nuriStoryTime(10,1),[14,25,0,135,Math.PI/2,70,1,1,1,610,945]],
];
// Monotone cubic Hermite interpolation: C1 joins, no overshoot into protected video.
function nuriTangent(k,j){
  if(k===0||k===nuriShotKeys.length-1)return 0;
  const a=nuriShotKeys[k-1],b=nuriShotKeys[k],c=nuriShotKeys[k+1],h0=b[0]-a[0],h1=c[0]-b[0];
  const d0=(b[1][j]-a[1][j])/h0,d1=(c[1][j]-b[1][j])/h1;
  if(d0*d1<=0)return 0;
  const w0=2*h1+h0,w1=h1+2*h0;return (w0+w1)/(w0/d0+w1/d1);
}
const nuriTangents=nuriShotKeys.map(([,v],k)=>v.map((_,j)=>nuriTangent(k,j)));
export function nuriCameraCue(phase,p){
  const time=nuriStoryTime(phase,p);
  if(phase<2||phase===2&&p<.71){
    const t=phase===2?p*20:0;
    const lift=.3*t*t+.018*t*t*t;
    // The camera initially stays with the ground, catches the accelerating rocket,
    // then lets it outrun the frame. Clouds remain at fixed world altitudes.
    const follow=lift-3*(1-Math.exp(-lift/3));
    const track=follow<42?follow:42+10*(1-Math.exp(-(follow-42)/10));
    return {targetY:5.6,offset:[6,3.2,48],roll:0,lift,cameraLift:track,horizon:0,space:0,map:0,screen:[240,690],time,launchView:true,hidden:phase===2&&p>=.69,shot:phase<2?'launch-pad':p<.16?'ground-clearance':p<.51?'cloud-tracking':'accelerating-exit'};
  }
  if(phase===2){
    const q=Math.max(0,Math.min(1,(p-.71)/.29)),u=1-Math.pow(1-q,3);
    return {targetY:5.8,offset:[10,0,90],roll:Math.PI/2,lift:32,cameraLift:32,horizon:0,space:.18*u,map:0,screen:[-270+830*u,940],time,launchView:false,hidden:false,shot:'lower-left-entry'};
  }
  let k=0;
  while(k<nuriShotKeys.length-2&&time>nuriShotKeys[k+1][0])k++;
  const a=nuriShotKeys[k],b=nuriShotKeys[k+1],h=b[0]-a[0],u=Math.max(0,Math.min(1,(time-a[0])/h));
  const u2=u*u,u3=u2*u,values=a[1].map((v,j)=>(2*u3-3*u2+1)*v+(u3-2*u2+u)*h*nuriTangents[k][j]+(-2*u3+3*u2)*b[1][j]+(u3-u2)*h*nuriTangents[k+1][j]);
  return {launchView:false,hidden:false,targetY:values[0],offset:values.slice(1,4),roll:values[4],lift:values[5],horizon:values[6],space:values[7],map:values[8],screen:values.slice(9,11),time,
    shot:phase===3?'stage-tracking':phase<8?'flight-detail':phase<10?'payload-tracking':'orbit-map'};
}

export function nuriCinematicState(v){
  const cue=nuriCameraCue(v.phase,v.p),time=cue.time;
  const firstAge=Math.max(0,time-nuriStoryTime(3,.16)),secondAge=Math.max(0,time-nuriStoryTime(5,.25)),fairingAge=Math.max(0,time-nuriStoryTime(4,.35));
  const a=v.stage1,b=v.stage2,f=v.fairing;
  const first=[-a*(.5+firstAge*.4),-a*(.6+firstAge*firstAge*.7),-a*(.8+firstAge*firstAge*4)];
  const second=[b*(.3+secondAge*.3),5.5-b*(.4+secondAge*secondAge*.7),-b*(.6+secondAge*secondAge*4)];
  const fairings=[-1,1].map(sign=>({position:[sign*f*(.6+fairingAge*.38),9.6-f*(.2+fairingAge*.16),-f*(.5+fairingAge*fairingAge*4)],rotation:sign*f*(.25+fairingAge*.07)}));
  const launch=nuriEase((time-nuriStoryTime(2,0))/.9),cloudTime=(time-nuriStoryTime(2,0))/NURI_PHASES[2].duration;
  const retire=(u,age)=>u===0?1:1-nuriEase((age-1.5)/2);
  return {cue,first,second,fairings,firstScale:retire(a,firstAge),secondScale:retire(b,secondAge),fairingScale:retire(f,fairingAge),firstRotation:a*(.08+Math.min(firstAge,20)*.014),secondRotation:-b*(.08+Math.min(secondAge,20)*.015),
    smokeGain:cue.launchView?1:0,
    cloudGain:cue.launchView?1:0,
    cloudDrop:110*Math.pow(Math.max(0,(cloudTime-.48)/.18),2),
    cloudFade:1-nuriEase((cloudTime-.62)/.06),
    objectOpacity:1-nuriEase((cue.map-.3)/.65),orbitOpacity:nuriEase((cue.map-.45)/.5)};
}
