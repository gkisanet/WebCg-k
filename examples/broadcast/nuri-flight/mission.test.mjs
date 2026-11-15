import test from 'node:test';
import assert from 'node:assert/strict';
import {createNuriMission,nuriDispatch,nuriTick,nuriView,nuriAvailableIssues,NURI_PHASES,NURI_ISSUES} from './mission.mjs';
const at=(phase,preset='nominal')=>nuriDispatch(createNuriMission(preset),{type:'goto',phase});
test('nominal auto flight reaches eight separated payloads without declaring contact',()=>{
 const s=nuriTick(nuriDispatch(createNuriMission(),{type:'runAll'}),300),v=nuriView(s);
 assert.equal(s.status,'finished');assert.equal(s.phase,10);assert.equal(v.deployed,8);assert.equal(v.failed,0);assert.equal(v.engine,0);assert.match(v.detail,/별도/);
});
test('third-flight case retains Doyosat payload and completes other separations',()=>{
 const s=nuriTick(nuriDispatch(createNuriMission('historical'),{type:'runAll'}),300),v=nuriView(s);
 assert.equal(s.status,'finished');assert.deepEqual(s.failedSatellites,[3]);assert.equal(v.deployed,7);assert.equal(v.satellites[3].separation,0);assert.equal(v.provenance,'3차 사출 사례 · 재구성');assert.equal(s.events.filter(x=>x.historical).length,1);
});
test('engine scenario stops at the event even after a long frame',()=>{
 const s=nuriTick(nuriDispatch(createNuriMission('engine'),{type:'runAll'}),300),v=nuriView(s);
 assert.equal(s.phase,6);assert.equal(s.p,.5);assert.equal(s.status,'failed');assert.equal(v.engine,0);assert.equal(v.targetVelocity,null);assert.deepEqual(nuriTick(s,900),s);assert.deepEqual(nuriDispatch(s,{type:'next'}),s);
});
test('short frames and one long frame agree on mission state',()=>{
 let a=nuriDispatch(createNuriMission(),{type:'runAll'});for(let i=0;i<470;i++)a=nuriTick(a,.1);
 const b=nuriTick(nuriDispatch(createNuriMission(),{type:'runAll'}),47);assert.equal(a.phase,b.phase);assert.ok(Math.abs(a.p-b.p)<1e-9);
});
test('manual phases wait; pause freezes mission, resume keeps progress',()=>{
 let s=nuriDispatch(at('ascent'),{type:'next'});s=nuriTick(s,4);const p=s.p;s=nuriDispatch(s,{type:'pause'});assert.equal(nuriTick(s,20).p,p);s=nuriDispatch(s,{type:'pause'});s=nuriTick(s,20);assert.equal(s.phase,2);assert.equal(s.p,1);assert.equal(s.status,'waiting');
});
test('hold is not failure and resumes the same stage',()=>{
 let s=nuriTick(nuriDispatch(at('countdown'),{type:'next'}),3);s=nuriDispatch(s,{type:'issue',id:'hold'});assert.equal(s.status,'hold');assert.equal(s.failure,null);assert.deepEqual(nuriTick(s,20),s);s=nuriDispatch(s,{type:'next'});assert.equal(s.phase,1);assert.equal(s.p,.3);assert.equal(s.status,'running');
});
test('payload failures compose, leave failed payloads attached, and preserve subsequent deployments',()=>{
 let s=at('primary');s=nuriDispatch(s,{type:'issue',id:'payload'});s=nuriTick(s,20);s=nuriDispatch(s,{type:'next'});s=nuriDispatch(s,{type:'issue',id:'payload'});s=nuriTick(s,6.2);s=nuriDispatch(s,{type:'issue',id:'payload'});s=nuriTick(s,30);s=nuriDispatch(s,{type:'next'});s=nuriTick(s,20);
 assert.equal(s.phase,10);assert.deepEqual(s.failedSatellites,[0,1,3]);const v=nuriView(s);assert.equal(v.deployed,5);assert.equal(v.failed,3);assert.equal(s.custom,true);
});
test('unavailable conditions are ignored; changing stages clears old failures',()=>{
 const s=at('ascent');assert.deepEqual(nuriDispatch(s,{type:'issue',id:'fairing'}),s);
 const fail=nuriDispatch(at('stage1'),{type:'issue',id:'separation'});assert.equal(nuriView(fail).stage1,0);
 const restart=nuriDispatch(fail,{type:'goto',phase:'fairing'});assert.equal(restart.failure,null);assert.equal(restart.events.length,0);assert.equal(nuriView(restart).stage1,1);
});
test('separation and next-engine failures retain distinct physical configurations',()=>{
 for(const id of ['stage1','stage2']){const s=at(id),which=id==='stage1'?'stage1':'stage2';const a=nuriView(nuriDispatch(s,{type:'issue',id:'separation'})),b=nuriView(nuriDispatch(s,{type:'issue',id:'nextEngine'}));assert.equal(a[which],0);assert.equal(b[which],1);assert.equal(a.engine,0);assert.equal(b.engine,0);}
});
test('historical and engine preset seeking retains their stated scenario',()=>{
 const historic=nuriDispatch(createNuriMission('historical'),{type:'goto',phase:'summary'});assert.deepEqual(historic.failedSatellites,[3]);
 const engine=nuriDispatch(createNuriMission('engine'),{type:'goto',phase:'summary'});assert.equal(engine.phase,6);assert.equal(engine.status,'failed');
});
test('contact pending remains a separate outcome after the animation ends',()=>{
 let s=nuriTick(nuriDispatch(createNuriMission(),{type:'runAll'}),300);assert.ok(nuriAvailableIssues(s).some(x=>x.id==='contact'));s=nuriDispatch(s,{type:'issue',id:'contact'});assert.equal(nuriView(s).deployed,8);assert.equal(s.failure,null);assert.equal(s.issue,'contact');
});
for(const [id,issue] of Object.entries(NURI_ISSUES))for(const phase of issue.phases)test(`${phase}: ${id} respects its terminal/hold/partial semantics`,()=>{
 const s=nuriDispatch(at(phase),{type:'issue',id});assert.equal(s.events.at(-1).id,id);assert.equal(s.custom,true);
 if(issue.kind==='fatal'){assert.equal(s.status,'failed');assert.equal(nuriView(s).engine,0);assert.deepEqual(nuriTick(s,500),s);}
 if(issue.kind==='hold'){assert.equal(s.status,'hold');assert.equal(s.failure,null);}
 if(issue.kind==='payload'){assert.equal(s.failedSatellites.length,1);assert.equal(s.failure,null);}
});
test('all chapters can be reconstructed directly and replayed',()=>{
 for(const phase of NURI_PHASES){const s=at(phase.id);assert.equal(NURI_PHASES[s.phase].id,phase.id);assert.equal(s.p,0);const end=nuriDispatch(s,{type:'goto',phase:phase.id,end:true});assert.equal(end.p,1);assert.equal(nuriDispatch(end,{type:'replay'}).p,0);}
});
