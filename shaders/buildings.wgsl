// Imported footprints, not uploaded meshes. The same prisms serve every range
// and shadow cascade. Roof coverage uses even/odd rings, including courtyards.
struct BuildingSource {hi:vec4<f32>,lo:vec4<f32>,east:vec4<f32>,north:vec4<f32>,bounds:vec4<f32>,data:vec4<u32>,colour:vec4<f32>}
struct BuildingPoint {p:vec2<f32>,next:u32,boundary:u32}
@group(0) @binding(127) var<storage,read> building_sources:array<BuildingSource>;
@group(0) @binding(128) var<storage,read> building_points:array<BuildingPoint>;
@group(0) @binding(129) var<storage,read_write> building_refs_write:array<u32>;
@group(0) @binding(130) var<storage,read> building_refs:array<u32>;
@group(0) @binding(131) var<storage,read_write> building_state:array<atomic<u32>,8>;
@group(0) @binding(132) var<storage,read_write> building_support_write:array<vec4<f32>>;
@group(0) @binding(133) var<storage,read> building_support:array<vec4<f32>>;
@group(0) @binding(134) var<uniform> building_control:vec4<u32>;
struct UrbanNode {lo:vec2<f32>,hi:vec2<f32>,end:u32,source:u32}
struct UrbanIndex {hi:vec4<f32>,lo:vec4<f32>,east:vec4<f32>,north:vec4<f32>,grid:vec4<f32>,info:vec4<u32>,cells:array<u32,16384>,nodes:array<UrbanNode,32767>,sources:array<BuildingSource,16384>,points:array<BuildingPoint,131072>}
@group(0) @binding(177) var<storage,read> urban_index:UrbanIndex;
struct UrbanQuery {p:vec2<f32>,first:u32,end:u32,roads_only:bool}
fn urban_query(hi:vec3<f32>,lo:vec3<f32>,roads_only:bool)->UrbanQuery{
 var empty:UrbanQuery;
 if !field_measured()||f.scenery_work.w<.5||urban_index.info.x==0u{return empty;}
 let d=(hi-urban_index.hi.xyz)+(lo-urban_index.lo.xyz);let q=vec2<f32>(dot(d,urban_index.east.xyz),dot(d,urban_index.north.xyz))*f.planet.x/length(hi+lo);
 let cell=vec2<i32>(floor((q-urban_index.grid.xy)/urban_index.grid.z));if any(cell<vec2<i32>(0))||any(cell>=vec2<i32>(128)){return empty;}
 let span=urban_index.cells[u32(cell.y)*128u+u32(cell.x)];
 if roads_only&&(span&0x80000000u)==0u{return empty;}
 return UrbanQuery(q,span&65535u,(span>>16u)&32767u,roads_only);
}
// Return only leaves whose padded bound contains the query. An internal
// node's end skips both children, even when a dense cell straddles subtrees.
fn urban_leaf(query:UrbanQuery,start:u32)->u32{
 var i=start;
 while i<query.end{
  let n=urban_index.nodes[i];
  if (query.roads_only&&(n.end&0x80000000u)==0u)||any(query.p<n.lo)||any(query.p>n.hi){i=n.end&32767u;continue;}
  if n.source!=0xffffffffu{return i;}
  i++;
 }
 return query.end;
}
fn urban_local(b:BuildingSource,hi:vec3<f32>,lo:vec3<f32>)->vec2<f32>{let d=(hi-b.hi.xyz)+(lo-b.lo.xyz);return vec2<f32>(dot(d,b.east.xyz),dot(d,b.north.xyz))*f.planet.x/length(hi+lo);}
fn urban_segment(q:vec2<f32>,a:vec2<f32>,b:vec2<f32>)->f32{let d=b-a;return length(q-a-d*clamp(dot(q-a,d)/max(.0001,dot(d,d)),0.0,1.0));}
// Shared by visible vegetation and the physics snapshot, including source updates.
fn urban_blocked(hi:vec3<f32>,lo:vec3<f32>,margin:f32)->bool{
 let query=urban_query(hi,lo,false);
 for(var i=urban_leaf(query,query.first);i<query.end;i=urban_leaf(query,i+1u)){
  let b=urban_index.sources[urban_index.nodes[i].source];let q=urban_local(b,hi,lo);
  if any(q<b.bounds.xy-vec2<f32>(margin))||any(q>b.bounds.zw+vec2<f32>(margin)){continue;}
  if b.colour.w<0.0{if urban_segment(q,urban_index.points[b.data.x].p,urban_index.points[b.data.x+1u].p)<b.east.w*.5+margin{return true;}}
  else{
   if urban_inside(q,b){return true;}
   for(var j=0u;j<b.data.y;j++){let a=urban_index.points[b.data.x+j];if urban_segment(q,a.p,urban_index.points[a.next].p)<margin{return true;}}
  }
 }return false;
}
// Paint the displayed terrain itself: identical depth and silhouette throughout LOD morphs.
fn urban_road(hi:vec3<f32>,lo:vec3<f32>,footprint:f32)->vec4<f32>{
 let query=urban_query(hi,lo,true);if query.first==query.end{return vec4<f32>(0);}
 let aa=max(.015,footprint*.7);var boundary=1e20;var coverage=0.0;
 var colour=vec3<f32>(0);var marked=false;var center=0.0;var longitudinal=false;var nearest=0u;var cap=vec2<f32>(0);
 for(var i=urban_leaf(query,query.first);i<query.end;i=urban_leaf(query,i+1u)){
  let b=urban_index.sources[urban_index.nodes[i].source];if b.colour.w>=0.0{continue;}let q=urban_local(b,hi,lo);
  if any(q<b.bounds.xy-vec2<f32>(aa))||any(q>b.bounds.zw+vec2<f32>(aa)){continue;}
  let a=urban_index.points[b.data.x].p;let z=urban_index.points[b.data.x+1u].p;let d=z-a;let len=length(d);let along=dot(q-a,d)/max(.01,len);let across=urban_segment(q,a,z);let width=b.east.w;
  let signed=across-width*.5;
  let arrival=smoothstep(0.0,45.0,f32(f.cloud_cache.x-b.data.w));
  coverage=max(coverage,(1.0-smoothstep(-aa,aa,signed))*arrival);
  // Outline the union once. Per-span outlines painted their round end caps
  // through the interior of every adjoining span and junction.
  if signed<boundary{
   boundary=signed;colour=b.colour.rgb;marked=b.colour.w> -1.5&&width>5.0;
   longitudinal=along>=0.0&&along<=len;nearest=i;cap=select(z,a,along<0.0)-q;
   let dash=1.0-smoothstep(2.5-aa,2.5+aa,(max(0.0,along)+b.north.w)%6.0);
   center=(1.0-smoothstep(.06-aa,.06+aa,across))*dash;
  }
 }
 if coverage<=0.0{return vec4<f32>(0);}
 // Past the end of its nearest span the point lies in the round cap. At a dead end that cap gets no edge line; where
 // another span of the network starts at the same point it is the outside of a bend (or a joint), and the edge line
 // goes round it, unbroken. The end is compared as the vector
 // from the point in each span's own local frame, which agree to far under a centimetre over a cell.
 if marked&&!longitudinal{
  for(var j=urban_leaf(query,query.first);j<query.end;j=urban_leaf(query,j+1u)){
   if j==nearest{continue;}let o=urban_index.sources[urban_index.nodes[j].source];if o.colour.w>=0.0{continue;}let r=urban_local(o,hi,lo);
   let oa=urban_index.points[o.data.x].p-r;let oz=urban_index.points[o.data.x+1u].p-r;
   if min(length(oa-cap),length(oz-cap))<0.05{longitudinal=true;break;}
  }
 }
 let kerb=smoothstep(-.32-aa,-.32+aa,boundary);colour=mix(colour,vec3<f32>(.3,.31,.30),kerb);
 if marked&&longitudinal{
  let edge=1.0-smoothstep(.055-aa,.055+aa,abs(boundary+.55));
  colour=mix(colour,vec3<f32>(.68,.69,.65),max(edge,center)*clamp(.3/max(aa,.01),0.0,1.0));
 }
 return vec4<f32>(colour,coverage);
}
fn urban_inside(q:vec2<f32>,b:BuildingSource)->bool{var inside=false;for(var i=0u;i<b.data.y;i++){let a=urban_index.points[b.data.x+i];let z=urban_index.points[a.next].p;if (a.p.y>q.y)!=(z.y>q.y){if q.x<(z.x-a.p.x)*(q.y-a.p.y)/(z.y-a.p.y)+a.p.x{inside=!inside;}}}return inside;}
fn building_origin(b:BuildingSource)->vec3<f32>{return (b.hi.xyz-f.eye_hi.xyz)+(b.lo.xyz-f.eye_lo.xyz)-f.eye_tail.xyz;}
fn building_up(b:BuildingSource)->vec3<f32>{return normalize(b.hi.xyz+b.lo.xyz);}
fn building_pitched(b:BuildingSource)->bool{return b.data.y==4u&&b.colour.w>=2.0&&b.north.w>0.0;}
fn building_wall_quads(b:BuildingSource)->u32{
 // Gable end walls split at the ridge so the infill meets both roof planes.
 return select(b.data.y,6u,building_pitched(b)&&b.colour.w==2.0);
}
fn building_wall_roof_offset(b:BuildingSource,edge:u32,along:f32)->f32{
 if !building_pitched(b){return 0.0;}
 var rise=0.0;
 if b.colour.w==2.0&&edge%2u==1u{rise=1.0-abs(2.0*along-1.0);}
 if b.colour.w==5.0{rise=mix(f32(edge>=2u),f32(edge==1u||edge==2u),along);}
 return b.north.w*(rise-1.0);
}
// Panel corner order is (0,0), (1,0), (1,1), (0,1). The raster draw,
// sun caster and secondary ray all use the same 0-2 diagonal.
fn building_roof_faces(b:BuildingSource)->u32{
 if !building_pitched(b){return 1u;}
 switch u32(b.colour.w){case 2u:{return 2u;}case 3u,6u:{return 4u;}case 4u:{return 8u;}default:{return 1u;}}
}
fn building_roof_face(shape:u32,corners:array<vec2<f32>,4>,face:u32)->array<vec3<f32>,4>{
 if shape==5u{return array(vec3<f32>(corners[0],0),vec3<f32>(corners[1],0),vec3<f32>(corners[2],1),vec3<f32>(corners[3],1));}
 let edge=select(face%4u,face*2u,shape==2u);let next=(edge+1u)%4u;
 let a=corners[edge];let z=corners[next];
 let left=(corners[0]+corners[3])*.5;let right=(corners[1]+corners[2])*.5;
 let center=(left+right)*.5;
 if shape==4u{
  let sa=vec3<f32>(mix(center,a,.66),.75);let sz=vec3<f32>(mix(center,z,.66),.75);
  if face<4u{return array(vec3<f32>(a,0),vec3<f32>(z,0),sz,sa);}
  return array(sa,sz,vec3<f32>(center,1),vec3<f32>(center,1));
 }
 var ra=center;var rz=center;
 if shape==2u||shape==3u{
  var inset=0.0;
  if shape==3u{
   let half_width=.25*(length(corners[0]-corners[3])+length(corners[1]-corners[2]));
   inset=min(.5,half_width/max(.01,distance(left,right)));
  }
  ra=mix(left,right,select(inset,1.0-inset,edge==1u||edge==2u));
  rz=mix(left,right,select(inset,1.0-inset,next==1u||next==2u));
 }
 return array(vec3<f32>(a,0),vec3<f32>(z,0),vec3<f32>(rz,1),vec3<f32>(ra,1));
}
fn building_roof_uv(q:vec2<f32>,along:vec2<f32>)->vec2<f32>{
 return vec2<f32>(dot(q,along),dot(q,vec2<f32>(-along.y,along.x)));
}
@compute @workgroup_size(1) fn building_begin(){for(var i=0u;i<8u;i++){atomicStore(&building_state[i],0u);}atomicStore(&building_state[1],1u);}
// Only on a source publication. Read a snapshot so swaps and compaction
// cannot overwrite a neighbour's history before it has been read.
@compute @workgroup_size(64) fn building_remap(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if i>=building_control.x{return;}
 let b=building_sources[i];if b.colour.w<0.0{return;}
 var prior=vec4<f32>(0);if b.data.w!=0u{prior=building_support[b.data.w-1u];}
 building_support_write[i]=prior;
}
@compute @workgroup_size(64) fn building_generate(@builtin(global_invocation_id) id:vec3<u32>){
 let i=id.x;if i>=building_control.x||f.scenery_work.w<.5{return;}let b=building_sources[i];let origin=building_origin(b);let up=building_up(b);
 if b.colour.w<0.0{return;}
 if !field_measured(){return;}
 let extent=b.bounds.zw-b.bounds.xy;let metres=max(max(extent.x,extent.y),b.hi.w-b.lo.w);
 let previous=building_support_write[i].z;
 let ground=surface_height_only(origin,2.0);
 let pixels=sc_projected_pixels(metres,length(origin+up*(ground+0.5*(b.lo.w+b.hi.w))));
 let visible=sc_fade_toward(previous,select(0.0,1.0,sc_admitted(sc_pixel_weight(pixels),b.data.z)),0.5);
 if visible<=0.0{building_support_write[i]=vec4<f32>(0);return;}
 // Eight footprint supports bound the work, not the terrain interval. A common
 // foundation avoids twisted floors; an unseen hill can still intersect a large footprint.
 var low=ground;var high=low;
 let samples=min(8u,b.data.y);
 for(var j=0u;j<samples;j++){let k=b.data.x+j*b.data.y/samples;let q=building_points[k].p;let h=surface_height_only(origin+b.east.xyz*q.x+b.north.xyz*q.y,2.0);low=min(low,h);high=max(high,h);}
 building_support_write[i]=vec4<f32>(low-1.5,high,visible,0);
 // A complex footprint uses one clipped cap; a complete pitched footprint
 // uses at most twelve quads including the eight panels of a segmented dome.
 let quads=building_wall_quads(b)+building_roof_faces(b);
 let first=atomicAdd(&building_state[0],quads*6u)/6u;
 for(var j=0u;j<quads;j++){building_refs_write[first+j]=(i<<10u)|j;}
 atomicAdd(&building_state[4],1u);
}
struct BuildingVertex {@builtin(position) clip:vec4<f32>,@location(0) p:vec3<f32>,@location(1) n:vec3<f32>,@location(2) uv:vec2<f32>,@location(3) local:vec2<f32>,@location(4) @interpolate(flat) key:vec3<u32>,@location(5) @interpolate(flat) wall_length:f32}
fn building_vertex(v:u32)->BuildingVertex {
 let quad=building_refs[v/6u];let source=quad>>10u;var edge=quad&1023u;
 let b=building_sources[source];let s=building_support[source];let up=building_up(b);
 let corners=array<vec2<f32>,6>(vec2<f32>(0,0),vec2<f32>(1,0),vec2<f32>(1,1),vec2<f32>(0,0),vec2<f32>(1,1),vec2<f32>(0,1));
 var c=corners[v%6u];
 let pitched=building_pitched(b);let walls=building_wall_quads(b);
 let wall=edge<walls;
 var q=mix(b.bounds.xy,b.bounds.zw,c);var h=s.y+b.hi.w;var n=up;var uv=q;var kind=1u;
 var wall_length=0.0;
 if wall{
  if pitched&&b.colour.w==2.0{
   // 0, (1a,1b), 2, (3a,3b) around the four corners.
   let part=edge%3u;edge=edge/3u*2u+min(1u,part);
   if part!=0u{c.x=(f32(part-1u)+c.x)*.5;}
  }
  let a=building_points[b.data.x+edge];let z=building_points[a.next];q=mix(a.p,z.p,c.x);
  let eave=s.y+b.hi.w+building_wall_roof_offset(b,edge,c.x);
  h=mix(select(s.x,s.y+b.lo.w,b.lo.w>0.0),eave,c.y);
  let tangent=b.east.xyz*(z.p.x-a.p.x)+b.north.xyz*(z.p.y-a.p.y);n=normalize(cross(tangent,up));wall_length=length(z.p-a.p);
  uv=vec2<f32>(wall_length*c.x,h-s.y);kind=select(select(0u,4u,(a.boundary&2u)!=0u),2u,(a.boundary&1u)!=0u);
 }else if pitched{
  var footprint:array<vec2<f32>,4>;
  for(var i=0u;i<4u;i++){footprint[i]=building_points[b.data.x+i].p;}
  let roof=building_roof_face(u32(b.colour.w),footprint,edge-walls);
  let index=array<u32,6>(0,1,2,0,2,3);
  let point=roof[index[v%6u]];q=point.xy;h+=b.north.w*(point.z-1.0);
  uv=building_roof_uv(q,normalize(footprint[1]-footprint[0]));
 }
 let p=building_origin(b)+b.east.xyz*q.x+b.north.xyz*q.y+up*(h-dot(q,q)/(2.0*f.planet.x));
 return BuildingVertex(sc_project(p),p,n,uv,q,vec3<u32>(source,kind,b.data.z),wall_length);
}
@vertex fn building_mesh(@builtin(vertex_index) v:u32)->BuildingVertex{return building_vertex(v);}
@vertex fn building_shadow(@builtin(vertex_index) v:u32)->BuildingVertex{var out=building_vertex(v);out.clip=sun_clip(out.p);return out;}
fn building_inside(q:vec2<f32>,b:BuildingSource)->bool{var inside=false;for(var i=0u;i<b.data.y;i++){let a=building_points[b.data.x+i];let z=building_points[a.next].p;if (a.p.y>q.y)!=(z.y>q.y){if q.x<(z.x-a.p.x)*(q.y-a.p.y)/(z.y-a.p.y)+a.p.x{inside=!inside;}}}return inside;}
fn building_coverage(v:BuildingVertex)->bool{if v.key.y==2u{return false;}if v.key.y==1u{let b=building_sources[v.key.x];if !building_pitched(b)&&!building_inside(v.local,b){return false;}}return sc_dither(v.clip.xy,v.key.z)<building_support[v.key.x].z;}
// Box-filter a repeating solid interval. The integral counts whole periods as
// well as both partial end cells, so a subpixel mullion retains its mean area.
fn building_stripe(x:f32,width:f32,start:f32,end:f32)->f32{
 let w=max(width,.001);let bounds=fract(x-start)+vec2<f32>(-.5,.5)*w;
 let filled=floor(bounds)*(end-start)+min(fract(bounds),vec2<f32>(end-start));
 return clamp((filled.y-filled.x)/w,0.0,1.0);
}
fn building_roof_finish(b:BuildingSource,tag:u32,uv:vec2<f32>,uv_width:vec2<f32>)->vec4<f32>{
 var colour=vec3<f32>(0);var rough=.85;
  var finish=(tag>>3u)&7u;
  let variant=sc_random(b.data.z+947u);
  if finish==0u{
   finish=4u;
   if building_pitched(b){finish=select(1u,2u,variant>.55);if variant>.88||b.colour.w==4.0||b.colour.w==5.0{finish=3u;}}
  }
  let tint=sc_random(b.data.z+181u);
  colour=mix(vec3<f32>(.105,.11,.115),vec3<f32>(.235,.24,.235),tint);
  if finish==1u{colour=mix(vec3<f32>(.19,.057,.034),vec3<f32>(.38,.138,.066),tint);}
  if finish==2u{colour=mix(vec3<f32>(.057,.066,.077),vec3<f32>(.145,.16,.174),tint);}
  if finish==3u{
   colour=mix(vec3<f32>(.14,.16,.17),vec3<f32>(.33,.34,.32),tint);
   if b.colour.w==4.0&&tint<.5{colour=vec3<f32>(.084,.19,.155);}
   rough=.52;
  }
  if (tag&4u)!=0u{
   let srgb=vec3<f32>(vec3<u32>(tag>>24u,tag>>16u,tag>>8u)&vec3<u32>(255u))/255.0;
   colour=pow(srgb,vec3<f32>(2.2));
  }
  if finish==1u||finish==2u{
   // Tile laps or thinner slate courses turn with the eave.
   let size=select(vec2<f32>(.22,.32),vec2<f32>(.30,.21),finish==2u);
   let course=uv.y/size.y;let joint=uv.x/size.x+floor(course)*.5;
   let lap=building_stripe(course,uv_width.y/size.y,0.0,.13);
   let seam=building_stripe(joint,uv_width.x/size.x,0.0,.08);
   colour*=1.0-.31*(lap+(1.0-lap)*mix(.08,seam,1.0-smoothstep(.32,1.0,uv_width.y/size.y)));
  }else if finish==3u{
   colour*=1.0-.24*building_stripe(uv.x/.48,uv_width.x/.48,0.0,.055);
  }
 return vec4<f32>(colour,rough);
}
// The overlap with one pixel box in wall metres, including features narrower
// than the footprint. Used only while an individual opening is resolved.
fn building_rect(p:vec2<f32>,foot:vec2<f32>,lo:vec2<f32>,hi:vec2<f32>)->f32{
 let overlap=clamp((min(p+.5*foot,hi)-max(p-.5*foot,lo))/foot,vec2<f32>(0),vec2<f32>(1));
 return overlap.x*overlap.y;
}
// The texture coordinates are metres along the wall and above the foundation.
// Frequencies narrower than a pixel converge to the mean of that finish.
fn facade_noise(p:vec2<f32>,seed:u32)->f32{
 let cell=vec2<i32>(floor(p));let t=smoothstep(vec2<f32>(0),vec2<f32>(1),fract(p));
 let key=seed+bitcast<u32>(cell.x)*2789u+bitcast<u32>(cell.y)*3109u;
 return mix(mix(sc_random(key),sc_random(key+2789u),t.x),mix(sc_random(key+3109u),sc_random(key+5898u),t.x),t.y)-.5;
}
fn facade_grid(b:BuildingSource,side:f32)->vec2<f32>{
 var bay=3.2;var storey=3.1;
 switch u32(b.east.w){
  case 1u:{bay=2.72;}case 2u:{bay=1.62;storey=3.6;}case 3u:{bay=3.75;storey=3.3;}
  case 4u:{bay=5.4;storey=4.8;}case 5u:{bay=3.5;storey=2.85;}case 6u:{bay=2.85;}default:{}
 }
 return max(vec2<f32>(1),floor(vec2<f32>((side-.8)/bay,(b.hi.w-b.north.w-b.lo.w)/storey)));
}
// Depth below the outer face, in units of this material's relief. The joint
// centres match the colour intervals below. The shoulder is bevelled so a
// ray can meet its side before reaching the bottom of a groove.
fn facade_groove(q:f32,lo:f32,hi:f32,bevel:f32)->f32{
 let distance=abs(fract(q-(lo+hi)*.5+.5)-.5);
 return 1.0-smoothstep((hi-lo)*.30,(hi-lo)*.5+bevel,distance);
}
fn facade_depth(style:u32,p:vec2<f32>,seed:u32)->f32{
 if style==1u||style==6u{
  let stone=style==6u;let q=p/select(vec2<f32>(.24,.077),vec2<f32>(.61,.29),stone);
  let row=bitcast<u32>(i32(floor(q.y)));
  let stagger=select(.5*f32(row&1u),.18+.64*sc_random(seed+row),stone);
  return max(facade_groove(q.y,0,.085,.030),facade_groove(q.x+stagger,0,.047,.012));
 }
 if style==5u{
  let board=p.y/.18;return max(.08+.62*fract(board),facade_groove(board,0,.095,.020));
 }
 if style==4u{
  let rib=facade_groove(p.x/.115,.02,.30,.10);
  return max(.76*(1.0-rib),facade_groove(p.x/.92,0,.024,.005));
 }
 let q=p/vec2<f32>(3.75,1.65);
 return max(facade_groove(q.x,0,.007,.0015),facade_groove(q.y,0,.012,.003));
}
struct FacadeRelief {uv:vec2<f32>,slope:vec2<f32>,occlusion:f32}
fn facade_parallax(style:u32,seed:u32,p:vec2<f32>,foot:vec2<f32>,view:vec3<f32>,distance:f32)->FacadeRelief{
 var hit=FacadeRelief(p,vec2<f32>(0),0);
 if style==0u||style==2u{return hit;}
 let relief=array<f32,7>(0,.012,0,.007,.018,.014,.024)[min(style,6u)];
 let pixel=max(foot.x,foot.y);let angle=abs(view.z);
 let fade=(1.0-smoothstep(relief*.6,relief*2.4,pixel))*(1.0-smoothstep(12.,26.,distance))*smoothstep(.10,.28,angle);
 if fade<=0.0{return hit;}
 let surface=facade_depth(style,p,seed);
 // A ray starting on the outermost flat face is already at its first hit.
 if surface<=.0001{return hit;}
 let amplitude=relief*fade;let ray=view.xy/max(angle,.25)*amplitude;
 var depth=surface;
 if dot(ray,ray)>1e-9{
  var above=0.;var below=1.;var gap_above=surface;var gap_below=0.;
  // March from the wall plane into the relief, retaining the first crossing.
  for(var i=1u;i<=6u;i++){
   let t=f32(i)/6.;let gap=facade_depth(style,p-ray*t,seed)-t;
   if gap<=0.{below=t;gap_below=gap;break;}above=t;gap_above=gap;
  }
  for(var i=0u;i<2u;i++){
   depth=mix(above,below,clamp(gap_above/max(.00001,gap_above-gap_below),0.,1.));
   let gap=facade_depth(style,p-ray*depth,seed)-depth;
   if abs(gap)<.001{break;}
   if gap>0.{above=depth;gap_above=gap;}else{below=depth;gap_below=gap;}
  }
 }
 hit.uv=p-ray*depth;
 // Differentiate the same bevel at the intersection. Match the footprint
 // so subpixel flanks retire with the parallax instead of sparkling.
 let e=clamp(foot*.5,vec2<f32>(.0012),vec2<f32>(.006));let ex=vec2<f32>(e.x,0);let ey=vec2<f32>(0,e.y);
 let gradient=vec2<f32>(facade_depth(style,hit.uv+ex,seed)-facade_depth(style,hit.uv-ex,seed),
                        facade_depth(style,hit.uv+ey,seed)-facade_depth(style,hit.uv-ey,seed))*amplitude/(2.*e);
 hit.slope=gradient/max(1.,length(gradient)/1.2);hit.occlusion=depth*fade;
 return hit;
}
fn facade_finish(b:BuildingSource,p:vec2<f32>,width:vec2<f32>)->vec3<f32>{
 let style=u32(b.east.w);let seed=b.data.z;
 let base=b.colour.rgb;let pixel=max(width.x,width.y);
 if pixel>1.5||style==2u{return base;}
 let mottle=facade_noise(p*vec2<f32>(1.6,.8),seed)*(1.0-smoothstep(.22,1.5,pixel));
 let detail=1.0-smoothstep(.025,.16,pixel);
 if style==1u||style==6u{
  // Running-bond brick and larger, irregularly staggered dressed stone.
  let size=select(vec2<f32>(.24,.077),vec2<f32>(.61,.29),style==6u);
  let q=p/size;let row=bitcast<u32>(i32(floor(q.y)));
  let shift=select(.5*f32(row&1u),.18+.64*sc_random(seed+row),style==6u);
  let block=q.x+shift;let w=width/size;let bed=building_stripe(q.y,w.y,0.0,.085);
  let head=building_stripe(block,w.x,0.0,.047);
  let joint=bed+(1.0-bed)*mix(.047,head,1.0-smoothstep(.4,1.,w.y));
  let face=sc_random(seed+row*3481u+bitcast<u32>(i32(floor(block))))-.5;
  let resolved=1.0-smoothstep(.25,.85,max(w.x,w.y));
  let fired=select(0.,smoothstep(.08,.40,(base.r-base.b)/max(.04,base.r)),style==1u);
  let clay=(sc_random(seed+row*3481u+bitcast<u32>(i32(floor(block)))+449u)-.5)*fired*resolved;
  let varied=base*(1.0+face*resolved*.34+mottle*.12)*(vec3<f32>(1)+clay*vec3<f32>(.16,-.08,-.15));
  let mortar=mix(base,vec3<f32>(.42,.39,.34),select(.69,.44,style==6u));
  return mix(varied,mortar,joint);
 }
 if style==5u{
  let board=p.y/.18;
  let line=building_stripe(board,width.y/.18,0.0,.095);
  let tint=sc_random(seed+bitcast<u32>(i32(floor(board))))-.5;
  let grain=facade_noise(p*vec2<f32>(2.4,58),seed+31u);
  return base*(1.0-.34*line+.20*tint*(1.0-smoothstep(.04,.17,width.y))+.32*grain*detail+.10*mottle);
 }
 if style==4u{
  let rib=building_stripe(p.x/.115,width.x/.115,.02,.30);
  let seam=building_stripe(p.x/.92,width.x/.92,0.0,.024);
  return base*(1.05-.19*rib-.34*seam+.07*mottle);
 }
 if style==3u{
  let size=vec2<f32>(3.75,1.65);let q=p/size;let w=width/size;
  let x=building_stripe(q.x,w.x,0.0,.007);let y=building_stripe(q.y,w.y,0.0,.012);
  let panel=sc_random(seed+bitcast<u32>(i32(floor(q.x)))*37u+bitcast<u32>(i32(floor(q.y))))-.5;
  return base*(1.0-.30*max(x,y)+.10*mottle+.105*panel*(1.0-smoothstep(.4,1.5,pixel)));
 }
 let grit=facade_noise(p*56.,seed+11u);
 return base*(1.0+.095*mottle+.18*grit*(1.0-smoothstep(.005,.022,pixel)));
}
@fragment fn building_fragment(v:BuildingVertex,@builtin(front_facing) front:bool)->ScGbuffer{
 let b=building_sources[v.key.x];let height=max(.1,b.hi.w-b.north.w-b.lo.w);
 // Whole bays and storeys fit between the wall corners and roof. Absolute
 // metre repeats chopped windows at every arbitrary source height/edge.
 let spacing=facade_grid(b,v.wall_length);let bays=spacing.x;let floors=spacing.y;
 let grid=vec2<f32>(v.uv.x/max(.1,v.wall_length)*bays,(v.uv.y-b.lo.w)/height*floors);
 let fw=max(fwidth(grid),vec2<f32>(.002));
 let uv_width=fwidth(v.uv);let geometric_normal=normalize(cross(dpdx(v.p),dpdy(v.p)));
 if !building_coverage(v){discard;}var colour=b.colour.rgb;var rough=.85;var glazing=0.0;
 let wall_face=v.key.y==0u||v.key.y==4u;
 let eave=b.hi.w-b.north.w;
 var bump=vec3<f32>(0);var finish_area=1.;
 if wall_face{
  let up=building_up(b);let tangent=cross(up,v.n);let view=normalize(-v.p);
  let relief=facade_parallax(u32(b.east.w),b.data.z,v.uv,uv_width,vec3<f32>(dot(view,tangent),dot(view,up),dot(view,v.n)),length(v.p));
  colour=facade_finish(b,relief.uv,uv_width)*(1.-.10*relief.occlusion);
  bump=tangent*relief.slope.x+up*relief.slope.y;
 }
 // The triangular end (and the raised end of a shed) is a continuation of
 // the wall finish. Every opening, reveal and row of trim ends at the eave.
 if wall_face&&v.uv.y>=b.lo.w&&v.uv.y<eave{
  let cell=fract(grid);
  let pane=building_stripe(grid.x,fw.x,.20,.80)*building_stripe(grid.y,fw.y,.26,.75);
  let entrance=v.key.y==4u&&grid.y>=0.0&&grid.y<1.0&&floor(grid.x)==floor(bays*.5);
  let glazed=select(0.0,1.0,!entrance&&grid.y>=0.0&&grid.y<floors&&v.wall_length>1.8&&height>1.8);
  let window=pane*glazed;
  glazing=window;
  let frame=building_stripe(grid.x,fw.x,.17,.83)*building_stripe(grid.y,fw.y,.23,.78)*glazed;
  let resolved=1.0-smoothstep(.35,1.25,max(fw.x,fw.y));
  let bay_seed=v.key.z+u32(max(0.0,floor(grid.x)))+31u*u32(max(0.0,floor(grid.y)));
  let glass=vec3<f32>(.035,.065,.085)*(1.0+.4*(sc_random(bay_seed)-.5)*resolved);
  colour=mix(colour,colour*.58,max(0.0,frame-window));colour=mix(colour,glass,window);rough=mix(select(.85,.51,b.east.w==4.0),.32,window);
  let trim=max(1.0-smoothstep(.18,.28,eave-v.uv.y),1.0-smoothstep(.25,.45,v.uv.y-b.lo.w));colour=mix(colour,b.colour.rgb*.75,trim);
  let storey=building_stripe(grid.y,fw.y,.01,.07);colour*=1.0-.28*storey*(1.0-window);
  finish_area=(1.-frame)*(1.-trim)*(1.-storey);
  if b.east.w==2.0&&!entrance{
   let bar_x=building_stripe(grid.x,fw.x,.46,.54);let bar_y=building_stripe(grid.y,fw.y,0.0,.04);
   let bars=bar_x+(1.0-bar_x)*bar_y;
   colour=mix(glass*1.7,vec3<f32>(.28,.32,.34),bars);rough=mix(.23,.62,bars);glazing=1.0-bars;
  }
  let foot=max(uv_width,vec2<f32>(.001));
  let close=1.0-smoothstep(.09,.32,max(foot.x,foot.y));
  if close>0.0&&(window>0.0||entrance||b.east.w==2.0||frame>0.0){
   let up=building_up(b);let view=normalize(-v.p);let cosine=abs(dot(view,v.n));
   if !entrance&&b.east.w!=2.0{
    let bay=vec2<f32>(v.wall_length/bays,height/floors);
    let p=(cell-vec2<f32>(.5,.505))*bay;let extent=vec2<f32>(.3,.245)*bay;
    let tangent=cross(up,v.n);let offset=clamp(vec2<f32>(dot(view,tangent),dot(view,up))/max(cosine,.20),vec2<f32>(-3),vec2<f32>(3))*.115;
    let back=p-offset;
    let inner=building_rect(back,foot,-extent+.035,extent-.035);
    let metal=b.colour.rgb*.39;
    // The back pane shifts behind the masonry at grazing angles. Its sash,
    // top light and shade all lie on that same recessed plane.
    let bar_x=building_rect(back,foot,vec2<f32>(-.027,-extent.y),vec2<f32>(.027,extent.y));
    let rail=extent.y*.48;
    let bar_y=building_rect(back,foot,vec2<f32>(-extent.x,rail-.022),vec2<f32>(extent.x,rail+.022));
    let bars=max(bar_x,bar_y);
    let blind=sc_random(bay_seed+71u);
    let shade=building_rect(back,foot,vec2<f32>(-extent.x,extent.y*(1.0-.95*blind)),extent)*smoothstep(.32,.68,blind);
    let pane_colour=mix(mix(glass,vec3<f32>(.21,.20,.17),.62*shade),metal,bars);
    glazing=mix(glazing,window*inner*(1.0-bars),close);
    let reveal=mix(b.colour.rgb*.29,b.colour.rgb*.54,smoothstep(-extent.y,extent.y,-p.y));
    colour=mix(colour,mix(reveal,pane_colour,inner),window*close);
    rough=mix(rough,mix(.83,mix(.25,.64,bars),inner),window*close);
    let sill=building_rect(p,foot,vec2<f32>(-extent.x-.11,-extent.y-.085),vec2<f32>(extent.x+.11,-extent.y));
    colour=mix(colour,b.colour.rgb*.86,sill*close);glazing*=1.0-sill*close;
   }
  }
  if entrance{
   let dx=abs(cell.x-.5)*v.wall_length/bays;let dy=v.uv.y-b.lo.w;
   let aa=max(uv_width,vec2<f32>(.01));let door_h=min(2.12,height/floors*.88);
   let surround=(1.0-smoothstep(.62-aa.x,.62+aa.x,dx))*(1.0-smoothstep(door_h+.09-aa.y,door_h+.09+aa.y,dy));
   finish_area*=1.-surround;
   let door=(1.0-smoothstep(.52-aa.x,.52+aa.x,dx))*(1.0-smoothstep(door_h-aa.y,door_h+aa.y,dy));
   colour=mix(colour,b.colour.rgb*.60,surround);colour=mix(colour,vec3<f32>(.065,.079,.082),door);rough=mix(rough,.58,door);
   if close>0.0&&door>0.0{
    let p=vec2<f32>((cell.x-.5)*v.wall_length/bays,dy);
    let bead=building_rect(p,foot,vec2<f32>(-.368,door_h*.48-.037),vec2<f32>(.368,door_h*.90+.037));
    let light=building_rect(p,foot,vec2<f32>(-.335,door_h*.48),vec2<f32>(.335,door_h*.90));
    let kick=building_rect(p,foot,vec2<f32>(-.47,.04),vec2<f32>(.47,.22));
    let handle=building_rect(p,foot,vec2<f32>(.29,1.00),vec2<f32>(.46,1.045));
    var finish=mix(vec3<f32>(.065,.079,.082),vec3<f32>(.19,.20,.18),bead);
    finish=mix(finish,glass*.78,light);finish=mix(finish,vec3<f32>(.13,.14,.14),kick);
    glazing=light*(1.0-handle)*door*close;
    colour=mix(colour,mix(finish,vec3<f32>(.40,.39,.34),handle),door*close);
    rough=mix(rough,mix(.58,.25,light),door*close);
   }
  }
 }else if !wall_face{
  let roof=building_roof_finish(b,building_points[b.data.x].boundary,v.uv,uv_width);colour=roof.rgb;rough=roof.a;
 }
 var normal=select(-v.n,v.n,front);if v.key.y==1u&&b.colour.w>1.5{normal=geometric_normal;if dot(normal,building_up(b))<0.0{normal=-normal;}}
 if wall_face{normal=normalize(normal+bump*finish_area);}
 // Negative material alpha carries the filtered area of reflective glass.
 // Keep the normal tag for every part of the footprint, including windows.
 let coverage=glazing*(1.0-smoothstep(.28,.96,max(uv_width.x,uv_width.y)));
 return ScGbuffer(vec4<f32>(v.p,sc_radial_height(v.p)),vec4<f32>(normal,-104),vec4<f32>(colour,select(rough,-coverage,coverage>.003)),.1/max(.1,dot(v.p,f.forward.xyz)));
}
@fragment fn building_shadow_fragment(v:BuildingVertex){if !building_coverage(v){discard;}}

struct GlassHit {distance:f32,colour:vec3<f32>,normal:vec3<f32>}
fn glass_cross(a:vec2<f32>,b:vec2<f32>)->f32{return a.x*b.y-a.y*b.x;}

// A roof face may end in a single ridge point. Parallel and zero-area
// triangles both miss; touching the common diagonal belongs to either face.
fn glass_roof_triangle(eye:vec3<f32>,dir:vec3<f32>,a:vec3<f32>,b:vec3<f32>,c:vec3<f32>,limit:f32)->vec4<f32>{
 let ab=b-a;let ac=c-a;let h=cross(dir,ac);let det=dot(ab,h);
 if abs(det)<.00001{return vec4<f32>(0,0,0,limit);}
 let offset=eye-a;let u=dot(offset,h)/det;
 let s=cross(offset,ab);let v=dot(dir,s)/det;
 let t=dot(ac,s)/det;
 if u< -.00001||v< -.00001||u+v>1.00001||t<=.10||t>=limit{return vec4<f32>(0,0,0,limit);}
 let normal=normalize(cross(ab,ac));
 return vec4<f32>(select(-normal,normal,normal.z>=0.0),t);
}

// The urban index includes off-camera buildings. Intersect their actual
// walls and roof panels independently of the camera depth.
fn glass_neighbour(origin:vec3<f32>,dir:vec3<f32>,reach:f32)->GlassHit{
 var hit=GlassHit(reach,vec3<f32>(0),vec3<f32>(0));
 var roof_source=0xffffffffu;var roof_uv=vec2<f32>(0);
 if urban_index.info.x==0u{return hit;}
 let rel=(f.eye_hi.xyz-urban_index.hi.xyz)+(f.eye_lo.xyz-urban_index.lo.xyz)+f.eye_tail.xyz+origin;
 let q=vec2<f32>(dot(rel,urban_index.east.xyz),dot(rel,urban_index.north.xyz));
 let d=vec2<f32>(dot(dir,urban_index.east.xyz),dot(dir,urban_index.north.xyz));
 let inv=select(vec2<f32>(-1),vec2<f32>(1),d>=vec2<f32>(0))/max(abs(d),vec2<f32>(1e-7));
 let end=2u*urban_index.info.x-1u;var i=0u;var edges=0u;
 for(var visited=0u;visited<144u&&i<end&&edges<384u;visited++){
  let node=urban_index.nodes[i];let a=(node.lo-q)*inv;let b=(node.hi-q)*inv;
  let enter=min(a,b);let leave=max(a,b);
  if max(0.0,max(enter.x,enter.y))>min(hit.distance,min(leave.x,leave.y)){i=node.end&32767u;continue;}
  i++;if node.source==0xffffffffu{continue;}
  let src=urban_index.sources[node.source];if src.colour.w<0.0{continue;}
  let support=building_support[node.source];if support.z<.5{continue;}
  let up=building_up(src);let delta=origin-building_origin(src);
  let local=vec2<f32>(dot(delta,src.east.xyz),dot(delta,src.north.xyz));
  let along=vec2<f32>(dot(dir,src.east.xyz),dot(dir,src.north.xyz));
  let eye_h=dot(delta,up);let climb=dot(dir,up);
  let inverse=select(vec2<f32>(-1),vec2<f32>(1),along>=vec2<f32>(0))/max(abs(along),vec2<f32>(1e-7));
  let sa=(src.bounds.xy-local)*inverse;let sb=(src.bounds.zw-local)*inverse;
  let interval_lo=min(sa,sb);let interval_hi=max(sa,sb);
  let near=max(.10,max(interval_lo.x,interval_lo.y));let far=min(hit.distance,min(interval_hi.x,interval_hi.y));
  if near>far{continue;}
  let heights=eye_h+climb*vec2<f32>(near,far);
  let base=select(support.x,support.y+src.lo.w,src.lo.w>0.0);
  let roof_top=support.y+src.hi.w;let radius2=2.0*f.planet.x;
  let extent=max(abs(src.bounds.xy),abs(src.bounds.zw));let sag=dot(extent,extent)/radius2;
  if min(heights.x,heights.y)>roof_top+.005||max(heights.x,heights.y)<base-sag-.005{continue;}
  let pitched=building_pitched(src);var flat_t=reach;var flat_q=vec2<f32>(0);var inside=false;
  if !pitched{
   // All four proxy corners lie on this plane after radial curvature. The
   // raster cap uses even/odd clipping against every ring, tile cuts included.
   let slope=-(src.bounds.xy+src.bounds.zw)/radius2;let denom=climb-dot(slope,along);
   if abs(denom)>.000001{
    let t=(roof_top-dot(src.bounds.xy,src.bounds.xy)/radius2+dot(slope,local-src.bounds.xy)-eye_h)/denom;
    if t>=near&&t<=far{flat_t=t;flat_q=local+along*t;}
   }
  }
  var j=0u;
  for(;j<src.data.y&&edges<384u;j++){
   edges++;let p=urban_index.points[src.data.x+j];let next=urban_index.points[p.next].p;let edge=next-p.p;
   if flat_t<hit.distance&&(p.p.y>flat_q.y)!=(next.y>flat_q.y){
    if flat_q.x<edge.x*(flat_q.y-p.p.y)/edge.y+p.p.x{inside=!inside;}
   }
   if (p.boundary&1u)!=0u{continue;}
   let det=glass_cross(along,edge);if abs(det)<.00001{continue;}
   let off=p.p-local;let t=glass_cross(off,edge)/det;let across=glass_cross(off,along)/det;
   if t<=.10||t>=hit.distance||across<0.0||across>1.0{continue;}
   let height=eye_h+climb*t+mix(dot(p.p,p.p),dot(next,next),across)/radius2;let top=roof_top+building_wall_roof_offset(src,j,across);
   if height<base||height>top{continue;}
   let side=max(.1,length(edge));let bays=facade_grid(src,side);
   let y=(height-support.y-src.lo.w)/max(.1,src.hi.w-src.north.w-src.lo.w)*bays.y;
   let pane=building_stripe(across*bays.x,.035,.20,.80)*building_stripe(y,.035,.26,.75);
   let albedo=src.colour.rgb;
   let glass=select(0.0,select(.78*pane,.88,src.east.w==2.0),y>=0.0&&y<bays.y&&side>1.8);
   let n=normalize(cross(src.east.xyz*edge.x+src.north.xyz*edge.y,up));
   hit=GlassHit(t,mix(albedo,vec3<f32>(.07,.11,.14),glass),select(n,-n,dot(n,dir)>0.0));
   roof_source=0xffffffffu;
  }
  if !pitched{
   if j==src.data.y&&inside&&flat_t<hit.distance{
    hit=GlassHit(flat_t,vec3<f32>(0),up);roof_source=node.source;roof_uv=flat_q;
   }
   continue;
  }
  // Wall hits shorten the interval. Only expand panels when the remaining
  // segment overlaps the roof's height range inside the footprint bounds.
  let remaining=min(hit.distance,far);
  if remaining<=near||max(heights.x,eye_h+climb*remaining)<roof_top-src.north.w-sag-.005{continue;}
  var corners:array<vec2<f32>,4>;
  for(var k=0u;k<4u;k++){corners[k]=urban_index.points[src.data.x+k].p;}
  let eye=vec3<f32>(local,eye_h);let ray=vec3<f32>(along,climb);
  let faces=building_roof_faces(src);
  for(var face=0u;face<faces;face++){
   var panel=building_roof_face(u32(src.colour.w),corners,face);
   for(var k=0u;k<4u;k++){
    let point=panel[k];panel[k].z=roof_top+src.north.w*(point.z-1.0)-dot(point.xy,point.xy)/radius2;
   }
   var best=glass_roof_triangle(eye,ray,panel[0],panel[1],panel[2],hit.distance);
   let second=glass_roof_triangle(eye,ray,panel[0],panel[2],panel[3],best.w);
   if second.w<best.w{best=second;}
   if best.w<hit.distance{
    hit=GlassHit(best.w,vec3<f32>(0),src.east.xyz*best.x+src.north.xyz*best.y+up*best.z);
    roof_source=node.source;roof_uv=building_roof_uv(local+along*best.w,normalize(corners[1]-corners[0]));
   }
  }
 }
 if roof_source!=0xffffffffu{
  let src=urban_index.sources[roof_source];
  let width=(length(origin)+hit.distance)*2.0*f.view.w/f.view.y/max(.08,abs(dot(dir,hit.normal)));
  hit.colour=building_roof_finish(src,urban_index.points[src.data.x].boundary,roof_uv,vec2<f32>(width)).rgb;
 }
 return hit;
}

fn glass_lit(albedo:vec3<f32>,normal:vec3<f32>,up:vec3<f32>)->vec3<f32>{
 let day=daylight(up);
 let ambient=vec3<f32>(.19,.24,.29)*f.body_detail.yzw*f.solar.y*day;
 let direct=vec3<f32>(1.8,1.55,1.3)*f.starlight.xyz*max(0.0,dot(normal,f.sun.xyz))*day;
 return albedo*(ambient+direct);
}
fn glass_ground_gap(point:vec3<f32>,t:f32)->f32{
 let a=surface_address(point);
 let height=measured_footprint(page_pos(a.hi,a.lo),max(.5,.025*t)).height;
 return sc_radial_height(point)-height-field_edits(a.hi,a.lo);
}

fn glass_radiance(p:vec3<f32>,normal:vec3<f32>,up:vec3<f32>)->vec3<f32>{
 let incident=normalize(p);let n=select(normal,-normal,dot(normal,incident)>0.0);
 let dir=reflect(incident,n);let origin=p+n*max(.065,length(p)*f.view.w/f.view.y);
 var radiance=sky(dir);var nearest=1e9;
 let wall=glass_neighbour(origin,dir,112.0);
 if wall.distance<112.0{nearest=wall.distance;radiance=glass_lit(wall.colour,wall.normal,up);}
 // For off-screen ground use the locally measured surface, including its
 // imagery. A few height samples bracket the first crossing on the slope.
 if dot(dir,up)<.20{
  var prev=0.0;
  for(var i=0u;i<8u;i++){
   let t=min(nearest,2.0*exp2(f32(i)*1.25));let point=origin+dir*t;
   if glass_ground_gap(point,t)<0.0{
    var lo=prev;var hi=t;
    for(var j=0u;j<3u;j++){
     let mid=(lo+hi)*.5;
     if glass_ground_gap(origin+dir*mid,mid)<0.0{hi=mid;}else{lo=mid;}
    }
    nearest=hi;let addr=surface_address(origin+dir*hi);
    radiance=glass_lit(measured_albedo(addr.hi,addr.lo,max(.6,.025*hi)),up,up);break;
   }
   if t>=nearest{break;}prev=t;
  }
 }
 // Geometry already on screen also includes the actual trees, ground cover
 // and rocks. Only accept a secondary hit in front of the off-screen hit.
 let screen=screen_ray_hit(origin,dir);
 if screen.confidence>0.0&&screen.distance<nearest+.12{
  let s=textureLoad(normals,screen.pixel,0);
  var albedo=vec3<f32>(0);
  if s.w< -100.0{albedo=textureLoad(prop_material,screen.pixel,0).rgb;}
  else{let a=surface_address(screen.point.xyz);albedo=measured_albedo(a.hi,a.lo,max(.35,screen.distance*.015));}
  radiance=mix(radiance,glass_lit(albedo,normalize(s.xyz),up),screen.confidence);
 }
 return radiance;
}
