// Original procedural broadcast artwork. Geometry, geography and distances are illustrative.
export function createNuriScene(THREE,canvas,earthImage) {
  const {Scene,Group,Mesh,BoxGeometry,CylinderGeometry,SphereGeometry,PlaneGeometry,
    TubeGeometry,CatmullRomCurve3,BufferGeometry,Float32BufferAttribute,MeshStandardMaterial,MeshBasicMaterial,
    ShaderMaterial,CanvasTexture,Vector3,PerspectiveCamera,WebGLRenderer,HemisphereLight,
    DirectionalLight,PointLight,Line,LineBasicMaterial,InstancedMesh,Object3D,DoubleSide,
    AdditiveBlending,SRGBColorSpace,ACESFilmicToneMapping}=THREE;
  const resources=new Set(),keep=x=>(resources.add(x),x);
  const renderer=new WebGLRenderer({canvas,alpha:true,antialias:true,premultipliedAlpha:true,powerPreference:'high-performance'});
  renderer.setPixelRatio(1);renderer.setSize(1400,1080,false);renderer.setClearColor(0x000000,0);
  renderer.outputColorSpace=SRGBColorSpace;renderer.toneMapping=ACESFilmicToneMapping;renderer.toneMappingExposure=1.08;
  const scene=new Scene(),camera=new PerspectiveCamera(26,1400/1080,.1,1600);
  const sky=new HemisphereLight(0xc1dfff,0x182438,.75);scene.add(sky);
  const sun=new DirectionalLight(0xffe5c8,3.8);sun.position.set(-10,15,24);scene.add(sun);
  const rim=new DirectionalLight(0x549fff,2.5);rim.position.set(15,9,-9);scene.add(rim);
  const softbox=new DirectionalLight(0xd4ecff,1.1);softbox.position.set(3,2,15);scene.add(softbox);
  const fireLight=new PointLight(0xffa64a,20,30,1.4);scene.add(fireLight);
  const standard=(color,opts={})=>keep(new MeshStandardMaterial({color,roughness:.45,metalness:.32,...opts}));
  const basic=(color,opts={})=>keep(new MeshBasicMaterial({color,...opts}));
  const white=standard(0xe2e5e7,{roughness:.29,metalness:.12}),silver=standard(0x97aabb,{metalness:.72,roughness:.27}),dark=standard(0x152332),gold=standard(0xc99245,{metalness:.62,roughness:.33}),blue=standard(0x1a4b86,{metalness:.5});
  const boxGeo=keep(new BoxGeometry(1,1,1));
  function box(parent,material,x,y,z,w,h,d,rz=0){const m=new Mesh(boxGeo,material);m.position.set(x,y,z);m.scale.set(w,h,d);m.rotation.z=rz;parent.add(m);return m;}
  function cylinder(parent,material,r1,r2,h,x,y,z,segments=32){const m=new Mesh(keep(new CylinderGeometry(r1,r2,h,segments)),material);m.position.set(x,y,z);parent.add(m);return m;}
  function beam(parent,a,b,r,material){const av=new Vector3(...a),bv=new Vector3(...b),m=cylinder(parent,material,r,r,av.distanceTo(bv),0,0,0,8);m.position.copy(av.add(bv).multiplyScalar(.5));m.quaternion.setFromUnitVectors(new Vector3(0,1,0),new Vector3(...b).sub(new Vector3(...a)).normalize());return m;}
  function shell(parent,material,profile,options={}){
    const d=nuriShellData(profile,options),g=keep(new BufferGeometry());g.setAttribute('position',new Float32BufferAttribute(d.positions,3));g.setAttribute('uv',new Float32BufferAttribute(d.uv,2));g.setIndex(d.indices);g.computeVertexNormals();g.computeBoundingSphere();const m=new Mesh(g,material);parent.add(m);return m;
  }
  function ring(parent,y,r=.392){const points=Array.from({length:24},(_,i)=>new Vector3(Math.cos(i/24*Math.PI*2)*r,0,Math.sin(i/24*Math.PI*2)*r));const m=new Mesh(keep(new TubeGeometry(new CatmullRomCurve3(points,true),32,.018,5,true)),silver);m.position.y=y;parent.add(m);}
  function texture(w,h,paint){const c=document.createElement('canvas');c.width=w;c.height=h;paint(c.getContext('2d'),w,h);const t=keep(new CanvasTexture(c));t.colorSpace=SRGBColorSpace;return t;}
  const markings=texture(512,1536,(c,w)=>{c.fillStyle='#102c44';c.textAlign='center';c.textBaseline='middle';c.font='700 334px "Nuri Sans",sans-serif';['누','리','호'].forEach((s,i)=>c.fillText(s,w/2,260+i*400));c.font='700 70px "Nuri Sans",sans-serif';c.fillText('NURI',w/2,1360);});
  const labelMaterial=keep(new MeshStandardMaterial({map:markings,roughness:.42,metalness:.1,transparent:true,depthWrite:false}));
  const rocket=new Group(),assembly=new Group();rocket.add(assembly);scene.add(rocket);
  const stage1=new Group(),stage2=new Group(),stage3=new Group(),payload=new Group(),fairings=[];
  assembly.add(stage1,stage2,stage3,payload);
  cylinder(stage1,white,.4,.4,5.2,0,2.8,0);cylinder(stage1,dark,.4,.43,.23,0,.32,0);
  for(const y of [.53,1,3.9,5.25,5.4])ring(stage1,y);
  const label=new Mesh(keep(new CylinderGeometry(.406,.406,2.8,40,1,true,-.8,1.6)),labelMaterial);label.position.set(0,2.9,0);stage1.add(label);
  for(let j=0;j<18;j++){const a=j/18*Math.PI*2;box(stage1,silver,Math.sin(a)*.403,5.03,Math.cos(a)*.403,.026,.13,.026);}
  const flag=texture(256,160,(c,w,h)=>{c.fillStyle='#eef1f2';c.fillRect(0,0,w,h);c.fillStyle='#d64040';c.beginPath();c.arc(128,80,35,Math.PI,0);c.fill();c.fillStyle='#24578e';c.beginPath();c.arc(128,80,35,0,Math.PI);c.fill();c.fillStyle='#1e2a38';for(const x of [59,183])for(let k=0;k<3;k++)c.fillRect(x,47+k*20,15,8);});
  const flagMat=keep(new MeshStandardMaterial({map:flag,roughness:.5}));const flagMesh=new Mesh(keep(new CylinderGeometry(.405,.405,.45,28,1,true,-.65,1.3)),flagMat);flagMesh.position.y=4.7;stage1.add(flagMesh);
  for(const x of [-.19,.19])for(const z of [-.19,.19]){const bell=shell(stage1,silver,NURI_BELL_PROFILE,{wall:.012,segments:40});bell.position.set(x,.08,z);}
  for(const x of [-.44,.44])box(stage1,silver,x,2.45,0,.035,4.7,.05);
  stage2.position.y=5.5;cylinder(stage2,white,.4,.4,2.5,0,1.3,0);cylinder(stage2,dark,.4,.4,.18,0,.12,0);
  const bell2=shell(stage2,silver,NURI_BELL_PROFILE,{wall:.015});bell2.scale.set(1.58,1.24,1.58);bell2.position.y=-.14;for(const y of [.25,1.8,2.5])ring(stage2,y);
  box(stage2,blue,0,1.4,.404,.15,1.5,.025);
  stage3.position.y=8.05;cylinder(stage3,white,.29,.36,1.45,0,.75,0);cylinder(stage3,gold,.3,.3,.3,0,1.6,0);
  const bell3=shell(stage3,silver,NURI_BELL_PROFILE,{wall:.015});bell3.scale.set(1.45,1.2,1.45);bell3.position.y=-.11;for(const y of [.1,1.45])ring(stage3,y,.32);
  payload.position.y=9.73;
  const adapter=cylinder(payload,gold,.27,.3,.3,0,-.15,0);
  for(const side of [-1,1]){
    const group=new Group();group.position.y=9.6;assembly.add(group);
    shell(group,white,NURI_FAIRING_PROFILE,{wall:.025,segments:48,start:side===-1?Math.PI:0,span:Math.PI});
    fairings.push(group);
  }
  const solarMap=texture(256,128,(c,w,h)=>{c.fillStyle='#063465';c.fillRect(0,0,w,h);c.strokeStyle='#72bbe3';c.lineWidth=1.1;for(let x=0;x<w;x+=32){c.beginPath();c.moveTo(x,0);c.lineTo(x,h);c.stroke();}for(let y=0;y<h;y+=16){c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();}});
  const solar=keep(new MeshStandardMaterial({map:solarMap,metalness:.65,roughness:.3,side:DoubleSide}));
  const satellites=[];
  for(let i=0;i<8;i++){
    const g=new Group();payload.add(g);
    const size=i===0?.5:.18;box(g,gold,0,0,0,size,size*1.1,size*.85);
    const panels=new Group();g.add(panels);
    for(const sign of [-1,1]){box(panels,solar,sign*(i===0?.67:.27),0,0,i===0?.78:.34,i===0?.43:.18,.018);beam(g,[0,0,0],[sign*.28,.12,.12],.01,silver);}
    box(g,silver,0,size*.55,0,size*.72,.035,size*.7);
    g.userData.panels=panels;satellites.push(g);
  }
  // Ground, gantry and the vehicle have independent world transforms.
  const pad=new Group();scene.add(pad);
  const padMetal=standard(0x567e68,{roughness:.72,metalness:.45}),concrete=standard(0x89918b,{roughness:.94,metalness:.02}),asphalt=standard(0x394443,{roughness:1,metalness:0});
  const groundMap=texture(256,256,(c,w,h)=>{c.fillStyle='#657165';c.fillRect(0,0,w,h);let seed=42;for(let j=0;j<7000;j++){seed=(seed*1664525+1013904223)>>>0;const x=seed%256;seed=(seed*1664525+1013904223)>>>0;const y=seed%256;c.fillStyle=j%2?'#96a18b12':'#1f352612';c.fillRect(x,y,2,2);}});
  const ground=new Mesh(keep(new PlaneGeometry(7.2,5.5)),standard(0x78836c,{map:groundMap,roughness:1,metalness:0}));ground.rotation.x=-Math.PI/2;ground.position.set(-.3,-1.7,0);pad.add(ground);
  box(pad,concrete,-.3,-1.4,0,7.5,.5,5);
  box(pad,asphalt,0,-1.12,0,2.1,.08,4.8); // open flame trench
  for(const x of [-2.1,2.1])box(pad,concrete,x,-.63,0,2.2,1.1,4.7);
  for(const x of [-.8,.8])for(const z of [-.8,.8])box(pad,padMetal,x,-.35,z,.22,.7,.22);
  for(const x of [-.85,.85])box(pad,silver,x,-.02,0,.24,.12,1.9);
  const tower=new Group();tower.position.set(-2.3,-1.1,-1.8);pad.add(tower);
  for(const x of [-.6,.6])for(const z of [-.6,.6])beam(tower,[x,0,z],[x,12.8,z],.09,padMetal);
  for(let y=0;y<12.79;y+=1.6){
    box(tower,padMetal,0,y,0,1.5,.16,1.5);
    for(const z of [-.6,.6]){beam(tower,[-.6,y,z],[.6,y+1.6,z],.045,padMetal);beam(tower,[.6,y,z],[-.6,y+1.6,z],.045,padMetal);}
    for(const x of [-.75,.75]){beam(tower,[x,y+.15,-.75],[x,y+.7,-.75],.018,silver);beam(tower,[x,y+.7,-.75],[x,y+.7,.75],.018,silver);}
  }
  // Service arms are retracted before the rocket moves; nothing follows it from the pad.
  for(const y of [3.8,7,10.3]){box(tower,padMetal,.8,y,-.7,1.3,.18,.38);box(tower,dark,1.4,y,-.8,.25,.6,.6);}
  for(let y=.2;y<12.4;y+=.3)box(tower,silver,-.78,y,.1,.035,.035,.6);
  for(const z of [-.25,.45])beam(tower,[-.8,.2,z],[-.8,12.4,z],.022,silver);
  for(let j=0;j<2;j++){box(pad,concrete,2.1+j*.8,-.7,-1.8,.62,.9,.8);cylinder(pad,silver,.16,.16,.95,2.1+j*.8,-.6,-1.8,12);}
  for(let j=0;j<4;j++){beam(pad,[-3.5,-.8,-1.6-j*.22],[3.5,-.8,-1.6-j*.22],.07,silver);}
  const shadowTex=texture(128,128,c=>{const g=c.createRadialGradient(64,64,2,64,64,60);g.addColorStop(0,'#020912bb');g.addColorStop(1,'#02091200');c.fillStyle=g;c.fillRect(0,0,128,128);});
  const contactShadow=new Mesh(keep(new PlaneGeometry(5,5)),basic(0xffffff,{map:shadowTex,transparent:true,depthWrite:false}));contactShadow.rotation.x=-Math.PI/2;contactShadow.position.y=-1.08;pad.add(contactShadow);
  const firePool=new Mesh(keep(new PlaneGeometry(7,5)),basic(0xff8632,{map:shadowTex,transparent:true,opacity:0,depthWrite:false,blending:AdditiveBlending}));firePool.rotation.x=-Math.PI/2;firePool.position.y=-1.04;pad.add(firePool);

  // Compile the static pad by material after assembly, keeping moving rocket parts separate.
  pad.updateMatrixWorld(true);const batches=new Map(),padMeshes=[];
  pad.traverse(m=>{if(m.isMesh&&m.material.isMeshStandardMaterial){if(!batches.has(m.material))batches.set(m.material,[]);batches.get(m.material).push(m);padMeshes.push(m);}});
  for(const [material,meshes] of batches){
    const positions=[],normals=[],uvs=[],indices=[];let base=0;
    for(const m of meshes){const g=m.geometry.clone().applyMatrix4(m.matrixWorld);positions.push(...g.attributes.position.array);normals.push(...g.attributes.normal.array);uvs.push(...g.attributes.uv.array);if(g.index)for(const index of g.index.array)indices.push(base+index);else for(let k=0;k<g.attributes.position.count;k++)indices.push(base+k);base+=g.attributes.position.count;g.dispose();}
    const g=keep(new BufferGeometry());g.setAttribute('position',new Float32BufferAttribute(positions,3));g.setAttribute('normal',new Float32BufferAttribute(normals,3));g.setAttribute('uv',new Float32BufferAttribute(uvs,2));g.setIndex(indices);g.computeBoundingSphere();const mesh=new Mesh(g,material);mesh.castShadow=true;mesh.receiveShadow=true;pad.add(mesh);
  }
  padMeshes.forEach(m=>m.removeFromParent());
  renderer.shadowMap.enabled=true;sun.castShadow=true;sun.shadow.mapSize.set(1024,1024);sun.shadow.camera.left=-14;sun.shadow.camera.right=14;sun.shadow.camera.top=19;sun.shadow.camera.bottom=-9;sun.shadow.camera.near=.5;sun.shadow.camera.far=90;sun.shadow.bias=-.0003;sun.shadow.normalBias=.035;scene.add(sun.target);
  rocket.traverse(m=>{if(m.isMesh&&m.material.isMeshStandardMaterial){m.castShadow=true;m.receiveShadow=true;}});
  // Four hot cores, a turbulent outer plume, and pressure cells along each jet.
  const flameMaterial=keep(new ShaderMaterial({transparent:true,depthWrite:false,side:DoubleSide,blending:AdditiveBlending,
    uniforms:{uTime:{value:0},uStrength:{value:1}},
    vertexShader:'varying vec2 vUv;void main(){vUv=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',
    fragmentShader:`varying vec2 vUv;uniform float uTime;uniform float uStrength;
      void main(){float t=1.-vUv.y;float x=(vUv.x-.5)*2.;
      float n=sin(t*67.-uTime*31.)*.055+sin(t*113.-uTime*47.)*.035;
      float width=mix(.22,.82,pow(t,.55))*(1.-pow(t,4.));
      float edge=1.-smoothstep(width*.38,width+.045,abs(x+n*t));
      float core=exp(-pow(x/(.10+.17*t),2.))*pow(1.-t,.7);
      float cells=pow(.5+.5*cos(t*74.-uTime*3.),6.)*exp(-t*2.);
      vec3 color=mix(vec3(1.,.22,.025),vec3(1.8,1.45,.85),clamp(core+cells*.25,0.,1.));
      color=mix(color,vec3(.5,.75,1.7),exp(-t*28.));
      float a=edge*pow(1.-t,.55)*uStrength*(.83+.17*sin(t*90.-uTime*42.));
      gl_FragColor=vec4(color,a);}` }));
  const flame=new Group();assembly.add(flame);
  const plumeGeometry=keep(new PlaneGeometry(.8,5.7)),plumes=[];
  for(const [x,z] of [[-.19,-.19],[-.19,.19],[.19,-.19],[.19,.19],[0,0]]){const m=new Mesh(plumeGeometry,flameMaterial);m.position.set(x,-2.85,z);flame.add(m);plumes.push(m);}
  const outerPlume=new Mesh(keep(new PlaneGeometry(2.8,8.2)),flameMaterial);outerPlume.position.set(0,-4.6,-.08);flame.add(outerPlume);
  const glowTex=texture(128,128,c=>{const g=c.createRadialGradient(64,64,0,64,64,64);g.addColorStop(0,'#fff');g.addColorStop(.12,'#fff9');g.addColorStop(.4,'#fff2');g.addColorStop(1,'#fff0');c.fillStyle=g;c.fillRect(0,0,128,128);});
  firePool.material.map=glowTex;
  const glow=new Mesh(keep(new PlaneGeometry(2.1,2.1)),basic(0xffb76c,{map:glowTex,transparent:true,opacity:.65,blending:AdditiveBlending,depthWrite:false}));flame.add(glow);

  // Bake soft density and top-lit shading once. Cloud particles do not materialize on cue.
  function volumeTexture(seed){return texture(256,256,(ctx,w,h)=>{
    const rand=(x,y)=>{let n=Math.imul(x+seed,374761393)^Math.imul(y+seed,668265263);n=Math.imul(n^(n>>>13),1274126177);return ((n^(n>>>16))>>>0)/4294967295;};
    const noise=(x,y)=>{const ix=Math.floor(x),iy=Math.floor(y);let a=x-ix,b=y-iy;a=a*a*(3-2*a);b=b*b*(3-2*b);return (rand(ix,iy)*(1-a)+rand(ix+1,iy)*a)*(1-b)+(rand(ix,iy+1)*(1-a)+rand(ix+1,iy+1)*a)*b;};
    const fbm=(x,y)=>noise(x,y)*.52+noise(x*2.03,y*2.03)*.27+noise(x*4.07,y*4.07)*.14+noise(x*8.11,y*8.11)*.07;
    const img=ctx.createImageData(w,h);
    for(let y=0;y<h;y++)for(let x=0;x<w;x++){
      const qx=(x/w-.5)*2,qy=(y/h-.5)*2,n=fbm(qx*3+8,qy*3+12);
      const lobes=Math.max(1-((qx+.36)**2/.42+(qy+.04)**2/.46),.88-((qx-.27)**2/.42+(qy-.06)**2/.32),.9-((qx+.02)**2/.28+(qy+.31)**2/.32));
      const density=Math.max(0,Math.min(1,(lobes+n*.45-.32)*1.7));
      const border=Math.max(0,Math.min(1,(1-Math.abs(qx))*9,(1-Math.abs(qy))*9));
      const shade=Math.max(.18,Math.min(1,.62-qy*.25+(n-.5)*.48));
      const j=(y*w+x)*4;img.data[j]=142+shade*107;img.data[j+1]=158+shade*93;img.data[j+2]=174+shade*79;img.data[j+3]=255*density*density*(3-2*density)*border;
    }ctx.putImageData(img,0,0);
  });}
  const cloudMaps=[volumeTexture(17),volumeTexture(71),volumeTexture(139)];
  const smokeGeometry=keep(new PlaneGeometry(1,1)),smoke=[];
  for(let i=0;i<72;i++){const m=new Mesh(smokeGeometry,keep(new MeshBasicMaterial({map:cloudMaps[i%3],transparent:true,depthWrite:false,opacity:0})));scene.add(m);smoke.push(m);}
  const clouds=[];
  for(let i=0;i<24;i++){
    const m=new Mesh(smokeGeometry,keep(new MeshBasicMaterial({map:cloudMaps[i%3],transparent:true,depthWrite:false,opacity:i%3===0?.16:.42})));
    const layer=Math.floor(i/8),near=i%3===0;
    m.position.set(Math.sin(i*2.399)* (near?5.5:12),24+layer*23+(i%8)*1.1,near?14: -10-(i%4)*9);
    const size=near?2.2+(i%3)*.4:4.2+(i%5)*.45;m.scale.set(size*1.8,size*.7,1);m.userData.size=size;m.userData.near=near;
    m.userData.restY=m.position.y;m.userData.baseOpacity=m.material.opacity;scene.add(m);clouds.push(m);
  }
  // Bounded foreground cloud volumes: shaped masses, eroded edges and optical depth.
  // Distant layers retain lightweight impostors; all populations stay in world space.
  const volumeNoise=texture(128,128,(c,w,h)=>{const d=c.createImageData(w,h);let q=8191;for(let i=0;i<w*h;i++){q=(Math.imul(q,1664525)+1013904223)>>>0;d.data[i*4]=d.data[i*4+1]=d.data[i*4+2]=q>>>24;d.data[i*4+3]=255;}c.putImageData(d,0,0);});volumeNoise.colorSpace='';
  const volumeClouds=[];
  const volumeFrag=`precision highp float;
    varying vec3 vLocal;uniform vec3 uEye;uniform sampler2D uNoise;uniform float uSeed;uniform float uFade;uniform int uDebug;
    float field(vec3 p){vec3 i=floor(p),f=fract(p);f=f*f*(3.-2.*f);vec2 uv=(i.xy+vec2(37.,17.)*i.z+f.xy+.5)/128.;float a=texture2D(uNoise,fract(uv)).r,b=texture2D(uNoise,fract(uv+vec2(37.,17.)/128.)).r;return mix(a,b,f.z);}
    float density(vec3 p){
      vec3 q=p*2.;
      float body=max(1.-length((q-vec3(-.26,-.03,0.))/vec3(.74,.65,.8)),1.-length((q-vec3(.3,.13,.05))/vec3(.62,.8,.68)));
      body=max(body,1.-length((q-vec3(.02,.35,-.1))/vec3(.52,.62,.65)));
      float erosion=field(q*8.+uSeed)*.18+field(q*17.+uSeed)*.07;
      return max(0.,body-erosion)*3.2;
    }
    void main(){
      vec3 rd=normalize(vLocal-uEye),inv=1./rd;
      vec3 t0=(-vec3(.5)-uEye)*inv,t1=(vec3(.5)-uEye)*inv;
      vec3 mn=min(t0,t1),mx=max(t0,t1);float a=max(0.,max(mn.x,max(mn.y,mn.z))),b=min(mx.x,min(mx.y,mx.z));if(b<=a)discard;
      float stepLen=(b-a)/18.,T=1.;vec3 sum=vec3(0.);vec3 sun=normalize(vec3(-.55,.8,.4));
      for(int j=0;j<18;j++){
        vec3 p=uEye+rd*(a+(float(j)+.5)*stepLen);float d=density(p);
        if(d>.001){
          float tau=density(p+sun*.09)*.8+density(p+sun*.22)*.65;
          float lighting=.28+.72*exp(-tau*1.3);
          vec3 light=mix(vec3(.38,.49,.62),vec3(1.,.97,.9),lighting);
          float alpha=1.-exp(-d*stepLen*9.);sum+=T*alpha*light;T*=1.-alpha;
          if(T<.02)break;
        }
      }
      float alpha=(1.-T)*uFade;if(alpha<.004)discard;
      gl_FragColor=vec4(uDebug==1?vec3(alpha):sum/max(1.-T,.001),alpha);
    }`;
  for(let k=0;k<6;k++){
    const m=new Mesh(boxGeo,keep(new ShaderMaterial({transparent:true,depthWrite:false,uniforms:{uEye:{value:new Vector3()},uNoise:{value:volumeNoise},uSeed:{value:k*7.13},uFade:{value:1},uDebug:{value:0}},vertexShader:'varying vec3 vLocal;void main(){vLocal=position;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.);}',fragmentShader:volumeFrag})));
    m.position.set(k%2?-3.4:4.3,29+Math.floor(k/2)*19+(k%2)*4,14+(k%2)*3);m.scale.set(6,3.5,4);m.userData.restY=m.position.y;scene.add(m);volumeClouds.push(m);
  }
  const heatMaterial=keep(new ShaderMaterial({transparent:true,depthWrite:false,side:DoubleSide,uniforms:{uTime:{value:0}},vertexShader:'varying vec2 vUv;uniform float uTime;void main(){vUv=uv;vec3 p=position;p.x+=sin(p.y*12.-uTime*17.)*.04;gl_Position=projectionMatrix*modelViewMatrix*vec4(p,1.);}',fragmentShader:'varying vec2 vUv;uniform float uTime;void main(){float w=sin(vUv.y*40.-uTime*12.+sin(vUv.x*14.)*2.);float a=pow(1.-abs(vUv.x-.5)*2.,2.)*sin(vUv.y*3.14159)*pow(max(w,0.),6.)*.035;gl_FragColor=vec4(1.,.7,.3,a);}'}));
  const heat=new Mesh(keep(new PlaneGeometry(2.7,7,12,22)),heatMaterial);heat.position.y=-3.5;flame.add(heat);
  const earthTex=earthImage?keep(new CanvasTexture(earthImage)):texture(1024,512,(c,w,h)=>{
    const g=c.createLinearGradient(0,0,0,h);g.addColorStop(0,'#accbd1');g.addColorStop(.3,'#175c84');g.addColorStop(.65,'#10374e');g.addColorStop(1,'#a1c6d3');c.fillStyle=g;c.fillRect(0,0,w,h);
    c.fillStyle='#487c79';
    for(const points of [[[40,100],[120,70],[230,105],[200,190],[125,230],[50,180]],[[195,250],[290,260],[310,325],[250,440],[220,370]],[[450,100],[570,60],[850,80],[950,150],[870,220],[720,210],[640,160],[550,180]],[[480,200],[600,190],[660,280],[580,390],[510,330]],[[820,340],[930,320],[960,400],[870,420]]]){c.beginPath();points.forEach(([x,y],i)=>i?c.lineTo(x,y):c.moveTo(x,y));c.closePath();c.fill();}
    c.strokeStyle='#70afb933';c.lineWidth=1;for(let x=0;x<w;x+=64){c.beginPath();c.moveTo(x,0);c.lineTo(x,h);c.stroke();}for(let y=0;y<h;y+=64){c.beginPath();c.moveTo(0,y);c.lineTo(w,y);c.stroke();}
    c.fillStyle='#ffffff38';for(let i=0;i<22;i++){const x=(i*137)%w,y=60+(i*71)%360;c.beginPath();c.ellipse(x,y,55+(i%4)*15,5+i%8,-.2,0,Math.PI*2);c.fill();}
  });
  earthTex.colorSpace=SRGBColorSpace;
  const backdrop=new Group();scene.add(backdrop);
  const earth=new Group();backdrop.add(earth);
  const earthMaterial=keep(new MeshStandardMaterial({map:earthTex,roughness:.86,metalness:.08,transparent:true}));
  earth.add(new Mesh(keep(new SphereGeometry(25,80,48)),earthMaterial));
  const atmosphere=keep(new ShaderMaterial({transparent:true,depthWrite:false,blending:AdditiveBlending,uniforms:{uOpacity:{value:0}},
    vertexShader:'varying vec3 vn;varying vec3 ve;void main(){vec4 p=modelViewMatrix*vec4(position,1.);vn=normalize(normalMatrix*normal);ve=normalize(-p.xyz);gl_Position=projectionMatrix*p;}',
    fragmentShader:'varying vec3 vn;varying vec3 ve;uniform float uOpacity;void main(){float a=pow(1.-max(0.,dot(normalize(vn),normalize(ve))),3.);gl_FragColor=vec4(.12,.55,1.,a*.7*uOpacity);}'}));
  earth.add(new Mesh(keep(new SphereGeometry(25.35,56,32)),atmosphere));
  let seed=39241;
  const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
  const starsMaterial=basic(0xc5deef,{transparent:true,opacity:0,depthWrite:false});
  const stars=new InstancedMesh(keep(new SphereGeometry(.035,4,3)),starsMaterial,150),starDummy=new Object3D();
  for(let i=0;i<150;i++){starDummy.position.set((random()-.5)*180,(random()-.5)*65,-140-random()*8);starDummy.scale.setScalar(1+random()*1.4);starDummy.updateMatrix();stars.setMatrixAt(i,starDummy.matrix);}backdrop.add(stars);
  const orbitGroup=new Group();backdrop.add(orbitGroup);
  const orbitPoints=[];for(let i=0;i<=150;i++){const a=i/150*Math.PI*2;orbitPoints.push(new Vector3(Math.cos(a)*11.5,Math.sin(a)*3.2,Math.sin(a)*11));}
  const orbitLine=new Line(keep(new BufferGeometry().setFromPoints(orbitPoints)),keep(new LineBasicMaterial({color:0x87cae7,transparent:true,opacity:.45})));orbitGroup.add(orbitLine);
  const orbitSat=new Group(),orbitGold=keep(gold.clone()),orbitSolar=keep(solar.clone());orbitGroup.add(orbitSat);box(orbitSat,orbitGold,0,0,0,.3,.3,.3);for(const sign of [-1,1])box(orbitSat,orbitSolar,sign*.52,0,0,.72,.3,.018);
  const tetherMaterial=keep(new LineBasicMaterial({color:0x68b4d8,transparent:true,opacity:.25}));
  const trajectory=new Line(keep(new BufferGeometry().setFromPoints(Array.from({length:70},(_,j)=>new Vector3(-70+j*2,-14+Math.sin(j/69*Math.PI)*6,-95)))),tetherMaterial);backdrop.add(trajectory);
  const rocketMaterials=new Set();rocket.traverse(o=>{if(o.material&&o.material!==flameMaterial&&o.material!==heatMaterial){rocketMaterials.add(o.material);o.material.transparent=true;}});
  let diagnostic="beauty";
  let frames=0,disposed=false,lost=false,lastView=null,lastTime=0;
  const onLoss=e=>{e.preventDefault();lost=true;canvas.dataset.context='lost';};
  const onRestore=()=>{lost=false;canvas.dataset.context='restored';if(lastView)render(lastView,lastTime);};
  canvas.addEventListener('webglcontextlost',onLoss);canvas.addEventListener('webglcontextrestored',onRestore);
  function render(v,time=0) {
    if(disposed||lost)return;lastView=v;lastTime=time;
    const i=v.phase,p=v.p,smooth=nuriSmooth,film=nuriCinematicState(v),cue=film.cue;
    // Ground clearance, accelerating camera tracking, then an offscreen cut to level flight.
    rocket.scale.setScalar(1);rocket.rotation.set(0,0,0);rocket.position.set(0,cue.lift,0);assembly.position.set(0,0,0);
    const target=new Vector3(0,(cue.cameraLift??cue.lift)+cue.targetY,0);
    camera.position.copy(target).add(new Vector3(...cue.offset));camera.up.set(-Math.sin(cue.roll),Math.cos(cue.roll),0);camera.lookAt(target);
    camera.setViewOffset(1400,1080,700-cue.screen[0],540-cue.screen[1],1400,1080);camera.updateMatrixWorld();
    backdrop.position.copy(camera.position);backdrop.quaternion.copy(camera.quaternion);
    sun.castShadow=cue.launchView;sun.target.position.set(0,cue.lift+4,0);sun.position.set(-9,cue.lift+15,20);rim.position.set(12,cue.lift+11,-8);softbox.position.set(3,cue.lift+3,15);
    stage1.position.set(...film.first);stage1.rotation.z=film.firstRotation;stage1.scale.setScalar(film.firstScale);stage1.visible=film.firstScale>0;
    stage2.position.set(...film.second);stage2.rotation.z=film.secondRotation;stage2.scale.setScalar(film.secondScale);stage2.visible=film.secondScale>0;
    for(const [j,f] of fairings.entries()){f.visible=film.fairingScale>0;f.scale.setScalar(film.fairingScale);f.position.set(...film.fairings[j].position);f.rotation.z=film.fairings[j].rotation;}
    stage3.visible=true;payload.visible=true;adapter.visible=true;
    satellites.forEach((g,j)=>{
      const st=v.satellites[j],u=st.separation;
      if(j===0)g.position.set(u*.6,.5+u*2.25,u*.6);
      else {const angle=(j-1)/7*Math.PI*2;g.position.set(Math.cos(angle)*.24+u*(.4+(j%3)*.35),.05+u*(1.8+j*.14),Math.sin(angle)*.23+u*(j%2?-.45:.45));}
      g.rotation.set(u*.15,u*time*.05,u*.2);
      g.scale.setScalar(j===0?1:.95);
      g.userData.panels.scale.x=.16+.84*smooth(u);
      g.visible=true;
      // Failed payloads remain attached. No red explosion or invented trajectory.
      g.children[0].material=st.state==='failed'?dark:gold;
    });
    pad.visible=cue.launchView&&!cue.hidden;pad.position.set(0,0,0);
    flame.visible=v.engineStrength>0;
    flame.position.y=v.engine===1?0:v.engine===2?5.16:7.65;
    flame.scale.set(v.engine===1?1:1.45,v.engine===1?1:0.7,1);
    const yaw=Math.atan2(cue.offset[0],cue.offset[2]);plumes.forEach(m=>m.rotation.y=yaw);outerPlume.rotation.y=yaw;outerPlume.visible=v.engine===1;glow.quaternion.copy(camera.quaternion);
    firePool.material.opacity=v.engineStrength*.9/(1+cue.lift*.3);contactShadow.material.opacity=1/(1+cue.lift*.4);
    plumes.forEach((m,j)=>{m.visible=v.engine===1?j<4:j===4;});
    heat.rotation.y=yaw;heatMaterial.uniforms.uTime.value=time;
    flameMaterial.uniforms.uTime.value=time;flameMaterial.uniforms.uStrength.value=(.85+.15*Math.sin(time*29))*v.engineStrength;
    glow.material.opacity=.75*v.engineStrength;fireLight.intensity=35*v.engineStrength;fireLight.position.set(0,cue.lift+flame.position.y-1,2);
    starsMaterial.opacity=cue.space*.28;trajectory.visible=false;
    const map=cue.map,reveal=cue.horizon;
    earth.visible=reveal>0;earth.rotation.set(.16,3.2+time*.002,-.12);
    earth.position.set(-24*(1-map),-178*(1-map),-480+map*360);earth.scale.setScalar(6.4*(1-map)+.23*map);
    earthMaterial.opacity=reveal;atmosphere.uniforms.uOpacity.value=reveal;
    orbitGroup.visible=film.orbitOpacity>0;orbitGroup.position.copy(earth.position);orbitGroup.rotation.z=.12;orbitGroup.scale.setScalar(.55);
    orbitLine.material.opacity=film.orbitOpacity*.65;orbitGold.transparent=true;orbitSolar.transparent=true;orbitGold.opacity=film.orbitOpacity;orbitSolar.opacity=film.orbitOpacity;
    const angle=.25+time*.07;orbitSat.position.set(Math.cos(angle)*11.5,Math.sin(angle)*3.2,Math.sin(angle)*11);orbitSat.rotation.y=-angle;
    rocket.visible=!cue.hidden;rocketMaterials.forEach(m=>{if(m!==glow.material)m.opacity=film.objectOpacity;});
    const ignitionAge=cue.time-nuriStoryTime(2,0)+1.4;
    for(let k=0;k<smoke.length;k++) {
      const m=smoke[k],birth=Math.floor(k/2)*.12,age=ignitionAge-birth,life=8+(k%4)*.4;
      m.visible=cue.launchView&&age>0&&age<life&&(v.phase===2||v.engineStrength>0);
      if(!m.visible)continue;
      const sign=k%2?1:-1,size=.45+age*1.05;
      m.position.set(sign*(.7+age*1.55+age*age*.12),-.65+age*.26+age*age*.04-film.cloudDrop,1.2+(k%5)*.36);
      m.scale.set(size*1.55,size,1);m.quaternion.copy(camera.quaternion);
      m.material.opacity=smooth(age/.28)*(1-smooth((age-life*.55)/(life*.45)))*.65;
      const warm=Math.exp(-age*1.5)*v.engineStrength;m.material.color.setRGB(1,.95-warm*.23,.91-warm*.38);
    }
    for(const m of clouds){
      m.position.y=m.userData.restY-film.cloudDrop;m.material.opacity=m.userData.baseOpacity*film.cloudFade;
      m.visible=cue.launchView&&film.cloudFade>0; m.quaternion.copy(camera.quaternion);
      // Fixed world altitude produces optical flow and depth parallax as the camera climbs.
      // A slight vertical stretch in foreground represents exposure blur at higher speed.
      const blur=cue.launchView?Math.min(.45,Math.max(0,cue.cameraLift-12)*.004):0;
      m.scale.y=m.userData.size*(.7+(m.userData.near?blur:blur*.25));
    }
    for(const m of volumeClouds){m.position.y=m.userData.restY-film.cloudDrop;m.visible=cue.launchView&&film.cloudFade>0&&diagnostic!=='geometry';m.material.uniforms.uFade.value=film.cloudFade;m.material.uniforms.uEye.value.copy(camera.position).sub(m.position).divide(m.scale);m.material.uniforms.uDebug.value=diagnostic==='cloud-density'?1:0;}
    if(diagnostic==='geometry'){smoke.forEach(m=>m.visible=false);clouds.forEach(m=>m.visible=false);flame.visible=false;firePool.visible=false;}else firePool.visible=true;
    camera.updateMatrixWorld();scene.updateMatrixWorld();renderer.render(scene,camera);frames++;
    canvas.dataset.diagnostic=diagnostic;canvas.dataset.rendered='true';canvas.dataset.frame=String(frames);
    canvas.dataset.parts=JSON.stringify({stage1:stage1.visible,stage2:stage2.visible,stage1Separation:v.stage1,stage2Separation:v.stage2,fairing:v.fairing,engine:v.engine,satellites:v.satellites.map(x=>x.state)});
    canvas.dataset.drawCalls=String(renderer.info.render.calls);
    const mark=new Vector3(0,2.9,0);stage1.localToWorld(mark);mark.project(camera);
    canvas.dataset.camera=JSON.stringify({...cue,position:camera.position.toArray(),vehicleRotation:rocket.rotation.toArray().slice(0,3),markPixels:[(mark.x+1)*700,(1-mark.y)*540]});
    const projected=(g,p=new Vector3())=>{g.localToWorld(p);p.project(camera);return [(p.x+1)*700,(1-p.y)*540];};
    let globeBounds=null;
    if(cue.map>.999){
      const points=[];for(let lat=0;lat<=24;lat++)for(let lon=0;lon<48;lon++){const a=lat*Math.PI/24,b=lon*Math.PI/24;points.push(projected(earth,new Vector3(25.35*Math.sin(a)*Math.cos(b),25.35*Math.cos(a),25.35*Math.sin(a)*Math.sin(b))));}
      for(const p of orbitPoints)points.push(projected(orbitGroup,p.clone()));
      globeBounds={left:Math.min(...points.map(p=>p[0])),right:Math.max(...points.map(p=>p[0])),top:Math.min(...points.map(p=>p[1])),bottom:Math.max(...points.map(p=>p[1]))};
    }
    const cloudTop=Math.min(...[...clouds,...volumeClouds].flatMap(m=>[-.5,.5].flatMap(x=>[-.5,.5].flatMap(y=>[-.5,.5].map(z=>projected(m,new Vector3(x,y,z))[1])))));
    canvas.dataset.continuity=JSON.stringify({globeBounds,cloudTop,cloudDrop:film.cloudDrop,cloudFade:film.cloudFade,pad:projected(pad),tower:projected(tower,new Vector3(0,12.8,0)),cloudSamples:[clouds[0],clouds[7],clouds[20]].map(m=>({world:m.position.toArray(),screen:projected(m),alpha:m.material.opacity})),stage1:stage1.position.toArray(),stage2:stage2.position.toArray(),fairings:fairings.map(x=>x.position.toArray()),engineStrength:v.engineStrength,cloudGain:film.cloudGain,smokeGain:film.smokeGain,horizon:cue.horizon,map:cue.map,objectOpacity:film.objectOpacity,nose:projected(assembly,new Vector3(0,11.4,0)),focus:cue.screen,tail:projected(assembly),firstScale:film.firstScale,secondScale:film.secondScale,fairingScale:film.fairingScale,hidden:cue.hidden});
  }
  return {render,renderer,setDiagnostic(mode){diagnostic=mode;if(lastView)render(lastView,lastTime);},dispose(){if(disposed)return;disposed=true;canvas.removeEventListener('webglcontextlost',onLoss);canvas.removeEventListener('webglcontextrestored',onRestore);resources.forEach(x=>x.dispose?.());renderer.dispose();canvas.dataset.disposed='true';}};
}
