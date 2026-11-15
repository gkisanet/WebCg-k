// Flight milestones: KARI / MSIT public 2023 third-flight plan. This is not telemetry.
export const NURI_PHASES = [
  {id:'ready',name:'발사 대기',headline:'우주로 향하는 누리호',detail:'세 개의 단이 차례로 임무를 이어갑니다',duration:0,from:-10,to:-10,alt:'지상',reference:'발사 전',engine:'점화 대기'},
  {id:'countdown',name:'카운트다운',headline:'발사를 준비합니다',detail:'최종 준비를 마치고 엔진 점화를 기다립니다',duration:10,from:-10,to:0,alt:'지상',reference:'발사 전',engine:'점화 대기'},
  {id:'ascent',name:'이륙 · 상승',headline:'구름을 넘어 우주로',detail:'1단 엔진 네 기가 누리호를 밀어 올립니다',duration:20,from:0,to:125,alt:'0 → 64.5',reference:'1단 분리까지',engine:'1단 연소'},
  {id:'stage1',name:'1단 분리',headline:'역할을 마친 1단 분리',detail:'가벼워진 기체를 2단 엔진이 이어서 추진합니다',duration:9,from:125,to:125,alt:'64.5',reference:'계획 T+02:05',engine:'1단 → 2단'},
  {id:'fairing',name:'페어링 분리',headline:'위성 보호 덮개를 벗다',detail:'대기 밖에서 페어링을 분리해 무게를 줄입니다',duration:12,from:125,to:234,alt:'204',reference:'계획 T+03:54',engine:'2단 연소'},
  {id:'stage2',name:'2단 분리',headline:'마지막 추진, 3단으로',detail:'2단을 떼어내고 3단 엔진이 속도를 높입니다',duration:9,from:234,to:272,alt:'258',reference:'계획 T+04:32',engine:'2단 → 3단'},
  {id:'upper',name:'3단 비행',headline:'궤도에 필요한 속도로',detail:'높이뿐 아니라 지구를 돌 수 있는 속도가 필요합니다',duration:15,from:272,to:783,alt:'550',reference:'목표 고도',engine:'3단 연소'},
  {id:'orbit',name:'궤도 투입',headline:'목표 궤도에 도달',detail:'추진을 마친 뒤 위성을 분리할 준비를 합니다',duration:8,from:783,to:783,alt:'550',reference:'위성 분리 전',engine:'추진 종료'},
  {id:'primary',name:'주탑재위성 분리',headline:'첫 번째 위성을 우주로',detail:'차세대소형위성 2호가 발사체에서 떨어져 나갑니다',duration:10,from:783,to:783,alt:'550',reference:'계획 T+13:03',engine:'관성 비행'},
  {id:'cubes',name:'큐브위성 분리',headline:'일곱 위성의 각기 다른 출발',detail:'큐브위성을 차례로 내보내며 분리 상태를 확인합니다',duration:21,from:803,to:923,alt:'550',reference:'계획 T+13:23–15:23',engine:'관성 비행'},
  {id:'summary',name:'임무 결과',headline:'전체 궤도 보기',detail:'발사체 비행 · 위성 분리 · 교신은 각각 확인합니다',duration:12,from:923,to:923,alt:'550',reference:'목표 궤도',engine:'임무 정리'},
];
export const NURI_PRESETS = [
  {id:'nominal',name:'정상 과정 설명',description:'3차 발사 공개 계획에 따른 정상 경로'},
  {id:'historical',name:'3차 사출 사례',description:'발사체 정상 · 도요샛 3호 사출 실패 사례'},
  {id:'engine',name:'추진 이상 가정',description:'3단 연소 이상으로 목표에 못 미치는 가상 상황'},
];
export const NURI_ISSUES = {
  hold:{label:'카운트다운 보류',title:'발사 준비를 잠시 멈춥니다',detail:'발사 전 점검을 위해 카운트다운을 보류한 가상 상황',phases:['ready','countdown'],kind:'hold'},
  abort:{label:'발사 취소',title:'발사를 중단합니다',detail:'이륙 전 발사를 취소한 가상 상황',phases:['ready','countdown'],kind:'fatal'},
  ignition:{label:'점화 이상',title:'점화 상태에 이상 발생',detail:'정상 이륙으로 이어지지 않는 가상 상황',phases:['countdown'],kind:'fatal'},
  thrust:{label:'추진 이상',title:'추진력이 충분하지 않다면',detail:'정상 경로를 계속할 수 없는 가상 상황 · 궤적 예측 아님',phases:['ascent','upper'],kind:'fatal'},
  separation:{label:'단 분리 실패',title:'다음 단계로 넘어가지 못하면',detail:'단이 붙어 있어 정상 비행을 이어갈 수 없는 가상 상황',phases:['stage1','stage2'],kind:'fatal'},
  nextEngine:{label:'다음 단 점화 실패',title:'분리 뒤 엔진이 켜지지 않으면',detail:'단 분리와 엔진 점화는 서로 다른 확인 항목입니다',phases:['stage1','stage2'],kind:'fatal'},
  fairing:{label:'페어링 분리 이상',title:'보호 덮개가 남아 있다면',detail:'분리되지 않은 덮개 때문에 정상 위성 투입이 어려운 가상 상황',phases:['fairing'],kind:'fatal'},
  orbit:{label:'목표 궤도 미달',title:'높이에 도달해도 끝이 아닙니다',detail:'궤도에 필요한 속도를 얻지 못한 가상 상황',phases:['orbit'],kind:'fatal'},
  payload:{label:'이 위성 사출 실패',title:'이 위성은 분리되지 않았습니다',detail:'개별 위성의 사출 실패 · 다른 위성 분리와 별도로 처리',phases:['primary','cubes'],kind:'payload'},
  delay:{label:'이 위성 분리 지연',title:'위성 분리를 기다립니다',detail:'분리 동작이 지연된 가상 상황 · 실패 판정과 구별',phases:['primary','cubes'],kind:'hold'},
  unknown:{label:'상태 확인 대기',title:'상태 확인을 기다립니다',detail:'확인되지 않았다는 이유만으로 실패로 판단하지 않습니다',phases:['ascent','stage1','fairing','stage2','upper','orbit','primary','cubes'],kind:'hold'},
  contact:{label:'교신 확인 대기',title:'위성 교신은 별도로 확인',detail:'분리가 끝나도 교신 확인은 별도의 과정입니다',phases:['summary'],kind:'contact'},
};
const nuriCopy = value => JSON.parse(JSON.stringify(value));
export const nuriClamp = (value,a=0,b=1) => Math.min(b,Math.max(a,value));
export const nuriSmooth = value => {const v=nuriClamp(value);return v*v*(3-2*v);};

export function createNuriMission(preset='nominal') {
  return {phase:0,p:0,status:'waiting',auto:false,rate:1,preset:NURI_PRESETS.some(s=>s.id===preset)?preset:'nominal',issue:null,failure:null,failedSatellites:[],events:[],custom:false,presetApplied:false,clock:0,serial:0};
}
export function nuriCurrentSatellite(s) {
  return s.phase===8?0:Math.min(7,Math.floor(s.p*7)+1);
}
export function nuriAvailableIssues(s) {
  if(s.failure||s.status==='hold'||(s.status==='finished'&&s.phase!==10))return [];
  return Object.entries(NURI_ISSUES).filter(([id,issue])=>issue.phases.includes(NURI_PHASES[s.phase].id)&&
    !(['separation','nextEngine','fairing'].includes(id)&&s.p>.78)&&
    !(issue.kind==='payload'&&(s.p>=1||s.failedSatellites.includes(nuriCurrentSatellite(s)))))
    .map(([id,issue])=>({id,...issue}));
}
export function nuriApplyIssue(input,id,{historical=false}={}) {
  const s=nuriCopy(input),issue=NURI_ISSUES[id];
  if(!issue||!nuriAvailableIssues(s).some(x=>x.id===id))return s;
  s.auto=false;s.custom ||= !historical;
  const entry={id,phase:s.phase,p:s.p,satellite:null,historical};
  if(issue.kind==='payload') {
    entry.satellite=nuriCurrentSatellite(s);
    if(!s.failedSatellites.includes(entry.satellite))s.failedSatellites.push(entry.satellite);
    s.status='running';s.issue=null;
  } else if(issue.kind==='fatal') {
    s.failure={id,phase:s.phase,p:s.p};s.issue=id;s.status='failed';
  } else if(issue.kind==='hold') {s.issue=id;s.status='hold';}
  else {s.issue=id;s.status='waiting';}
  s.events.push(entry);s.serial++;return s;
}
export function nuriDispatch(input,command) {
  let s=nuriCopy(input);
  if(command.type==='reset')return createNuriMission(command.preset??s.preset);
  if(command.type==='preset')return createNuriMission(command.id);
  if(command.type==='rate'){s.rate=nuriClamp(Number(command.value)||1,.25,4);return s;}
  if(command.type==='issue')return nuriApplyIssue(s,command.id);
  if(command.type==='goto') {
    const index=typeof command.phase==='number'?command.phase:NURI_PHASES.findIndex(x=>x.id===command.phase);
    if(index<0||index>=NURI_PHASES.length)return s;
    // Moving to a chapter means replaying its baseline. No invisible failures survive a seek.
    s=createNuriMission(s.preset);s.phase=index;s.p=command.end?1:0;s.rate=input.rate;
    if(s.preset==='historical'&&(index===10||(index===9&&command.end))) {s.failedSatellites=[3];s.presetApplied=true;}
    if(s.preset==='engine'&&(index>6||(index===6&&command.end))) {s.phase=6;s.p=.5;s=nuriApplyIssue(s,'thrust');s.presetApplied=true;}
    return s;
  }
  if(command.type==='replay')return nuriDispatch(s,{type:'goto',phase:s.phase});
  if(command.type==='pause') {if(s.status==='running')s.status='paused';else if(s.status==='paused')s.status='running';return s;}
  if(command.type==='runAll') {if(s.failure)return s;s.auto=true;command={type:'next'};}
  if(command.type==='next') {
    if(s.failure||s.status==='finished')return s;
    if(s.status==='hold'){s.issue=null;s.status='running';if(s.phase===0)s.phase=1;else if(s.p>=1&&s.phase<10){s.phase++;s.p=0;}return s;}
    if(s.status==='running')return s;
    if(s.phase===0){s.phase=1;s.p=0;}
    else if(s.p>=1){if(s.phase===10){s.status='finished';return s;}s.phase++;s.p=0;}
    s.issue=null;s.status='running';return s;
  }
  return s;
}
export function nuriTick(input,seconds) {
  let s=nuriCopy(input);if(s.status!=='running')return s;
  let remaining=Math.max(0,Number(seconds)||0)*s.rate;
  while(remaining>0&&s.status==='running') {
    const phase=NURI_PHASES[s.phase];if(!phase.duration)break;
    let boundary=1;
    const scheduled=!s.presetApplied&&((s.preset==='historical'&&s.phase===9)||(s.preset==='engine'&&s.phase===6));
    if(scheduled)boundary=s.preset==='historical'?2.1/7:.5;
    const amount=Math.min(remaining,Math.max(0,boundary-s.p)*phase.duration);
    s.p=nuriClamp(s.p+amount/phase.duration);s.clock+=amount;remaining-=amount;
    if(scheduled&&s.p>=boundary-1e-8) {
      const auto=s.auto;s.presetApplied=true;
      s=nuriApplyIssue(s,s.preset==='historical'?'payload':'thrust',{historical:s.preset==='historical'});
      if(s.preset==='historical')s.auto=auto;
      continue;
    }
    if(s.p>=1-1e-8) {s.p=1;if(s.phase===10){s.status='finished';s.auto=false;}
      else if(s.auto){s.phase++;s.p=0;}else s.status='waiting';}
    else break;
  }
  return s;
}
export function nuriView(s) {
  const phase=NURI_PHASES[s.phase],p=s.p;
  const time=s.phase===0?-10:phase.from+(phase.to-phase.from)*p;
  const stage1=s.phase>3?1:s.phase===3?nuriSmooth((p-.16)/.6):0;
  const fairing=s.phase>4?1:s.phase===4?nuriSmooth((p-.35)/.58):0;
  const stage2=s.phase>5?1:s.phase===5?nuriSmooth((p-.25)/.62):0;
  const primary=s.phase>8?1:s.phase===8?nuriSmooth((p-.24)/.66):0;
  const satellites=Array.from({length:8},(_,i)=> {
    if(s.failedSatellites.includes(i))return {id:i,state:'failed',separation:0};
    const separation=i===0?primary:s.phase>9?1:s.phase===9?nuriSmooth((p*7-(i-1)-.15)/.8):0;
    return {id:i,state:separation>=1?'separated':separation>0?'separating':'attached',separation};
  });
  let engine=0,engineStrength=0;
  if(s.phase===1){engine=1;engineStrength=nuriSmooth((p-.86)/.14);}
  if(s.phase===2){engine=1;engineStrength=1;}
  if(s.phase===3){engine=p<.2?1:p>.7?2:0;engineStrength=p<.2?1-nuriSmooth(p/.16):nuriSmooth((p-.7)/.18);}
  if(s.phase===4){engine=2;engineStrength=1;}
  if(s.phase===5){engine=p<.2?2:p>.8?3:0;engineStrength=p<.2?1-nuriSmooth(p/.17):nuriSmooth((p-.8)/.17);}
  if(s.phase===6){engine=3;engineStrength=1;}
  if(s.phase===7){engine=3;engineStrength=1-nuriSmooth(p/.22);}
  if(engineStrength===0)engine=0;
  let v={...s,time,phaseData:phase,stage1,fairing,stage2,satellites,engine,engineStrength};
  if(s.failure) {
    v.engine=0;v.engineStrength=0;
    if(s.failure.id==='separation') {if(s.phase===3)v.stage1=0;else v.stage2=0;}
    if(s.failure.id==='nextEngine'){if(s.phase===3)v.stage1=1;else v.stage2=1;}
    if(s.failure.id==='fairing')v.fairing=0;
  }
  const deployed=satellites.filter(x=>x.state==='separated').length;
  const historical=s.preset==='historical'&&!s.custom;
  v.provenance=s.custom||s.preset==='engine'?'가상 상황 · 실제 발사 상태 아님':historical?'3차 사출 사례 · 재구성':'3차 발사 계획 · 과정 재구성';
  v.title=phase.headline;v.detail=phase.detail;v.condition=s.status==='running'?'과정 설명':s.status==='paused'?'장면 정지':'과정 설명';
  if(s.issue) {const issue=NURI_ISSUES[s.issue];v.title=issue.title;v.detail=issue.detail;v.condition=issue.kind==='fatal'?'임무 중단 가정':issue.kind==='contact'?'교신 별도 확인':'확인 대기';}
  if(s.phase===9&&s.failedSatellites.length){v.title=historical?'한 위성은 떠나지 못했습니다':'위성별 결과는 다를 수 있습니다';v.detail=historical?'도요샛 3호 사출관 미개방 · 다른 위성 분리와 별개':'사출 실패 위성을 남겨 두고 나머지 분리를 이어갑니다';v.condition=historical?'공개 분석 사례':'부분 실패 가정';}
  if(s.phase===10&&!s.issue){v.title=s.failedSatellites.length?'발사 성공과 위성 분리는 별개':'각자의 궤도에서 시작되는 임무';v.detail=s.failedSatellites.length?'발사체 비행 정상 · 일부 위성 미분리 · 교신 별도 확인':'위성 분리 이후의 작동·교신은 별도로 확인합니다';v.condition=s.failedSatellites.length?'부분 사출 결과':'정상 과정 설명';}
  v.deployed=deployed;v.failed=s.failedSatellites.length;v.targetVelocity=s.phase>=6&&!s.failure?'7.58':null;
  return v;
}
