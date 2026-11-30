import assert from 'node:assert/strict';
import {buildingMetadata,buildingSources} from '../web/field/buildings.js';
import {clipRoad,ROAD_LIMIT} from '../web/field/roads.js';
const meta=buildingMetadata({height:'24 m','building:levels':3,'roof:shape':'gabled','roof:height':4,'building:material':'brick','building:colour':'#cc6644'},9);
assert.equal(meta.height,24);assert.equal(meta.roofKind,2);assert.equal(meta.roofHeight,4);assert.equal(meta.style,1);assert.equal(meta.estimated,false);
assert.equal(buildingMetadata({'building:levels':4},9).height,12.4);
// Material tags take precedence over inferred building use. The paint is
// independent of the substrate, including for a white brick wall.
for(const [material,style] of Object.entries({stucco:0,bricks:1,glass:2,concrete:3,metal:4,wood:5,limestone:6})){
 const info=buildingMetadata({building:'warehouse','building:material':material,'building:colour':'#fff'},711);
 assert.equal(info.style,style);assert.deepEqual(info.colour,[1,1,1]);
}
const residence=(id)=>buildingMetadata({height:8},Math.imul(id,2654435761)>>>0);
const variants=Array.from({length:120},(_,i)=>residence(i));
assert.ok(new Set(variants.map(x=>x.style)).size>=5);
assert.deepEqual(variants,Array.from({length:120},(_,i)=>residence(i)));
for(const [name,hex] of [['saddlebrown','#8b4513'],['ivory','#fffff0'],['silver','#c0c0c0'],['BurlyWood','#deb887']]){
 const paint=colour=>buildingMetadata({'building:material':'brick','building:colour':colour},9).colour;
 assert.deepEqual(paint(name),paint(hex));
}
const ring=coords=>Object.assign(coords,{closed:true});
const rectangle=ring([[100,100],[200,100],[200,150],[100,150]]);
const courtyard=ring([[125,115],[125,135],[150,135],[150,115]]);
function edgeFlags(paths,properties={}){
 const tile={z:14,x:8516,y:5467,layers:{building:{extent:4096,features:[{id:17,properties,paths}]}}};
 const source=buildingSources([tile]);const words=new Uint32Array(source.points);
 return Array.from({length:words.length/4},(_,i)=>words[4*i+3]);
}
const flags=edgeFlags([rectangle,courtyard]);
assert.equal(flags.slice(0,4).filter(v=>v===2).length,1,'one exterior wall has an entrance');
assert.ok(flags.slice(4).every(v=>v===0),'courtyard walls retain windows');
assert.ok(edgeFlags([rectangle],{min_height:3,height:9}).every(v=>v===0),'no doors on raised parts');
const clippedFlags=edgeFlags([ring([[-10,100],[200,100],[200,150],[-10,150]])]);
assert.ok(clippedFlags.includes(1)&&!clippedFlags.includes(2),'clipped fragments retain cut walls without duplicating entrances');
{
 const footprint=[[2000,2000],[2040,2020],[2028,2044],[1988,2024]];
 const source=(paths,properties,id=7)=>buildingSources([{z:14,x:8516,y:5467,layers:{building:{extent:4096,features:[{id,properties,paths:paths.map(p=>ring(p.slice()))}]}}}]);
 const roof=(paths,properties,id)=>new Float32Array(source(paths,properties,id).records);
 for(const [tag,kind] of [['flat',1],['gabled',2],['hipped',3],['pyramidal',6],['dome',4],['skillion',5]]){
  const prop={render_height:11,'roof:height':5,'roof:shape':tag};
  const data=source([footprint],prop),rec=new Float32Array(data.records);
  assert.equal(rec[3],11);assert.equal(rec[27],kind);assert.equal(rec[15],kind===1?0:5);
  if(kind===1)continue;
  for(const path of [[...footprint.slice(1),footprint[0]],footprint.slice().reverse()]){
   const permuted=source([path],prop);
   assert.deepEqual(permuted.records,data.records,'stable record for '+tag);
   assert.deepEqual(permuted.points,data.points,'same ridge direction and walls for '+tag);
  }
 }
 const shapes=new Set(Array.from({length:80},(_,id)=>roof([footprint],{render_height:9},id)[27]));
 for(const kind of [1,2,3,5])assert.ok(shapes.has(kind),'inferred roof variety includes '+kind);
 for(const prop of [{'roof:shape':'flat'},{'roof:height':0},{height:60},{height:9,min_height:3},{'roof:shape':'unsupported'}]){
  assert.equal(roof([footprint],prop)[27],1,'flat roof for '+JSON.stringify(prop));
 }
 for(const paths of [[rectangle,courtyard],[footprint.map(([x,y])=>[x-1990,y])],[[[10,10],[100,10],[90,40],[25,20]]]]){
  assert.equal(roof(paths,{'roof:shape':'gabled',height:9})[27],1,'flat fallback retains a cut, hole or concavity');
 }
 const plain=source([footprint],{'roof:shape':'gabled'});
 const tagged=source([footprint],{'roof:shape':'gabled','roof:colour':'#3c8','roof:material':'metal'});
 const word=new Uint32Array(tagged.points)[3];
 assert.equal(word>>>8,0x33cc88);assert.equal((word>>>3)&7,3);assert.ok(word&4);
 assert.equal(word&3,new Uint32Array(plain.points)[3]&3,'finish leaves the edge flags alone');
 assert.deepEqual(plain.records,tagged.records,'roof finish preserves source identity, height and footprint');
}
assert.deepEqual(clipRoad([-20,50],[120,50],100),[[0,50],[100,50]]);
assert.equal(clipRoad([-20,-10],[-10,50],100),null);
const feature={properties:{class:'primary',width:8},paths:[[[100,200],[300,200]]]};
const tile={z:14,x:8516,y:5467,layers:{transportation:{extent:4096,features:[feature]}}};
const one=buildingSources([tile]);assert.equal(one.stats.roads,1);assert.equal(one.stats.buildings,0);assert.equal(one.stats.roadWidthsEstimated,0);
const floats=new Float32Array(one.records);assert.equal(floats[11],8);assert.equal(floats[27],-1);assert.ok(floats.every(Number.isFinite));
// Dash phase continues across source vertices, including a tile-clipped start.
tile.layers.transportation.features=[{...feature,paths:[[[100,200],[300,200],[500,200]]]}];
const joined=buildingSources([tile]),jr=new Float32Array(joined.records),jp=new Float32Array(joined.points);
const firstLength=Math.hypot(jp[4]-jp[0],jp[5]-jp[1]);
assert.ok(Math.abs(jr[28+15]-firstLength%6)<.001);
tile.layers.transportation.features=[{...feature,paths:[[[-100,200],[100,200],[300,200]]]}];
const clipped=new Float32Array(buildingSources([tile]).records);assert.ok(clipped[15]>0);
assert.ok(Math.abs(clipped[28+15]-firstLength%6)<.001);
tile.layers.transportation.features=[{...feature,properties:{class:'primary',brunnel:'bridge'}},{...feature,properties:{class:'primary',brunnel:'tunnel'}}];
assert.equal(buildingSources([tile]).stats.roads,0);
tile.layers.transportation.features=Array(ROAD_LIMIT+50).fill(feature);const bounded=buildingSources([tile]);assert.equal(bounded.stats.roads,ROAD_LIMIT);assert.equal(bounded.stats.roadOverflow,50);
assert.equal(bounded.records.byteLength,ROAD_LIMIT*112);assert.equal(bounded.points.byteLength,ROAD_LIMIT*2*16);
console.log('Urban sources: mapped heights, materials, roofs, road ownership, widths, excluded spans and capacity passed.');
