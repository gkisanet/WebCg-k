const api=window.nuri;
const $=id=>document.getElementById(id),outputWindows=new Set();let panelOpen=false,lastPhase=-1,lastEventCount=-1,outputTimer=0;
const statusNames={waiting:'다음 동작 대기',running:'설명 진행 중',paused:'장면 정지',hold:'확인 대기 · 정상 진행으로 설명 재개',failed:'가상 이상 적용 · 다시보기 또는 단계 이동',finished:'설명 완료'};
function closePanel(){panelOpen=false;$('issuePanel').hidden=true;$('issueButton').setAttribute('aria-expanded','false');}
function send(command){api.setMotion(true);const result=api.dispatch(command);closePanel();refresh(result);broadcast();return result;}
for(const [i,p] of api.phases.entries()){const button=document.createElement('button');button.textContent=p.name;button.dataset.phase=p.id;button.onclick=()=>{send({type:'goto',phase:i});$('notice').textContent='선택한 단계의 시작 상태로 돌아왔습니다.';};$('chapters').append(button);}
for(const p of api.presets){const option=document.createElement('option');option.value=p.id;option.textContent=p.name;$('preset').append(option);}
function refresh(snapshot=api.snapshot()){
  const s=snapshot.mission,p=api.phases[s.phase];$('currentPhase').textContent=p.name;
  $('status').textContent=snapshot.motion?statusNames[s.status]:'장면 정지';
  const next=s.p>=1?api.phases[s.phase+1]:p;
  $('nextButton').textContent=s.status==='hold'?'정상 경로 설명 재개':s.phase===0?'발사 과정 시작':s.status==='paused'?'이어서 진행':s.status==='running'?'진행 중':s.status==='finished'?'설명 완료':`${next?.name??'임무 정리'} 진행`;
  $('nextButton').disabled=!!s.failure||s.status==='finished'||s.status==='running';
  $('pauseButton').textContent=!snapshot.motion||s.status==='paused'?'재생':'정지';
  $('issueButton').disabled=api.issues().length===0;
  $('preset').value=s.preset;$('presetDescription').textContent=api.presets.find(p=>p.id===s.preset)?.description??'';
  $('autoButton').disabled=!!s.failure||s.status==='finished';
  if(s.phase!==lastPhase){closePanel();lastPhase=s.phase;}
  document.querySelectorAll('[data-phase]').forEach(b=>b.setAttribute('aria-current',String(b.dataset.phase===p.id)));
  if(panelOpen)renderIssues();
  if(s.events.length!==lastEventCount){lastEventCount=s.events.length;$('history').replaceChildren();for(const event of s.events){const li=document.createElement('li');li.textContent=`${api.phases[event.phase].name} · ${NURI_ISSUES[event.id].label}${event.satellite!==null?' · '+(event.historical?'도요샛 3호':event.satellite===0?'주탑재위성':'큐브위성 '+event.satellite):''}${event.historical?' (공개 사례)':' (가상 상황)'}`;$('history').append(li);}}
  if(s.failure)$('notice').textContent='이 상황에서는 정상 비행을 이어갈 수 없습니다. 현재 장면을 다시 보거나 다른 단계로 이동할 수 있습니다.';
}
function renderIssues(){const options=api.issues();const key=options.map(x=>x.id).join(',');if($('issueOptions').dataset.options===key)return;$('issueOptions').dataset.options=key;$('issueOptions').replaceChildren();for(const issue of options){const b=document.createElement('button');b.textContent=issue.label;b.dataset.issue=issue.id;b.onclick=()=>{const before=api.snapshot().mission.serial;const after=send({type:'issue',id:issue.id});$('notice').textContent=after.mission.serial===before?'현재 상태에서는 적용할 수 없습니다.':`${issue.label} 상황을 적용했습니다. 화면에 가상 상황으로 표시됩니다.`;};$('issueOptions').append(b);}}
$('cinematicPreview').onclick=()=>{send({type:'preset',id:'nominal'});send({type:'runAll'});$('notice').textContent='카운트다운 → 세로 상승 → 동체 추적 → 분리와 비행 → 전체 궤도. 언제든 정지하거나 이상 상황을 선택할 수 있습니다.';};
$('nextButton').onclick=()=>{$('notice').textContent='';send({type:'next'});};
$('pauseButton').onclick=()=>{const s=api.snapshot();if(['running','paused'].includes(s.mission.status))send({type:'pause'});else{api.setMotion(!s.motion);refresh();broadcast();}};
$('issueButton').onclick=()=>{panelOpen=!panelOpen;$('issuePanel').hidden=!panelOpen;$('issueButton').setAttribute('aria-expanded',String(panelOpen));if(panelOpen){renderIssues();$('issueOptions').querySelector('button')?.focus();}};
$('closeIssue').onclick=()=>{closePanel();$('issueButton').focus();};
document.addEventListener('keydown',e=>{if(e.key==='Escape'&&panelOpen){closePanel();$('issueButton').focus();}});
$('preset').onchange=e=>{$('notice').textContent='선택한 시나리오의 발사 대기 상태로 돌아왔습니다.';send({type:'preset',id:e.target.value});};
$('autoButton').onclick=()=>{$('notice').textContent='전체 과정을 자동으로 설명합니다. 언제든 정지하거나 현재 단계의 이상 상황을 선택할 수 있습니다.';send({type:'runAll'});};
$('replayButton').onclick=()=>{$('notice').textContent='현재 단계의 시작 상태로 돌아왔습니다. 실제 기체의 재시동을 의미하지 않습니다.';send({type:'replay'});};
$('resetButton').onclick=()=>{$('notice').textContent='발사 대기 상태로 돌아왔습니다.';send({type:'reset'});};
$('rate').onchange=e=>send({type:'rate',value:Number(e.target.value)});
$('backdrop').onchange=e=>$('stage').dataset.backdrop=e.target.value;
function broadcast(){for(const output of outputWindows){if(output.closed){outputWindows.delete(output);continue;}output.postMessage({type:'nuri-state-v1',snapshot:api.snapshot()},'*');}$('outputState').textContent=outputWindows.size?'출력창 연결됨':'';}
$('openOutput').onclick=()=>{const output=window.open('overlay.html?follow=1','nuri-flight-output');if(output){outputWindows.add(output);$('outputState').textContent='출력창 준비 중';}else $('notice').textContent='브라우저에서 팝업을 허용한 뒤 다시 열어주세요.';};
window.addEventListener('message',e=>{if(e.data?.type==='nuri-ready-v1'&&outputWindows.has(e.source))broadcast();});
const unsubscribe=api.subscribe(refresh);outputTimer=setInterval(broadcast,80);
window.addEventListener('pagehide',()=>{clearInterval(outputTimer);unsubscribe();for(const output of outputWindows)if(!output.closed)output.postMessage({type:'nuri-controller-closed-v1'},'*');});
refresh();
