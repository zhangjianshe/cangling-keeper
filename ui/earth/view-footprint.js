// Geographic footprint of this viewer, sampled through the public native pick API.
// A screen screenshot is never treated as an orthorectified raster.
export function captureViewFootprint(call, camera, source, width, height) {
  const base={camera,source,width:Math.round(width),height:Math.round(height),crs:'EPSG:4326'};
  const edges=[];
  for(let i=0;i<4;i++)edges.push([i/4,0]);
  for(let i=0;i<4;i++)edges.push([1,i/4]);
  for(let i=0;i<4;i++)edges.push([1-i/4,1]);
  for(let i=0;i<4;i++)edges.push([0,1-i/4]);
  const hits=edges.map(([x,y])=>call('pick',{x,y}));
  if(hits.some(p=>!p || !Number.isFinite(p.longitude) || !Number.isFinite(p.latitude)))return {...base,coverage:'partial',reason:'视野边缘包含天空，请缩小范围或调整为俯视后重试'};
  const points=hits.map(p=>[p.longitude,p.latitude]);
  const west=Math.min(...points.map(p=>p[0])),east=Math.max(...points.map(p=>p[0]));
  const south=Math.min(...points.map(p=>p[1])),north=Math.max(...points.map(p=>p[1]));
  if(east-west>=180 || south<=-85.05112878 || north>=85.05112878 || west>=east || south>=north)return {...base,coverage:'unsupported',reason:'当前视野跨日期变更线、极区或范围无效，请缩小范围'};
  return {...base,coverage:'full',bounds:[west,south,east,north],footprint:[...points,points[0]]};
}
