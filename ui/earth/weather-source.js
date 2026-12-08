// Open-Meteo current conditions: model data, not a local weather sensor.
export const WEATHER_TTL = 10 * 60 * 1000;
export function weatherGrid(view) {
  const lat=Number(view.latitude),lon=Number(view.longitude);
  if(!Number.isFinite(lat)||!Number.isFinite(lon)||Math.abs(lat)>84.5||Math.abs(lon)>180)throw new Error('当前位置超出天气效果支持范围');
  const step=.25,cy=Math.round(lat/step)*step,cx=Math.round(lon/step)*step;
  const cells=[];
  for(let y=-1;y<=1;y++)for(let x=-1;x<=1;x++){
    const latitude=cy+y*step,longitude=cx+x*step;
    if(longitude-step/2 < -180 || longitude+step/2 > 180)continue;
    cells.push({latitude,longitude,id:`live:${latitude}:${longitude}`,bounds:[longitude-step/2,latitude-step/2,longitude+step/2,latitude+step/2]});
  }
  return {key:`${cy}:${cx}`,latitude:cy,longitude:cx,cells};
}
export function weatherURL(grid) {
  const url=new URL('https://api.open-meteo.com/v1/forecast');
  url.search=new URLSearchParams({latitude:grid.cells.map(c=>c.latitude).join(','),longitude:grid.cells.map(c=>c.longitude).join(','),current:'temperature_2m,precipitation,rain,showers,snowfall,weather_code,wind_speed_10m,wind_direction_10m,visibility',wind_speed_unit:'ms',timezone:'UTC'});
  return url.href;
}
export function weatherPatch(grid,payload) {
  const records=Array.isArray(payload)?payload:[payload];
  if(records.length!==grid.cells.length)throw new Error('天气格网返回数量不完整');
  let central=null,best=Infinity;
  const regions=records.map((record,i)=>{
    const c=record.current,u=record.current_units;
    if(!c||!u||u.rain!=='mm'||u.snowfall!=='cm'||u.wind_speed_10m!=='m/s'||u.visibility!=='m')throw new Error('天气接口返回单位或字段不完整');
    for(const k of ['temperature_2m','rain','showers','snowfall','weather_code','wind_speed_10m','wind_direction_10m','visibility','interval'])if(typeof c[k]!=='number'||!Number.isFinite(c[k]))throw new Error(`天气字段无效：${k}`);
    if(c.interval<=0||c.interval>3600||c.rain<0||c.showers<0||c.snowfall<0||c.wind_speed_10m<0||c.visibility<0)throw new Error('天气数值超出有效范围');
    const stamp=Date.parse(`${c.time}Z`);
    if(!Number.isFinite(stamp)||Math.abs(Date.now()-stamp)>2*3600000)throw new Error('天气数据时间过期或无效');
    const rain=(c.rain+c.showers)*3600/c.interval,snow=c.snowfall*3600/c.interval;
    const kind=snow>0?'snow':'rain',amount=snow>0?snow:rain;
    const intensity=amount>0?Math.min(1,.15+.85*(1-Math.exp(-amount/(snow>0?2:5)))):0;
    const cell=grid.cells[i],d=(cell.latitude-grid.latitude)**2+(cell.longitude-grid.longitude)**2;
    if(d<best){best=d;central={...c,rainRate:rain,snowRate:snow};}
    return {id:cell.id,bounds:cell.bounds,precipitation:kind,intensity,fallSpeed:snow>0?1.6:8,particleSize:1,enabled:intensity>0};
  });
  return {patch:{regional:true,regions,intensity:1,precipitation:'none',windSpeed:Math.min(40,central.wind_speed_10m),windDirection:(central.wind_direction_10m+180)%360,fog:[45,48].includes(central.weather_code)||central.visibility<1000,visibility:Math.max(20,Math.min(100000,central.visibility))},current:central};
}
