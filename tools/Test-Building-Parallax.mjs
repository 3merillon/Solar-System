// Reproject two real material G-buffers onto the same square metre of a
// brick gable. The two eyes must see opposite sides of its recessed mortar.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildingSources} from '../web/field/buildings.js';
import {earthBrowser,tileServer} from './Earth-Test-Lib.mjs';
import {capture,runFrames} from './Explorer-Test-Lib.mjs';

const [dir='evidence/local/building-parallax',web='web']=process.argv.slice(2);
await mkdir(dir,{recursive:true});
const W=720,H=448,server=await tileServer({web,port:5364});
const dot=(a,b)=>a.reduce((n,v,i)=>n+v*b[i],0);
const add=(a,b,k=1)=>a.map((v,i)=>v+b[i]*k),sub=(a,b)=>add(a,b,-1);
const unit=a=>a.map(v=>v/Math.hypot(...a));
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const half=Float64Array.from({length:65536},(_,n)=>(n&32768?-1:1)*((n&31744)?(1+(n&1023)/1024)*2**((n>>10&31)-15):(n&1023)*2**-24));
const read=(buffer,i,c)=>half[buffer.readUInt16LE(8*i+2*c)];
const path=Object.assign([[2000,2000],[2070,2000],[2070,2032],[2000,2032]],{closed:true});
const makeWall=material=>buildingSources([{z:14,x:8802,y:5373,layers:{building:{extent:4096,features:[
 {id:1982,paths:[path],properties:{height:10,'roof:shape':'gabled','roof:height':4,'building:material':material,'building:colour':'#9e593e'}}
]}}}]);
let browser;
try{
 const batch=makeWall('brick'),b=new Float32Array(batch.records);
 const anchor=[0,1,2].map(i=>b[i]+b[i+4]),up=unit(anchor);
 const east=Array.from(b.slice(8,11)),north=Array.from(b.slice(12,15)),points=new Float32Array(batch.points);
 const vertex=i=>add(add(anchor,east,points[4*i]),north,points[4*i+1]);
 // Edge one of a four-corner pitched footprint terminates at the ridge.
 const start=vertex(1),end=vertex(2),side=sub(end,start),tangent=unit(side),wall=add(start,side,.5);
 const out=unit(sub(wall,anchor)),len=Math.hypot(...side),sun=unit(add(add(out,up,.8),tangent,.5));
 browser=await earthBrowser(dir,server,{width:W,height:H});
 const configure=o=>browser.evaluate('solarExplorer.configure('+JSON.stringify(o)+')');
 const look=(eye,target)=>browser.evaluate('solarExplorer.camera='+JSON.stringify([eye,target,up]));
 const publish=d=>browser.evaluate('solarExplorer.engine.building_sources(new Uint8Array('+JSON.stringify([...new Uint8Array(d.records)])+'),new Uint8Array('+JSON.stringify([...new Uint8Array(d.points)])+'))');
 await configure({clouds:false,water:false,trees:false,rocks:false,ground_cover:false,buildings:true,taa:false,shadows:false,auto_exposure:false,sun});
 await look(add(add(wall,out,24),up,130),add(wall,up,117));await runFrames(browser,80);
 const terrain=await browser.evaluate('solarExplorer.engine.height(...'+JSON.stringify(up)+')');
 const eye=add(add(wall,out,20),up,terrain+7),initial=add(wall,up,terrain+6);
 await publish(batch);await look(eye,initial);await runFrames(browser,75);
 const pos=await capture(browser,join(dir,'overview.position'),W,H,'position');
 const norm=await capture(browser,join(dir,'overview.normal'),W,H,'normal');
 let ridge=-Infinity;
 for(let i=0;i<W*H;i++){
  if(read(norm,i,3)!==-104)continue;
  const local=[0,1,2].map(j=>eye[j]-wall[j]+pos.readFloatLE(i*16+4*j));
  const x=dot(local,tangent);
  if(Math.abs(dot(local,out))<.035&&Math.abs(x)<len*.2)
   ridge=Math.max(ridge,dot(local,up)+8*Math.abs(x)/len);
 }
 assert.ok(Number.isFinite(ridge),'mapped gable is visible');
 const target=add(wall,up,ridge-2.0); // safely above every opening
 async function sample(name,sideways,range){
  const eye=add(add(target,out,range),tangent,sideways);
  await look(eye,target);await runFrames(browser,6);
  await capture(browser,join(dir,name+'.png'),W,H);
  const normal=await capture(browser,join(dir,name+'.normal'),W,H,'normal');
  const material=await capture(browser,join(dir,name+'.material'),W,H,'material');
  const forward=unit(sub(target,eye)),right=unit(cross(forward,up)),vertical=cross(right,forward);
  const extent=Math.tan(Math.PI/6),samples=[];
  for(let j=0;j<124;j++)for(let i=0;i<268;i++){
   const x=(i-133.5)*.0025,y=(j-61.5)*.0025;
   const local=sub(add(add(target,tangent,x),up,y),eye),d=dot(local,forward);
   const sx=(W*.5+dot(local,right)/d*H/(2*extent))-.5,sy=(H*.5-dot(local,vertical)/d*H/(2*extent))-.5;
   const ix=Math.floor(sx),iy=Math.floor(sy),u=sx-ix,v=sy-iy;
   const ids=[iy*W+ix,iy*W+ix+1,(iy+1)*W+ix,(iy+1)*W+ix+1],weights=[(1-u)*(1-v),u*(1-v),(1-u)*v,u*v];
   assert.ok(ids.every(k=>read(normal,k,3)===-104&&read(material,k,3)>.4),'sample square is opaque wall');
   const mix=(buf,c)=>ids.reduce((sum,k,l)=>sum+weights[l]*read(buf,k,c),0);
   const n=[0,1,2].map(c=>mix(normal,c)),albedo=[0,1,2].map(c=>mix(material,c));
   samples.push({x:x+len*.5,n:dot(n,tangent),up:dot(n,up),g:albedo[1]});
  }
  return samples;
 }
 const left=await sample('brick-left',-1.2,1.25),right=await sample('brick-right',1.2,1.25);
 let area=0,pixels=0,shift=0,normalBias=0,colourDifference=0;
 for(let i=0;i<left.length;i++){
  const a=left[i],b=right[i],phase=((a.x-.24*.047*.5+.06)% .12)-.06;
  if(Math.abs(phase)>.014)continue;
  colourDifference+=Math.abs(b.g-a.g);shift+=Math.sign(phase)*(b.g-a.g);
  normalBias+=b.n-a.n;area+=Math.abs(a.n)>.12||Math.abs(b.n)>.12;pixels++;
 }
 const result={samples:pixels,tiltedFlanks:area,meanAlbedoDifference:colourDifference/pixels,signedMortarShift:shift/pixels,visibleFlankBias:normalBias/pixels};
 // A flat finish is an independent control for perspective reprojection.
 await publish(makeWall('plaster'));await runFrames(browser,50);
 const flatLeft=await sample('plaster-left',-1.2,1.25),flatRight=await sample('plaster-right',1.2,1.25);
 result.plasterNormalDifference=flatLeft.reduce((s,a,i)=>s+Math.abs(a.n-flatRight[i].n),0)/flatLeft.length;
 result.plasterAlbedoDifference=flatLeft.reduce((s,a,i)=>s+Math.abs(a.g-flatRight[i].g),0)/flatLeft.length;
 await publish(batch);await runFrames(browser,50);
 const far=await sample('brick-distance',0,44);
 result.farTangentSlope=Math.max(...far.map(s=>Math.abs(s.n)));
 console.log(result);await writeFile(join(dir,'report.json'),JSON.stringify(result,null,2));
 assert.ok(area>400&&result.visibleFlankBias>.04,'opposing oblique eyes must reveal opposite joint flanks');
 assert.ok(result.meanAlbedoDifference>5*result.plasterAlbedoDifference&&result.signedMortarShift>.001,'the visible mortar must shift toward the observing eye on the original wall plane');
 assert.ok(result.plasterNormalDifference<.002&&result.farTangentSlope<.004,'smooth plaster and distant masonry must retain their geometric normal');
}finally{try{await browser?.close();}finally{server.close();}}
