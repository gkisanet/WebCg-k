// Self-contained, photo-referenced reconstruction; not a georeferenced satellite map.
export default (graphic) => {
  const {Scene,Color,WebGLRenderer,PerspectiveCamera,Group,Mesh,BoxGeometry,CylinderGeometry,SphereGeometry,
    PlaneGeometry,BufferGeometry,Float32BufferAttribute,InstancedBufferAttribute,MeshStandardMaterial,
    MeshBasicMaterial,ShaderMaterial,HemisphereLight,DirectionalLight,PointLight,InstancedMesh,Object3D,
    Vector3,CatmullRomCurve3,Line,LineSegments,LineBasicMaterial,LineDashedMaterial,CanvasTexture,
    NormalBlending,DoubleSide,SRGBColorSpace,ACESFilmicToneMapping}=THREE;
  let settings={},stage='overview',running=false,disposed=false,raf=0,elapsed=0,last=0,lastPaint=0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)').matches,units=[];
  const clamp=(v,lo,hi)=>Math.max(lo,Math.min(hi,Number(v)));
  const stageInfo={overview:['01','밀집 주거지 화재','밀집 주거지 · 연소 확대'],wind:['02','바람과 연기 확산','바람의 영향 · 주변 지역 확산'],response:['03','공중·지상 진화','헬기 투하 · 진화 구역']};
  const sceneIds={'밀집 주거지 화재':'overview','바람과 연기 확산':'wind','헬기·지상 진화':'response'};
  const cameraViews={overview:{eye:[21,18,26],aim:[0,1.2,0],fov:40},wind:{eye:[5,32,21],aim:[0,1.8,-1],fov:44},response:{eye:[-22,17,25],aim:[0,1.8,0],fov:42}};
  function make(target){
    const root=target.root,overlay=root.querySelector('.guryong-overlay'),canvas=root.querySelector('canvas');
    const width=Math.round(target.width*.59),height=Math.round(target.height*.63);
    const renderer=new WebGLRenderer({canvas,alpha:true,antialias:true,premultipliedAlpha:true,powerPreference:'high-performance'});
    // Bound the internal resolution independently of the desktop's Retina/4K DPR.
    const rasterScale=Math.min(1,960/width);
    renderer.setPixelRatio(1);renderer.setSize(Math.round(width*rasterScale),Math.round(height*rasterScale),false);renderer.setClearColor(0x000000,0);
    renderer.outputColorSpace=SRGBColorSpace;renderer.toneMapping=ACESFilmicToneMapping;renderer.toneMappingExposure=1.05;
    const scene=new Scene(),camera=new PerspectiveCamera(43,width/height,.5,180),cameraAim=new Vector3(0,1.2,0);
    camera.position.set(...cameraViews.overview.eye);camera.lookAt(cameraAim);let cameraMove=null;
    const destinationEye=new Vector3(),destinationAim=new Vector3();
    function frameCamera(now){if(!cameraMove)return;const p=Math.min(1,(now-cameraMove.started)/1850),e=p*p*(3-2*p);camera.position.lerpVectors(cameraMove.eye,destinationEye,e);cameraAim.lerpVectors(cameraMove.aim,destinationAim,e);camera.fov=cameraMove.fov+(cameraMove.view.fov-cameraMove.fov)*e;camera.lookAt(cameraAim);camera.updateProjectionMatrix();if(p===1)cameraMove=null;}
    scene.add(new HemisphereLight(0xb2c3cd,0x363026,2.1));
    const key=new DirectionalLight(0xe8e1cf,2.5);key.position.set(-22,30,14);scene.add(key);
    const rim=new DirectionalLight(0x9aafc1,.65);rim.position.set(16,10,-20);scene.add(rim);
    const emberLight=new PointLight(0xff5d16,23,12,1.7);emberLight.position.set(4,2,-2);scene.add(emberLight);
    const geometries=new Set(),materials=new Set(),textures=new Set();
    const geo=g=>(geometries.add(g),g),mat=m=>(materials.add(m),m),texture=c=>{const t=new CanvasTexture(c);t.colorSpace=SRGBColorSpace;t.anisotropy=Math.min(2,renderer.capabilities.getMaxAnisotropy());textures.add(t);return t;};
    const standard=(c,extra={})=>mat(new MeshStandardMaterial({color:c,roughness:.93,metalness:.04,...extra}));
    const basic=(c,extra={})=>mat(new MeshBasicMaterial({color:c,...extra}));
    const box=geo(new BoxGeometry(1,1,1)),dummy=new Object3D();
    const addBox=(parent,m,x,y,z,w,h,d,rz=0)=>{const mesh=new Mesh(box,m);mesh.position.set(x,y,z);mesh.scale.set(w,h,d);mesh.rotation.z=rz;parent.add(mesh);return mesh;};
    const stamp=(mesh,i,x,y,z,w,h,d,angle=0)=>{dummy.position.set(x,y,z);dummy.rotation.set(0,angle,0);dummy.scale.set(w,h,d);dummy.updateMatrix();mesh.setMatrixAt(i,dummy.matrix);};
    let seed=723451;const random=()=>{seed=(seed*1664525+1013904223)>>>0;return seed/4294967296;};
    const elevation=(x,z)=>.03+Math.max(0,-z-2)*.027+Math.max(0,Math.abs(x)-12)*.035;
    const homes=[];
    for(let row=0;row<15;row++){
      const z=-10+row*1.34;
      for(let x=-14+random()*.8;x<14;){
        const w=.85+random()*1.35,d=1.05+random()*.75,bx=x+w*.5,bz=z+Math.sin(x*.24)*.75+(random()-.5)*.42;const angle=bx< -4?.19+Math.sin(row*.5)*.1:bx>6?-.25+Math.cos(row*.4)*.1:-.12; x+=w+.025+random()*.06;
        const roadZ=2.5-.62*bx+Math.sin(bx*.25)*1.1;
        if(Math.abs(bz-roadZ)<.72||Math.pow(bx/15.5,2)+Math.pow(bz/12,2)>1.05)continue;
        const scorched=Math.hypot((bx-4)/1.3,bz+3)<3.8;
        homes.push({x:bx,z:bz,w,d,h:scorched?.18+random()*.25:.28+random()*.35,angle,roof:Math.floor(random()*8),scorched,base:elevation(bx,bz)});
      }
    }
    const surfaces=createGuryongSurfaces(random,homes),village=new Group();scene.add(village);
    // A raised architectural plinth makes the reconstruction read as a studio object.
    const plinth=standard(0x213e52,{roughness:.38,metalness:.38});
    addBox(village,plinth,0,-.62,0,32,1.05,24);
    const edge=basic(0x559abb),hotEdge=basic(0xf59b61);
    for(const z of [-12,12])addBox(village,edge,0,-.06,z,32,.07,.09);
    for(const x of [-16,16])addBox(village,edge,x,-.06,0,.09,.07,24);
    addBox(village,hotEdge,7,-.06,12,11,.1,.12);

    const floorGeo=geo(new PlaneGeometry(38,29,38,29));floorGeo.rotateX(-Math.PI/2);
    const pos=floorGeo.attributes.position;for(let i=0;i<pos.count;i++)pos.setY(i,elevation(pos.getX(i),pos.getZ(i))-.04);floorGeo.computeVertexNormals();
    const groundMaterial=basic(0xffffff,{map:texture(surfaces.ground),transparent:true,opacity:.88,depthWrite:false});
    const floor=new Mesh(floorGeo,groundMaterial);floor.renderOrder=-2;village.add(floor);
    // Surface lighting is baked into shared textures plus a cheap per-vertex directional term.
    // Only moving appliances use PBR; hundreds of static roof fragments avoid per-pixel lights.
    function atlasMaterial(map){const m=basic(0xffffff,{map:texture(map)});m.onBeforeCompile=shader=>{
      shader.vertexShader='attribute float aTile;varying float vBakedLight;\n'+shader.vertexShader;
      shader.vertexShader=shader.vertexShader.replace('#include <uv_vertex>','#include <uv_vertex>\nvMapUv=(vMapUv+vec2(mod(aTile,4.),floor(aTile/4.)))/vec2(4.,2.);vBakedLight=.55+.5*max(0.,dot(normalize(mat3(instanceMatrix)*normal),normalize(vec3(-.5,.85,.35))));');
      shader.fragmentShader='varying float vBakedLight;\n'+shader.fragmentShader;
      shader.fragmentShader=shader.fragmentShader.replace('#include <color_fragment>','#include <color_fragment>\ndiffuseColor.rgb*=vBakedLight;');
    };m.customProgramCacheKey=()=> 'guryong-baked-atlas-v1';return m;}
    const wallGeo=geo(box.clone()),roofGeo=geo(new BoxGeometry(1,.045,1,1,1,2));
    const roofPos=roofGeo.attributes.position;for(let i=0;i<roofPos.count;i++)roofPos.setY(i,roofPos.getY(i)+Math.max(0,1-Math.abs(roofPos.getZ(i)*2))*.08);roofGeo.computeVertexNormals();
    const tiles=homes.map(b=>b.roof);wallGeo.setAttribute('aTile',new InstancedBufferAttribute(new Float32Array(tiles),1));roofGeo.setAttribute('aTile',new InstancedBufferAttribute(new Float32Array(tiles),1));
    const walls=new InstancedMesh(wallGeo,atlasMaterial(surfaces.wall),homes.length),roofs=new InstancedMesh(roofGeo,atlasMaterial(surfaces.roof),homes.length);village.add(walls,roofs);
    const detailPlane=geo(new PlaneGeometry(1,1));detailPlane.rotateX(-Math.PI/2);
    const patches=new InstancedMesh(detailPlane,basic(0xffffff),homes.length*2);village.add(patches);
    const debris=new InstancedMesh(detailPlane,basic(0x37362e),homes.length*2);village.add(debris);
    homes.forEach((b,i)=>{
      stamp(walls,i,b.x,b.base+b.h/2,b.z,b.w,b.h,b.d,b.angle);walls.setColorAt(i,new Color(b.scorched?0x4a4439:0xa3a49c));
      stamp(roofs,i,b.x,b.base+b.h+.025,b.z,b.w+.06,1,b.d+.07,b.angle);roofs.setColorAt(i,new Color(b.scorched?0x393b36:[0xd1d2cf,0xb9bfbd,0xc7c4bd,0xa1aaa9][i%4]));
      for(let j=0;j<2;j++){
        const px=b.x+(random()-.5)*b.w*.6,pz=b.z+(random()-.5)*b.d*.6;
        stamp(patches,i*2+j,px,b.base+b.h+.11,pz,.2+random()*.45,.008,.2+random()*.4,b.angle);
        patches.setColorAt(i*2+j,new Color(b.scorched?0x282e2b:[0x7e817c,0x9b9d96,0x657371,0x827b74,0xa7a49c][Math.floor(random()*5)]));
        stamp(debris,i*2+j,b.x+(random()-.5)*b.w,b.base+b.h+.125,b.z+(random()-.5)*b.d,.015,.03,.24+random()*.5,b.angle+random());
      }
    });
    // Sparse winter branches add scale without high-poly or animated trees.
    const branches=[];for(let i=0;i<64;i++){
      const a=random()*Math.PI*2,x=Math.cos(a)*(13.5+random()*2),z=Math.sin(a)*(10.5+random()*1.5),y=elevation(x,z),h=.75+random()*1.3;
      branches.push(x,y,z,x+.08,y+h,z);
      for(let k=0;k<4;k++){const t=.3+random()*.6;branches.push(x+.08*t,y+h*t,z,x+(random()-.5)*1.1,y+h*t+.35,z+(random()-.5)*1.1);}
    }
    const treeGeo=geo(new BufferGeometry());treeGeo.setAttribute('position',new Float32BufferAttribute(branches,3));village.add(new LineSegments(treeGeo,mat(new LineBasicMaterial({color:0x59584a,transparent:true,opacity:.7}))));
    const fireCenters=[[1.2,-4.2],[2.5,-3],[4,-2.6],[5.1,-1],[6,-3.6],[3.8,-5],[1.3,-1.2]];
    // One instanced draw for smoke, and one for fire.
    const particleVertex=`attribute vec4 aParticle;varying vec2 vUv;varying float vAge;uniform float uTime,uWind;void main(){vUv=uv;float age=fract(aParticle.z+uTime*aParticle.w);vAge=age;vec3 center=instanceMatrix[3].xyz;float drift=(1.+uWind*5.)*age*age;center+=vec3(drift,age*10.,-drift*.65);vec4 mv=modelViewMatrix*vec4(center,1.);float angle=aParticle.x+uTime*.035;mat2 spin=mat2(cos(angle),-sin(angle),sin(angle),cos(angle));mv.xy+=spin*position.xy*(aParticle.y+age*6.);gl_Position=projectionMatrix*mv;}`;
    const smokeGeo=geo(new PlaneGeometry(1,1)),particleData=[];
    for(let i=0;i<72;i++)particleData.push(random()*6.28,1.3+random(),random(),.025+random()*.022);
    smokeGeo.setAttribute('aParticle',new InstancedBufferAttribute(new Float32Array(particleData),4));
    const smokeTexture=texture(surfaces.smoke);smokeTexture.colorSpace='';
    const smokeUniforms={uTime:{value:0},uWind:{value:.55},uOpacity:{value:.62},uTexture:{value:smokeTexture}};
    const smokeMaterial=mat(new ShaderMaterial({transparent:true,depthWrite:false,forceSinglePass:true,side:DoubleSide,blending:NormalBlending,uniforms:smokeUniforms,vertexShader:particleVertex,
      fragmentShader:`varying vec2 vUv;varying float vAge;uniform sampler2D uTexture;uniform float uOpacity;void main(){vec4 s=texture2D(uTexture,vUv);float fade=smoothstep(0.,.12,vAge)*(1.-smoothstep(.65,1.,vAge));vec3 dark=mix(vec3(.11,.105,.092),vec3(.145,.16,.17),vAge);vec3 lit=mix(vec3(.46,.43,.37),vec3(.47,.49,.49),vAge);vec3 c=mix(dark,lit,s.r*s.r);c+=vec3(.18,.055,.005)*pow(1.-vAge,5.);gl_FragColor=vec4(c,s.a*fade*uOpacity*1.35);}` }));
    const smoke=new InstancedMesh(smokeGeo,smokeMaterial,72);smoke.frustumCulled=false;smoke.renderOrder=3;village.add(smoke);
    for(let i=0;i<72;i++){const b=fireCenters[i%7];stamp(smoke,i,b[0]+(random()-.5)*1.5,1.1,b[1]+(random()-.5)*1.3,1,1,1);}
    const fireGeo=geo(new PlaneGeometry(1,1)),phases=[];for(let i=0;i<42;i++)phases.push(random()*12);
    fireGeo.setAttribute('aPhase',new InstancedBufferAttribute(new Float32Array(phases),1));
    const fireUniforms={uTime:{value:0},uWind:{value:.55},uGain:{value:1}};
    const fireMaterial=mat(new ShaderMaterial({transparent:true,depthWrite:false,forceSinglePass:true,side:DoubleSide,uniforms:fireUniforms,
      vertexShader:`attribute float aPhase;varying vec2 vUv;varying float vPhase;void main(){vUv=uv;vPhase=aPhase;gl_Position=projectionMatrix*modelViewMatrix*instanceMatrix*vec4(position,1.);}`,
      fragmentShader:`varying vec2 vUv;varying float vPhase;uniform float uTime,uWind,uGain;float h(vec2 p){return fract(sin(dot(p,vec2(127.1,311.7)))*43758.5453);}float n(vec2 p){vec2 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);return mix(mix(h(i),h(i+vec2(1,0)),f.x),mix(h(i+vec2(0,1)),h(i+vec2(1,1)),f.x),f.y);}float fb(vec2 p){return n(p)*.57+n(p*2.1+2.)*.28+n(p*4.2)*.15;}void main(){float t=uTime*1.7+vPhase;vec2 p=vUv;float turbulent=fb(vec2(p.x*4.,p.y*4.-t));float core=.5+uWind*p.y*.18+sin(p.y*9.-t)*.06;float width=(1.-p.y)*.42;float shape=width-abs(p.x-core)+(turbulent-.5)*.52;float alpha=smoothstep(-.055,.11,shape)*smoothstep(0.,.12,p.y)*(1.-smoothstep(.75,1.,p.y));float heat=clamp((1.-p.y)*.82+turbulent*.35,0.,1.);vec3 c=mix(vec3(.65,.055,.008),vec3(1.,.37,.035),smoothstep(.25,.8,heat));c=mix(c,vec3(1.,.83,.36),smoothstep(.78,1.,heat));gl_FragColor=vec4(c,alpha*uGain*.92);}` }));
    const flames=new InstancedMesh(fireGeo,fireMaterial,42),fires=[];flames.frustumCulled=false;flames.renderOrder=1;village.add(flames);
    for(let i=0;i<42;i++){const b=fireCenters[i%7],h=.8+random()*2.25;fires.push({x:b[0]+(random()-.5)*1.8,z:b[1]+(random()-.5)*1.4,h,w:.7+random()*.95,phase:random()*6.28});}
    const windGroup=new Group();scene.add(windGroup);
    for(let k=0;k<2;k++){const c=new CatmullRomCurve3([new Vector3(-4,5+k,-5-k),new Vector3(2,6+k,-6-k),new Vector3(9,7+k,-8-k)]);const m=mat(new LineDashedMaterial({color:0xa9c7cc,transparent:true,opacity:.5,dashSize:.65,gapSize:.5}));const line=new Line(geo(new BufferGeometry().setFromPoints(c.getPoints(30))),m);line.computeLineDistances();windGroup.add(line);const arrow=new Mesh(geo(new CylinderGeometry(0,.14,.45,3)),basic(0xb6d3d4));arrow.position.copy(c.getPoint(1));arrow.quaternion.setFromUnitVectors(new Vector3(0,1,0),c.getTangent(1).normalize());windGroup.add(arrow);}
    const responseGroup=new Group();scene.add(responseGroup);
    const ringUniforms={uTime:{value:0}};
    const ringMat=mat(new ShaderMaterial({transparent:true,depthWrite:false,depthTest:false,side:DoubleSide,uniforms:ringUniforms,vertexShader:`varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}`,fragmentShader:`varying vec2 vUv;uniform float uTime;void main(){float r=length(vUv-.5)*2.;float wave=fract(uTime*.23);float rim=1.-smoothstep(.006,.018,abs(r-.79));float pulse=(1.-smoothstep(.012,.09,abs(r-wave*.82)))*(1.-wave);float a=(rim*.24+pulse*.18)*smoothstep(1.,.9,r);gl_FragColor=vec4(.5,.72,.76,a);}`}));
    const ring=new Mesh(geo(new PlaneGeometry(21,18)),ringMat);ring.rotation.x=-Math.PI/2;ring.position.set(1,.13,-.3);ring.renderOrder=4;responseGroup.add(ring);
    const flight=new CatmullRomCurve3([new Vector3(-12,8,-2),new Vector3(-7,10,-5),new Vector3(0,10,-2),new Vector3(7,9,2),new Vector3(9,8,6),new Vector3(1,8,8),new Vector3(-9,8,5)],true,'catmullrom',.5);
    const pathMat=mat(new LineDashedMaterial({color:0x9bbcc4,transparent:true,opacity:.4,dashSize:.28,gapSize:.38}));
    const path=new Line(geo(new BufferGeometry().setFromPoints(flight.getPoints(170))),pathMat);path.computeLineDistances();responseGroup.add(path);
    const heli=new Group();responseGroup.add(heli);heli.scale.setScalar(.7);const red=standard(0x9b3c2b),white=standard(0xdbe3df),glass=standard(0x193747,{metalness:.5,roughness:.24}),dark=standard(0x364b56);
    const cabin=new Mesh(geo(new SphereGeometry(.55,16,10)),red);cabin.scale.set(1.75,.95,1);heli.add(cabin);const cockpit=new Mesh(geo(new SphereGeometry(.49,12,8)),glass);cockpit.scale.set(1,.83,.94);cockpit.position.set(.63,.08,0);heli.add(cockpit);
    addBox(heli,white,-1.05,.12,0,1.5,.16,.19,.09);addBox(heli,red,-1.86,.43,0,.35,.85,.1,.27);addBox(heli,white,-1.55,.17,0,.4,.07,.95);
    addBox(heli,dark,0,.63,0,.07,.45,.07);const rotor=new Group();rotor.position.y=.86;heli.add(rotor);addBox(rotor,dark,0,0,0,3.8,.035,.12);addBox(rotor,dark,0,0,0,.12,.035,3.8);
    for(const z of [-.4,.4]){addBox(heli,dark,.0,-.57,z,1.45,.055,.055);addBox(heli,dark,-.3,-.42,z,.045,.3,.045);addBox(heli,dark,.45,-.42,z,.045,.3,.045)}
    const bucket=new Mesh(geo(new CylinderGeometry(.2,.15,.31,10)),red);bucket.position.set(0,-1.75,0);heli.add(bucket);const wire=new Line(geo(new BufferGeometry().setFromPoints([new Vector3(0,-.5,0),new Vector3(0,-1.6,0)])),mat(new LineBasicMaterial({color:0xbacbd1})));heli.add(wire);
    const waterMat=basic(0x9de7fa,{transparent:true,opacity:.55,depthWrite:false});const water=new InstancedMesh(geo(new SphereGeometry(1,4,3)),waterMat,95);responseGroup.add(water);
    // Two fire appliances along the access lane give the diorama a readable scale.
    for(const x of [-11,-8.7]){const truck=new Group();truck.position.set(x,.1,7);truck.scale.setScalar(.65);village.add(truck);addBox(truck,red,0,.38,0,1.5,.65,.63);addBox(truck,white,.48,.8,0,.46,.18,.65);addBox(truck,glass,.68,.53,0,.04,.32,.5);addBox(truck,basic(0xabc6ce),.35,.91,0,.28,.05,.33);for(const tx of [-.48,.5])for(const z of [-.34,.34]){const wh=new Mesh(geo(new CylinderGeometry(.18,.18,.09,8)),dark);wh.rotation.x=Math.PI/2;wh.position.set(tx,.18,z);truck.add(wh)}}

    const leaderRoot=overlay.querySelector('.callout-leaders'),projectedPoint=new Vector3();
    const callouts=[['.label-buildings',[-7,1,2],['overview','wind'],'#b8e4f5'],['.label-fire',[4,1.5,-3],['overview'],'#ffae72'],['.label-wind',[7,7,-6],['wind'],'#8edff5'],['.label-air',null,['response'],'#8edff5']].map(([selector,anchor,scenes,color])=>{
      const path=document.createElementNS('http://www.w3.org/2000/svg','path'),dot=document.createElementNS('http://www.w3.org/2000/svg','circle');
      path.setAttribute('stroke',color);path.setAttribute('stroke-width','3');path.setAttribute('fill','none');dot.setAttribute('fill',color);dot.setAttribute('r','5');leaderRoot.append(path,dot);return {label:overlay.querySelector(selector),anchor,scenes,path,dot};
    });
    function updateCallouts(){camera.updateMatrixWorld();for(const c of callouts){
      const show=c.scenes.includes(stage);c.path.style.display=c.dot.style.display=show?'':'none';if(!show)continue;
      if(c.anchor)projectedPoint.set(...c.anchor);else projectedPoint.copy(heli.position);projectedPoint.project(camera);
      const x=1920*(.4+(projectedPoint.x*.5+.5)*.59),y=1080*(.24+(-projectedPoint.y*.5+.5)*.63);
      const label=c.label,lx=label.offsetLeft,ly=label.offsetTop,w=label.offsetWidth,h=label.offsetHeight;
      const sx=Math.max(lx+20,Math.min(lx+w-20,x)),sy=y<ly?ly:ly+h;
      c.path.setAttribute('d',`M${sx},${sy} L${sx},${sy+(y<ly?-18:18)} L${x},${y}`);c.dot.setAttribute('cx',x);c.dot.setAttribute('cy',y);
    }}
    const unit={root,overlay,renderer,camera,groundMaterial,cameraStage:null,cameraMoving:()=>!!cameraMove,
      settleCamera(){if(cameraMove){camera.position.copy(destinationEye);cameraAim.copy(destinationAim);camera.fov=cameraMove.view.fov;camera.lookAt(cameraAim);camera.updateProjectionMatrix();cameraMove=null;}},
      selectCamera(id){if(this.cameraStage===id)return;const first=this.cameraStage===null;this.cameraStage=id;const view=cameraViews[id];destinationEye.set(...view.eye);destinationAim.set(...view.aim);cameraMove={eye:camera.position.clone(),aim:cameraAim.clone(),fov:camera.fov,view,started:performance.now()-(first||reduced?1850:0)};frameCamera(performance.now());},
      update(t){frameCamera(performance.now());const wind=clamp(settings.windStrength??55,0,100)/100;
        fireUniforms.uTime.value=t;fireUniforms.uWind.value=wind;fireUniforms.uGain.value=stage==='response'?.65:1;
        fires.forEach((f,i)=>{dummy.position.set(f.x,.45+f.h/2,f.z);dummy.quaternion.copy(camera.quaternion);dummy.scale.set(f.w,f.h*(1+Math.sin(t*3+f.phase)*.13),1);dummy.updateMatrix();flames.setMatrixAt(i,dummy.matrix);});flames.instanceMatrix.needsUpdate=true;
        smokeUniforms.uTime.value=t;smokeUniforms.uWind.value=wind;smokeUniforms.uOpacity.value=clamp(settings.smokeOpacity??62,0,100)/100;
        emberLight.intensity=21+Math.sin(t*4)*3;windGroup.visible=stage==='wind';responseGroup.visible=stage==='response';ringUniforms.uTime.value=t;
        if(responseGroup.visible){const u=(.21+t*.017)%1;heli.position.copy(flight.getPoint(u));const tangent=flight.getTangent(u);heli.rotation.y=-Math.atan2(tangent.z,tangent.x);heli.rotation.z=Math.sin(t*.6)*.025;rotor.rotation.y=t*35;
          for(let i=0;i<95;i++){const a=(t*.5+i/95)%1,spread=a*.7;stamp(water,i,heli.position.x+Math.sin(i*9.1)*spread,heli.position.y-1.2-a*(heli.position.y-1.4),heli.position.z+Math.cos(i*7)*spread,.018,.1+a*.09,.018);}water.instanceMatrix.needsUpdate=true;
        }
        updateCallouts();
        const started=performance.now();renderer.render(scene,camera);const cost=performance.now()-started;
        canvas.dataset.rendered='true';canvas.dataset.frame=String(Math.round(t*100));canvas.dataset.camera=camera.position.toArray().map(v=>v.toFixed(2)).join(',');canvas.dataset.cameraMoving=String(!!cameraMove);
        canvas.dataset.drawCalls=String(renderer.info.render.calls);canvas.dataset.triangles=String(renderer.info.render.triangles);canvas.dataset.renderMs=cost.toFixed(2);canvas.dataset.buildings=String(homes.length);canvas.dataset.buffer=`${canvas.width}x${canvas.height}`;
      },dispose(){for(const g of geometries)g.dispose();for(const m of materials)m.dispose();for(const t of textures)t.dispose();renderer.dispose();renderer.forceContextLoss();}};
    units.push(unit);return unit;
  }
  for(const target of graphic.targets)make(target);
  const paint=()=>{for(const u of units)u.update(elapsed);};
  function sync(ctx){settings={...ctx.data};stage=sceneIds[settings.sceneStage]??'overview';const info=stageInfo[stage];for(const u of units){u.selectCamera(stage);u.overlay.dataset.stage=stage;u.overlay.style.setProperty('--plate',String(clamp(settings.panelOpacity??55,0,85)/100));const scale=clamp(settings.graphicScale??100,75,105)/100;u.overlay.style.setProperty('--scale',String(scale));u.overlay.style.clipPath='inset(0 0 0 '+((.96-.56/scale)*100)+'%)';u.groundMaterial.opacity=Math.min(1,clamp(settings.panelOpacity??55,0,85)/100*1.4);u.root.querySelector('.stage-number').textContent=info[0];u.root.querySelector('.stage-title').textContent=info[1];u.root.querySelector('.scene-description').textContent=info[2];const title=u.root.querySelector('h1');title.style.whiteSpace='nowrap';title.style.fontSize='76px';for(let size=76;size>=54;size-=2){title.style.fontSize=size+'px';if(title.scrollWidth<=title.clientWidth)break;}if(title.scrollWidth>title.clientWidth)title.style.whiteSpace='normal';}paint();}
  function tick(now){if(!running||disposed)return;const animate=last&&settings.motion!==false&&!reduced;if(animate)elapsed+=Math.min((now-last)/1000,.1);if(units.some(u=>u.cameraMoving())||(animate&&now-lastPaint>=1000/30-1)){paint();lastPaint=now;}last=now;raf=requestAnimationFrame(tick);}
  function start(){if(running||disposed)return;running=true;last=0;lastPaint=0;raf=requestAnimationFrame(tick);}
  function stop(){running=false;cancelAnimationFrame(raf);last=0;}
  async function fade(from,to,signal){await Promise.all(units.map(async({overlay})=>{overlay.style.opacity=String(to);if(reduced||signal?.aborted)return;const a=overlay.animate([{opacity:from},{opacity:to}],{duration:380,easing:'cubic-bezier(.2,.65,.2,1)'});const cancel=()=>a.cancel();signal?.addEventListener('abort',cancel,{once:true});try{await a.finished;}catch{}finally{signal?.removeEventListener('abort',cancel);}}));}
  return {prepare(ctx){sync(ctx);},settle(ctx){sync(ctx);for(const u of units){u.settleCamera();u.overlay.style.opacity='1';}paint();start();},async show(ctx){sync(ctx);start();await fade(0,1,ctx.signal);},update(ctx){sync(ctx);},goto(ctx){sync(ctx);start();},async out(ctx){await fade(1,0,ctx.signal);if(!ctx.signal?.aborted)stop();},dispose(){disposed=true;stop();for(const u of units)u.dispose();}};
};
