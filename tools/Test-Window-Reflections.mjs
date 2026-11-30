// A neighbour behind the observer changes colour, then moves out of the reflection.
// Only a real secondary ray from the glass can see this change.
// For stage timings, pass DIR WEB PORT candidate --profile --settle. Add
// --pinned for base-pack-only terrain and --match=PREVIOUS/report.json to
// require both arms to have the same camera, page state and facade coverage.
import assert from 'node:assert/strict';
import {mkdir,readFile,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildingSources} from '../web/field/buildings.js';
import {earthBrowser,settle,tileServer} from './Earth-Test-Lib.mjs';
import {runFrames,capture} from './Explorer-Test-Lib.mjs';

const [dir='evidence/local/window-reflections',web='web',port='5350',mode='candidate']=process.argv.slice(2);
const profile=process.argv.includes('--profile'),settled=process.argv.includes('--settle'),pinned=process.argv.includes('--pinned');
const match=process.argv.find(v=>v.startsWith('--match='))?.slice(8);
const width=800,height=450;
const add=(a,b,s=1)=>a.map((v,i)=>v+b[i]*s);
const unit=v=>v.map(x=>x/Math.hypot(...v));
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
function footprint(id,bounds,metres,colour,material='plaster'){
 const [x,y,u,v]=bounds;
 return {id,properties:{height:metres,'roof:shape':'flat','building:material':material,'building:colour':colour},
  paths:[Object.assign([[x,y],[u,y],[u,v],[x,v]],{closed:true})]};
}
const main=footprint(37,[1980,1980,2060,2022],8,'#dedacc',profile?'brick':'plaster');
function sources(paint,offset=0){
 const opposite=footprint(63,[1990+offset,1870,2050+offset,1925],14,paint);
 return buildingSources([{z:14,x:8802,y:5373,layers:{building:{extent:4096,features:[main,opposite]}}}]);
}
await mkdir(dir,{recursive:true});
// The base pack is bundled in the snapshot. A deterministic 404 on every
// remote tile leaves exactly those pages available without relying on a path
// missing on the workstation.
const server=await tileServer({port:Number(port),web,notfound:pinned?1:0});
function dataState(s){
 const l=s.data_lag;
 return {resident:l.pages_resident,uploaded:l.pages_uploaded,inFlight:l.pages_in_flight,queued:l.pages_queued,
  fieldInFlight:s.field?.inFlight??0,fieldQueued:s.field?.queued??0,
  heightDeficit:l.camera_level_deficit,albedoDeficit:l.camera_albedo_deficit,sourceLevels:s.source_levels,
  width:s.width,height:s.height,buildings:s.buildings?.sources};
}
function quantiles(values){
 const sorted=values.filter(Number.isFinite).sort((a,b)=>a-b);
 const q=p=>sorted[Math.ceil(sorted.length*p)-1];
 return {frames:sorted.length,medianMs:q(.5),p95Ms:q(.95)};
}
async function waitForPages(browser){
 const status=await settle(browser,{maxFrames:2400,quietFrames:80});
 assert.equal(status.quiet,80,'streaming must be idle before the sample');
}
let browser;
try{
 browser=await earthBrowser(dir,server,{width,height,quality:'high'});
 const first=sources('#db3521');
 const f=new Float32Array(first.records),p=new Float32Array(first.points);
 const anchor=[0,1,2].map(i=>f[i]+f[i+4]),up=unit(anchor);
 const north=[...f.slice(12,15)],east=[...f.slice(8,11)];
 const wall=add(add(anchor,east,(p[0]+p[4])/2),north,(p[1]+p[5])/2);
 const eye=h=>add(add(wall,north,10),up,h+4);
 const watch=async h=>browser.evaluate('solarExplorer.camera='+JSON.stringify([eye(h),add(wall,up,h+4),up]));
 const sun=unit(add(up,north,-.85));
 await browser.evaluate('solarExplorer.configure('+JSON.stringify({clouds:false,water:false,trees:false,rocks:false,ground_cover:false,shadows:false,buildings:true,taa:false,auto_exposure:false,sun})+')');
 await watch(110);await runFrames(browser,100);
 const ground=await browser.evaluate('solarExplorer.engine.height(...'+JSON.stringify(up)+')');
 // The pinned Earth elevation at this fixed camera keeps the eye identical
 // across replay modes and across asynchronous full-resolution arrivals.
 const cameraBase=settled?45.85598011862666:ground;
 await watch(cameraBase);await runFrames(browser,60);
 const images=[];let timing;
 for(const [label,data] of [['red',first],['blue',sources('#225cde')],['moved',sources('#225cde',400)]]){
  const bytes=x=>JSON.stringify([...new Uint8Array(x)]);
  await browser.evaluate('solarExplorer.engine.building_sources(new Uint8Array('+bytes(data.records)+'),new Uint8Array('+bytes(data.points)+'))');
  await runFrames(browser,80);
  if(label==='red'&&profile){
   if(settled)await waitForPages(browser);
   await browser.evaluate('solarExplorer.engine.profiling(true);solarExplorer.telemetry()');
   await runFrames(browser,30);
   const before=dataState(await browser.evaluate('solarExplorer.stats()'));
   const sample=await runFrames(browser,120);
   const rows=sample.rows.filter(r=>Number.isFinite(r.gpu_span_ms)&&r.gpu_ms?.length===sample.stats.stage_names.length);
   assert.ok(rows.length>=100,'whole-frame and per-stage GPU timestamps required');
   const spans=quantiles(rows.map(r=>r.gpu_span_ms));
   const stages=Object.fromEntries(sample.stats.stage_names.map((name,i)=>[name,quantiles(rows.map(r=>r.gpu_ms[i]))]));
   const after=dataState(sample.stats);
   timing={frames:spans.frames,gpuMedianMs:spans.medianMs,gpu95Ms:spans.p95Ms,stages,before,after,pinned,settled,
    patches:sample.stats.patches,triangles:sample.stats.triangles};
   assert.ok(stages.scenery_shading?.frames>=100,'scenery shading timestamps required');
   if(settled){
    assert.deepEqual(after,before,'terrain data changed during the timed frames');
    assert.equal(after.inFlight+after.queued+after.fieldInFlight+after.fieldQueued,0);
    if(pinned)assert.equal(after.resident,1020,'only the base pack may be resident');
   }
  }
  images.push(await capture(browser,join(dir,label+'.png'),width,height));
 }
 const normal=await capture(browser,join(dir,'normal.bin'),width,height,'normal');
 const pos=await capture(browser,join(dir,'position.bin'),width,height,'position');
 const camera=await browser.evaluate('solarExplorer.camera[0]');
 const [red,blue,moved]=images;
 const material=mode==='baseline'?null:await capture(browser,join(dir,'material.bin'),width,height,'material');
 let wallPixels=0,changed=0,stable=0,movedAgain=0,glazedChanges=0;
 for(let i=0;i<width*height;i++){
  if(normal.readUInt16LE(i*8+6)!==0xd680)continue; // binary16 -104
  const rel=[0,1,2].map(j=>camera[j]+pos.readFloatLE(i*16+4*j)-wall[j]);
  if(Math.abs(dot(rel,north))>.12)continue;
  wallPixels++;
  const k=i*4;
  if(red[k]-blue[k]>=3&&blue[k+2]-red[k+2]>=3){
   changed++;
   if(material&&(material.readUInt16LE(i*8+6)&0x8000))glazedChanges++;
   if(Math.abs(moved[k]-blue[k])+Math.abs(moved[k+2]-blue[k+2])>=6)movedAgain++;
  }
  if([0,1,2].every(c=>Math.abs(red[k+c]-blue[k+c])<=1))stable++;
 }
 const report={wallPixels,changed,glazedChanges,stable,movedAgain,ground,cameraBase,timing};
 console.log({...report,timing:timing&&{...timing,stages:Object.fromEntries(Object.entries(timing.stages).filter(([,v])=>v.medianMs>.01))}});
 await writeFile(join(dir,'report.json'),JSON.stringify(report,null,2));
 if(match){
  const other=JSON.parse(await readFile(match,'utf8'));
  assert.ok(other.timing?.settled&&timing?.settled,'paired comparisons require --profile --settle');
  assert.equal(timing.pinned,other.timing.pinned);assert.equal(cameraBase,other.cameraBase);
  // Upload totals can include evictions during warmup. What both arms have
  // to agree on is resident data and requested/served camera resolution.
  const {uploaded:oldUploads,...oldState}=other.timing.after;
  const {uploaded:newUploads,...newState}=timing.after;
  assert.deepEqual(newState,oldState,'arms differ in settled scene data');
  assert.equal(wallPixels,other.wallPixels,'arms must render the same facade coverage');
 }
 assert.ok(wallPixels>10000,'target facade must fill the view');
 if(mode!=='baseline'){
  assert.ok(changed>wallPixels*.015,'off-camera paint must be visible on the target');
  assert.ok(glazedChanges>=changed*.96,'strong reflected colour must be confined to glazing');
  assert.ok(stable>wallPixels*.45,'opaque masonry must retain its colour');
  assert.ok(movedAgain>changed*.70,'moving the reflector must remove the coloured image');
 }
}finally{try{await browser?.close();}finally{server.close();}}
