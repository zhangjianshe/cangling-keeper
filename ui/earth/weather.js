import { keeper_command } from './pkg/cangling_desktop.js';
import { WEATHER_TTL, weatherGrid, weatherURL, weatherPatch } from './weather-source.js';

// The controls change native GPU state; no DOM rain/snow overlays are created.
const toggle = document.createElement('button');
toggle.className = 'earth-weather-toggle';
toggle.title = '天气模拟';
toggle.setAttribute('aria-label', '天气模拟');
toggle.setAttribute('aria-expanded', 'false');
toggle.innerHTML = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7"><path d="M6 16a4 4 0 0 1-1-8 6 6 0 0 1 11-2 5 5 0 1 1 2 10H6Z"/><path d="m8 19-1 3m6-3-1 3m6-3-1 3"/></svg>';
const panel = document.createElement('section');
panel.className = 'earth-weather-panel';
panel.hidden = true;
panel.setAttribute('aria-label', '天气模拟设置');
panel.innerHTML = `<header><strong>天气模拟</strong><button type="button" title="关闭天气设置" aria-label="关闭天气设置">×</button></header>
<label class="weather-check"><input name="enabled" type="checkbox">启用视觉天气</label>
<label class="weather-check"><input data-live type="checkbox" checked>使用实时天气</label>
<div class="weather-source"><button type="button" data-refresh>更新当前区域天气</button><p data-weather-status role="status">启用视觉天气后读取当前位置天气</p><a href="https://open-meteo.com/" target="_blank" rel="noopener">天气数据：Open-Meteo</a></div>
<label>手动降水<select name="precipitation"><option value="none">无</option><option value="rain">雨</option><option value="snow">雪</option></select></label>
<label>强度<input name="intensity" type="range" min="0" max="1" step="0.05"><output></output></label>
<label title="1 倍使用各格网的原始下落速度">下落速度倍率<input name="speedMultiplier" type="range" min="0.1" max="5" step="0.1"><output></output></label>
<label>粒子大小<input name="particleSize" type="range" min="0.25" max="3" step="0.05"><output></output></label>
<label>粒子预算<input name="particleBudget" type="number" min="0" max="65536" step="1"></label>
<label>最远距离（米）<input name="maxDistance" type="number" min="100" max="100000" step="100"></label>
<label>风速<input name="windSpeed" type="range" min="0" max="40" step="1"><output></output></label>
<label>风向<input name="windDirection" type="range" min="0" max="360" step="5"><output></output></label>
<label class="weather-check"><input name="collision" type="checkbox">地形碰撞</label>
<label class="weather-check"><input name="splashes" type="checkbox">雨滴落地溅水</label>
<label class="weather-check"><input name="snowAccumulation" type="checkbox">地面积雪</label>
<label>积雪速率<input name="snowRate" type="range" min="0" max="0.2" step="0.01"><output></output></label>
<button type="button" data-clear-snow>清除积雪</button>
<label class="weather-check"><input name="fog" type="checkbox">雾</label>
<label>能见度（米）<input name="visibility" type="number" min="20" max="100000" step="20"></label>
<p class="weather-note">积雪为地表覆盖效果，不改变地形高度；地形未就绪处不生成落地效果。天气来自模型格网；积雪为视觉累计效果，不代表实测积雪深度。</p><p class="weather-error" role="status"></p>`;
document.body.append(toggle, panel);
const fields = [...panel.querySelectorAll('input[name],select[name]')];
const live=panel.querySelector('[data-live]'),status=panel.querySelector('[data-weather-status]');
let active=false,controller=null,requestId=0,appliedKey='',observedKey='',lastAttempt=0;
const cache=new Map();
function cancelWeather(){requestId++;controller?.abort();controller=null;}
let ready = false;
let pending = {};
let timer;
function call(args) { return JSON.parse(keeper_command('weather', JSON.stringify(args))); }
function show(state) {
  for (const input of fields) {
    if (input.type === 'checkbox') input.checked = state[input.name];
    else input.value = typeof state[input.name] === 'number' ? Number(state[input.name].toFixed(2)) : state[input.name];
    const output = input.parentElement.querySelector('output');
    if (output) output.value = String(Number(state[input.name].toFixed(2)));
  }
  for(const name of ['precipitation','intensity','windSpeed','windDirection','fog','visibility'])panel.querySelector(`[name="${name}"]`).disabled=live.checked;
  active=state.enabled;
  panel.querySelector('.weather-error').textContent = '';
}
function flush(attempt = 0) {
  if (!ready) return;
  try { const state = call(pending); pending = {}; show(state); if(!active)cancelWeather(); else pollWeather(); }
  catch (error) {
    if (attempt < 3 && /busy|borrow/i.test(String(error))) {
      timer = setTimeout(() => flush(attempt + 1), 50); return;
    }
    panel.querySelector('.weather-error').textContent = `设置未应用：${error}`;
  }
}
function open(value) {
  panel.hidden = !value;
  toggle.setAttribute('aria-expanded', String(value));
  if (value) {flush(); pollWeather();}
}
toggle.onclick = () => open(panel.hidden);
panel.querySelector('header button').onclick = () => open(false);
for (const input of fields) input.addEventListener('input', () => {
  const value = input.type === 'checkbox' ? input.checked : input.tagName === 'SELECT' ? input.value : Number(input.value);
  if (input.type === 'number' && !input.checkValidity()) return;
  pending[input.name] = value;
  if (input.name === 'precipitation') pending.fallSpeed = value === 'snow' ? 1.6 : 8;
  const output = input.parentElement.querySelector('output');
  if (output) output.value = String(value);
  clearTimeout(timer); timer = setTimeout(flush, 40);
});
function initialize() { ready = true; flush(); }
window.addEventListener('cangling-earth-ready', initialize, { once: true });
window.addEventListener('keydown', event => {
  if (!panel.hidden && event.key === 'Escape') { open(false); event.stopPropagation(); }
}, true);

panel.querySelector('[data-clear-snow]').onclick=()=>{
  try { keeper_command('weather_reset_surface','{}'); }
  catch(error) { panel.querySelector('.weather-error').textContent=String(error); }
};

function description(grid,result){
  const c=result.current;
  const kind=c.snowRate>0?`降雪 ${c.snowRate.toFixed(2)} cm/h`:c.rainRate>0?`降雨 ${c.rainRate.toFixed(2)} mm/h`:'无降水';
  return `${grid.latitude.toFixed(2)}°, ${grid.longitude.toFixed(2)}° · ${c.temperature_2m}℃ · ${kind} · 风速 ${c.wind_speed_10m} m/s · ${c.time.replace('T',' ')} UTC（模型数据）`;
}
async function pollWeather(force=false){
  try { await updateWeather(force); }
  catch(error) { status.textContent=`天气更新失败：${error.message || error}`; }
}
async function updateWeather(force=false){
  if(!ready||!active||!live.checked||document.hidden)return;
  let grid;
  try {grid=weatherGrid(JSON.parse(keeper_command('weather_location','{}')));}catch(error){cancelWeather();observedKey='';appliedKey='';show(call({regional:true,regions:[],fog:false,windSpeed:0}));status.textContent=String(error);return;}
  if(observedKey!==grid.key){cancelWeather();observedKey=grid.key;lastAttempt=0;
    // Never paint a previous area's wind/fog into a different location.
    if(appliedKey!==grid.key){show(call({regional:true,regions:[],fog:false,windSpeed:0}));appliedKey='';}
  }
  const cached=cache.get(grid.key);
  if(!force&&cached&&Date.now()-cached.fetched<WEATHER_TTL){
    if(appliedKey!==grid.key){show(call(cached.result.patch));appliedKey=grid.key;status.textContent=description(grid,cached.result);}
    return;
  }
  if(controller||(!force&&Date.now()-lastAttempt<60000))return;
  cancelWeather();const id=requestId,abort=new AbortController();controller=abort;lastAttempt=Date.now();
  status.textContent=`正在获取 ${grid.latitude.toFixed(2)}°, ${grid.longitude.toFixed(2)}° 周边天气…`;
  const timeout=setTimeout(()=>abort.abort(),15000);
  try {
    const response=await fetch(weatherURL(grid),{signal:abort.signal,credentials:'omit',referrerPolicy:'no-referrer'});
    if(!response.ok)throw new Error(`天气服务 HTTP ${response.status}`);
    const result=weatherPatch(grid,await response.json());
    if(id!==requestId||!active||!live.checked)return;
    cache.set(grid.key,{result,fetched:Date.now()});while(cache.size>12)cache.delete(cache.keys().next().value);
    show(call(result.patch));appliedKey=grid.key;status.textContent=description(grid,result);
  }catch(error){if(id===requestId)status.textContent=`天气更新失败：${error.name==='AbortError'?'请求超时':error.message}。${appliedKey===grid.key?'保留上次数据，可能已过期。':'当前区域暂无天气效果。'}可点击重试。`;}
  finally{clearTimeout(timeout);if(id===requestId)controller=null;}
}
live.onchange=()=>{
  cancelWeather();appliedKey='';observedKey='';lastAttempt=0;
  pending={...pending,regional:live.checked,regions:[],fog:false,windSpeed:0,precipitation:'none',intensity:live.checked?1:.5};
  status.textContent=live.checked?'等待天气数据':'手动模拟';flush();
};
panel.querySelector('[data-refresh]').onclick=()=>{lastAttempt=0;pollWeather(true);};
const weatherPoll=setInterval(()=>pollWeather(),3000);
window.addEventListener('pagehide',()=>{cancelWeather();clearInterval(weatherPoll);});
