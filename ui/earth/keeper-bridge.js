import {captureViewFootprint} from './view-footprint.js';
import './layer-reconciler.js';
import './image-overlay.js';
import './model-overlay.js';
import './tiles-overlay.js';
import {keeper_command,keeper_image,keeper_model,keeper_tile} from './pkg/cangling_desktop.js';
const bridgeOrigin=new URL(document.baseURI).origin;
let lastLayersReport=0,tileReport=[],assetErrors={},assetsReady=false;
let ready=false,applied=null,measuring=false,points=[],applying=0,lastView="",lastCheck=0,applyQueue=Promise.resolve(),incomingContext=null;
const call=(method,args={})=>JSON.parse(keeper_command(method,JSON.stringify(args)));
const send=(event,value)=>parent.postMessage({earth:true,event,value,sceneToken:applied?.sceneToken},bridgeOrigin);
const reconcile=window.createKeeperLayerReconciler();
const images=window.createKeeperImageOverlay({upload:keeper_image,scene:layers=>call('image_scene',layers)});
const models=window.createKeeperModelOverlay({upload:keeper_model,scene:layers=>call('model_scene',layers)});
const tiles=window.createKeeperTilesOverlay({call,upload:keeper_tile,report:value=>{tileReport=(value.layers||[]).map(layer=>({...layer,id:reconcile.logical('tilesets',layer.id)})).filter(layer=>layer.id);send('tiles_status',{...value,layers:tileReport});}});
function report(value){send('selection',value);}
function nextFrame(callback){return new Promise((resolve,reject)=>{const timeout=setTimeout(()=>{window.removeEventListener('cangling-earth-frame',run);reject(Error('等待GPU画面超时'));},5000);function run(){clearTimeout(timeout);window.removeEventListener('cangling-earth-frame',run);try{resolve(callback?.());}catch(e){reject(e);}}window.addEventListener('cangling-earth-frame',run);});}
async function screenshot(){const output=document.createElement('canvas');output.width=innerWidth;output.height=innerHeight;const ctx=output.getContext('2d');await nextFrame(()=>ctx.drawImage(document.querySelector('canvas'),0,0,output.width,output.height));return output.toDataURL('image/png');}
window.addEventListener('cangling-earth-ready',()=>{setTimeout(()=>{try{call('layers',{boundaries:false,graticule:false});call('set_background',{color:'#181818'});ready=true;send('ready');}catch(error){send('error',String(error));}},0);});
window.addEventListener('message',async e=>{
 if(e.origin!==bridgeOrigin||e.source!==parent||!e.data?.earth||typeof e.data.id!=='string')return;
 const {id,method,args}=e.data;try{
  if(!ready)throw Error('地球尚未就绪');let result;
  if(method==='apply'){
   if(incomingContext!==args.sceneToken){incomingContext=args.sceneToken;images.cancel?.();models.cancel?.();}
   const task=async()=>{if(args.sceneToken!==incomingContext)return {superseded:true};applying++;try{
    const changedProject=!!applied&&applied.projectId!==args.projectId;
    if(!args.preserveCamera)call('set_view',args.camera);call('layers',args.layers);call('vector_scene',args.overlays||[]);
    applied=args;assetsReady=false;assetErrors={};tileReport=[];
    const nextTiles=reconcile.prepare('tilesets',args.tilesets||[]),nextImages=reconcile.prepare('images',args.images||[]),nextModels=reconcile.prepare('models',args.models||[]);
    tiles.prepare(nextTiles,args.revision,{preserveExisting:changedProject});
    // Prune all old-only layers immediately, before waiting for new asset bytes.
    const preparations=[['images',images,nextImages],['models',models,nextModels]].map(async([kind,loader,layers])=>{try{await loader.prepare(layers);}catch(error){if(args.sceneToken===incomingContext)assetErrors[kind]=String(error);}});
    send('scene_applied',{revision:args.revision,cameraCommandRevision:args.cameraCommandRevision||0});await Promise.all(preparations);
    if(args.sceneToken!==incomingContext)return {superseded:true};assetsReady=true;lastLayersReport=0;await nextFrame();if(args.sceneToken!==incomingContext)return {superseded:true};const view=call('get_view');lastView=JSON.stringify(view);return view;
   }finally{applying--;}};
   const next=applyQueue.then(task);applyQueue=next.catch(()=>{});result=await next;
  }
  else if(method==='set_background'){result=call(method,args);document.documentElement.style.backgroundColor=result.color;document.body.style.backgroundColor=result.color;await nextFrame();}
  else if(['get_view','pick','pause'].includes(method)){if(method==='pause')tiles.pause(args);result=call(method,args);}
  else if(method==='measure'){measuring=!!args;points=[];result=true;}
  else if(method==='capture_segmentation'){
   const output=document.createElement('canvas');output.width=innerWidth;output.height=innerHeight;const ctx=output.getContext('2d');
   result=await nextFrame(()=>{ctx.drawImage(document.querySelector('canvas'),0,0,output.width,output.height);return {image:output.toDataURL('image/png'),viewSnapshot:{camera:call('get_view'),width:output.width,height:output.height,sceneToken:applied?.sceneToken,revision:applied?.revision,capturedAt:Date.now(),coordinateSystem:'image_pixels'}};});
  }
  else if(method==='screenshot')result=await screenshot();
  else throw Error('不支持的地球操作');
  parent.postMessage({earth:true,id,result},bridgeOrigin);
 }catch(error){parent.postMessage({earth:true,id,error:String(error)},bridgeOrigin);}
});
window.addEventListener('click',e=>{if(!ready||!measuring||e.target!==document.querySelector('canvas'))return;const p=call('pick',{x:e.clientX/innerWidth,y:e.clientY/innerHeight});if(!p)return;points.push(p);if(points.length===1)return;const[a,b]=points,rad=Math.PI/180,dlat=(b.latitude-a.latitude)*rad,dlon=(b.longitude-a.longitude)*rad,h=Math.sin(dlat/2)**2+Math.cos(a.latitude*rad)*Math.cos(b.latitude*rad)*Math.sin(dlon/2)**2;report({measurement:'近似球面距离，不含地形起伏',meters:Math.round(6371008.8*2*Math.asin(Math.min(1,Math.sqrt(h)))),points});points=[];measuring=false;send('measure_finished');});
document.addEventListener('visibilitychange',()=>{if(ready){tiles.pause(document.hidden);call('pause',document.hidden);}});

// Double-click a terrain location to make its WGS84 coordinates available to chat.
window.addEventListener('dblclick',e=>{if(!ready||measuring||e.target!==document.querySelector('canvas'))return;const point=call('pick',{x:e.clientX/innerWidth,y:e.clientY/innerHeight});if(point)report({type:'location',...point,selectedAt:Date.now()});});

window.addEventListener('click',e=>{if(!ready||measuring||e.target!==document.querySelector('canvas'))return;const selected=call('vector_pick',{x:e.clientX/innerWidth,y:e.clientY/innerHeight});if(selected){selected.selectedAt=Date.now();report(selected);}});

window.addEventListener('keydown',e=>{if(!e.ctrlKey&&!e.metaKey&&!e.altKey&&!e.repeat&&e.key.toLowerCase()==='l'){e.preventDefault();e.stopImmediatePropagation();send('layers_toggle');}},true);

// Sample the native camera only on rendered frames; idle cameras cause no HTTP traffic.
window.addEventListener('cangling-earth-frame',()=>{if(!ready||!applied||applying||performance.now()-lastCheck<250)return;lastCheck=performance.now();setTimeout(()=>{if(applying||!ready||!applied)return;try{const camera=call('get_view'),value=JSON.stringify(camera);if(value!==lastView){lastView=value;send('view_changed',{camera,commandRevision:applied.cameraCommandRevision||0});}}catch{}},0);});

window.addEventListener('pagehide',()=>{if(ready)tiles.dispose();});

// A receipt describes this renderer only. Submission does not prove pixel visibility.
window.addEventListener('cangling-earth-frame',()=>{
 if(!ready||!applied||applying||document.hidden||performance.now()-lastLayersReport<3000)return;
 lastLayersReport=performance.now();const current=applied;
 setTimeout(()=>{if(applying||applied!==current)return;try{
 const drawn=call('render_status'),layers=[];
 for(const kind of ['images','models','overlays','tilesets'])for(const layer of current[kind]||[]){
 const layerId=kind==='overlays'?layer.path:layer.id,nativeId=kind==='overlays'?layerId:reconcile.native(kind,layerId);const ids=drawn[kind]||[],drawing=ids.filter(id=>kind==='tilesets'?id.startsWith(nativeId+'|'):id===nativeId).length;
 const tile=tileReport.find(x=>x.id===layer.id),error=assetErrors[kind]||((Array.isArray(tile?.errors)?tile.errors.length:Number(tile?.errors))?'瓦片加载存在错误':'');
 layers.push({kind,id:layerId,state:layer.visible===false?'hidden':error?'error':drawing?'draw_submitted':kind==='tilesets'?'loading':assetsReady?'loaded':'loading',drawing,pending:tile?.pending||0,error});
 }
 const viewport=captureViewFootprint(call,call('get_view'),current.layers.source,innerWidth,innerHeight);
 send('layer_status',{revision:current.revision,cameraCommandRevision:current.cameraCommandRevision||0,layers,viewport});
 }catch(error){send('error',String(error));}},0);
});
