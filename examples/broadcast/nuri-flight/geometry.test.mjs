import test from 'node:test';
import assert from 'node:assert/strict';
import {nuriShellData,NURI_FAIRING_PROFILE,NURI_BELL_PROFILE} from './geometry.mjs';
for(const [name,profile,opts] of [['left shell',NURI_FAIRING_PROFILE,{span:Math.PI}],['right shell',NURI_FAIRING_PROFILE,{start:Math.PI,span:Math.PI}],['open bell with thick rim',NURI_BELL_PROFILE,{}]])test(name+' is finite, watertight and outward oriented',()=>{
 const {positions:p,indices:i}=nuriShellData(profile,opts),map=new Map(),ids=[],edges=new Map();let volume=0;
 for(let v=0;v<p.length;v+=3){const key=p.slice(v,v+3).map(x=>{assert.ok(Number.isFinite(x));return Math.round(x*1e8);}).join(',');if(!map.has(key))map.set(key,map.size);ids.push(map.get(key));}
 for(let t=0;t<i.length;t+=3){const [a,b,c]=i.slice(t,t+3);assert.ok(a!==b&&b!==c&&a!==c);
  const A=p.slice(a*3,a*3+3),B=p.slice(b*3,b*3+3),C=p.slice(c*3,c*3+3),u=B.map((x,j)=>x-A[j]),v=C.map((x,j)=>x-A[j]);
  const cross=[u[1]*v[2]-u[2]*v[1],u[2]*v[0]-u[0]*v[2],u[0]*v[1]-u[1]*v[0]];assert.ok(Math.hypot(...cross)>1e-10,'nondegenerate face');
  volume+=(A[0]*(B[1]*C[2]-B[2]*C[1])+A[1]*(B[2]*C[0]-B[0]*C[2])+A[2]*(B[0]*C[1]-B[1]*C[0]))/6;
  for(const [x,y] of [[a,b],[b,c],[c,a]]){const key=[ids[x],ids[y]].sort((a,b)=>a-b).join(',');edges.set(key,(edges.get(key)||0)+1);}
 }
 assert.ok(volume>0,'outward winding');assert.ok([...edges.values()].every(n=>n===2),'closed two-manifold shell');
});
