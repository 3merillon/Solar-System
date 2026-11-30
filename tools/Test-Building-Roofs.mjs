// Read actual world-space positions for six roofs on one rotated footprint.
// The independent reference uses distances to the rectangle's four eaves.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildingSources} from '../web/field/buildings.js';
import {earthBrowser,tileServer} from './Earth-Test-Lib.mjs';
import {capture,runFrames} from './Explorer-Test-Lib.mjs';

const [dir='evidence/local/building-roofs',web='web']=process.argv.slice(2);
await mkdir(dir,{recursive:true});
const width=640,height=400,server=await tileServer({web,port:5290});
const ring=Object.assign([[2000,2000],[2060,2030],[2046,2058],[1986,2028]],{closed:true});
const finish={gabled:{'roof:material':'tiles'},hipped:{'roof:material':'slate','roof:colour':'#485a72'},
 dome:{'roof:material':'copper','roof:colour':'#568e7c'}};
const source=(shape,properties={})=>buildingSources([{z:14,x:8802,y:5373,layers:{building:{extent:4096,features:[
 {id:1907,properties:{height:12,'roof:height':4,'roof:shape':shape,'building:colour':'#b4a594',...finish[shape],...properties},paths:[ring]}
]}}}]);
const dot=(a,b)=>a.reduce((sum,x,i)=>sum+x*b[i],0);
const unit=a=>a.map(x=>x/Math.hypot(...a));
const add=(a,b,scale=1)=>a.map((x,i)=>x+scale*b[i]);
const half=n=>(n&32768?-1:1)*((n&31744)?(1+(n&1023)/1024)*2**((n>>10&31)-15):(n&1023)*2**-24);
const quantile=(a,p)=>a[Math.floor((a.length-1)*p)];
const reference=(shape,u,v,aspect)=>{
 const eave=Math.min(v,1-v)*2,end=Math.min(u,1-u)*2;
 if(shape==='flat')return 0;
 if(shape==='gabled')return eave;
 if(shape==='hipped')return Math.min(eave,end*aspect);
 if(shape==='skillion')return v;
 const pyramid=Math.min(eave,end);
 if(shape==='dome')return pyramid<.34?pyramid*.75/.34:.75+(pyramid-.34)*.25/.66;
 return pyramid;
};
let browser;
try{
 browser=await earthBrowser(dir,server,{width,height});
 const sample=source('gabled'),b=new Float32Array(sample.records);
 const up=unit([0,1,2].map(i=>b[i]+b[i+4])),anchor=up.map(x=>x*6371000);
 const east=b.slice(8,11),north=b.slice(12,15);
 const camera=async(eye,target,vertical)=>browser.evaluate('solarExplorer.camera='+JSON.stringify([eye,target,vertical]));
 await browser.evaluate('solarExplorer.configure({taa:false,clouds:false,water:false,trees:false,rocks:false,ground_cover:false,buildings:true,auto_exposure:false})');
 await camera(add(anchor,up,180),anchor,Array.from(north));await runFrames(browser,80);
 const terrain=await browser.evaluate('solarExplorer.engine.height(...'+JSON.stringify(up)+')');
 const top=add(anchor,up,terrain+46),target=add(anchor,up,terrain+8);
 // Across one corner both gables and the hip end are in silhouette.
 const side=unit(add(Array.from(east),Array.from(north),.66));
 const street=add(add(anchor,side,36),up,terrain+17);
 const results=[],masks={};
 for(const shape of ['flat','gabled','hipped','skillion','pyramidal','dome']){
  const batch=source(shape),p=new Float32Array(batch.points),corners=Array.from({length:4},(_,i)=>[p[4*i],p[4*i+1]]);
  const a=corners[0],long=add(corners[1],a,-1),across=add(corners[3],a,-1);
  const along=unit(long),cross=unit(across),aspect=Math.hypot(...long)/Math.hypot(...across);
  await browser.evaluate('solarExplorer.engine.building_sources(new Uint8Array('+JSON.stringify([...new Uint8Array(batch.records)])+'),new Uint8Array('+JSON.stringify([...new Uint8Array(batch.points)])+'))');
  await camera(top,target,Array.from(north));await runFrames(browser,50);
  const normal=await capture(browser,join(dir,shape+'-normal.bin'),width,height,'normal');
  const position=await capture(browser,join(dir,shape+'-position.bin'),width,height,'position');
  const roofImage=await capture(browser,join(dir,shape+'-above.png'),width,height);
  const residual=[],heights=[],rgb=[0,0,0];
  for(let i=0;i<width*height;i++){
   if(half(normal.readUInt16LE(8*i+6))!==-104)continue;
   const local=[0,1,2].map(j=>top[j]-anchor[j]+position.readFloatLE(16*i+4*j));
   const q=[dot(local,east)-a[0],dot(local,north)-a[1]];
   const u=dot(q,along)/Math.hypot(...long),v=dot(q,cross)/Math.hypot(...across);
   if(u<.015||u>.985||v<.015||v>.985)continue;
   const h=dot(local,up);
   heights.push(h);residual.push(h-4*reference(shape,u,v,aspect));
   for(let k=0;k<3;k++)rgb[k]+=roofImage[4*i+k];
  }
  assert.ok(residual.length>1000,shape+' missing roof in position buffer');
  residual.sort((a,b)=>a-b);heights.sort((a,b)=>a-b);
  const spread=quantile(residual,.99)-quantile(residual,.01),relief=quantile(heights,.99)-quantile(heights,.01);
  assert.ok(spread<.08,shape+' roof deviates from its faces by '+spread+' m');
  assert.ok(shape==='flat'?relief<.05:relief>2.8,shape+' has '+relief+' m of visible relief');
  const meanRGB=rgb.map(v=>v/residual.length);
  if(shape==='gabled')assert.ok(meanRGB[0]>meanRGB[2]*1.25,'warm uncoloured clay');
  if(shape==='hipped')assert.ok(meanRGB[2]>meanRGB[0]*1.15,'tagged blue slate');
  if(shape==='dome')assert.ok(meanRGB[1]>meanRGB[0]*1.15,'tagged copper patina');
  await camera(street,target,up);await runFrames(browser,15);
  const image=await capture(browser,join(dir,shape+'.png'),width,height);
  assert.equal(image.length,width*height*4);
  const normals=await capture(browser,join(dir,shape+'-street.bin'),width,height,'normal');
  const mask=Buffer.alloc(width*height);
  for(let i=0;i<mask.length;i++)mask[i]=Number(half(normals.readUInt16LE(i*8+6))===-104);
  masks[shape]=mask;
  const different=mask.reduce((n,v,i)=>n+Number(v!==masks.flat[i]),0);
  if(shape!=='flat')assert.ok(different>40,shape+' must change the actual roof outline');
  results.push({shape,samples:heights.length,referenceSpreadMetres:spread,reliefMetres:relief,silhouettePixels:different,meanRGB});
 }
 await runFrames(browser,4);
 const last=await capture(browser,join(dir,'repeat.bin'),width,height,'normal');
 for(let i=0;i<masks.dome.length;i++)assert.equal(Number(half(last.readUInt16LE(i*8+6))===-104),masks.dome[i]);
 await writeFile(join(dir,'report.json'),JSON.stringify(results,null,2));console.table(results);
 // Look squarely at the triangular wall above the eave. Below it we must
 // see real glazing. Above it the wall retains only its finish, including
 // on a building with a glass curtain wall below. Its world positions
 // isolate this end wall from the sloped roof immediately behind it.
 const gableResults=[];
 for(const material of ['plaster','glass']){
  const batch=source('gabled',{height:10,'roof:height':5,'building:material':material});
  const points=new Float32Array(batch.points),rec=new Float32Array(batch.records);
  const x=(points[4]+points[8])*.5,y=(points[5]+points[9])*.5;
  const offset=add(east.map(v=>v*x),north,y),end=add(anchor,offset),out=unit(offset);
  const target=add(end,up,terrain+5),eye=add(target,out,16);
  await browser.evaluate('solarExplorer.engine.building_sources(new Uint8Array('+JSON.stringify([...new Uint8Array(batch.records)])+'),new Uint8Array('+JSON.stringify([...new Uint8Array(batch.points)])+'))');
  await camera(eye,target,up);await runFrames(browser,35);
  await capture(browser,join(dir,'gable-end-'+material+'.png'),width,height);
  const pos=await capture(browser,join(dir,'gable-end-position.bin'),width,height,'position');
  const normal=await capture(browser,join(dir,'gable-end-normal.bin'),width,height,'normal');
  const mat=await capture(browser,join(dir,'gable-end-material.bin'),width,height,'material');
  const wall=[];let ridge=-Infinity;
  for(let i=0;i<width*height;i++){
   if(half(normal.readUInt16LE(8*i+6))!==-104)continue;
   const local=[0,1,2].map(k=>eye[k]-end[k]+pos.readFloatLE(16*i+4*k));
   const n=[0,1,2].map(k=>half(normal.readUInt16LE(8*i+2*k)));
   if(Math.abs(dot(local,out))>.08||Math.abs(dot(n,up))>.08)continue;
   const h=dot(local,up);ridge=Math.max(ridge,h);wall.push([i,h]);
  }
  let triangular=0,glazedAbove=0,marked=0,glazedBelow=0,maxColourDeviation=0;
  for(const [i,h] of wall){
   const above=h-(ridge-5),alpha=half(mat.readUInt16LE(8*i+6));
   if(above<-.20&&above>-4.6&&alpha<-.02)glazedBelow++;
   if(above<.20||above>4.75)continue;
   triangular++;
   if(alpha<0)glazedAbove++;
   // Bare plaster varies by at most .5*(.095+.18) of its tagged
   // albedo. Untextured glass-building infill is the tagged wall colour.
   const deviation=Math.max(...[0,1,2].map(k=>Math.abs(half(mat.readUInt16LE(8*i+2*k))/rec[24+k]-1)));
   maxColourDeviation=Math.max(maxColourDeviation,deviation);
   if(deviation>(material==='plaster'?.14:.002)||Math.abs(alpha-.85)>.002)marked++;
  }
  gableResults.push({material,triangular,glazedAbove,marked,glazedBelow,maxColourDeviation});
 }
 await writeFile(join(dir,'gable-ends.json'),JSON.stringify(gableResults,null,2));console.table(gableResults);
 for(const row of gableResults)assert.ok(row.triangular>1000&&row.glazedBelow>500&&row.glazedAbove===0&&row.marked===0,JSON.stringify(row));
}finally{try{await browser?.close();}finally{server.close();}}
