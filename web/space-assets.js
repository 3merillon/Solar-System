import {mapFile,NO_BAKED_MAP} from './pack-base.js';

async function fetchAsset(url){
 const response=await fetch(url);
 if(!response.ok)throw Error(`Asset ${response.status}: ${url}`);
 return response;
}

async function readImage(url,kind,index){
 const response=await fetchAsset(url);
 const bitmap=await createImageBitmap(await response.blob(),{colorSpaceConversion:'none'});
 try{
  const read=(w,h)=>{
   const canvas=new OffscreenCanvas(w,h);
   const ctx=canvas.getContext('2d',{willReadFrequently:true});
   if(kind==='sky')ctx.imageSmoothingQuality='high';
   ctx.drawImage(bitmap,0,0,w,h);
   return new Uint8Array(ctx.getImageData(0,0,w,h).data.buffer);
  };
  if(kind==='map')return {kind,layer:index,rgba:read(1024,512)};
  return {kind,face:index,top:read(2048,2048),half:read(1024,1024)};
 }finally{bitmap.close();}
}

async function* assets(names,{solar,base}){
 const saturn=names.indexOf('saturn');
 if(saturn>=0){
  try{yield await readImage(new URL('./saturn-opal-2023b.png',import.meta.url),'map',saturn);}
  catch(error){console.warn(error);}
 }
 if(!solar)return;
 const maps=new Map(names.flatMap((name,layer)=>layer===saturn||NO_BAKED_MAP.has(name)?[]:[[name,layer]]));
 async function* takeMap(name){
  const layer=maps.get(name);
  if(layer===undefined)return;
  maps.delete(name);
  try{yield await readImage(base+mapFile(name),'map',layer);}
  catch(error){console.warn(error);}
 }
 // The visible body gets its albedo before background sky or planet uploads.
 yield* takeMap(preferred);
 for(const kind of ['stars','asteroids']){
  try{
   const response=await fetchAsset(`${base}solar/${kind}.bin`);
   yield {kind,values:new Float32Array(await response.arrayBuffer())};
  }catch(error){console.warn(error);}
 }
 for(let face=0;face<6;face++){
  yield* takeMap(preferred);
  try{yield await readImage(`${base}solar/sky-${face}.jpg`,'sky',face);}
  catch(error){console.warn(error);}
 }
 while(maps.size){
  yield* takeMap(maps.has(preferred)?preferred:maps.keys().next().value);
 }
}

let stream,preferred='';
self.onmessage=async({data})=>{
 preferred=data.preferred||'';
 stream??=assets(data.names,data.site);
 const {value,done}=await stream.next();
 if(done){self.postMessage({kind:'done'});return;}
 const transfer=Object.values(value).filter(ArrayBuffer.isView).map(view=>view.buffer);
 self.postMessage(value,transfer);
};
