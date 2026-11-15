// Dimensioned thick shells in rocket-local Y; model units are illustrative.
// Outer/inner skins, end rims and split seams share the same profile samples.
export function nuriShellData(profile,{wall=.018,segments=48,start=0,span=Math.PI*2}={}){
 const positions=[],indices=[],uv=[],rows=profile.length,stride=segments+1;
 for(let side=0;side<2;side++)for(let j=0;j<rows;j++)for(let k=0;k<=segments;k++){
  const [r,y]=profile[j],a=start+span*k/segments,radius=side?Math.max(.003,r-wall):r;
  positions.push(radius*Math.sin(a),y,radius*Math.cos(a));uv.push(k/segments,j/(rows-1));
 }
 const quad=(a,b,c,d,reverse=false)=>{if(reverse)indices.push(a,c,b,a,d,c);else indices.push(a,b,c,a,c,d);};
 const inner=rows*stride;
 for(let j=0;j<rows-1;j++)for(let k=0;k<segments;k++){
  const a=j*stride+k,b=a+1,c=b+stride,d=a+stride;
  quad(a,b,c,d);quad(inner+a,inner+b,inner+c,inner+d,true);
 }
 for(let k=0;k<segments;k++){
  quad(k,inner+k,inner+k+1,k+1);
  const a=(rows-1)*stride+k;quad(a,a+1,inner+a+1,inner+a);
 }
 if(span<Math.PI*2-.001)for(let j=0;j<rows-1;j++){
  const a=j*stride,b=a+stride;quad(a,b,inner+b,inner+a);
  const c=a+segments,d=b+segments;quad(c,inner+c,inner+d,d);
 }
 return {positions,indices,uv};
}
export const NURI_FAIRING_PROFILE=[[.49,-.525],[.49,.48],[.478,.67],[.446,.88],[.389,1.1],[.311,1.33],[.218,1.54],[.115,1.73],[.035,1.84],[.008,1.87]];
export const NURI_BELL_PROFILE=[[.17,-.18],[.174,-.16],[.156,-.11],[.126,-.035],[.096,.055],[.082,.12],[.086,.17]];
