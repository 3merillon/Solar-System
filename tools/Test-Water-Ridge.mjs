// Real measured-body render against a known peninsula and a visible lake. The reference
// intersects the analytic ridge crest independently of the renderer's depth or water masks.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdir,writeFile} from 'node:fs/promises';
import {headless} from './Headless.mjs';
import {capture,runFrames} from './Explorer-Test-Lib.mjs';

const arg=(key,fallback)=>process.argv.find(v=>v.startsWith('--'+key+'='))?.slice(key.length+3)??fallback;
const dir=arg('out','evidence/local/water-ridge'),base=arg('base','http://127.0.0.1:5198/');
const far=arg('scene','coast')==='coast',taa=process.argv.includes('--taa'),W=384,H=240;
await mkdir(dir,{recursive:true});
const browser=await headless(dir),report={scene:far?'coast':'lake',taa,frames:[]};
try{
 const wasm=await fetch(new URL('pkg/solar_explorer_bg.wasm',base));
 assert.ok(wasm.ok,'the tested WASM is served');
 report.build=createHash('sha256').update(new Uint8Array(await wasm.arrayBuffer())).digest('hex');
 await browser.send('Page.navigate',{url:new URL('field/chart.js',base).href});
 await browser.evaluate(`(async()=>{
  const far=${far},R=6371000,W=${W},H=${H};
  document.body.innerHTML='<canvas width="${W}" height="${H}"></canvas>';
  const {createWorkerExplorer}=await import('${base}worker-client.js');
  const engine=await createWorkerExplorer(document.querySelector('canvas'),()=>{},e=>{window.fatal=e},'full','earth');
  const settings={...JSON.parse(engine.settings()),shadows:false,clouds:false,ground_cover:false,trees:false,rocks:false,buildings:false,atmosphere:false,ground_detail:false,water_reflections:false,wave_height:0,render_scale:1,fetch_limits:false,taa:${taa},auto_exposure:false,bloom:false,sun:[0,.5,.866]};
  await engine.configure(JSON.stringify(settings));
  // A peaked peninsula across the view, with a gap to the right. At sea the
  // crest is 230 m above the water. The inland stream has a 22 m crest.
  const level=far?0:300,crest=far?20500:235,halfWidth=far?3600:8,crestHeight=far?230:22,end=far?1400:22;
  const baseHeight=level-(far?16:5),eyeHeight=level+(far?850:30),kind=far?1:2;
  const cutoff=far?5:11,clamp=(a,lo,hi)=>Math.max(lo,Math.min(hi,a));
  const slopeWidth=far?1500:7;
  const at=(x,y)=>{
   const along=Math.max(0,1-Math.abs(y-crest)/halfWidth),across=clamp((end-x)/slopeWidth,0,1);
   return baseHeight+(crestHeight+level-baseHeight)*along*across;
  };
  const zero=new Uint8Array(264*264*2),empty=new Uint8Array(0),image=new Uint8Array(264*264*4);
  for(let i=0;i<image.length;i+=4)image.set([108,124,73,255],i);
  window.offset=0;window.setView=shift=>{
   offset=shift;const norm=Math.hypot(shift,R),up=[shift/norm,0,R/norm],eye=up.map(k=>k*(R+eyeHeight));
   const pitch=far?.039:.13,forward=[-up[0]*pitch,1,-up[2]*pitch];
   solarExplorer.camera=[eye,eye.map((v,i)=>v+forward[i]*1000),up];
  };
  window.solarExplorer={engine,frames:0,step(dt){const sent=engine.render(this.camera.flat(),dt,0);if(sent)this.frames++;return sent;},stats:()=>JSON.parse(engine.stats()),telemetry:()=>JSON.parse(engine.telemetry()),capture:k=>engine.capture(k)};
  setView(0);
  window.make=async(p,refined=true)=>{
   const keys=[p.face,p.level,p.x,p.y];if(p.channel){await engine.page_arrived(1,...keys,0,0,2,image,new Float32Array(0));return;}
   const cell=2*R/(256*2**p.level),size=256*cell;
   const left=(p.x-2**(p.level-1))*size,bottom=(p.y-2**(p.level-1))*size;
   if(p.face!==4||p.level<cutoff||bottom>crest+halfWidth+35*cell||bottom+size<crest-halfWidth-35*cell||left>end+35*cell||!refined){
    const h=far||refined?baseHeight:level+12;
    await engine.page_arrived(0,...keys,h,0,2,zero,Float32Array.of(level));
    await engine.water_page_arrived(...keys,0,0,kind,level,empty);return;
   }
   const height=new Uint16Array(264*264),wet=new Uint16Array(264*264*4);
   for(let j=0,i=0;j<264;j++)for(let k=0;k<264;k++,i++){
    const x=left+(k-3)*cell,y=bottom+(j-3)*cell,h=at(x,y);
    height[i]=Math.round((h-baseHeight)*100);
    // Signed shore distance for the two sides and outer tip of the peninsula.
    const distance=Math.min(halfWidth*(1-(level-baseHeight)/(crestHeight+level-baseHeight))-Math.abs(y-crest),end-x);
    wet[4*i]=Math.round(clamp(32768+distance/cell*512,16384,49152));wet[4*i+1]=distance>32*cell?65535:0;
    wet[4*i+2]=(kind<<8)+Math.round(255*clamp(.5-distance/cell,0,1));
   }
   await engine.page_arrived(0,...keys,baseHeight,.01,2,new Uint8Array(height.buffer),Float32Array.of(level));
   await engine.water_page_arrived(...keys,level,0,-1,0,new Uint8Array(wet.buffer));
  };
  for(let face=0;face<6;face++)await make({face,level:0,x:0,y:0},far);
  window.supply=async()=>{
   const text=await engine.page_commands();if(!text)return;
   for(const p of JSON.parse(text).pages)await make(p,far);
  };
  window.refine=async()=>{
   // Explicit fine arrival over a coarse, high bed. Prevent the test from
   // depending on request timing or the viewer's network history.
   for(let l=11;l<=16;l++){const s=2*R/2**l,m=2**(l-1);
    for(let y=m-1;y<=m+Math.ceil(500/s);y++)for(let x=m-Math.ceil(300/s);x<=m+Math.ceil(300/s);x++)await make({face:4,level:l,x,y});
   }
  };
  window.read=async()=>{
   const get=async(k,T)=>{const a=await engine.capture(k);return new T(a.buffer,a.byteOffset,a.byteLength/T.BYTES_PER_ELEMENT);};
   const p=await get('position',Float32Array),med=await get('water',Uint16Array),o=await get('ocean',Float32Array),sh=await get('shaded',Uint16Array);
   window.ridgeMask=new Uint8Array(W*H);
   const eye=solarExplorer.camera[0],up=solarExplorer.camera[2],pitch=far?.039:.13,c=1/Math.hypot(1,pitch);
   let blocked=0,leaks=0,front=0,mapped=0,open=0,visible=0,wetShaded=0,mappedOpen=0,nearBank=0,nearVisible=0;
   const witnesses=[];
   const shore=crest-halfWidth*(1-(level-baseHeight)/(crestHeight+level-baseHeight));
   for(let y=0;y<H;y++)for(let x=0;x<W;x++){const i=y*W+x;
    const sx=(2*(x+.5)/W-1)*W/H*Math.tan(Math.PI/6),sy=(1-2*(y+.5)/H)*Math.tan(Math.PI/6);
    const dy=c*(1+sy*pitch),dz=c*(-pitch+sy);
    // The G-buffer point supplies only the jittered ray direction. The ridge
    // intersection below comes entirely from the analytic fixture.
    const rd=${taa}&&p[4*i+1]>0?[p[4*i],p[4*i+1],p[4*i+2]]:[up[2]*sx+up[0]*dz,dy,-up[0]*sx+up[2]*dz];
    const reach=(crest*eye[2]/R-eye[1])/(rd[1]-crest/R*rd[2]);
    const X=eye[0]+reach*rd[0],Y=eye[1]+reach*rd[1],Z=eye[2]+reach*rd[2];
    const mx=R*X/Z,h=Math.hypot(X,Y,Z)-R;
    const water=med[4*i+3]>0x3c00,proxy=o[2*i],ground=Math.hypot(p[4*i],p[4*i+1],p[4*i+2]);
    const d=rd.reduce((sum,v,j)=>sum+v*eye[j],0),a=rd.reduce((sum,v)=>sum+v*v,0);
    const q=(eyeHeight-level)*(2*R+eyeHeight+level),disc=d*d-a*q;
    if(d<0&&disc>0){
     const hit=q/(Math.sqrt(disc)-d),waterY=R*(eye[1]+hit*rd[1])/(eye[2]+hit*rd[2]);
     if(mx<end-slopeWidth-3&&waterY>shore-(far?2500:28)&&waterY<shore-(far?700:4)){nearBank++;if(water)nearVisible++;}
    }
    if(reach<=0||h<level+2||h>level+crestHeight-(far?12:3))continue;
    if(mx<end-slopeWidth-3){
     blocked++;ridgeMask[i]=water?2:1;
     if(water){
      if(witnesses.length<3)witnesses.push({x,y,crestX:mx,crestRayHeight:h,ground});
      leaks++;if(med[4*i+3]>=0x4200)mapped++;else if(Math.abs(proxy)<ground)front++;
     }
     if(sh[4*i+3]<0x3bf0)wetShaded++;
    }
    if(mx>end+(far?600:6)){open++;if(water)visible++;if(med[4*i+3]>=0x4200)mappedOpen++;}
   }
   return {blocked,leaks,front,mapped,wetShaded,open,visible,mappedOpen,nearBank,nearVisible,history:solarExplorer.stats().taa_history_used,witnesses};
  };
 })()`);
 async function frames(n,supply=false){for(let i=0;i<n;i+=10){await browser.evaluate('solarExplorer.engine.complete_pending()');if(supply)await browser.evaluate('supply()');await runFrames(browser,Math.min(10,n-i));}}
 await frames(160,true);
 for(let n=0;n<600&&await browser.evaluate('solarExplorer.stats().pending_features.length');n++){await frames(4,true);await new Promise(r=>setTimeout(r,150));}
 report.pending=await browser.evaluate('solarExplorer.stats().pending_features');
 assert.deepEqual(report.pending,[],'wait for all GPU programs before measuring water coverage');
 if(taa)await frames(await browser.evaluate('(8-solarExplorer.frames%8)%8'));
 if(!far)await browser.evaluate('refine()');
 const times=far?[30,3,3,3]:[2,3,5,10,20,30];
 for(let i=0;i<times.length;i++){
  await browser.evaluate('setView('+i*(far?18:.6)+')');await frames(times[i],far);
  const row=await browser.evaluate('read()');report.frames.push(row);console.log(row);
  if(i===Math.min(2,times.length-1))await capture(browser,dir+'/ridge.png',W,H);
 }
 await capture(browser,dir+'/last.png',W,H);
 const mask=await browser.evaluate(`(()=>{let s='';for(let i=0;i<ridgeMask.length;i+=16384)s+=String.fromCharCode(...ridgeMask.subarray(i,i+16384));return btoa(s)})()`);
 await writeFile(dir+'/ridge-mask.bin',Buffer.from(mask,'base64'));
 if(taa){
  report.jitter=[];
  for(let phase=0;phase<8;phase++){await frames(1);report.jitter.push(await browser.evaluate('read()'));}
  console.log('eight temporal samples',report.jitter.map(f=>f.leaks));
 }
 report.stats=await browser.evaluate('solarExplorer.stats().water_layer');
 assert.ok(report.frames.some(f=>f.blocked>70&&f.open>70&&f.visible/f.open>.75),'the ridge and the open water gap must both be visible');
 assert.ok(report.frames.some(f=>f.nearBank>70&&f.nearVisible/f.nearBank>.95),'visible water on the near side of the bank must survive');
 if(!far)assert.ok(report.frames.some(f=>f.mappedOpen/f.open>.95),'arriving lake coverage must fill the open gap over the coarse bed');
 if(taa)assert.ok(report.frames.some(f=>f.history),'the moving fixture must exercise temporal history');
 assert.ok(report.frames.every(f=>f.leaks===0),'water visible through the measured ridge');
 if(taa)assert.ok(report.jitter.every(f=>f.history&&f.leaks===0),'water visible through the ridge during the temporal sample cycle');
 report.pass=true;
}finally{await writeFile(dir+'/report.json',JSON.stringify(report,null,2));await browser.close();}
