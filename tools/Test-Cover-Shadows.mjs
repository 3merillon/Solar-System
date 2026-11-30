// Resolve shadows cast by one naturally generated grass clump and one bush.
// Only terrain pixels count. Reverse the Sun to separate the silhouette from
// surface colour, contact darkening or shadows belonging to another plant.
import assert from 'node:assert/strict';
import {mkdir, writeFile} from 'node:fs/promises';
import {headless} from './Headless.mjs';
import {capture, png, ready, runFrames} from './Explorer-Test-Lib.mjs';

const [dir = 'evidence/local/cover-shadows', base = 'http://127.0.0.1:5198/'] = process.argv.slice(2);
const W = 640, H = 400;
const dot = (a, b) => a.reduce((s, v, i) => s + v * b[i], 0);
const scale = (a, s) => a.map(v => v * s);
const add = (a, b) => a.map((v, i) => v + b[i]);
const sub = (a, b) => a.map((v, i) => v - b[i]);
const unit = a => scale(a, 1 / Math.hypot(...a));
const cross = (a, b) => [a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
const half = h => (h & 32768 ? -1 : 1) * ((h & 31744) ? (1+(h&1023)/1024)*2**((h>>10&31)-15) : (h&1023)*2**-24);
// Disable the terrain trace, cloud and all solar-map casters. Any change
// between these two diagnostic captures must come from the screen trace.
const isolateContact = 512 | 1024 | 2048 | 4096;

function pick(cover, list) {
  const nearby = cover.records.filter(r => Math.hypot(...r.position) < 28 && r.fade > .99);
  return nearby.filter(r => r.list === list).map(r => {
    const others = nearby.filter(o => o.seed !== r.seed && o.list !== 3);
    return {...r, clearance: Math.min(8, ...others.map(o => Math.hypot(...sub(o.position, r.position))))};
  }).sort((a, b) => b.clearance - a.clearance || a.seed - b.seed)[0];
}

function shadowLoss(light, clear, normals, positions, root, along, across) {
  let down = 0, up = 0, downCount = 0, upCount = 0, maxLoss = 0;
  for (let i = 0; i < W * H; i++) {
    if (half(normals.readUInt16LE(i*8+6)) < -100) continue;
    const p = [0,4,8].map(offset => positions.readFloatLE(i*16+offset));
    const delta = sub(p, root), x = dot(delta, along);
    if (Math.abs(dot(delta, across)) > .52 || Math.abs(x) < .30 || Math.abs(x) > 1.6) continue;
    const loss = Math.max(0, half(clear.readUInt16LE(i*8))-half(light.readUInt16LE(i*8)));
    if (x < 0) { down += loss; downCount += loss > .1; maxLoss = Math.max(maxLoss,loss); }
    else { up += loss; upCount += loss > .1; }
  }
  return {down, up, downCount, upCount, maxLoss};
}

function terrainShadowImage(light, clear, normals) {
  const image = Buffer.alloc(W * H * 4);
  for (let i = 0; i < W*H; i++) {
    const terrain = half(normals.readUInt16LE(i*8+6)) >= -100;
    const loss = half(clear.readUInt16LE(i*8)) - half(light.readUInt16LE(i*8));
    const tone = terrain ? Math.round(255*(1-Math.min(1,Math.max(0,loss)))) : 230;
    image.fill(tone,i*4,i*4+3);image[i*4+3]=255;
  }
  return png(image,W,H);
}

await mkdir(dir,{recursive:true});
const b = await headless(dir);
const config = options => b.evaluate('solarExplorer.configure('+JSON.stringify(options)+')');
const report = {};
try {
  await b.send('Page.navigate',{url:new URL('?body=procedural&test=1&quality=high',base).href});
  await ready(b);
  await b.evaluate('solarExplorer.resize('+W+','+H+');solarExplorer.go("forest");solarExplorer.time=0');
  await config({water:false, atmosphere:false, clouds:false, buildings:false, trees:false, rocks:true,
    scenery_density:0, ground_cover:true, contact_shadows:true, shadows:true, scenery_wind:0,
    auto_exposure:false, shadow_diagnostic:1, cloud_diagnostic:isolateContact});
  await runFrames(b,160);
  const candidates = await b.evaluate('solarExplorer.engine.audit_cover_fade(true)').then(JSON.parse);
  for (const [name,list] of [['grass',0],['bush',5]]) {
    const plant = pick(candidates,list);
    assert.ok(plant, 'forest fixture must contain '+name);
    const root = add(candidates.eye,plant.position), up = unit(root);
    const t = unit(cross([0,0,1],up)), side = cross(up,t);
    const eye = add(add(root,scale(up,3.1)),scale(side,2.2));
    const pose = [eye,add(root,scale(up,.15)),up];
    await b.evaluate('solarExplorer.camera='+JSON.stringify(pose));
    await runFrames(b,65);
    const result = report[name] = {seed:plant.seed, clearance:plant.clearance, directions:[]};
    for (const sign of [1,-1]) {
      const along = scale(t,sign),sun = unit(add(scale(up,.52),scale(along,.85)));
      const path = dir+'/'+name+(sign===1?'-east':'-west');
      await config({sun,shadow_diagnostic:0,cloud_diagnostic:0,contact_shadows:true});
      await runFrames(b,6);
      await capture(b,path+'.png',W,H);
      await config({shadow_diagnostic:1,cloud_diagnostic:isolateContact});
      await runFrames(b,2);
      const light = await capture(b,path+'-sun.bin',W,H,'hdr');
      const normals = await capture(b,path+'-normal.bin',W,H,'normal');
      const positions = await capture(b,path+'-position.bin',W,H,'position');
      await config({contact_shadows:false});
      await runFrames(b,2);
      const clear = await capture(b,path+'-clear.bin',W,H,'hdr');
      result.directions.push(shadowLoss(light,clear,normals,positions,sub(root,eye),along,side));
      await writeFile(path+'-terrain-shadows.png',terrainShadowImage(light,clear,normals));
      if (sign === 1) {
        await config({shadow_diagnostic:0,cloud_diagnostic:0});
        await runFrames(b,2);
        await capture(b,path+'-without.png',W,H);
        // Time is held explicitly by the test driver. Compare unchanged
        // terrain under the still and bent plant, excluding exposed blades.
        await config({shadow_diagnostic:1,cloud_diagnostic:isolateContact,contact_shadows:true,scenery_wind:2,wind:[12,4]});
        await b.evaluate('solarExplorer.time=1.3');
        await runFrames(b,3);
        const moving = await capture(b,path+'-wind.bin',W,H,'hdr');
        const movingNormals = await capture(b,path+'-wind-normal.bin',W,H,'normal');
        let changed = 0;
        for (let i = 0; i < W*H; i++) {
          if (half(normals.readUInt16LE(i*8+6)) < -100 || half(movingNormals.readUInt16LE(i*8+6)) < -100) continue;
          const pos = [0,4,8].map(offset=>positions.readFloatLE(i*16+offset));
          if (Math.hypot(...sub(pos,sub(root,eye))) > 1.8) continue;
          if (Math.abs(half(moving.readUInt16LE(i*8))-half(light.readUInt16LE(i*8))) > .08) changed++;
        }
        result.windPixels=changed;
        await config({scenery_wind:0});
        await b.evaluate('solarExplorer.time=0');
      }
    }
    console.log(name,result);
    await writeFile(dir+'/report.json',JSON.stringify(report,null,2));
  }
  for (const [name,{directions,windPixels}] of Object.entries(report)) {
    assert.ok(directions.every(r => r.downCount > 30 && r.maxLoss > .15), name+' must cast a resolved shadow on terrain for either Sun');
    const down = directions.reduce((n,r)=>n+r.down,0), up = directions.reduce((n,r)=>n+r.up,0);
    assert.ok(down > 1.5*up, name+' shadow must follow the reversed Sun');
    assert.ok(windPixels > 20, name+' shadow must follow blade and leaf deformation');
  }
} finally { await b.close(); }
