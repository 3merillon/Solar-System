// Move down the Val d'Illiez above the Vièze. A distant water proxy used to
// flicker across the hillside within a few metres of the lens. The G-buffer
// distinguishes that false shallow hit from the visible river on the floor.
// Supply --tiles=URL for a fixture proxy, or use the app's normal data sources.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve} from 'node:path';
import {headless,heading,look,ready,toEye} from './Earth-Test-Lib.mjs';
import {capture} from './Explorer-Test-Lib.mjs';

const arg=(key,fallback)=>process.argv.find(s=>s.startsWith('--'+key+'='))?.slice(key.length+3)??fallback;
const base=arg('base','http://127.0.0.1:5198'),dir=resolve(arg('out','evidence/local/alpine-water-visibility'));
const url=new URL(base);url.search=new URLSearchParams({body:'solar',at:'399',quality:'ultra',test:'1',tdb:'837720000'});
if(arg('tiles',''))url.searchParams.set('tiles',arg('tiles',''));
const width=1920,height=1080;
const views=[
 [6.880012979,46.183153687,1302.830488,89.971318194,-6.029632],
 [6.881202274,46.183738292,1327.347667,92.005845274,-5.798222222],
 [6.882452241,46.184350888,1354.052994,94.062505069,-5.559985778]
];
await mkdir(dir,{recursive:true});
const browser=await headless(dir),report={views:[]};
try{
 report.build=await fetch(new URL('/pkg/explorer-manifest.json',base)).then(r=>r.json()).then(m=>m.wasm_sha256);
 await browser.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 await browser.send('Page.navigate',{url:url.href});await ready(browser);
 await browser.evaluate(`(async()=>{
  const e=solarExplorer,s=solarFlight;e.paused=true;e.time=545/60;s.setTime(837720000);
  await e.resize(${width},${height});await e.configure({...e.presets.ultra,lod_distance:16,scenery_detail:2,cloud_refresh:1,cloud_steps:256,cover_reach:280,atmosphere_steps:24,relief_steps:8});
  document.getElementById('solar-trails').checked=false;
  window.advance=async()=>{while(!e.step(1/60))await new Promise(r=>setTimeout(r,2));await e.engine.flush();};
  window.preload=async()=>{for(let i=0;i<90;i++)await advance();const z=e.stats();return z.solar?.surface_shown&&z.solar?.blend===1&&z.data_lag.camera_level_deficit===0&&z.data_lag.camera_albedo_deficit===0;};
  window.check=async()=>{
   const read=async(name,Type)=>{const bytes=await e.capture(name);return new Type(bytes.buffer,bytes.byteOffset,bytes.byteLength/Type.BYTES_PER_ELEMENT);};
   const water=await read('water',Uint16Array),ocean=await read('ocean',Float32Array),ground=await read('position',Float32Array);
   let leaks=0,nearHits=0,river=0;const witnesses=[];
   for(let y=0;y<${height};y++)for(let x=0;x<${width};x++){
    const i=y*${width}+x,a=water[4*i+3];if(a<=0x3c00)continue;
    if(y>=.65*${height}&&ground[4*i+3]>600&&ground[4*i+3]<1100)river++;
    if(y<.34*${height}||y>.55*${height}||a<=0x3e00)continue;
    const depth=ocean[2*i+1],proxy=ocean[2*i],dist=Math.hypot(ground[4*i],ground[4*i+1],ground[4*i+2]);
    // This rectangle looks across open air toward the dry hillside. The
    // river is hundreds of metres below the lens here. Count both raster
    // and mapped interfaces, independently of the shader's bed clearance.
    let t=Math.abs(proxy);
    if(a>=0x4200){const alpha=(1+(a&1023)/1024)*2**(((a>>10)&31)-15);t=((alpha-3)*10)**2;}
    if(x>1340&&x<1807&&y>420&&y<480&&t>0&&t<700&&dist>t+100){
     nearHits++;if(witnesses.length<3)witnesses.push({x,y,t,dist});
    }
    // A materially covered interface inside solid hillside, in front of the
    // visible high ground. Eight metres exceeds the waves and shore fringe.
    if(a<0x4200&&proxy>0&&proxy<dist&&depth< -8&&ground[4*i+3]>1100){
     leaks++;if(witnesses.length<3)witnesses.push({x,y,t,depth});
    }
   }return {leaks,nearHits,river,witnesses};};
 })()`);
 for(const [lon,lat,alt,azimuth,pitch] of views){
  const eye=toEye(lon,lat,alt),forward=heading(lon,lat,azimuth,Math.tan(pitch*Math.PI/180)),camera=[...look(eye,forward),eye.map(v=>v/Math.hypot(...eye))];
  await browser.evaluate('solarFlight.flight.jump_camera(399,new Float64Array('+JSON.stringify(camera.flat())+'));solarExplorer.camera=solarFlight.frame(0,new Set(),0);true');
  let loaded=false;
  for(let attempt=0;attempt<12;attempt++){loaded=await browser.evaluate('preload()');if(loaded&&attempt>0)break;}
  assert.ok(loaded,'height and imagery must be resident at the flight camera');
  const samples=[];
  for(let phase=0;phase<8;phase++){samples.push(await browser.evaluate('(async()=>{await advance();return check()})()'));}
  if(report.views.length===1)await capture(browser,resolve(dir,'champery.png'),width,height);
  report.views.push({lon,lat,alt,samples});console.log(alt,samples.map(s=>[s.leaks,s.nearHits,s.river]));
 }
 assert.ok(report.views[1].samples.every(s=>s.river>128),'the Vièze must remain visible in the valley');
 assert.ok(report.views.every(v=>v.samples.every(s=>s.nearHits===0)),'water visible in the air in front of the dry hillside');
 assert.ok(report.views.every(v=>v.samples.every(s=>s.leaks===0)),'a water interface lies inside dry ground in front of the Alpine ridge');
}finally{await writeFile(resolve(dir,'result.json'),JSON.stringify(report,null,2));await browser.close();}
