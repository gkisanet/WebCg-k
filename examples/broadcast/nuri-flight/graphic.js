// Renderer adapter: the same mission model drives standalone controls and the WebCG runtime.
export default async function createNuriGraphic(graphic) {
  await document.fonts.load('700 64px "Nuri Sans"');
  const earthImage=new Image();earthImage.src=NURI_EARTH_DATA;await earthImage.decode();
  let mission=createNuriMission(),settings={},visible=true,disposed=false,raf=0,last=0,effectTime=0;
  let motion=true,follower=null,lastNotification=0;const listeners=new Set(),units=[];
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches;
  const clockText=t=>{const a=Math.abs(Math.round(t));return `T${t<0?'−':'+'}${String(Math.floor(a/60)).padStart(2,'0')}:${String(a%60).padStart(2,'0')}`;};
  for(const target of graphic.targets){
    const root=target.root.querySelector('.nuri');if(!root)continue;
    const scale=Math.min(target.width/1920,target.height/1080);root.style.transform=`scale(${scale})`;
    const elements=Object.fromEntries([...root.querySelectorAll('[data-role]')].map(el=>[el.dataset.role,el]));
    let art;try{art=createNuriScene(THREE,root.querySelector('canvas'),earthImage);}catch(error){root.querySelector('.render-fallback').hidden=false;root.dataset.renderError=String(error.message);}
    units.push({root,elements,art});
  }
  function paint(){
    let display=mission,displayEffects=effectTime;
    if(follower){const elapsed=motion&&!reduced?(performance.now()-follower.received)/1000:0;display=nuriTick(mission,Math.min(elapsed,.25));if(!['paused','hold','failed'].includes(mission.status))displayEffects+=Math.min(elapsed,.25);}
    const v=nuriView(display);
    for(const unit of units){const {root,elements:e,art}=unit;root.dataset.shot=nuriCameraCue(v.phase,v.p).shot;
      const set=(name,value)=>{if(e[name]&&e[name].textContent!==String(value))e[name].textContent=String(value);};
      root.dataset.phase=NURI_PHASES[v.phase].id;root.dataset.status=v.status;root.dataset.failedPayload=String(v.failed>0);root.dataset.snapshot=JSON.stringify(display);
      const headlines=['누리호, 우주로','발사 카운트다운','구름을 넘어 우주로','1단 분리','페어링 분리','2단 분리','3단 엔진 연소','목표 궤도 접근','주위성 분리','큐브위성 순차 분리','전체 궤도 보기'];
      const issueHeadlines={hold:'카운트다운 보류',abort:'발사 취소',ignition:'점화 이상',thrust:'추진 이상',separation:'단 분리 실패',nextEngine:'다음 단 점화 실패',fairing:'페어링 분리 이상',orbit:'목표 궤도 미달',payload:'일부 위성 미분리',delay:'위성 분리 지연',unknown:'상태 확인 대기',contact:'교신은 별도 확인'};
      const detail=v.detail.replace(' · 궤적 예측 아님','').replace(' · 실패 판정과 구별','');
      set('provenance',v.custom||v.preset==='engine'?'가상 상황 · 과정 재구성':v.preset==='historical'?'3차 사출 사례 · 재구성':'3차 발사 계획 · 재구성');
      set('condition',v.condition==='과정 설명'?'':v.condition);set('headline',issueHeadlines[v.issue]??(v.failed&&v.phase>=9?'일부 위성 미분리':headlines[v.phase]));set('detail',detail);
      set('visual-label',v.failure?'정상 경로 중단':v.status==='hold'?'현재 상태 확인 대기':v.phase===10?'전체 궤도 · 비례 축약':v.phaseData.name);
      set('countdown',v.phase===1&&!v.failure?Math.max(0,Math.ceil(10*(1-v.p))):'');
      if(v.phase===10){set('metric1-label','위성 분리');set('metric1',`${v.deployed} / 8`);set('metric1-unit','');set('metric2-label','목표 궤도');set('metric2','550');set('metric2-unit','km');}
      else{
        set('metric1-label',v.targetVelocity?'목표 투입 속도':v.phase>=6?'비행 과정':'재구성 시간');set('metric1',v.targetVelocity?'7.58':v.phase>=6?'진행 중단':clockText(v.time));set('metric1-unit',v.targetVelocity?'km/s':'');
        set('metric2-label',v.phase>=6?'목표 고도':v.phase===2?'다음 분리 고도':'단계 기준 고도');set('metric2',v.phaseData.alt==='0 → 64.5'?'64.5':v.phaseData.alt);set('metric2-unit',v.phaseData.alt==='지상'?'':'km');
      }
      e.headline.style.fontSize='46px';if(e.headline.scrollWidth>464)e.headline.style.fontSize='42px';
      e.detail.style.fontSize='27px';if(e.detail.scrollHeight>67)e.detail.style.fontSize='25px';
      art?.render(v,displayEffects);
    }
    const now=performance.now();if(now-lastNotification>80){lastNotification=now;listeners.forEach(fn=>fn(snapshot()));}
  }
  function snapshot(){return {mission:JSON.parse(JSON.stringify(mission)),effectTime,motion,visible,reduced};}
  function loop(now){raf=0;if(disposed||!visible)return;const dt=last?Math.max(0,(now-last)/1000):0;last=now;
    if(motion&&!reduced&&!follower){mission=nuriTick(mission,dt);if(!['paused','hold','failed'].includes(mission.status))effectTime+=dt;}
    paint();if(motion&&!reduced||follower)raf=requestAnimationFrame(loop);
  }
  function schedule(){if(disposed)return;last=0;if(!raf&&visible&&(motion&&!reduced||follower))raf=requestAnimationFrame(loop);}
  function dispatch(command){
    if(disposed)return snapshot();follower=null;mission=nuriDispatch(mission,command);
    if(command.type==='reset'||command.type==='goto'||command.type==='preset'||command.type==='replay')effectTime=0;
    if(reduced&&mission.status==='running')mission=nuriTick({...mission,auto:false},NURI_PHASES[mission.phase].duration+1);
    paint();schedule();return snapshot();
  }
  function replace(snapshotValue){
    if(!snapshotValue?.mission)return;const m=snapshotValue.mission;
    if(!Number.isInteger(m.phase)||m.phase<0||m.phase>=NURI_PHASES.length||!Number.isFinite(m.p)||m.p<0||m.p>1||!Array.isArray(m.failedSatellites)||!Array.isArray(m.events))return;
    mission=JSON.parse(JSON.stringify(m));effectTime=Number(snapshotValue.effectTime)||0;motion=!!snapshotValue.motion;visible=!!snapshotValue.visible;
    follower={received:performance.now()};units.forEach(u=>u.root.style.opacity=visible?'1':'0');paint();schedule();
  }
  const api={dispatch,snapshot,replace,setDiagnostic(mode){units.forEach(u=>u.art?.setDiagnostic(mode));},subscribe(fn){listeners.add(fn);return()=>listeners.delete(fn);},phases:NURI_PHASES,presets:NURI_PRESETS,issues:()=>nuriAvailableIssues(mission),view:()=>nuriView(mission),setMotion(value){motion=!!value;if(!motion){cancelAnimationFrame(raf);raf=0;}paint();schedule();}};
  units.forEach(u=>u.root.nuri=api);
  function apply(context={},settle=false){
    const data=context.data??{},previous=settings;settings={...settings,...data};
    const preset=NURI_PRESETS.find(x=>x.name===settings.scenario||x.id===settings.scenario)?.id;
    if(preset&&preset!==mission.preset)mission=createNuriMission(preset);
    const selected=NURI_PHASES.find(x=>x.name===settings.sceneStage||x.id===settings.sceneStage)?.id;
    if(selected&&settings.sceneStage!==previous.sceneStage)mission=nuriDispatch(mission,{type:'goto',phase:selected});
    if(typeof settings.motion==='boolean')motion=settings.motion;
    if(Number.isFinite(settings.playbackRate))mission=nuriDispatch(mission,{type:'rate',value:settings.playbackRate});
    if(settle){const phase=NURI_PHASES.some(x=>x.id===context.step)?context.step:selected??NURI_PHASES[mission.phase].id;mission=nuriDispatch(mission,{type:'goto',phase,end:phase!=='ready'});}
    if(!settle&&previous.commandSerial!==undefined&&settings.commandSerial!==previous.commandSerial){
      const actions={'정상 진행':{type:'next'},'정지 / 재생':{type:'pause'},'현재 장면 다시보기':{type:'replay'},'전체 자동 설명':{type:'runAll'},'이상 상황 적용':{type:'issue',id:Object.entries(NURI_ISSUES).find(([,x])=>x.label===settings.issue)?.[0]}};
      mission=nuriDispatch(mission,actions[settings.action]??{type:'next'});
    }
    if(reduced&&mission.status==='running')mission=nuriTick({...mission,auto:false},NURI_PHASES[mission.phase].duration+1);
    paint();schedule();
  }
  paint();schedule();
  return {
    prepare(context){apply(context);},
    show(context){visible=true;units.forEach(u=>u.root.style.opacity='1');apply(context);},
    update(context){apply(context);},
    goto(context){mission=nuriDispatch(mission,{type:'goto',phase:context.step});effectTime=0;apply({...context,data:{...context.data,sceneStage:NURI_PHASES[mission.phase].name}});if(mission.phase>0)dispatch({type:'next'});},
    settle(context){visible=true;units.forEach(u=>u.root.style.opacity='1');apply(context,true);},
    out(){visible=false;cancelAnimationFrame(raf);raf=0;units.forEach(u=>u.root.style.opacity='0');listeners.forEach(fn=>fn(snapshot()));},
    dispose(){disposed=true;cancelAnimationFrame(raf);raf=0;listeners.clear();units.forEach(u=>{u.art?.dispose();delete u.root.nuri;});},
  };
}
