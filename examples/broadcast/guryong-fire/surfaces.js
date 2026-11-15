// Original procedural surfaces, informed by the material/scale seen in news photographs.
// No photograph, satellite tile, remote model, or runtime network dependency is embedded.
const createGuryongSurfaces = (random, homes) => {
  const canvas = (w,h) => {const c=document.createElement('canvas');c.width=w;c.height=h;return [c,c.getContext('2d')];};
  const [roof,r]=canvas(1024,512),[wall,w]=canvas(1024,512);
  const palette=['#a5a6a0','#a8aaa5','#8a9290','#a09b91','#7c8d8e','#8e8980','#b0b2ad','#737874'];
  for(let tile=0;tile<8;tile++){
    const ox=tile%4*256,oy=Math.floor(tile/4)*256;
    for(const [ctx,isRoof] of [[r,true],[w,false]]){
      ctx.save();ctx.beginPath();ctx.rect(ox,oy,256,256);ctx.clip();ctx.translate(ox,oy);
      ctx.fillStyle=isRoof?palette[tile]:['#69675d','#817b6b','#62635c','#73746a'][tile%4];ctx.fillRect(0,0,256,256);
      // Overlapping corrugated sheets, oxidised patches and accumulated dirt.
      for(let k=0;k<28;k++){
        const x=Math.floor(random()*5)*52-8,y=Math.floor(random()*4)*68-5;
        ctx.fillStyle=`rgba(${random()>.65?'106,65,35':'206,203,186'},${.04+random()*.22})`;ctx.fillRect(x,y,40+random()*54,50+random()*65);
        ctx.fillStyle='rgba(25,28,26,.28)';ctx.fillRect(x,y,1,66);ctx.fillRect(x,y,52,1);
      }
      for(let x=0;x<256;x+=isRoof?4:16){ctx.fillStyle='rgba(17,22,21,.24)';ctx.fillRect(x,0,1,256);ctx.fillStyle='rgba(242,239,217,.22)';ctx.fillRect(x+1,0,1,256);}
      for(let k=0;k<6500;k++){const a=random()*.18;ctx.fillStyle=`rgba(${random()>.5?'239,231,211':'20,23,22'},${a})`;ctx.fillRect(random()*256,random()*256,1+random()*2,1+random()*4);}
      for(let k=0;k<24;k++){ctx.fillStyle='rgba(25,29,27,.3)';ctx.fillRect(random()*256,random()*256,1+random()*5,3+random()*13);}
      if(!isRoof){
        ctx.fillStyle='#202a2b';ctx.fillRect(32,78,61,62);ctx.fillStyle='#646a61';ctx.fillRect(33,80,57,3);ctx.fillRect(61,78,2,63);
        ctx.fillStyle='#3a3b35';ctx.fillRect(161,70,54,186);ctx.fillStyle='#9b9a85';ctx.fillRect(161,70,2,185);
        const g=ctx.createLinearGradient(0,0,0,256);g.addColorStop(0,'#0009');g.addColorStop(.25,'#0000');g.addColorStop(1,'#0007');ctx.fillStyle=g;ctx.fillRect(0,0,256,256);
      }else{
        const g=ctx.createLinearGradient(0,0,0,256);g.addColorStop(0,'#0004');g.addColorStop(.48,'#ffffff0c');g.addColorStop(1,'#0005');ctx.fillStyle=g;ctx.fillRect(0,0,256,256);
      }
      ctx.restore();
    }
  }
  const [ground,g]=canvas(1024,768);
  g.fillStyle='#53544a';g.fillRect(0,0,1024,768);
  for(let k=0;k<50000;k++){
    const tone=35+Math.floor(random()*90);g.fillStyle=`rgba(${tone+9},${tone+7},${tone},${.08+random()*.28})`;
    g.fillRect(random()*1024,random()*768,1+random()*6,1+random()*5);
  }
  const gx=x=>(x/38+.5)*1024,gz=z=>(z/29+.5)*768;
  // Baked contact shadows cost no shadow-map pass during playback.
  for(const b of homes){g.save();g.translate(gx(b.x),gz(b.z));g.rotate(-b.angle);g.fillStyle='#151b18';g.shadowColor='#0b1014b0';g.shadowBlur=7;g.fillRect(-b.w*14-7,-b.d*13, b.w*29,b.d*27+8);g.restore();}
  // A curved access lane and narrower alleys follow the cluster, not a square display plinth.
  g.lineCap='round';g.lineJoin='round';
  const lane=(color,width)=>{g.strokeStyle=color;g.lineWidth=width;g.beginPath();for(let x=-17;x<=15;x+=.25){const z=2.5-.62*x+Math.sin(x*.25)*1.1;if(x===-17)g.moveTo(gx(x),gz(z));else g.lineTo(gx(x),gz(z));}g.stroke();};
  lane('#252b29',35);lane('#7d7b6b',26);lane('#565b55',21);
  for(let k=0;k<26;k++){const x=2+random()*7,z=-7+random()*8;const grad=g.createRadialGradient(gx(x),gz(z),0,gx(x),gz(z),35+random()*45);grad.addColorStop(0,'#151b18b0');grad.addColorStop(1,'#151b1800');g.fillStyle=grad;g.fillRect(0,0,1024,768);}
  // Irregular feathered perimeter, leaving the presenter and studio visible.
  const [mask,m]=canvas(1024,768);m.fillStyle='#fff';m.beginPath();m.moveTo(100,140);m.lineTo(340,45);m.lineTo(710,65);m.lineTo(890,170);m.lineTo(960,420);m.lineTo(820,654);m.lineTo(540,708);m.lineTo(255,680);m.lineTo(70,480);m.closePath();m.shadowColor='#fff';m.shadowBlur=28;m.fill();
  g.globalCompositeOperation='destination-in';g.drawImage(mask,0,0);g.globalCompositeOperation='source-over';
  const [smoke,s]=canvas(256,256),pixels=s.createImageData(256,256);
  const hash=(x,y)=>{const n=Math.sin(x*127.1+y*311.7)*43758.5453;return n-Math.floor(n);};
  const noise=(x,y)=>{const ix=Math.floor(x),iy=Math.floor(y);let fx=x-ix,fy=y-iy;fx=fx*fx*(3-2*fx);fy=fy*fy*(3-2*fy);return (hash(ix,iy)*(1-fx)+hash(ix+1,iy)*fx)*(1-fy)+(hash(ix,iy+1)*(1-fx)+hash(ix+1,iy+1)*fx)*fy;};
  const field=(x,y)=>noise(x*4,y*4)*.62+noise(x*9+7,y*9)*.28+noise(x*19,y*19)*.1;
  for(let y=0;y<256;y++)for(let x=0;x<256;x++){
    const u=x/255,v=y/255,n=field(u,v),d=Math.hypot((u-.5)*2,(v-.5)*2);
    const density=Math.max(0,Math.min(1,(1-d+(n-.5)*.65)*3));
    const nx=(u-.5)*2,ny=(v-.5)*2,nz=Math.sqrt(Math.max(0,1-d*d));
    const light=Math.max(0,Math.min(1,.35+(-nx*.45-ny*.35+nz*.5)*.46+(n-.5)*.25));
    const i=(y*256+x)*4;pixels.data[i]=pixels.data[i+1]=pixels.data[i+2]=Math.round(light*255);pixels.data[i+3]=Math.round(density*(.22+n*.65)*255);
  }
  s.putImageData(pixels,0,0);
  return {roof,wall,ground,smoke};
};
