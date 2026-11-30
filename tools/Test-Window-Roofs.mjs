// The first camera faces a curtain wall. Its red/blue test roof is entirely
// behind the eye. A second, mirrored camera rasterizes the same roof directly
// to provide a pixel-by-pixel visibility reference independent of the tracer.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildingSources} from '../web/field/buildings.js';
import {earthBrowser,settle,tileServer} from './Earth-Test-Lib.mjs';
import {runFrames,capture} from './Explorer-Test-Lib.mjs';

const [dir='evidence/local/window-roofs',web='web',port='5380',mode='candidate']=process.argv.slice(2);
const width=600,height=360,pixels=width*height;
const add=(a,b,s=1)=>a.map((v,i)=>v+b[i]*s);
const unit=v=>v.map(x=>x/Math.hypot(...v));
const dot=(a,b)=>a.reduce((sum,x,i)=>sum+x*b[i],0);
const half=n=>(n&32768?-1:1)*((n&31744)?(1+(n&1023)/1024)*2**((n>>10&31)-15):(n&1023)*2**-24);
const rect=(x,y,u,v)=>Object.assign([[x,y],[u,y],[u,v],[x,v]],{closed:true});
const feature=(id,paths,properties)=>({id,paths,properties});
const main=feature(37,[rect(1950,1980,2090,2022)],{height:31,'building:material':'glass','roof:shape':'flat'});
const blocker=feature(83,[rect(2017,1943,2033,1948)],{height:23,'building:colour':'#aea59c','roof:shape':'flat','roof:colour':'#929292'});
const red='#ea3927',blue='#2359e8';
function sources(shape,paint,mirror){
 const paths=[rect(1981,1862,2062,1928)];
 if(shape==='courtyard')paths.push(rect(1997,1873,2050,1916).reverse());
 const opposite=feature(63,paths,{height:10,'roof:shape':shape==='clipped'?'gabled':['courtyard','occluded'].includes(shape)?'flat':shape,
  'roof:height':4,'roof:colour':paint,'roof:material':'slate','building:material':'plaster','building:colour':'#b5b8b9'});
 const features=mirror?[]:[main];
 const tile=(z,x,y,features)=>({z,x,y,layers:{building:{extent:4096,features}}});
 if(shape==='clipped'){
  // The east end runs past its z17 tile. Import the uncut source ring and
  // let the production importer make the clipped flat roof and seam flags.
  const ring=paths[0].map(p=>p.map(v=>(v-1536)*8));opposite.paths=[Object.assign(ring,{closed:true})];
  return buildingSources([tile(14,8802,5373,features),tile(17,8802*8+3,5373*8+3,[opposite])]);
 }
 features.push(opposite);
 if(shape==='occluded')features.push(blocker);
 return buildingSources([tile(14,8802,5373,features)]);
}
await mkdir(dir,{recursive:true});
const server=await tileServer({port:Number(port),web});let browser;
try{
 browser=await earthBrowser(dir,server,{width,height,quality:'high'});
 const batch=sources('flat',red,false),b=new Float32Array(batch.records),points=new Float32Array(batch.points);
 const anchor=[0,1,2].map(i=>b[i]+b[i+4]),up=unit(anchor),north=[...b.slice(12,15)],east=[...b.slice(8,11)];
 const wall=add(add(anchor,east,(points[0]+points[4])*.5),north,(points[1]+points[5])*.5);
 const camera=(eye,target)=>browser.evaluate('solarExplorer.camera='+JSON.stringify([eye,target,up]));
 const publish=async data=>{
  const bytes=x=>JSON.stringify([...new Uint8Array(x)]);
  await browser.evaluate('solarExplorer.engine.building_sources(new Uint8Array('+bytes(data.records)+'),new Uint8Array('+bytes(data.points)+'))');
 };
 const sun=unit(add(up,north,-.65));
 await browser.evaluate('solarExplorer.configure('+JSON.stringify({clouds:false,water:false,trees:false,rocks:false,ground_cover:false,shadows:false,
  buildings:true,taa:false,auto_exposure:false,sun})+')');
 await camera(add(add(wall,north,10),up,140),add(wall,up,135));
 await settle(browser,{maxFrames:900,quietFrames:65});
 const ground=await browser.evaluate('solarExplorer.engine.height(...'+JSON.stringify(up)+')');
 const target=add(wall,up,ground+20),eye=add(add(wall,north,10),up,ground+24),mirrorEye=add(eye,north,-20);
 const snap=(name,kind='display')=>capture(browser,join(dir,name+(kind==='display'?'.png':'.bin')),width,height,kind);
 // A height-page arrival can lift the two foundations by different amounts
 // between paint captures. Warm both viewpoints against the recorded terrain.
 await camera(mirrorEye,target);await publish(sources('flat',red,true));await settle(browser,{maxFrames:900,quietFrames:65});
 await camera(eye,target);await publish(batch);await settle(browser,{maxFrames:900,quietFrames:65});
 const normal=await snap('receiver-normal','normal'),material=await snap('receiver-material','material'),position=await snap('receiver-position','position');
 const surface=new Uint8Array(pixels);let wallPixels=0,panePixels=0;
 for(let i=0;i<pixels;i++){
  if(half(normal.readUInt16LE(i*8+6))!==-104)continue;
  const rel=[0,1,2].map(j=>position.readFloatLE(i*16+4*j)+eye[j]-wall[j]);
  if(Math.abs(dot(rel,north))>.12)continue;
  wallPixels++;const alpha=half(material.readUInt16LE(i*8+6));
  if(alpha<-.6){surface[i]=1;panePixels++;}else if(alpha>=0)surface[i]=2;
 }
 assert.ok(wallPixels>pixels*.97&&panePixels>pixels*.45,'the opposite building must be off camera and glass must cover enough pixels');
 const results=[];
 const shapes=mode==='baseline'?['flat','gabled']:['flat','gabled','hipped','pyramidal','skillion','dome','courtyard','clipped','occluded'];
 for(const shape of shapes){
  await camera(mirrorEye,target);await publish(sources(shape,red,true));await runFrames(browser,36);
  const direct=await snap(shape+'-direct-material','material'),norm=await snap(shape+'-direct-normal','normal');
  if(shape==='gabled'||shape==='courtyard')await snap(shape+'-direct');
  const reference=new Uint8Array(pixels),incidence=new Float32Array(pixels);
  for(let y=0;y<height;y++)for(let x=0;x<width;x++){
   const k=8*(y*width+width-x-1);
   if(half(norm.readUInt16LE(k+6))!==-104)continue;
   const n=[0,1,2].map(c=>half(norm.readUInt16LE(k+2*c)));
   const r=half(direct.readUInt16LE(k)),b=half(direct.readUInt16LE(k+4));
   if(dot(n,up)>.2&&r>3*b){reference[y*width+x]=1;incidence[y*width+x]=Math.max(0,dot(n,sun));}
  }
  await camera(eye,target);await publish(sources(shape,red,false));await runFrames(browser,36);
  const warm=await snap(shape+'-red');
  const warmWall=await snap(shape+'-red-material','material'),warmLight=await snap(shape+'-red-lit','shaded');
  await publish(sources(shape,blue,false));await runFrames(browser,30);
  const cool=await snap(shape+'-blue');
  const coolWall=await snap(shape+'-blue-material','material'),coolLight=await snap(shape+'-blue-lit','shaded');
  let expected=0,correct=0,exterior=0,leaked=0,opaqueChanges=0,opaqueSamples=0,frameMaskChanges=0,postprocessTint=0;
  const lighting=new Map();
  for(let y=2;y<height-2;y++)for(let x=2;x<width-2;x++){
   const i=y*width+x,k=4*i;
   const changed=warm[k]-cool[k]>=3&&cool[k+2]-warm[k+2]>=3;
   const warmAlpha=half(warmWall.readUInt16LE(i*8+6)),coolAlpha=half(coolWall.readUInt16LE(i*8+6));
   if((warmAlpha>=0)!==(coolAlpha>=0))frameMaskChanges++;
   // Bloom spreads bright reflected light across the finished image, even on
   // a solid mullion. Check the per-surface radiance before that blur instead.
   if(surface[i]&&warmAlpha>=0&&coolAlpha>=0){
    opaqueSamples++;if(changed)postprocessTint++;
    if([0,1,2].some(c=>Math.abs(half(warmLight.readUInt16LE(i*8+2*c))-half(coolLight.readUInt16LE(i*8+2*c)))>.0005))opaqueChanges++;
   }
   if(!surface[i]||warmAlpha>=-.6||coolAlpha>=-.6)continue;
   // Rasterized pixels and the secondary ray's outward surface bias can
   // differ by a pixel at a silhouette. Score interiors on both sides.
   const center=reference[i];
   if([i-2,i+2,i-2*width,i+2*width].some(j=>reference[j]!==center))continue;
   if(center){
    expected++;if(changed)correct++;
    if(warmAlpha<-.97&&coolAlpha<-.97){
     const cosine=Math.round(incidence[i]*50)/50,signal=warm[k]-cool[k]+cool[k+2]-warm[k+2];
     const group=lighting.get(cosine)??{cosine,signal:0,count:0};
     group.signal+=signal;group.count++;lighting.set(cosine,group);
    }
   }else{exterior++;if(changed)leaked++;}
  }
  const litFaces=[...lighting.values()].filter(g=>g.count>100).sort((a,b)=>a.cosine-b.cosine).map(g=>({...g,signal:g.signal/g.count}));
  const row={shape,expected,correct,exterior,leaked,opaqueSamples,opaqueChanges,frameMaskChanges,postprocessTint,litFaces};results.push(row);console.log(row);
  await writeFile(join(dir,'report.json'),JSON.stringify({wallPixels,panePixels,results},null,2));
 }
 for(const row of results){
  assert.ok(row.expected>800,'direct view must resolve the roof');
  if(mode==='baseline')assert.ok(row.correct<row.expected*.01,'unchanged renderer should miss the reflected roof: '+JSON.stringify(row));
  else assert.ok(row.correct>row.expected*.94,'reflected roof must match direct raster coverage: '+JSON.stringify(row));
  assert.ok(row.leaked<row.exterior*.005&&row.opaqueSamples>1000&&row.opaqueChanges===0&&row.frameMaskChanges===0,
   'roof tint must respect silhouettes, courtyards and opaque frames: '+JSON.stringify(row));
 }
 for(const shape of mode==='baseline'?[]:['courtyard','occluded']){
  const remaining=results.find(r=>r.shape===shape).correct;
  assert.ok(remaining<results[0].correct*.85&&remaining>results[0].correct*.25,shape+' must remove part of the roof reflection');
 }
 if(mode!=='baseline'){
  const lights=results.find(r=>r.shape==='dome').litFaces,dark=lights[0],light=lights.at(-1);
  assert.ok(light.cosine-dark.cosine>.12&&light.signal>dark.signal+4,'glazing must retain directional lighting across individual dome panels');
 }
}finally{try{await browser?.close();}finally{server.close();}}
