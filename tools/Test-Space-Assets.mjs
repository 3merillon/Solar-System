// Exercise the shipping worker, map uploads and flight packet path. The same
// run works against a packed development site and a package without data.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {headless} from './Headless.mjs';
import {ready,capture} from './Explorer-Test-Lib.mjs';
import {giantShot} from './Giant-Flight.mjs';

const [base='http://127.0.0.1:5198',folder='evidence/local/space-assets']=process.argv.slice(2);
const dir=resolve(folder);
await mkdir(dir,{recursive:true});
const browser=await headless(dir);
const width=960,height=540;
try{
 await browser.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});
 const url=new URL('./index.html',base+'/');
 url.search=new URLSearchParams({test:'1',body:'solar',at:'699',tdb:'852076800',quality:'medium',tiles:base});
 await browser.send('Page.navigate',{url:url.href});
 await ready(browser);
 await browser.evaluate(`solarExplorer.resize(${width},${height})`);
 await browser.evaluate('solarExplorer.engine.profiling(true)');
 await browser.evaluate(giantShot(699,0));
 const report=await browser.evaluate(`(async()=>{
  const {SolarFlight}=await import('./pkg/solar_explorer.js');
  const {packSite}=await import('./pack-base.js');
  const site=await packSite();
  const names=JSON.parse(SolarFlight.catalogue());
  const missing=['sun','deimos','mimas','ariel','umbriel','titania','oberon','miranda'];
  const expected=site.solar?names.filter(name=>!missing.includes(name)).length:1;
  const arrivals=[],cpu=[],keys=new Set();
  const started=performance.now();
  let count=0,stats;
  for(let frame=1;performance.now()-started<90000;frame++){
   solarExplorer.camera=solarFlight.frame(0,keys,0);
   while(!solarExplorer.step(1/60))await new Promise(r=>setTimeout(r,0));
   await solarExplorer.engine.flush();
   stats=solarExplorer.stats();
   cpu.push(stats.worker_frame_cpu_ms);
   if(stats.solar.maps!==count){
    count=stats.solar.maps;
    arrivals.push({frame,count,cpu:stats.worker_frame_cpu_ms,elapsed:performance.now()-started});
   }
   solarExplorer.telemetry();
   if(count===expected&&(!site.solar||stats.solar.sky_loaded))break;
  }
  return {expected,maps:count,stars:stats.solar.stars,skyLoaded:stats.solar.sky_loaded,packed:site.solar,deviceLost:stats.device_lost,arrivals,cpu};
 })()`);
 await writeFile(join(dir,'report.json'),JSON.stringify(report,null,2));
 assert.equal(report.maps,report.expected,'all expected body maps uploaded');
 assert.equal(report.skyLoaded,report.packed,'full-sky cube readiness matches the installed pack');
 assert.ok(!report.deviceLost,'device stayed available');
 if(report.packed)assert.ok(report.stars>0,'catalogue reached the GPU');
 const image=await capture(browser,join(dir,'saturn.png'),width,height);
 assert.ok(image.some((v,i)=>i%4!==3&&v>48),'illuminated Saturn in flight');
 if(report.packed){
  // Move the camera to Mars while the first asset is arriving. Its observed
  // layer should be the next transfer, ahead of the sky and the catalogue.
  const order=await browser.evaluate(`(async()=>{
   const {packSite}=await import('./pack-base.js');
   const site=await packSite(),worker=new Worker('./space-assets.js',{type:'module'});
   try{return await new Promise((resolve,reject)=>{
    const order=[],timer=setTimeout(()=>reject(Error('priority upload timed out')),15000);
    worker.onerror=event=>{clearTimeout(timer);reject(Error(event.message));};
    worker.onmessage=({data})=>{
     order.push([data.kind,data.layer]);
     if(order.length===2){clearTimeout(timer);resolve(order);}
     else worker.postMessage({preferred:'mars'});
    };
    worker.postMessage({names:['earth','mars','saturn'],site});
   });}finally{worker.terminate();}
  })()`);
  assert.deepEqual(order,[['map',2],['map',1]],'the current flight body has upload priority');
 }
 console.log(JSON.stringify({maps:report.maps,stars:report.stars,frames:report.cpu.length}));
}finally{await browser.close();}
