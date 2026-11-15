import fs from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {NURI_PHASES,NURI_PRESETS,NURI_ISSUES} from './mission.mjs';
const dir=path.dirname(fileURLToPath(import.meta.url));
const read=name=>fs.readFile(path.join(dir,name),'utf8');
const packed=(await fs.readFile(path.join(dir,'three-engine.gz'))).toString('base64');
const engine=`/*! Three.js 0.180.0 | MIT | THREE-LICENSE.txt */
const packed=Uint8Array.from(atob('${packed}'),c=>c.charCodeAt(0));
const source=await new Response(new Blob([packed]).stream().pipeThrough(new DecompressionStream('gzip'))).text();
const engineURL=URL.createObjectURL(new Blob([source],{type:'text/javascript'}));
const THREE=await import(engineURL);URL.revokeObjectURL(engineURL);\n`;
let fontCSS='';for(const [file,weight] of [['SUIT-Regular.woff2',400],['SUIT-Bold.woff2',700]])fontCSS+=`@font-face{font-family:'Nuri Sans';font-weight:${weight};font-style:normal;font-display:block;src:url(data:font/woff2;base64,${(await fs.readFile(path.join(dir,'assets',file))).toString('base64')}) format('woff2')}\n`;
const earthData=`const NURI_EARTH_DATA='data:image/jpeg;base64,${(await fs.readFile(path.join(dir,'assets/earth-nasa.jpg'))).toString('base64')}';\n`;
const cameraSource=(await read('camera.mjs')).replace("import {NURI_PHASES} from './mission.mjs';",'');
const css=fontCSS+await read('graphic.css'),html=await read('graphic.html'),js=engine+earthData+await read('mission.mjs')+'\n'+cameraSource+'\n'+await read('geometry.mjs')+'\n'+await read('scene.js')+'\n'+await read('graphic.js');
const grid={width:1920,height:1080,root:{kind:'layout',cells:[{id:'nuri-canvas',name:'누리호 왼쪽25% 발사 · 하단25% 비행',kind:'area',x:0,y:0,width:1,height:1}]},safe:3.75,showSafe:true,guide:0,reference:null};
const fields=[
 {id:'sceneStage',key:'sceneStage',label:'설명 단계',type:'select',options:NURI_PHASES.map(x=>x.name)},
 {id:'scenario',key:'scenario',label:'시나리오',type:'select',options:NURI_PRESETS.map(x=>x.name)},
 {id:'motion',key:'motion',label:'움직임 재생',type:'boolean'},
 {id:'playbackRate',key:'playbackRate',label:'설명 속도',type:'number',limits:{min:.25,max:4}},
 {id:'action',key:'action',label:'실행할 동작',type:'select',options:['정상 진행','정지 / 재생','현재 장면 다시보기','전체 자동 설명','이상 상황 적용']},
 {id:'issue',key:'issue',label:'이상 상황',type:'select',options:Object.values(NURI_ISSUES).map(x=>x.label)},
 {id:'commandSerial',key:'commandSerial',label:'동작 요청 순번',type:'number',limits:{min:0,max:1000000,integer:true}},
];
const controls=[{id:'stage-choice',label:'설명 단계',kind:'choice',fieldId:'sceneStage'},{id:'motion',label:'움직임 재생',kind:'toggle',fieldId:'motion'},...['정상 진행','정지 / 재생','현재 장면 다시보기','이상 상황 적용'].map((label,i)=>({id:'command-'+i,label,kind:'action',effects:[{op:'set',fieldId:'action',value:label},{op:'increment',fieldId:'commandSerial',amount:1,min:0,max:1000000}]}))];
const doc={revision:'nuri-news-contained-atmosphere-20261109-v6-font-fallback',layout:{sourceId:null,sourceTitle:'누리호 뉴스 설명 · 하단25%',sourceSignature:JSON.stringify(grid),sourceDraft:true,grid,selectedIds:['nuri-canvas'],mode:'combined'},html,css,js,playoutMotion:{in:true,out:true},fields,controls,values:{sceneStage:NURI_PHASES[0].name,scenario:NURI_PRESETS[0].name,motion:true,playbackRate:1,action:'정상 진행',issue:'상태 확인 대기',commandSerial:0},steps:NURI_PHASES.map(x=>({id:x.id,label:x.name}))};
for(const key of ['html','css','js'])if(doc[key].length>500000)throw Error(`${key} exceeds document contract: ${doc[key].length}`);
await fs.writeFile(path.join(dir,'document.json'),JSON.stringify(doc,null,2)+'\n');await fs.writeFile(path.join(dir,'bundle.js'),js);
const escapeScript=s=>s.replaceAll('</script','<\\/script');
const boot=`const DOC=${escapeScript(JSON.stringify(doc))};const host=document.getElementById('graphic');const shadow=host.attachShadow({mode:'open'});const style=document.createElement('style');style.textContent=DOC.css;shadow.append(style);const content=document.createElement('div');content.innerHTML=DOC.html;shadow.append(content);
const fit=()=>{host.style.transform='scale('+document.getElementById('stage').clientWidth/1920+')'};new ResizeObserver(fit).observe(document.getElementById('stage'));fit();
const url=URL.createObjectURL(new Blob([DOC.js],{type:'text/javascript'}));let hooks;try{const module=await import(url);URL.revokeObjectURL(url);hooks=await module.default({targets:[{id:'nuri',width:1920,height:1080,root:shadow}],width:1920,height:1080,steps:DOC.steps,now:()=>performance.now()});await hooks.prepare({data:DOC.values,step:'ready'});await document.fonts.ready;window.nuri=shadow.querySelector('.nuri').nuri;window.nuriHooks=hooks;window.nuriModule=module;window.NURI_ISSUES=module.NURI_ISSUES;document.body.dataset.ready='true';}catch(error){document.body.dataset.error=error.message;const el=document.getElementById('bootError');if(el)el.textContent='그래픽을 불러오지 못했습니다: '+error.message;throw error;}
window.addEventListener('pagehide',()=>hooks?.dispose());const NURI_ISSUES=window.NURI_ISSUES;\n`;
const common=`${fontCSS}*{box-sizing:border-box}body{margin:0;font-family:'Nuri Sans',sans-serif}#graphic{position:absolute;left:0;top:0;width:1920px;height:1080px;transform-origin:top left}`;
const preview=(await read('preview.template.html')).replace('/* COMMON_STYLE */',common).replace('/* BOOT */',boot).replace('/* OPERATOR */',await read('operator.js'));
await fs.writeFile(path.join(dir,'index.html'),preview);
const follower=`if(new URLSearchParams(location.search).has('follow')&&window.opener){window.addEventListener('message',event=>{if(event.source!==window.opener)return;if(event.data?.type==='nuri-state-v1')window.nuri.replace(event.data.snapshot);if(event.data?.type==='nuri-controller-closed-v1'){const s=window.nuri.snapshot();s.mission.status=s.mission.status==='running'?'paused':s.mission.status;s.motion=false;window.nuri.replace(s);}});window.opener.postMessage({type:'nuri-ready-v1'},'*');}\n`;
await fs.writeFile(path.join(dir,'overlay.html'),`<!doctype html><html lang="ko"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>누리호 · 방송 출력</title><style>${common}html,body{width:100%;height:100%;overflow:hidden;background:transparent}#stage{position:relative;width:100vw;aspect-ratio:16/9}</style></head><body><div id="stage"><div id="graphic"></div></div><script type="module">${boot}${follower}</script></body></html>`);
await fs.writeFile(path.join(dir,'build-info.json'),JSON.stringify({threeVersion:'0.180.0',canvas:[1920,1080],strip:[0,810,1920,270],visual:[0,0,1400,1080],information:[1360,810,560,270],protectedVideo:[480,0,1440,710],camera:'small pad footprint, left-quarter feathered launch mask; world-space cloud tracking then accelerated downward cloud exit; top exit and offscreen cut to exact horizontal lower-left flight; rapid debris retirement; final Earth within bottom 25%',jsCharacters:js.length,cssCharacters:css.length,jsSha256:createHash('sha256').update(js).digest('hex'),externalRuntimeRequests:0,mode:'news explainer; public mission plan, no live telemetry'},null,2)+'\n');
console.log(JSON.stringify({js:js.length,css:css.length,steps:doc.steps.length,files:['index.html','overlay.html','document.json']}));
