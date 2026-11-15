// Illustrative terrain and city: no surveyed DEM, historical footprint, or hydraulic model.
// Correct drainage topology: Gagyeong -> Seoknam -> Miho; Musim -> Miho separately.
export default function createFloodFilm(graphic) {
  const T = THREE;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  let disposed = false, visible = false, raf = 0, previous = 0, lastPaint = 0;
  let stage = 0, elapsed = 0, filmTime = 0, transition = 1, settings = {}, lastStep;
  const duration = 90, units = [], timings = [], stepIds = CHAPTERS.map(c => c.id);
  const clamp = (n,a,b) => Math.max(a,Math.min(b,Number.isFinite(+n)?+n:a));
  const lerp = (a,b,t) => a+(b-a)*t;
  const smooth = t => t*t*(3-2*t);
  let seed = 20170716;
  const random = () => ((seed = (Math.imul(1664525,seed)+1013904223)>>>0) / 4294967296);
  const rivers = [
    {name:'미호천',width:6.8,points:[[-97,-47],[-73,-51],[-46,-56],[-25,-60],[3,-58],[30,-64],[66,-65],[95,-62]]},
    {name:'무심천',width:3.4,points:[[39,75],[37,57],[30,41],[31,22],[27,4],[21,-14],[20,-34],[3,-58]]},
    {name:'석남천',width:1.7,points:[[-56,75],[-54,54],[-48,39],[-43,23],[-38,8],[-35,-5],[-33,-21],[-39,-40],[-46,-56]]},
    {name:'가경천',width:1.3,points:[[-13,74],[-17,55],[-23,36],[-27,17],[-26,3],[-30,-10],[-33,-21]]}
  ];
  const paths = rivers.map(r => ({...r,curve:new T.CatmullRomCurve3(r.points.map(([x,z])=>new T.Vector3(x,0,z)))}));
  paths.forEach(p => p.samples=p.curve.getPoints(170));
  function segmentDistance(x,z,a,b) {
    const dx=b.x-a.x,dz=b.z-a.z,t=clamp(((x-a.x)*dx+(z-a.z)*dz)/(dx*dx+dz*dz),0,1);
    return Math.hypot(x-a.x-t*dx,z-a.z-t*dz);
  }
  function riverDistance(x,z) {
    let distance=1000;
    for(const p of paths) for(let i=1;i<p.samples.length;i++) distance=Math.min(distance,segmentDistance(x,z,p.samples[i-1],p.samples[i])-p.width*.5);
    return distance;
  }
  const elevationCache=new Map();
  function terrain(x,z) {
    const key=x.toFixed(2)+','+z.toFixed(2);
    if(elevationCache.has(key))return elevationCache.get(key);
    const hill = Math.pow(Math.max(0,(x-43)/52),1.7)*18 + Math.pow(Math.max(0,(-x-65)/35),1.8)*8;
    const edge = Math.pow(Math.max(0,(z-44)/40),2)*3;
    const ripple=.18*Math.sin(x*.22)*Math.cos(z*.17)+.10*Math.sin(x*.7+z*.4);
    const low = 1.1+.65*Math.min(1,Math.abs(x+30)/47)+.26*Math.cos(z*.05);
    const d=riverDistance(x,z),cut=1.85*(1-smooth(clamp((d+1.2)/3,0,1)));
    const h=low+hill+edge+ripple-cut;
    elevationCache.set(key,h);return h;
  }
  function make(target) {
    seed=20170716;
    const root=target.root, shell=root.querySelector('.flood-film'), canvas=root.querySelector('canvas');
    const assets=new Set(), geometries=new Set(), materials=new Set();
    const G=g=>(geometries.add(g),g), M=m=>(materials.add(m),m);
    let renderer;
    try { renderer=new T.WebGLRenderer({canvas,antialias:true,alpha:false,powerPreference:'high-performance'}); }
    catch(error){shell.querySelector('.render-notice').hidden=false;throw error;}
    renderer.setPixelRatio(1); renderer.setSize(1920,1080,false);
    renderer.outputColorSpace=T.SRGBColorSpace;renderer.toneMapping=T.ACESFilmicToneMapping;renderer.toneMappingExposure=1.1;
    renderer.shadowMap.enabled=true;renderer.shadowMap.type=T.PCFSoftShadowMap;renderer.shadowMap.autoUpdate=false;
    const scene=new T.Scene();scene.background=new T.Color('#36566e');scene.fog=new T.FogExp2('#36566e',.0034);
    const camera=new T.PerspectiveCamera(42,1920/1080,.2,600);
    camera.setViewOffset(1920,1080,265,-85,1920,1080);
    const eye=new T.Vector3(...CHAPTERS[0].eye),aim=new T.Vector3(...CHAPTERS[0].aim),fromEye=eye.clone(),fromAim=aim.clone();
    const hemi=new T.HemisphereLight('#cbdce2','#3b4035',2.3);scene.add(hemi);
    const sun=new T.DirectionalLight('#fff1d6',2.5);sun.position.set(-65,110,55);sun.castShadow=true;
    Object.assign(sun.shadow.camera,{left:-100,right:100,top:95,bottom:-95,near:1,far:260});
    sun.shadow.mapSize.set(2048,2048);sun.shadow.bias=-.0002;sun.shadow.normalBias=.08;scene.add(sun);
    scene.add(new T.DirectionalLight('#8ab0ce',.55));
    const box=G(new T.BoxGeometry(1,1,1));
    function mesh(g,m,x=0,y=0,z=0,sx=1,sy=1,sz=1) {const o=new T.Mesh(g,m);o.position.set(x,y,z);o.scale.set(sx,sy,sz);scene.add(o);return o;}
    function texture(w,h,paint) {const c=document.createElement('canvas');c.width=w;c.height=h;paint(c.getContext('2d'),w,h);const t=new T.CanvasTexture(c);t.colorSpace=T.SRGBColorSpace;assets.add(t);return t;}
    const facade=texture(128,256,(ctx,w,h)=>{
      ctx.fillStyle='#b5b9b7';ctx.fillRect(0,0,w,h);
      for(let y=3;y<h;y+=15){ctx.fillStyle='#929c9d';ctx.fillRect(0,y,w,1);for(let x=7;x<w;x+=18){const r=random();ctx.fillStyle=r>.94?'#bbc7b9':r>.55?'#52707b':'#405966';ctx.fillRect(x,y+3,9,8);ctx.fillStyle='#c2c9c6';ctx.fillRect(x+1,y+10,9,1);}}
    });
    const roofTex=texture(128,128,(ctx,w,h)=>{ctx.fillStyle='#a3ada8';ctx.fillRect(0,0,w,h);for(let i=0;i<600;i++){ctx.fillStyle=random()>.5?'#acb5b0':'#969f99';ctx.fillRect(random()*w,random()*h,2,2);}ctx.strokeStyle='#d2d9d2';ctx.lineWidth=5;ctx.strokeRect(3,3,122,122);});
    const groundTex=texture(512,512,(ctx,w,h)=>{ctx.fillStyle='#83908a';ctx.fillRect(0,0,w,h);for(let i=0;i<25000;i++){ctx.fillStyle=random()>.5?'#6d756249':'#516a6545';const s=random()*4+1;ctx.fillRect(random()*w,random()*h,s,s);}});
    groundTex.wrapS=groundTex.wrapT=T.RepeatWrapping;groundTex.repeat.set(8,8);
    const terrainGeo=G(new T.PlaneGeometry(200,160,140,112));terrainGeo.rotateX(-Math.PI/2);
    const pos=terrainGeo.attributes.position,colors=[];
    for(let i=0;i<pos.count;i++){const x=pos.getX(i),z=pos.getZ(i),h=terrain(x,z);pos.setY(i,h);const color=new T.Color(h>5?'#74896e':h<.5?'#626c5c':'#b2b5a4');colors.push(color.r,color.g,color.b);}
    terrainGeo.setAttribute('color',new T.Float32BufferAttribute(colors,3));terrainGeo.computeVertexNormals();
    const terrainMesh=mesh(terrainGeo,M(new T.MeshStandardMaterial({map:groundTex,vertexColors:true,roughness:.97})));terrainMesh.receiveShadow=true;
    // Dark cut edge below the landscape makes the city readable as a reconstruction.
    mesh(box,M(new T.MeshStandardMaterial({color:'#263f53',roughness:1})),0,-2,0,200,3,160);
    const asphalt=M(new T.MeshStandardMaterial({color:'#637781',roughness:.58,metalness:.08}));
    const curb=M(new T.MeshStandardMaterial({color:'#9ca99f',roughness:.9}));
    const roadLines=[],roads=[];
    const xs=[-63,-51,-39,-27,-15,-3,9,21,45],zs=[-43,-31,-19,-7,5,17,29,41,53];
    function road(x1,z1,x2,z2,width){const dist=Math.hypot(x2-x1,z2-z1),n=Math.ceil(dist/3),v=[],idx=[];for(let i=0;i<=n;i++){const t=i/n,x=lerp(x1,x2,t),z=lerp(z1,z2,t),nx=-(z2-z1)/dist*width/2,nz=(x2-x1)/dist*width/2;for(const sign of [-1,1])v.push(x+nx*sign,Math.max(.3,terrain(x+nx*sign,z+nz*sign))+.035,z+nz*sign);if(i<n){const a=i*2;idx.push(a,a+2,a+1,a+1,a+2,a+3);}if(i%3===0&&i<n&&riverDistance(x,z)>3){const t2=Math.min(1,t+1.0/dist),xb=lerp(x1,x2,t2),zb=lerp(z1,z2,t2);roadLines.push(x,terrain(x,z)+.065,z,xb,terrain(xb,zb)+.065,zb);}}const g=G(new T.BufferGeometry());g.setAttribute('position',new T.Float32BufferAttribute(v,3));g.setIndex(idx);g.computeVertexNormals();mesh(g,asphalt).receiveShadow=true;roads.push({x1,z1,x2,z2,width});}
    for(const x of xs)road(x,-53,x,64,x===-27||x===9?2.4:1.5);
    for(const z of zs)road(-73,z,52,z,z===-19||z===17?2.6:1.4);
    const lineGeo=G(new T.BufferGeometry());lineGeo.setAttribute('position',new T.Float32BufferAttribute(roadLines,3));scene.add(new T.LineSegments(lineGeo,M(new T.LineBasicMaterial({color:'#c4baa2',transparent:true,opacity:.48}))));
    const wall=M(new T.MeshStandardMaterial({map:facade,color:'#e0e7e9',roughness:.7,metalness:.14}));
    const roof=M(new T.MeshStandardMaterial({map:roofTex,roughness:.86,color:'#aeb8b1'}));
    const bodyMaterials=[wall,wall,roof,roof,wall,wall];
    const buildingData=[],roofData=[],acData=[],dummy=new T.Object3D();
    for(let x=-69;x<48;x+=3.1)for(let z=-48;z<58;z+=3.15){
      const px=x+(random()-.5)*1.1,pz=z+(random()-.5)*1.1;
      if(xs.some(v=>Math.abs(v-px)<1.9)||zs.some(v=>Math.abs(v-pz)<1.9)||riverDistance(px,pz)<2.2)continue;
      if(Math.hypot((px+17)*.75,pz+25)<7)continue;
      const w=1.2+random()*1.15,d=1.35+random()*.9;
      const tall=random()>.86,h=tall?6+random()*8:1.5+random()*3.8,ground=terrain(px,pz);
      buildingData.push({x:px,y:ground+h/2,z:pz,w,h,d,c:new T.Color().setHSL(.11+random()*.07,.04+random()*.08,.64+random()*.22)});
      roofData.push({x:px,y:ground+h+.1,z:pz,w:w*1.035,h:.17,d:d*1.035,c:new T.Color().setHSL(random()>.65?.4:.08,.06+random()*.15,.56+random()*.2)});
      if(random()>.3)acData.push({x:px+.15,y:ground+h+.35,z:pz,w:w*.32,h:.45,d:d*.36});
    }
    function instances(g,m,data,cast=false){const o=new T.InstancedMesh(g,m,data.length);data.forEach((b,i)=>{dummy.position.set(b.x,b.y,b.z);dummy.rotation.set(0,b.r||0,0);dummy.scale.set(b.w,b.h,b.d);dummy.updateMatrix();o.setMatrixAt(i,dummy.matrix);if(b.c)o.setColorAt(i,b.c);});o.instanceMatrix.needsUpdate=true;o.castShadow=cast;o.receiveShadow=true;scene.add(o);return o;}
    instances(box,bodyMaterials,buildingData,true);instances(box,roof,roofData);instances(box,M(new T.MeshStandardMaterial({color:'#606c6a',roughness:.8})),acData);
    // Recognizable urban anchors, deliberately generic rather than surveyed landmark replicas.
    const landmark=mesh(box,bodyMaterials,-17,3.6,-25,12,5.4,8);landmark.castShadow=true;
    mesh(box,roof,-17,6.5,-25,12.4,.4,8.4);
    const trees=[],trunks=[];
    for(let i=0;i<630;i++){let x=random()*185-92,z=random()*142-71;if(riverDistance(x,z)<3.2)continue;if(x<47&&x>-68&&random()>.18)continue;if(xs.some(v=>Math.abs(x-v)<1.7)||zs.some(v=>Math.abs(z-v)<1.5))continue;const h=.7+random()*1.1,y=terrain(x,z);trees.push({x,y:y+h+1,z,w:h,h:h*1.2,d:h,c:new T.Color().setHSL(.24+random()*.07,.12+random()*.15,.22+random()*.1)});trunks.push({x,y:y+.6,z,w:.14,h:1.2,d:.14});}
    instances(G(new T.IcosahedronGeometry(1,1)),M(new T.MeshStandardMaterial({color:'#8a9a78',roughness:1})),trees);instances(box,M(new T.MeshStandardMaterial({color:'#5c6053'})),trunks);
    // Cars provide a familiar scale; they remain stationary as flood water rises.
    const cars=[],cabs=[];
    for(let i=0;i<130;i++){const x=xs[Math.floor(random()*xs.length)]+.48,z=random()*93-42;if(riverDistance(x,z)<3)continue;const y=terrain(x,z)+.2;cars.push({x,y,z,w:.45,h:.3,d:.9,c:new T.Color().setHSL(random(),.12,.4+random()*.35)});cabs.push({x,y:y+.23,z:z-.05,w:.37,h:.23,d:.42});}
    instances(box,M(new T.MeshStandardMaterial({color:'#dde5e5',roughness:.25,metalness:.4})),cars);instances(box,M(new T.MeshStandardMaterial({color:'#31444e',roughness:.22,metalness:.3})),cabs);
    const waterUniforms={uTime:{value:0},uLevel:{value:.15},uDepth:{value:0},uFlood:{value:0},uOpacity:{value:1}};
    const waterMaterial=M(new T.ShaderMaterial({uniforms:waterUniforms,side:T.DoubleSide,transparent:false,
      vertexShader:`attribute float aGround; varying vec3 vWorld; varying float vGround; uniform float uLevel; uniform float uTime;
        void main(){vec3 p=position;p.y=uLevel+.027*sin(p.x*1.2+uTime*1.6)+.018*cos(p.z*1.7-uTime*1.4);vGround=aGround;vWorld=p;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,
      fragmentShader:`precision highp float;varying vec3 vWorld;varying float vGround;uniform float uTime;uniform float uLevel;uniform float uDepth;
        float hash(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}
        float noise(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(hash(i),hash(i+vec2(1,0)),f.x),mix(hash(i+vec2(0,1)),hash(i+vec2(1,1)),f.x),f.y);}
        float surface(vec2 p){return noise(p*.8+vec2(uTime*.13,-uTime*.25))*.65+noise(p*2.4-vec2(uTime*.2,uTime*.35))*.25+sin(p.x*4.+p.y*2.+uTime*1.8)*.04;}
        void main(){float depth=uLevel-vGround;if(depth<.025)discard;vec2 p=vWorld.xz;float a=surface(p),b=surface(p+vec2(.17,0.)),c=surface(p+vec2(0.,.17));
        vec3 n=normalize(vec3((a-b)*1.5,1.,(a-c)*1.5));vec3 view=normalize(cameraPosition-vWorld);float fres=pow(1.-max(dot(n,view),0.),3.);float shine=pow(max(dot(reflect(-normalize(vec3(-.3,1.,.5)),n),view),0.),90.);
        vec3 shallow=vec3(.09,.26,.34),deep=vec3(.035,.14,.23);vec3 col=mix(shallow,deep,clamp(depth/2.,0.,1.));col=mix(col,vec3(.16,.22,.25),fres*.30);col+=shine*.12+(a-.45)*.014;
        float foam=(1.-smoothstep(.02,.16,depth))*noise(p*5.-uTime*.3);col+=foam*.06;
        vec3 blue=mix(vec3(.12,.38,.49),vec3(.009,.045,.16),clamp(depth/2.6,0.,1.));col=mix(col,blue+(a-.45)*.014,uDepth*.95);
        gl_FragColor=vec4(col,1.); #include <tonemapping_fragment>\n #include <colorspace_fragment>\n}`.replace(' #include','\n #include')
    }));
    function ribbon(p,width){const v=[],ground=[],idx=[];for(let i=0;i<=180;i++){const t=i/180,point=p.curve.getPoint(t),tangent=p.curve.getTangent(t),nx=-tangent.z,nz=tangent.x;for(const sign of [-1,1]){const x=point.x+nx*width/2*sign,z=point.z+nz*width/2*sign;v.push(x,0,z);ground.push(terrain(x,z));}if(i<180){const a=i*2;idx.push(a,a+1,a+2,a+1,a+3,a+2);}}const g=G(new T.BufferGeometry());g.setAttribute('position',new T.Float32BufferAttribute(v,3));g.setAttribute('aGround',new T.Float32BufferAttribute(ground,1));g.setIndex(idx);return mesh(g,waterMaterial);}
    paths.forEach(p=>ribbon(p,p.width+1.2));
    const floodGeo=G(new T.PlaneGeometry(74,104,100,130));floodGeo.rotateX(-Math.PI/2);floodGeo.translate(-30,0,3);
    const fp=floodGeo.attributes.position,fg=[];
    for(let i=0;i<fp.count;i++){const x=fp.getX(i),z=fp.getZ(i);const edge=Math.max(0,Math.pow((x+30)/38,4)+Math.pow((z-2)/56,6)-.65)*13;fg.push(terrain(x,z)+edge);}
    floodGeo.setAttribute('aGround',new T.Float32BufferAttribute(fg,1));
    const floodMaterial=M(waterMaterial.clone());floodMaterial.uniforms={...waterUniforms,uLevel:{value:.1}};
    const flood=mesh(floodGeo,floodMaterial);flood.visible=false;
    // A separate visible bridge deck prevents roads from looking like dams across rivers.
    const bridgeMat=M(new T.MeshStandardMaterial({color:'#8f9d9b',roughness:.65}));
    const bridgeRails=[];
    for(const [x,z,w] of [[29,29,8],[26,5,8],[19,-19,8],[-35,-19,6],[-40,5,6],[-27,17,5]]){
      mesh(box,bridgeMat,x,2.2,z,w,.35,2.1).castShadow=true;
      for(const zz of [z-1,z+1]){mesh(box,curb,x,2.7,zz,w,.14,.1);for(let dx=-w/2;dx<w/2;dx+=1)bridgeRails.push({x:x+dx,y:2.45,z:zz,w:.07,h:.5,d:.07});}
    }
    instances(box,bridgeMat,bridgeRails);
    // Sparse contour geometry, only shown in the wide geographic chapter or depth view.
    const contourVertices=[];
    for(const level of [1.1,1.5,2,3,5,8,12,16])for(let x=-96;x<98;x+=2)for(let z=-76;z<78;z+=2){
      const corners=[[x,z],[x+2,z],[x+2,z+2],[x,z+2]],cross=[];
      for(let k=0;k<4;k++){const a=corners[k],b=corners[(k+1)%4],ha=terrain(...a),hb=terrain(...b);if((ha<level)!==(hb<level)){const t=(level-ha)/(hb-ha);cross.push([lerp(a[0],b[0],t),level+.055,lerp(a[1],b[1],t)]);}}
      for(let i=0;i+1<cross.length;i+=2)contourVertices.push(...cross[i],...cross[i+1]);
    }
    const cg=G(new T.BufferGeometry());cg.setAttribute('position',new T.Float32BufferAttribute(contourVertices,3));
    const contours=new T.LineSegments(cg,M(new T.LineBasicMaterial({color:'#a3c8c7',transparent:true,opacity:.16,depthWrite:false})));scene.add(contours);
    // GPU rain: no per-frame allocations or CPU particle movement.
    const rainVertices=[],rainSeeds=[],rainTips=[];
    for(let i=0;i<2600;i++){const x=random()*190-95,y=random()*70,z=random()*160-80;rainVertices.push(x,y,z,x,y,z);rainSeeds.push(i/2600,i/2600);rainTips.push(0,1);}
    const rg=G(new T.BufferGeometry());rg.setAttribute('position',new T.Float32BufferAttribute(rainVertices,3));rg.setAttribute('aSeed',new T.Float32BufferAttribute(rainSeeds,1));rg.setAttribute('aTip',new T.Float32BufferAttribute(rainTips,1));
    const rainUniforms={uTime:{value:0},uRain:{value:.2}};
    const rain=new T.LineSegments(rg,M(new T.ShaderMaterial({uniforms:rainUniforms,transparent:true,depthWrite:false,vertexShader:`attribute float aSeed;attribute float aTip;uniform float uTime;varying float vSeed;void main(){vec3 p=position;p.y=mod(p.y-uTime*24.,70.)-aTip*1.4;p.x+=p.y*.12;vSeed=aSeed;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}`,fragmentShader:`varying float vSeed;uniform float uRain;void main(){if(vSeed>uRain)discard;gl_FragColor=vec4(.73,.84,.88,.15+uRain*.12);}`})));rain.frustumCulled=false;scene.add(rain);
    const tags=[
      {text:'무심천',sub:'미호천으로 합류',pos:[29,2,17],scenes:[0,1,2,4]},
      {text:'석남천',sub:'범람·제방 유실',pos:[-39,2,-3],scenes:[0,2,4],hot:true},
      {text:'가경천',sub:'석남천으로 합류',pos:[-24,2,32],scenes:[0,2,4]},
      {text:'복대동',sub:'저지대 침수',pos:[-22,3,-8],scenes:[2,3],hot:true},
      {text:'가경동',sub:'도로·지하 공간 피해',pos:[-36,3,26],scenes:[3],hot:true},
      {text:'서청주 사거리 일대',sub:'도심 도로 통제',pos:[-35,3,-25],scenes:[1,3],hot:true},
      {text:'미호천',sub:'현재 명칭 · 미호강',pos:[-13,2,-59],scenes:[0,4]},
    ].map(tag=>{const el=document.createElement('div');el.className='map-tag'+(tag.hot?' hot':'');const b=document.createElement('span'),small=document.createElement('small');b.textContent=tag.text;small.textContent=tag.sub;el.append(b,small);shell.querySelector('.scene-tags').append(el);return {...tag,el,point:new T.Vector3(...tag.pos)};});
    const projected=new T.Vector3();
    let localStage=-1,water=.15,floodLevel=.1,rainLevel=.2,quality='높음',contextLost=false;
    function setStage(index,immediate=false){localStage=index;fromEye.copy(eye);fromAim.copy(aim);if(immediate){eye.set(...CHAPTERS[index].eye);aim.set(...CHAPTERS[index].aim);}const c=CHAPTERS[index];
      shell.dataset.stage=c.id;shell.querySelector('.chapter-number').textContent=String(index+1).padStart(2,'0');shell.querySelector('.chapter-time').textContent=c.time;shell.querySelector('.chapter-title').innerHTML=c.title;shell.querySelector('.chapter-copy').innerHTML=c.copy;shell.querySelector('.stat-value').textContent=c.value;shell.querySelector('.stat-value').style.fontSize=index===3?'82px':'';shell.querySelector('.stat-unit').textContent=c.unit;shell.querySelector('.stat-label').textContent=c.metric;shell.querySelector('.causal-index').textContent='피해 전개 · '+String(index+1).padStart(2,'0');shell.querySelector('.causal-text').textContent=c.cause;
      [...shell.querySelectorAll('.chapter-track span')].forEach((el,i)=>{el.className=i===index?'active':i<index?'past':'';});
      for(const tag of tags){tag.el.querySelector('small').textContent=index===0&&tag.text==='석남천'?'미호천으로 합류':tag.sub;tag.el.classList.toggle('hot',tag.hot&&index>0);}
    }
    function paint(dt,t,immediate=false){
      if(contextLost||disposed)return;
      const c=CHAPTERS[stage];if(localStage!==stage)setStage(stage,immediate||reduced);
      const k=reduced||immediate?1:smooth(transition);
      eye.set(lerp(fromEye.x,c.eye[0],k),lerp(fromEye.y,c.eye[1],k),lerp(fromEye.z,c.eye[2],k));aim.set(lerp(fromAim.x,c.aim[0],k),lerp(fromAim.y,c.aim[1],k),lerp(fromAim.z,c.aim[2],k));
      camera.position.copy(eye);if(settings.motion!==false&&!reduced){camera.position.x+=Math.sin(t*.1)*.6;camera.position.y+=Math.sin(t*.08)*.25;}camera.lookAt(aim);camera.updateMatrixWorld();
      const adapt=immediate||reduced?1:1-Math.exp(-dt*1.4);
      water=lerp(water,.2+c.flood*.95+(stage===1?.55:0),adapt);floodLevel=lerp(floodLevel,.1+c.flood*2.8,adapt);rainLevel=lerp(rainLevel,c.rain,adapt);
      waterUniforms.uTime.value=t;waterUniforms.uLevel.value=water;waterUniforms.uDepth.value=settings.depthView?1:0;floodMaterial.uniforms.uLevel.value=floodLevel;flood.visible=floodLevel>.2;
      rainUniforms.uTime.value=t;rainUniforms.uRain.value=rainLevel;contours.visible=stage===0||!!settings.depthView;
      const recover=stage===4?1:0;scene.fog.color.set(recover?'#688596':'#36566e');scene.background.copy(scene.fog.color);sun.intensity=recover?3.5:stage===1?2.7:3.1;
      if(quality!==settings.quality){quality=settings.quality||'높음';renderer.setSize(quality==='가벼움'?1280:1920,quality==='가벼움'?720:1080,false);renderer.shadowMap.enabled=quality!=='가벼움';renderer.shadowMap.needsUpdate=true;}
      shell.dataset.depth=String(!!settings.depthView);shell.querySelector('.film-progress i').style.width=((settings.autoPlay?filmTime/duration:(stage+1)/5)*100)+'%';
      const occupied=[],leaders=shell.querySelector('.tag-leaders');leaders.replaceChildren();
      for(const tag of tags){
        projected.copy(tag.point).project(camera);
        const ax=(projected.x*.5+.5)*1920,ay=(-projected.y*.5+.5)*1080;
        const show=settings.labels!==false&&tag.scenes.includes(stage)&&projected.z<1&&ax>25&&ax<1370&&ay>210&&ay<825;
        tag.el.hidden=!show;if(!show)continue;
        const w=tag.el.offsetWidth,h=tag.el.offsetHeight;
        const bx=clamp(ax,w/2+60,1330-w/2),by=clamp(ay-45,310+h,750);
        const candidates=[[bx,by],[bx,by-135],[bx,by+135],[bx-280,by],[bx+280,by],[240,390],[670,390],[1100,390],[260,730],[720,730],[1110,730]];
        let chosen;
        for(let [x,y] of candidates){x=clamp(x,w/2+60,1330-w/2);y=clamp(y,290+h,755);const r={x:x-w/2,y:y-h,w,h};
          if(!occupied.some(q=>r.x<q.x+q.w+18&&r.x+r.w+18>q.x&&r.y<q.y+q.h+18&&r.y+r.h+18>q.y)){chosen={x,y,r};break;}}
        if(!chosen){tag.el.hidden=true;continue;}
        tag.el.style.left=chosen.x+'px';tag.el.style.top=chosen.y+'px';occupied.push(chosen.r);
        const line=document.createElementNS('http://www.w3.org/2000/svg','path');line.setAttribute('d',`M${chosen.x},${chosen.y} L${ax},${ay}`);line.setAttribute('stroke',tag.hot?'#ffc289':'#9cddff');line.setAttribute('stroke-width','3');line.setAttribute('fill','none');leaders.append(line);
        const dot=document.createElementNS('http://www.w3.org/2000/svg','circle');dot.setAttribute('cx',ax);dot.setAttribute('cy',ay);dot.setAttribute('r','5');dot.setAttribute('fill',tag.hot?'#ffa55b':'#8dd8ff');leaders.append(dot);
      }
      renderer.render(scene,camera);canvas.dataset.rendered='true';canvas.dataset.frame=String(Math.round(t*1000));canvas.dataset.camera=eye.toArray().map(v=>v.toFixed(2)).join(',');canvas.dataset.moving=String(transition<1);canvas.dataset.calls=String(renderer.info.render.calls);canvas.dataset.triangles=String(renderer.info.render.triangles);canvas.dataset.water=floodLevel.toFixed(4);
    }
    function lost(event){event.preventDefault();contextLost=true;shell.querySelector('.render-notice').hidden=false;}
    function restored(){contextLost=false;shell.querySelector('.render-notice').hidden=true;renderer.shadowMap.needsUpdate=true;paint(0,elapsed,true);}
    canvas.addEventListener('webglcontextlost',lost);canvas.addEventListener('webglcontextrestored',restored);
    renderer.shadowMap.needsUpdate=true;
    return {shell,canvas,setStage,paint,stats:()=>({buildings:buildingData.length,trees:trees.length,rainSegments:2600,calls:renderer.info.render.calls,triangles:renderer.info.render.triangles,geometries:renderer.info.memory.geometries,textures:renderer.info.memory.textures,contextLost}),dispose(){canvas.removeEventListener('webglcontextlost',lost);canvas.removeEventListener('webglcontextrestored',restored);for(const g of geometries)g.dispose();for(const m of materials)m.dispose();for(const t of assets)t.dispose();sun.shadow.dispose();renderer.dispose();renderer.forceContextLoss();}};
  }
  for(const target of graphic.targets)units.push(make(target));
  function change(index,immediate=false){stage=clamp(index,0,4);transition=immediate||reduced?1:0;for(const u of units)u.setStage(stage,immediate);}
  function sync(ctx,immediate=false){const old=settings;settings={quality:'높음',labels:true,motion:true,autoPlay:false,depthView:false,...ctx.data};let index=stepIds.indexOf(ctx.step);const field=CHAPTERS.findIndex(c=>c.label===settings.sceneStage);if(field>=0)index=field;if(index<0)index=0;
    if(old.sceneStage!==settings.sceneStage||lastStep!==ctx.step||immediate){change(index,immediate);filmTime=stage*18;}
    lastStep=ctx.step;
    if(!old.autoPlay&&settings.autoPlay)filmTime=stage*18;
    if(reduced)settings.autoPlay=false;
    for(const u of units)u.paint(1/30,elapsed,immediate);
  }
  function tick(now){if(disposed||!visible)return;raf=requestAnimationFrame(tick);const dt=Math.min(.1,(now-previous)/1000||0);previous=now;
    if(now-lastPaint<1000/30)return;
    // Derive the story and camera clock from monotonic wall time. Capping this delta
    // stretches a 90-second film on slower GPUs and is unnecessary for analytic effects.
    const frameDt=(now-lastPaint)/1000||1/30;lastPaint=now;
    const playing=settings.motion!==false&&!reduced;
    if(playing){elapsed+=frameDt;if(settings.autoPlay){filmTime=Math.min(duration,filmTime+frameDt);const index=Math.min(4,Math.floor(filmTime/18));if(index!==stage)change(index);if(filmTime>=duration){settings.autoPlay=false;settings.motion=false;for(const u of units)u.shell.dataset.ended='true';}}}
    if(playing||transition<1){transition=Math.min(1,transition+frameDt/2.8);const start=performance.now();for(const u of units)u.paint(frameDt,elapsed);timings.push(performance.now()-start);if(timings.length>180)timings.shift();}
  }
  function start(){if(visible||disposed)return;visible=true;previous=performance.now();lastPaint=previous;raf=requestAnimationFrame(tick);}
  function stop(){visible=false;cancelAnimationFrame(raf);raf=0;}
  const hooks={
    prepare(ctx){sync(ctx,true);for(const u of units)u.shell.style.opacity='0';},
    settle(ctx){sync(ctx,true);for(const u of units)u.shell.style.opacity='1';start();},
    show(ctx){sync(ctx,true);for(const u of units)u.shell.style.opacity='1';start();},
    update(ctx){sync(ctx);},goto(ctx){sync(ctx);start();},
    out(){stop();for(const u of units)u.shell.style.opacity='0';},
    dispose(){if(disposed)return;stop();disposed=true;for(const u of units)u.dispose();},
    inspect(){return {stage:CHAPTERS[stage].id,elapsed,filmTime,visible,disposed,reduced,transition,stats:units.map(u=>u.stats()),cpuRenderMs:timings.length?timings.reduce((a,b)=>a+b,0)/timings.length:0};},
    seek(seconds){filmTime=clamp(seconds,0,duration);change(Math.min(4,Math.floor(filmTime/18)),true);for(const u of units)u.paint(1,elapsed,true);}
  };
  return hooks;
}
