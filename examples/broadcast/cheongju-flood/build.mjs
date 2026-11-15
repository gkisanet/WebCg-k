import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {build} from 'vite';
const dir=path.dirname(fileURLToPath(import.meta.url)),root=path.resolve(dir,'../../..');
const sourceIndex=process.argv.indexOf('--three-source');
if(sourceIndex>=0){
  const source=path.resolve(process.argv[sourceIndex+1]);
  const tmp=await fs.mkdtemp('/tmp/cheongju-engine-');
  const entry=path.join(tmp,'entry.js');
  const symbols='Scene Color WebGLRenderer PerspectiveCamera FogExp2 Mesh BoxGeometry IcosahedronGeometry PlaneGeometry BufferGeometry Float32BufferAttribute MeshStandardMaterial ShaderMaterial HemisphereLight DirectionalLight InstancedMesh Object3D Vector3 CatmullRomCurve3 LineSegments LineBasicMaterial CanvasTexture DoubleSide RepeatWrapping PCFSoftShadowMap SRGBColorSpace ACESFilmicToneMapping'.split(' ');
  await fs.writeFile(entry,`export {${symbols.join(',')}} from ${JSON.stringify(source)};`);
  const result=await build({configFile:false,logLevel:'warn',build:{lib:{entry,formats:['es']},write:false,minify:true,rolldownOptions:{output:{codeSplitting:false}}}});
  const chunk=(Array.isArray(result)?result[0]:result).output.find(f=>f.type==='chunk');
  await fs.writeFile(path.join(dir,'three-engine.gz'),gzipSync(Buffer.from(chunk.code),{level:9}));
  await fs.copyFile(path.resolve(source,'../../LICENSE'),path.join(dir,'THREE-LICENSE.txt'));
}
const compressed=await fs.readFile(path.join(dir,'three-engine.gz'));
const loader=`/*! Three.js 0.180.0 | MIT | see THREE-LICENSE.txt */\nconst compressed=Uint8Array.from(atob('${compressed.toString('base64')}'),c=>c.charCodeAt(0));\nconst engine=await new Response(new Blob([compressed]).stream().pipeThrough(new DecompressionStream('gzip'))).text();\nconst engineURL=URL.createObjectURL(new Blob([engine],{type:'text/javascript'}));\nconst THREE=await import(engineURL);URL.revokeObjectURL(engineURL);\n`;
const html=await fs.readFile(path.join(dir,'graphic.html'),'utf8'),css=await fs.readFile(path.join(dir,'graphic.css'),'utf8');
const js=loader+await fs.readFile(path.join(dir,'chapters.js'),'utf8')+'\n'+await fs.readFile(path.join(dir,'scene.js'),'utf8');
if(js.length>500000)throw Error(`WebCG JS limit exceeded: ${js.length}`);
const cells=[{id:'cheongju-canvas',name:'청주 폭우 · 전체 화면',kind:'area',x:0,y:0,width:1,height:1}];
const grid={width:1920,height:1080,root:{kind:'layout',cells},safe:3.75,showSafe:true,guide:0,reference:null};
const names=['호우 시작','극한 강우','하천 범람','도심 침수','피해와 복구'],ids=['dawn','deluge','overflow','inundation','aftermath'];
const doc={revision:'cheongju-flood-20170716-v2-broadcast',layout:{sourceId:null,sourceTitle:'청주 폭우 · 전체 화면 1920×1080',sourceSignature:JSON.stringify(grid),sourceDraft:true,grid,selectedIds:['cheongju-canvas'],mode:'combined'},html,css,js,playoutMotion:{in:true,out:true},
  fields:[{id:'sceneStage',key:'sceneStage',label:'장면 선택',type:'select',options:['송출 단계 따름',...names]},...[['autoPlay','90초 순차 재생'],['motion','애니메이션 재생'],['depthView','침수 심도 색상'],['labels','지명 표시']].map(([id,label])=>({id,key:id,label,type:'boolean'})),{id:'quality',key:'quality',label:'렌더링 품질',type:'select',options:['높음','가벼움']}],
  values:{sceneStage:'송출 단계 따름',autoPlay:false,motion:true,depthView:false,labels:true,quality:'높음'},
  controls:[{id:'scene-choice',label:'장면 선택',kind:'choice',fieldId:'sceneStage'},{id:'motion-toggle',label:'애니메이션 재생',kind:'toggle',fieldId:'motion'},{id:'depth-toggle',label:'침수 심도 색상',kind:'toggle',fieldId:'depthView'}],steps:ids.map((id,i)=>({id,label:names[i]}))};
await fs.writeFile(path.join(dir,'document.json'),JSON.stringify(doc,null,2)+'\n');
await fs.writeFile(path.join(dir,'bundle.js'),js);
await fs.writeFile(path.join(dir,'build-info.json'),JSON.stringify({threeVersion:'0.180.0',threeSource:'https://registry.npmjs.org/three/-/three-0.180.0.tgz',engineGzipBytes:compressed.length,embeddedJSCharacters:js.length,jsSha256:createHash('sha256').update(js).digest('hex'),externalRuntimeRequests:0,chapters:5,durationSeconds:90,geography:'illustrative reconstruction, not surveyed GIS'},null,2)+'\n');
console.log(JSON.stringify({jsCharacters:js.length,steps:5}));
await import('./export.mjs');
