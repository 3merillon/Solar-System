// Exercise the production screen trace against an isolated, known depth discontinuity.
// One receiver per dispatch lets us move the sun, reading only the blocker we positioned.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {headless} from './Headless.mjs';

const shader=async name=>readFile(new URL('../shaders/'+name+'.wgsl',import.meta.url),'utf8');
function wgslFunction(source,name){
 const start=source.indexOf('fn '+name+'(');assert.ok(start>=0,name);
 let end=source.indexOf('{',start)+1,depth=1;
 while(end<source.length&&depth){if(source[end]==='{')depth++;if(source[end]==='}')depth--;end++;}
 assert.equal(depth,0);return source.slice(start,end);
}
const code=`
struct Frame {view:vec4<f32>, sun:vec4<f32>, forward:vec4<f32>, right:vec4<f32>, up:vec4<f32>, temporal:vec4<f32>, starlight:vec4<f32>}
struct ShadowFrame {control:vec4<f32>}
struct SunVisibility {solid:f32,cloud:f32,unresolved:f32}
@group(0) @binding(0) var positions:texture_2d<f32>;
@group(0) @binding(1) var normals:texture_2d<f32>;
struct TestParams {eye_point:vec4<f32>, sun:vec4<f32>, pixel:vec4<u32>, jitter:vec4<f32>, visibility:vec4<f32>}
@group(0) @binding(2) var<uniform> params:TestParams;
@group(0) @binding(3) var<storage,read_write> result:array<f32>;
var<private> f:Frame;var<private> sf:ShadowFrame;
${wgslFunction(await shader('explorer'),'camera_clip')}
${wgslFunction(await shader('sun_visibility'),'sun_contact')}
@compute @workgroup_size(1) fn probe(){
 let size=vec2<f32>(textureDimensions(positions));
 f.view=vec4<f32>(size,size.x/size.y,0.5);f.sun=params.sun;
 f.forward=vec4<f32>(0,0,1,0);f.up=vec4<f32>(0,1,0,0);f.right=vec4<f32>(1,0,0,0);
 f.temporal=params.jitter;f.starlight.w=params.visibility.z;
 result[params.pixel.w]=sun_contact(vec2<i32>(params.pixel.xy),params.eye_point.xyz,vec3<f32>(0,0,-1),
  params.pixel.z!=0u,SunVisibility(params.visibility.x,params.visibility.y,0));
}`;

async function run(code){
 const adapter=await navigator.gpu.requestAdapter(),device=await adapter.requestDevice();
 device.pushErrorScope('validation');
 const pipeline=await device.createComputePipelineAsync({layout:'auto',compute:{module:device.createShaderModule({code}),entryPoint:'probe'}});
 // An odd height puts the central receiver exactly on the optical axis.
 const W=129,H=513,cx=64,cy=256;
 const makeTexture=()=>device.createTexture({size:[W,H],format:'rgba32float',usage:GPUTextureUsage.COPY_DST|GPUTextureUsage.TEXTURE_BINDING});
 const positions=makeTexture(),normals=makeTexture();
 const params=device.createBuffer({size:80,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});
 const cases=[
  ['contact',{}],['opposite',{reverse:true}],['coplanar',{flat:true}],['sky',{clear:true}],
  ['foreground gap',{gap:2}],['thin caster',{tag:-102.3}],['near thin caster',{depth:10,gap:.012,tag:-102.3}],
  ['extended grass',{depth:8,gap:.012,tag:-102.375,offset:16}],['extended empty',{depth:8,gap:.012,tag:0,offset:16}],
  ['stone contact',{depth:2,gap:.007,offset:12}],['extended stone',{depth:8,gap:.012,offset:16}],
  ['reversed stone',{depth:8,gap:.012,offset:16,reverse:true}],['foreground stone',{depth:8,gap:.22,offset:16}],
  ['inside pebble',{depth:8,gap:.105,offset:16,tag:-144}],['past pebble',{depth:8,gap:.23,offset:16,tag:-144}],
  ['grazing pebble shell',{depth:8,gap:.105,offset:16,tag:-129}],['adjacent pebble core',{depth:3,gap:.09,tag:-144}],
  ['leaf receiver',{leaf:true}],['edge',{x:0}],['distance fade',{depth:112}],['beyond reach',{depth:165}],
  ['cloud shadow',{cloud:0}],['mapped shadow',{solid:.3}],['disabled',{enabled:0}],['jitter',{jitter:.31}]
 ];
 const bytes=cases.length*4;
 const results=device.createBuffer({size:bytes,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_SRC});
 const read=device.createBuffer({size:bytes,usage:GPUBufferUsage.MAP_READ|GPUBufferUsage.COPY_DST});
 const bindings=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),entries:[
  {binding:0,resource:positions.createView()},{binding:1,resource:normals.createView()},
  {binding:2,resource:{buffer:params}},{binding:3,resource:{buffer:results}}
 ]});
 for(let index=0;index<cases.length;index++){
  const {depth=20,solid=1,cloud=1,enabled=1,gap=.052,tag=-103,x=cx,jitter=0,offset=3,flat,clear,reverse,leaf}=cases[index][1];
  const sx=.8,sz=-.6,rayX=(x-cx+jitter)/H;
  // The blocker's pixel centre is offset to the right of the receiver. Intersect the light ray
  // with that pixel's camera ray, then place the visible surface just in front of the crossing.
  const slope=rayX+offset/H,t=(offset/H*depth)/(sx-slope*sz);
  const z=flat?depth:depth+t*sz-gap;
  const write=(texture,words)=>device.queue.writeTexture({texture,origin:[x+offset,cy]},new Float32Array(words),{},[1,1]);
  write(positions,clear?[0,0,0,0]:[slope*z,0,z,0]);write(normals,[0,0,-1,tag]);
  const data=new ArrayBuffer(80),f=new Float32Array(data),u=new Uint32Array(data);
  f.set([rayX*depth,0,depth,0,reverse?-sx:sx,0,sz,0]);u.set([x,cy,leaf?1:0,index],8);
  f.set([jitter,0,0,0,solid,cloud,enabled,0],12);device.queue.writeBuffer(params,0,data);
  const enc=device.createCommandEncoder(),pass=enc.beginComputePass();
  pass.setPipeline(pipeline);pass.setBindGroup(0,bindings);pass.dispatchWorkgroups(1);pass.end();device.queue.submit([enc.finish()]);
  write(positions,[0,0,0,0]);
 }
 const enc=device.createCommandEncoder();enc.copyBufferToBuffer(results,0,read,0,bytes);device.queue.submit([enc.finish()]);
 await read.mapAsync(GPUMapMode.READ);
 const values=[...new Float32Array(read.getMappedRange())];read.unmap();
 const error=await device.popErrorScope();device.destroy();if(error)throw Error(error.message);
 return Object.fromEntries(cases.map(([key],i)=>[key,values[i]]));
}
const server=createServer((request,response)=>response.end('<!doctype html>'));
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
let browser;
try{
 browser=await headless(process.argv[2]||'evidence/local/contact-shadow-test');
 await browser.send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port});
 const values=await browser.evaluate('('+run.toString()+')('+JSON.stringify(code)+')');
 console.table(values);assert.ok(values.contact<.7&&values['near thin caster']<.8,'the synthetic caster must cast a shadow');
 assert.ok(values['extended grass']<.8&&values['extended empty']===1,'the extended ray requires a resolved caster');
 assert.ok(values['stone contact']<.8&&values['extended stone']<.85,'stone at the light ray must occlude adjacent and extended ground');
 assert.equal(values['reversed stone'],1);assert.equal(values['foreground stone'],1);
 assert.ok(values['inside pebble']<.8&&values['adjacent pebble core']<.8,'a ray through an opaque pebble can meet the volume behind its front face');
 assert.equal(values['past pebble'],1);assert.equal(values['grazing pebble shell'],1);
 for(const name of ['opposite','coplanar','sky','foreground gap','thin caster','beyond reach','cloud shadow','disabled'])assert.equal(values[name],1,name);
 for(const name of ['edge','distance fade','leaf receiver'])assert.ok(values[name]>values.contact&&values[name]<1,name);
 assert.ok(Math.abs(values.jitter-values.contact)<.001,'jittered depth and light ray must align');
 assert.ok(Math.abs(values['mapped shadow']-.3)<1e-5,'overlapping occluders take the darker visibility');
}finally{try{await browser?.close();}finally{server.close();}}
