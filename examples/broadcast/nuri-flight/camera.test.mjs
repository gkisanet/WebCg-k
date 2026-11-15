import test from 'node:test';
import assert from 'node:assert/strict';
import {nuriCameraCue,nuriCinematicState} from './camera.mjs';
import {createNuriMission,nuriDispatch,nuriView} from './mission.mjs';
const view=(phase,p)=>nuriView({...nuriDispatch(createNuriMission(),{type:'goto',phase}),p});
test('launch tracks only after ground clearance and accelerates upward',()=>{
 const a=nuriCameraCue(2,.1),b=nuriCameraCue(2,.2),c=nuriCameraCue(2,.3);
 assert.deepEqual(a.screen,[240,690]);assert.equal(a.launchView,true);assert.equal(a.roll,0);assert.ok(c.lift-b.lift>b.lift-a.lift);assert.equal(a.targetY,c.targetY);
});
test('rocket completely exits before lower left re-entry',()=>{
 assert.equal(nuriCameraCue(2,.7).hidden,true);
 const a=nuriCameraCue(2,.71),b=nuriCameraCue(2,.8),c=nuriCameraCue(2,1);
 assert.equal(a.screen[0],-270);assert.ok(b.screen[0]>a.screen[0]);assert.equal(c.screen[0],560);assert.equal(c.screen[1],940);assert.equal(c.shot,'lower-left-entry');
});
test('re-entry ends at the first separation starting pose',()=>{
 const a=nuriCameraCue(2,1),b=nuriCameraCue(3,0);
 for(const k of ['targetY','offset','roll','lift','horizon','space','map','screen'])assert.deepEqual(a[k],b[k]);
});
test('detached stages and shells are gone before next phase',()=>{
 assert.equal(nuriCinematicState(view(3,.8)).firstScale,0);
 assert.equal(nuriCinematicState(view(5,.8)).secondScale,0);
 assert.equal(nuriCinematicState(view(4,.8)).fairingScale,0);
});
test('failed separation retains the attached hardware',()=>{
 for(const [phase,id,key] of [['stage1','separation','firstScale'],['stage2','separation','secondScale'],['fairing','fairing','fairingScale']]){
 const s=nuriDispatch(nuriDispatch(createNuriMission(),{type:'goto',phase}),{type:'issue',id});s.p=.75;
 assert.equal(nuriCinematicState(nuriView(s))[key],1);
 }
});
test('full Earth is reserved for summary and its focus is in the lower quarter',()=>{
 for(let i=0;i<10;i++)assert.equal(nuriCameraCue(i,1).map,0);
 assert.deepEqual(nuriCameraCue(10,1).screen,[610,945]);
});
test('all camera samples are finite',()=>{
 for(let i=0;i<11;i++)for(let p=0;p<=1;p+=.01){const c=nuriCameraCue(i,p);assert.ok([...c.offset,...c.screen,c.lift,c.targetY,c.roll].every(Number.isFinite));}
});

test('tracking height never reverses during ascent',()=>{let last=-1;for(let p=0;p<.71;p+=.001){const c=nuriCameraCue(2,p);assert.ok(c.cameraLift>=last);assert.ok(c.cameraLift<=c.lift);last=c.cameraLift;}});
test('flight camera keeps world Y exactly horizontal',()=>{for(let i=3;i<=10;i++)for(let p=0;p<=1;p+=.1){const c=nuriCameraCue(i,p);assert.ok(Math.abs(c.roll-Math.PI/2)<1e-10);assert.equal(c.offset[1],0);}});

test('exit accelerates clouds downward and clears them before re-entry',()=>{const a=nuriCinematicState(view(2,.48)),b=nuriCinematicState(view(2,.55)),c=nuriCinematicState(view(2,.62)),d=nuriCinematicState(view(2,.69));assert.ok(Math.abs(a.cloudDrop)<1e-12);assert.ok(c.cloudDrop-b.cloudDrop>b.cloudDrop-a.cloudDrop);assert.equal(a.cloudFade,1);assert.equal(d.cloudFade,0);});
