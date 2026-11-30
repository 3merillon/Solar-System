// Source footprint normalization only. Extrusion, terrain support, visibility and draw
// generation belong to the GPU. Capacity failures are returned, never silently hidden.
import {tilePointToLonLat} from './vector-tile.js';
import {appendRoadSources} from './roads.js';
import {mappedColour} from './building-colours.js';
export const BUILDING_LIMIT=16384, POINT_LIMIT=131072, RING_LIMIT=256;
const R=6371000,rad=Math.PI/180;
const hash=s=>{let h=2166136261;for(const c of String(s))h=Math.imul(h^c.charCodeAt(0),16777619);return h>>>0;};
export const ringArea=p=>p.reduce((s,a,i)=>{const b=p[(i+1)%p.length];return s+a[0]*b[1]-b[0]*a[1];},0)*.5;
// Keep tile ownership exact in the source chart. Buffer polygons must not draw twice.
export function clipRing(points,extent){
 let p=points.slice();if(p.length>1&&p[0][0]===p.at(-1)[0]&&p[0][1]===p.at(-1)[1])p.pop();
 for(const [axis,edge,sign] of [[0,0,1],[0,extent,-1],[1,0,1],[1,extent,-1]]){
  const q=[];for(let i=0;i<p.length;i++){const a=p[i],b=p[(i+1)%p.length],ia=(a[axis]-edge)*sign>=0,ib=(b[axis]-edge)*sign>=0;
   if(ia)q.push(a);if(ia!==ib){const t=(edge-a[axis])/(b[axis]-a[axis]);q.push([a[0]+(b[0]-a[0])*t,a[1]+(b[1]-a[1])*t]);}}
  p=q;
 }
 return p.filter((a,i)=>{const b=p[(i+1)%p.length];return a[0]!==b[0]||a[1]!==b[1];});
}
const wallMaterials={plaster:0,stucco:0,render:0,painted:0,brick:1,bricks:1,brickwork:1,glass:2,
 concrete:3,concrete_panels:3,cement_block:3,metal:4,steel:4,aluminium:4,corrugated_metal:4,
 wood:5,timber:5,wooden:5,weatherboard:5,clapboard:5,stone:6,limestone:6,sandstone:6,masonry:6};
const wallPalettes=[
 ['efe6d4','d9b99a','decaa8','bfbbb0','e6c7b6','b9c3b4','d2b875'],
 ['a34736','934735','ac5540','804635','6e483b','8e6349','b0714e','b48c64','c69f73','965d51'],
 ['8998a0','849397','a2a7a8'],['adaeaa','c2bdb1','989994','aaa79b'],
 ['88949b','9a9b98','7c8882','9aa4ab'],['967253','a48768','796655','89766b'],
 ['b6a68e','a6a59c','b4afa1','ac9a87'],
];
function wallFinish(prop,height,seed){
 const material=String(prop['building:material']??prop.building_material??prop.material??'').trim().toLowerCase().split(';')[0];
 const use=String(prop.building??prop.class??'').toLowerCase(),roll=(seed>>>8)%100;
 let style=Object.hasOwn(wallMaterials,material)?wallMaterials[material]:undefined;
 if(style===undefined){
  if(/^(warehouse|industrial|hangar|shed|barn)$/.test(use))style=roll<65?4:roll<85?1:5;
  else if(/^(cabin|hut|chalet)$/.test(use))style=roll<84?5:6;
  else if(height>35)style=roll<62?2:roll<87?3:1;
  else if(height>18)style=roll<29?1:roll<53?3:roll<75?0:roll<90?2:6;
  else style=roll<34?0:roll<62?1:roll<77?6:roll<88?5:roll<97?3:4;
 }
 const source=mappedColour(prop['building:colour']??prop.building_colour??prop.colour??prop.color);
 const palette=wallPalettes[style],hex=source??palette[(seed>>>16)%palette.length];
 return {style,colour:[0,2,4].map(i=>(parseInt(hex.slice(i,i+2),16)/255)**2.2)};
}
// Bits 0 and 1 of each point flag describe its edge. The first point can
// also carry one tagged roof finish without widening the source record.
function roofFinish(prop){
 const material=String(prop['roof:material']??prop.roof_material??'').trim().toLowerCase();
 const kind=({tiles:1,roof_tiles:1,clay:1,terracotta:1,slate:2,shingles:2,wood_shingles:2,
  metal:3,metal_sheet:3,copper:3,zinc:3,steel:3,tin:3,asphalt:4,concrete:4,tar_paper:4,bitumen:4})[material]??0;
 const paint=mappedColour(prop['roof:colour']??prop.roof_colour??prop.roof_color);
 return ((paint?parseInt(paint,16)*256+4:0)+kind*8)>>>0;
}
export function buildingMetadata(prop,seed){
 const metres=x=>{const n=parseFloat(x);return Number.isFinite(n)&&n>0?n:null;};
 const explicit=metres(prop.height),render=metres(prop.render_height),levels=metres(prop['building:levels']??prop.levels);
 const height=Math.max(2,Math.min(1000,explicit??render??(levels?levels*3.1:7.5)));
 const minimum=Math.max(0,Math.min(height-1,metres(prop.min_height??prop.render_min_height)??0));
 const finish=wallFinish(prop,height,seed);
 const shape=String(prop['roof:shape']??prop.roof_shape??'').trim().toLowerCase();
 const roofKind=({gabled:2,hipped:3,dome:4,skillion:5,shed:5,pyramidal:6})[shape]??1;
 const riseTag=prop['roof:height']??prop.roof_height;
 const rise=parseFloat(riseTag);
 const taggedRise=Number.isFinite(rise)&&rise>=0?rise:null;
 const roofHeight=roofKind>1?Math.min(height-minimum-.1,taggedRise??2.4):0;
 return {height,minimum,...finish,roofKind,roofHeight,shape,taggedRise,estimated:!explicit&&!levels};
}
// A convex four-sided footprint can be covered exactly by planar roof faces.
// The first edge is an eave. Its index is stable across changes in ring start
// and winding, including on a square where more than one axis is possible.
function fitRoof(rings,extent,metresPerUnit,prop,seed,meta){
 const flat={kind:1,rise:0,ring:rings[0]};
 if(rings.length!==1||rings[0].length!==4||meta.taggedRise===0||(meta.shape&&meta.roofKind===1))return flat;
 const ring=ringArea(rings[0])>0?rings[0]:rings[0].slice().reverse();
 if(ring.some(p=>p[0]<=0||p[1]<=0||p[0]>=extent||p[1]>=extent))return flat;
 const edges=ring.map((p,i)=>{const q=ring[(i+1)%4];return [q[0]-p[0],q[1]-p[1]];});
 const lengths=edges.map(e=>Math.hypot(...e));
 for(let i=0;i<4;i++){
  const a=edges[i],b=edges[(i+1)%4];
  if(a[0]*b[1]-a[1]*b[0]<=0||Math.abs(a[0]*b[0]+a[1]*b[1])>.5*lengths[i]*lengths[(i+1)%4])return flat;
 }
 let first=0;
 for(let i=1;i<4;i++){
  const a=lengths[i%2]+lengths[i%2+2],b=lengths[first%2]+lengths[first%2+2];
  if(a>b||(a===b&&(ring[i][0]<ring[first][0]||(ring[i][0]===ring[first][0]&&ring[i][1]<ring[first][1]))))first=i;
 }
 const length=(lengths[first]+lengths[(first+2)%4])*.5*metresPerUnit;
 const width=(lengths[(first+1)%4]+lengths[(first+3)%4])*.5*metresPerUnit;
 let kind=meta.roofKind;
 if(!meta.shape){
  // Raised building parts, towers and large halls lack evidence for a
  // domestic pitched roof. Keep explicit total heights on every building.
  if(meta.minimum>0||meta.height<4.5||meta.height>18||width<3||width>21||length>47||width*length>540||meta.style===2)return flat;
  const pick=seed%100;
  kind=pick<45?2:pick<73?3:pick<85&&length<1.4*width?6:pick<90?5:1;
  if(kind===1)return flat;
 }
 if(prop['roof:orientation']==='across'||prop.roof_orientation==='across')first=(first+1)%4;
 if(kind===5){
  const direction=prop['roof:direction']??prop.roof_direction;
  const compass={N:0,NE:45,E:90,SE:135,S:180,SW:225,W:270,NW:315};
  const degrees=compass[String(direction).toUpperCase()]??parseFloat(direction);
  if(Number.isFinite(degrees)){
   // OSM roof:direction points down the slope; tile y increases south.
   const dx=Math.sin(degrees*rad),dy=-Math.cos(degrees*rad);
   const facing=edges.map(([x,y],i)=>(y*dx-x*dy)/lengths[i]);
   first=facing.indexOf(Math.max(...facing));
  }
 }
 const typical=width*(kind===5?.18:.28);
 const rise=Math.min(meta.height-meta.minimum-.1,meta.taggedRise??Math.min(meta.height*.36,Math.max(.6,Math.min(6,typical))));
 return rise>0?{kind,rise,ring:Array.from({length:4},(_,i)=>ring[(first+i)%4])}:flat;
}
export function buildingSources(tiles,{maxRecords=BUILDING_LIMIT,maxPoints=POINT_LIMIT}={}){
 const records=[],points=[],stats={buildings:0,points:0,overBudget:0,complex:0,hidden:0,estimatedHeights:0};
 for(const tile of tiles){const layer=tile.layers?.building;if(!layer)continue;const extent=layer.extent;
  for(const feature of layer.features){const prop=feature.properties;
   if(prop.hide_3d===true||prop.hide_3d===1||prop.hide_3d==='true'){stats.hidden++;continue;}
   const groups=[];let group=null;for(const path of feature.paths){if(!path.closed||path.length<3)continue;const p=clipRing(path,extent);if(p.length<3||Math.abs(ringArea(p))<.1)continue;
    if(ringArea(p)>0||!group){group=[];groups.push(group);}group.push(p);
   }
   for(let gi=0;gi<groups.length;gi++){const rings=groups[gi],count=rings.reduce((n,p)=>n+p.length,0);
    if(count>RING_LIMIT){stats.complex++;continue;}if(records.length>=maxRecords||points.length+count>maxPoints){stats.overBudget++;continue;}
    const all=rings.flat(),cx=all.reduce((s,p)=>s+p[0],0)/count,cy=all.reduce((s,p)=>s+p[1],0)/count;
    const [lon,lat]=tilePointToLonLat(tile.z,tile.x,tile.y,extent,[cx,cy]).map(v=>v*rad),up=[Math.sin(lon)*Math.cos(lat),Math.sin(lat),Math.cos(lon)*Math.cos(lat)];
    const seed=hash(feature.id??`${tile.z}/${tile.x}/${tile.y}/${gi}/${cx}/${cy}`),meta=buildingMetadata(prop,seed);
    const roof=fitRoof(rings,extent,2*Math.PI*R*Math.cos(lat)/(2**tile.z*extent),prop,seed,meta);
    rings[0]=roof.ring;
    const east=[Math.cos(lon),0,-Math.sin(lon)],north=[-Math.sin(lon)*Math.sin(lat),Math.cos(lat),-Math.cos(lon)*Math.sin(lat)],anchor=up.map(v=>v*R),hi=anchor.map(v=>Math.floor(v/4096)*4096),lo=anchor.map((v,k)=>v-hi[k]);
    const start=points.length,bounds=[Infinity,Infinity,-Infinity,-Infinity];
    for(const ring of rings){const first=points.length;for(let i=0;i<ring.length;i++){const p=ring[i],next=ring[(i+1)%ring.length];const [a,b]=tilePointToLonLat(tile.z,tile.x,tile.y,extent,p).map(v=>v*rad),w=[Math.sin(a)*Math.cos(b)*R,Math.sin(b)*R,Math.cos(a)*Math.cos(b)*R].map((v,k)=>v-anchor[k]);
     const x=w.reduce((s,v,k)=>s+v*east[k],0),y=w.reduce((s,v,k)=>s+v*north[k],0);bounds[0]=Math.min(bounds[0],x);bounds[1]=Math.min(bounds[1],y);bounds[2]=Math.max(bounds[2],x);bounds[3]=Math.max(bounds[3],y);
     const boundary=(p[0]===next[0]&&(p[0]===0||p[0]===extent))||(p[1]===next[1]&&(p[1]===0||p[1]===extent));
     points.push([x,y,first+(i+1)%ring.length,boundary?1:0]);
    }}
    // A tile-cut footprint cannot identify a unique main entrance. For a
    // complete ground-level footprint choose one exterior wall in metres.
    const exteriorEnd=start+rings[0].length;
    let entrance=-1,longest=2.4,clipped=false;
    for(let j=start;j<exteriorEnd;j++){
     const [x,y,next,cut]=points[j];clipped||=cut!==0;
     const length=Math.hypot(points[next][0]-x,points[next][1]-y);
     if(length>longest){longest=length;entrance=j;}
    }
    if(meta.minimum===0&&meta.height>=2.4&&!clipped&&entrance>=0)points[entrance][3]|=2;
    points[start][3]=(points[start][3]|roofFinish(prop))>>>0;
    records.push([...hi,meta.height,...lo,meta.minimum,...east,meta.style,...north,roof.rise,...bounds,start,count,seed,0,...meta.colour,roof.kind]);if(meta.estimated)stats.estimatedHeights++;
   }
  }
 }
 stats.buildings=records.length;appendRoadSources(tiles,records,points,stats,maxRecords,maxPoints);
 const rb=new ArrayBuffer(records.length*112),rf=new Float32Array(rb),ru=new Uint32Array(rb);
 records.forEach((r,i)=>{rf.set(r,i*28);for(let k=20;k<24;k++)ru[i*28+k]=r[k];});
 const pb=new ArrayBuffer(points.length*16),pf=new Float32Array(pb),pu=new Uint32Array(pb);points.forEach((p,i)=>{pf[i*4]=p[0];pf[i*4+1]=p[1];pu[i*4+2]=p[2];pu[i*4+3]=p[3];});
 stats.points=points.length;return {records:rb,points:pb,stats};
}
