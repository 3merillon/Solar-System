// Find a naturally generated six-stone ground-cover cluster. Trace an independent,
// densely sampled screen ray against its real rock G-buffer pixels to identify
// terrain on each side. The ten-pixel and extended regions are measured separately.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {headless} from './Headless.mjs';
import {capture, ready, runFrames} from './Explorer-Test-Lib.mjs';

const [dir='evidence/local/pebble-shadows', base='http://127.0.0.1:5198/']=process.argv.slice(2);
const W=640,H=400,tan=Math.tan(Math.PI/6);
const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
const add=(a,b)=>a.map((v,i)=>v+b[i]), sub=(a,b)=>a.map((v,i)=>v-b[i]);
const scale=(a,s)=>a.map(v=>v*s), unit=a=>scale(a,1/Math.hypot(...a));
const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const half=h=>(h&32768?-1:1)*((h&31744)?(1+(h&1023)/1024)*2**((h>>10&31)-15):(h&1023)*2**-24);
const isolateContact=512|1024|2048|4096;

function chooseCluster(records){
 const near=records.filter(r=>Math.hypot(...r.position)<26&&r.fade>.99);
 return near.filter(r=>r.list===3).map(r=>{
  const others=near.filter(o=>o.seed!==r.seed);
  return {...r,clearance:Math.min(8,...others.map(o=>Math.hypot(...sub(o.position,r.position))))};
 }).sort((a,b)=>b.clearance-a.clearance||a.seed-b.seed)[0];
}

function classify(positions,normals,eye,root,camera,sun){
 const forward=unit(sub(camera[1],eye)),right=unit(cross(forward,camera[2])),up=cross(right,forward);
 const rootRelative=sub(root,eye),count=W*H;
 const xyz=new Float32Array(positions.buffer,positions.byteOffset,positions.length/4);
 const tags=new Float32Array(count),members=new Uint8Array(count),core=new Uint8Array(count);
 let stones=0;
 for(let i=0;i<count;i++){
  tags[i]=half(normals.readUInt16LE(i*8+6));
  const stone=tags[i]===-103||(tags[i]<=-128&&tags[i]>=-192);
  members[i]=stone&&Math.hypot(xyz[i*4]-rootRelative[0],xyz[i*4+1]-rootRelative[1],xyz[i*4+2]-rootRelative[2])<.78;
  stones+=members[i];
 }
 // Label terrain from dense surface observations, independently of the shader's
 // eight sample locations and intensity. Nearby foreground at the same pixel
 // must also coincide with the actual light ray in metres.
 function source(p,screenX,screenY,sign){
  let nearest=Infinity,interiorLength=0;
  const z0=dot(p,forward),x0=dot(p,right),y0=dot(p,up);
  const dz=dot(sun,forward)*sign,dx=dot(sun,right)*sign,dy=dot(sun,up)*sign;
  for(let t=.006;t<.54;t+=.006){
   const z=z0+t*dz;
   const x=Math.floor(W/2+(x0+t*dx)*H/(2*tan*z)),y=Math.floor(H/2-(y0+t*dy)*H/(2*tan*z));
   if(x<0||y<0||x>=W||y>=H)break;
   const j=y*W+x;if(!members[j])continue;
   const qx=xyz[4*j]-p[0],qy=xyz[4*j+1]-p[1],qz=xyz[4*j+2]-p[2];
   if(sign===1&&tags[j]<=-128&&tags[j]>=-192){
    const frontDepth=xyz[4*j]*forward[0]+xyz[4*j+1]*forward[1]+xyz[4*j+2]*forward[2];
    const chord=(-tags[j]-128)/128*frontDepth/Math.hypot(xyz[4*j],xyz[4*j+1],xyz[4*j+2]);
    const gap=z-frontDepth;
    if(gap>Math.max(.006,.2*chord)&&gap<.8*chord)interiorLength+=.006;
   }
   const along=(qx*sun[0]+qy*sun[1]+qz*sun[2])*sign;
   if(along<0||along>.55)continue;
   const err=Math.hypot(qx-sun[0]*along*sign,qy-sun[1]*along*sign,qz-sun[2]*along*sign);
   if(err<.03)nearest=Math.min(nearest,Math.max(Math.abs(x-screenX),Math.abs(y-screenY)));
  }
  if(interiorLength>.026)core[screenY*W+screenX]=1;
  return nearest;
 }
 const area=new Uint8Array(count);
 for(let y=8;y<H-8;y++)for(let x=8;x<W-8;x++){
  const i=y*W+x;if(tags[i]<-100)continue;
  const p=[xyz[i*4],xyz[i*4+1],xyz[i*4+2]];
  if(Math.hypot(...sub(p,rootRelative))>.88)continue;
  const toward=source(p,x,y,1),away=source(p,x,y,-1);
  if(toward<Infinity&&away===Infinity){if(toward<=10)area[i]=1;else if(toward>12)area[i]=2;}
  if(toward===Infinity&&away<Infinity)area[i]=3;
 }
 return {area,core,stones};
}

function loss(on,off,area){
 const groups=[null,...Array.from({length:3},()=>({receivers:0,darkened:0,sum:0,peak:0}))];
 for(let i=0;i<area.length;i++){
  if(!area[i])continue;
  const row=groups[area[i]],delta=half(off.readUInt16LE(i*8))-half(on.readUInt16LE(i*8));
  row.receivers++;row.darkened+=delta>.025;row.sum+=delta;row.peak=Math.max(row.peak,delta);
 }
 return {adjacent:groups[1],extended:groups[2],opposite:groups[3]};
}

await mkdir(dir,{recursive:true});
const wasm=await fetch(new URL('pkg/solar_explorer_bg.wasm',base));
assert.ok(wasm.ok);
const report={build:createHash('sha256').update(new Uint8Array(await wasm.arrayBuffer())).digest('hex'),directions:[]};
const b=await headless(dir);
const config=options=>b.evaluate('solarExplorer.configure('+JSON.stringify(options)+')');
const target=(file,kind)=>capture(b,dir+'/'+file,W,H,kind);
try{
 await b.send('Page.navigate',{url:new URL('?body=procedural&test=1&quality=high',base).href});
 await ready(b);await b.evaluate('solarExplorer.resize('+W+','+H+');solarExplorer.go("forest");solarExplorer.time=0');
 await config({water:false,atmosphere:false,clouds:false,trees:false,rocks:true,scenery_density:0,buildings:false,
  ground_cover:true,taa:false,scenery_wind:0,shadows:true,contact_shadows:true,shadow_diagnostic:1,cloud_diagnostic:isolateContact});
 const needed='solarExplorer.stats().pending_features.filter(f=>["ground cover","shadows","scenery"].includes(f))';
 for(let i=0;i<600;i++){
  await runFrames(b,3);
  if(!(await b.evaluate(needed)).length)break;
  await b.evaluate('solarExplorer.engine.complete_pending()');await new Promise(r=>setTimeout(r,100));
 }
 assert.deepEqual(await b.evaluate(needed),[],'ground cover and direct-light pipelines must be active');
 await runFrames(b,165);
 const cover=JSON.parse(await b.evaluate('solarExplorer.engine.audit_cover_fade(true)'));
 const cluster=chooseCluster(cover.records);
 assert.ok(cluster,'a visible pebble cluster must be available');
 report.seed=cluster.seed;report.clearance=cluster.clearance;
 const root=add(cover.eye,cluster.position),radial=unit(root),east=unit(cross([0,0,1],radial)),side=cross(radial,east);
 const eye=add(add(root,scale(radial,1.50)),scale(side,1.05)),camera=[eye,root,radial];
 report.camera=camera;report.root=root;
 await b.evaluate('solarExplorer.camera='+JSON.stringify(camera));await runFrames(b,65);
 for(const sign of [1,-1]){
  const prefix=sign>0?'east':'west',sun=unit(add(scale(radial,.48),scale(east,sign*.88)));
  await config({sun,ground_cover:true,contact_shadows:true,shadow_diagnostic:0,cloud_diagnostic:0});
  await runFrames(b,8);await target(prefix+'.png','display');
  await config({shadow_diagnostic:1,cloud_diagnostic:isolateContact});
  await runFrames(b,4);
  const on=await target(prefix+'-on.bin','hdr'),pos=await target(prefix+'-position.bin','position'),normal=await target(prefix+'-normal.bin','normal');
  const {area,core,stones}=classify(pos,normal,eye,root,camera,sun);
  await config({contact_shadows:false});await runFrames(b,3);
  const off=await target(prefix+'-off.bin','hdr');
  const row={sun:prefix,stones,...loss(on,off,area),core:loss(on,off,core).adjacent};
  // Keep the same sun and camera and remove the cluster. The same ground
  // receivers must lose their directional shadows when the source is gone.
  await config({ground_cover:false});await runFrames(b,3);
  const bareOff=await target(prefix+'-bare-off.bin','hdr');
  await config({contact_shadows:true});await runFrames(b,3);
  const bareOn=await target(prefix+'-bare-on.bin','hdr');
  row.withoutCover=loss(bareOn,bareOff,area);
  report.directions.push(row);console.log(JSON.stringify(row));
 }
 for(const row of report.directions){
  assert.ok(row.stones>50&&row.adjacent.receivers>30&&row.extended.receivers>30,'resolved pebbles and ground must be visible');
  assert.ok(row.adjacent.darkened>10&&row.adjacent.peak>.1,'ground immediately beside a pebble must receive contact');
  assert.ok(row.extended.darkened>15&&row.extended.peak>.1,'ground beyond the adjacent ten pixels must receive stone contact');
  assert.ok(row.extended.sum/row.extended.receivers>1.5*row.opposite.sum/Math.max(1,row.opposite.receivers),'the shadow must move to the other side when the Sun reverses');
  assert.ok(row.withoutCover.extended.sum<row.extended.sum*.25,'the extended ground shadow must depend on the pebble geometry');
  assert.ok(row.core.receivers>60&&row.core.sum/row.core.receivers>.15,'ground rays crossing through the middle of a solid stone must be shadowed');
 }
 report.pass=true;
} finally {
 await writeFile(dir+'/report.json',JSON.stringify(report,null,2));await b.close();
}
