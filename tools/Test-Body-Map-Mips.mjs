// Run the shipping map filter over a known sRGB pattern on an actual WebGPU device.
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {headless} from './Headless.mjs';

async function sampleMap(code){
 const adapter=await navigator.gpu.requestAdapter(),device=await adapter.requestDevice();
 try{
  device.pushErrorScope('validation');
  const module=device.createShaderModule({code});
  const format='rgba8unorm-srgb';
  const pipeline=await device.createRenderPipelineAsync({layout:'auto',
   vertex:{module,entryPoint:'sky_vertex'},fragment:{module,entryPoint:'body_map_mip',targets:[{format}]}});
  const texture=device.createTexture({size:[8,8,2],mipLevelCount:4,format,
   usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.TEXTURE_BINDING|GPUTextureUsage.COPY_SRC|GPUTextureUsage.COPY_DST});
  const sampler=device.createSampler({addressModeU:'repeat',minFilter:'linear',magFilter:'linear',mipmapFilter:'linear'});
  const pixels=new Uint8Array(8*8*4);
  for(let y=0;y<8;y++)for(let x=0;x<8;x++){
   pixels.set([255*((x+y)%2),y<4?255:0,x<4?0:255,255],(y*8+x)*4);
  }
  device.queue.writeTexture({texture,origin:[0,0,1]},pixels,{bytesPerRow:32},[8,8]);
  const view=level=>texture.createView({dimension:'2d',baseMipLevel:level,mipLevelCount:1,baseArrayLayer:1,arrayLayerCount:1});
  const encoder=device.createCommandEncoder();
  for(let level=1;level<=3;level++){
   const group=device.createBindGroup({layout:pipeline.getBindGroupLayout(0),
    entries:[{binding:3,resource:sampler},{binding:13,resource:view(level-1)}]});
   const pass=encoder.beginRenderPass({colorAttachments:[{view:view(level),loadOp:'clear',storeOp:'store',clearValue:[0,0,0,0]}]});
   pass.setPipeline(pipeline);pass.setBindGroup(0,group);pass.draw(3);pass.end();
  }
  const read=device.createBuffer({size:1024,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  const points=[[2,0,0,1],[2,1,1,1],[3,0,0,1],[3,0,0,0]];
  points.forEach(([mipLevel,x,y,layer],i)=>encoder.copyTextureToBuffer(
   {texture,mipLevel,origin:[x,y,layer]},{buffer:read,offset:256*i},[1,1]));
  device.queue.submit([encoder.finish()]);await read.mapAsync(GPUMapMode.READ);
  const data=new Uint8Array(read.getMappedRange());
  const values=points.map((_,i)=>Array.from(data.slice(i*256,i*256+4)));
  read.unmap();const error=await device.popErrorScope();if(error)throw Error(error.message);
  return values;
 }finally{device.destroy();}
}

const code=await readFile(new URL('../shaders/space.wgsl',import.meta.url),'utf8');
const server=createServer((req,res)=>res.end('<!doctype html>'));
await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
let browser;
try{
 browser=await headless(process.argv[2]||'evidence/local/body-map-mips');
 await browser.send('Page.navigate',{url:'http://127.0.0.1:'+server.address().port});
 const values=await browser.evaluate('('+sampleMap.toString()+')('+JSON.stringify(code)+')');
 const expected=[[188,255,0,255],[188,0,255,255],[188,188,188,255],[0,0,0,0]];
 for(let i=0;i<expected.length;i++)for(let c=0;c<4;c++)assert.ok(
  Math.abs(values[i][c]-expected[i][c])<=1,`point ${i} channel ${c}, expected ${expected[i][c]}, got ${values[i][c]}`);
 console.log('sRGB map mips and isolated array layer:',values);
}finally{try{await browser?.close();}finally{server.close();}}
