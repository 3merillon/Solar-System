// Isolate wall finish from the camera, footprint, colour tag and sunlight.
// The G-buffer's material alpha identifies opaque finish between glass bays.
import assert from 'node:assert/strict';
import {mkdir,writeFile} from 'node:fs/promises';
import {join} from 'node:path';
import {buildingSources} from '../web/field/buildings.js';
import {earthBrowser,tileServer} from './Earth-Test-Lib.mjs';
import {capture,runFrames} from './Explorer-Test-Lib.mjs';

const [dir='evidence/local/building-facades',web='web']=process.argv.slice(2);
await mkdir(dir,{recursive:true});
const W=720,H=450,server=await tileServer({web,port:5294});
const path=Object.assign([[2000,2000],[2070,2000],[2070,2032],[2000,2032]],{closed:true});
const batch=(material,id=8003,paint='#b4a898')=>buildingSources([{z:14,x:8802,y:5373,layers:{building:{extent:4096,features:[
 {id,paths:[path],properties:{height:10.5,'roof:shape':'flat','building:material':material,'building:colour':paint}}
]}}}]);
const styles=['plaster','brick','glass','concrete','metal','timber','stone'];
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const unit=a=>a.map(v=>v/Math.hypot(...a));
const add=(a,b,k=1)=>a.map((x,i)=>x+k*b[i]);
const half=Float64Array.from({length:65536},(_,n)=>(n&32768?-1:1)*((n&31744)?(1+(n&1023)/1024)*2**((n>>10&31)-15):(n&1023)*2**-24));
let browser;
try{
 const base=batch('plaster'),f=new Float32Array(base.records),point=new Float32Array(base.points);
 const anchor=[0,1,2].map(i=>f[i]+f[i+4]),up=unit(anchor),east=Array.from(f.slice(8,11)),north=Array.from(f.slice(12,15));
 // The long exterior edge opposite the entrance. Its plane contains no door.
 const entrance=Array.from({length:4},(_,i)=>new Uint32Array(base.points)[4*i+3]).findIndex(v=>(v&2)!==0);
 const edge=(entrance+2)%4,next=(edge+1)%4;
 const mid=[0,1].map(k=>(point[4*edge+k]+point[4*next+k])*.5);
 const relative=add(east.map(x=>x*mid[0]),north,mid[1]),wall=add(anchor,relative),out=unit(relative);
 const sun=unit(add(add(up,out,1.2),east,.28));
 browser=await earthBrowser(dir,server,{width:W,height:H});
 await browser.evaluate('solarExplorer.configure('+JSON.stringify({clouds:false,water:false,trees:false,rocks:false,ground_cover:false,buildings:true,taa:false,shadows:false,auto_exposure:false,exposure:1.3,sun})+')');
 const aim=async(eye,target)=>browser.evaluate('solarExplorer.camera='+JSON.stringify([eye,target,up]));
 await aim(add(add(wall,out,28),up,125),add(wall,up,115));await runFrames(browser,80);
 const ground=await browser.evaluate('solarExplorer.engine.height(...'+JSON.stringify(up)+')');
 const target=add(wall,up,ground+5.2),closeEye=add(target,out,5.8);
 const streetEye=add(add(add(wall,out,20),east,8),up,ground+6.2);
 const rows={},surfaces={};let plane;
 for(const [kind,name] of styles.entries()){
  const data=batch(name);assert.equal(new Float32Array(data.records)[11],kind,name+' source style');
  await browser.evaluate('solarExplorer.engine.building_sources(new Uint8Array('+JSON.stringify([...new Uint8Array(data.records)])+'),new Uint8Array('+JSON.stringify([...new Uint8Array(data.points)])+'))');
  await aim(streetEye,target);await runFrames(browser,50);await capture(browser,join(dir,name+'-street.png'),W,H);
  await aim(closeEye,target);await runFrames(browser,10);
  await capture(browser,join(dir,name+'-detail.png'),W,H);
  const mat=await capture(browser,join(dir,name+'-material.bin'),W,H,'material');
  assert.equal(mat.length,8*W*H,'RGBA16F surface material capture');
  if(!plane){
   plane=new Uint8Array(W*H);
   const p=await capture(browser,join(dir,'wall-position.bin'),W,H,'position');
   const n=await capture(browser,join(dir,'wall-normal.bin'),W,H,'normal');
   for(let i=0;i<W*H;i++){
    const local=[0,1,2].map(j=>closeEye[j]+p.readFloatLE(16*i+4*j)-wall[j]);
    plane[i]=Number(half[n.readUInt16LE(8*i+6)]===-104&&Math.abs(dot(local,out))<.08);
   }
  }
  const matter=new Float64Array(W*H).fill(NaN),opaque=new Uint8Array(W*H);
  for(let i=0;i<W*H;i++)opaque[i]=Number(plane[i]&&half[mat.readUInt16LE(8*i+6)]>.4);
  for(let y=5;y<H-5;y++)for(let x=5;x<W-5;x++){
   const i=y*W+x;
   // Stay inside opaque regions, away from panes, sills and mullions.
   if(![i,i-5,i+5,i-5*W,i+5*W].every(j=>opaque[j]))continue;
   const rgb=[0,1,2].map(k=>half[mat.readUInt16LE(8*i+2*k)]);
   matter[i]=dot(rgb,[.2126,.7152,.0722]);
  }
  const values=Array.from(matter).filter(Number.isFinite);
  if(name!=='glass')assert.ok(values.length>1500,name+' must expose opaque wall');
  if(values.length){
   const mean=values.reduce((s,v)=>s+v,0)/values.length;
   const contrast=Math.sqrt(values.reduce((s,v)=>s+(v/mean-1)**2,0)/values.length);
   rows[name]={samples:values.length,meanAlbedo:mean,spatialContrast:contrast};
   for(let i=0;i<matter.length;i++)matter[i]/=mean;
  }
  surfaces[name]=matter;
 }
 const comparisons=[];
 for(const [a,b] of [['brick','stone'],['concrete','timber'],['metal','timber'],['concrete','stone']]){
  let n=0,sum=0;
  for(let i=0;i<W*H;i++){
   const difference=surfaces[a][i]-surfaces[b][i];
   if(Number.isFinite(difference)){sum+=difference*difference;n++;}
  }
  const rms=Math.sqrt(sum/n);comparisons.push({a,b,commonOpaquePixels:n,relativePatternDifference:rms});
  assert.ok(n>500&&rms>.009,JSON.stringify(comparisons.at(-1)));
 }
 // No colour tag. Choose three source identities from the production brick
 // palette, then compare the rendered colour on the same opaque wall pixels.
 const variants=[];
 for(let id=30;id<120;id++){
  const data=batch('brick',id,null),rgb=new Float32Array(data.records).slice(24,27);
  variants.push({data,rgb});
 }
 const select=(score)=>variants.reduce((a,b)=>score(a.rgb)>score(b.rgb)?a:b);
 const examples=[['red',select(c=>c[0]/c[1])],['brown',select(c=>-c[0])],['buff',select(c=>c[1])]];
 const bricks={};
 for(const [name,{data}] of examples){
  const bytes=x=>JSON.stringify([...new Uint8Array(x)]);
  await browser.evaluate('solarExplorer.engine.building_sources(new Uint8Array('+bytes(data.records)+'),new Uint8Array('+bytes(data.points)+'))');
  await aim(closeEye,target);await runFrames(browser,50);
  await capture(browser,join(dir,'brick-'+name+'.png'),W,H);
  const mat=await capture(browser,join(dir,'brick-'+name+'-material.bin'),W,H,'material');
  const totals=[0,0,0];let samples=0;
  for(let i=0;i<W*H;i++){
   if(!Number.isFinite(surfaces.brick[i])||half[mat.readUInt16LE(8*i+6)]<=.4)continue;
   for(let c=0;c<3;c++)totals[c]+=half[mat.readUInt16LE(8*i+2*c)];
   samples++;
  }
  assert.ok(samples>1000);bricks[name]=totals.map(value=>value/samples);
 }
 assert.ok(bricks.red[0]/bricks.red[1]>bricks.brown[0]/bricks.brown[1]*1.15);
 assert.ok(bricks.buff[1]>bricks.brown[1]*1.5);
 await writeFile(join(dir,'report.json'),JSON.stringify({finishes:rows,comparisons,brickColours:bricks},null,2));
 console.table(rows);console.table(comparisons);
}finally{try{await browser?.close();}finally{server.close();}}
