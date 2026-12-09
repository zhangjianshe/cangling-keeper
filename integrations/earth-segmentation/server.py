"""Grounding DINO + SAM 2.1, pixel-space screenshot segmentation. One GPU worker."""
import base64,io,os,time,threading,hmac,warnings
import numpy as np
import torch
from PIL import Image,ImageDraw
from fastapi import FastAPI,HTTPException,Header
from pydantic import BaseModel,Field
from transformers import AutoProcessor,AutoModelForZeroShotObjectDetection
from sam2.build_sam import build_sam2
from sam2.sam2_image_predictor import SAM2ImagePredictor
Image.MAX_IMAGE_PIXELS=6_000_000
app=FastAPI();lock=threading.Lock();ready=False
class Request(BaseModel):
 image: str=Field(max_length=8_500_000)
 mode: str
 text: str=Field(default='',max_length=200)
 points: list[tuple[float,float,int]]=Field(default_factory=list,max_length=32)
 box: list[float]=Field(default_factory=list,max_length=4)
 threshold: float=Field(default=.35,ge=.05,le=.9)
 maxMasks: int=Field(default=24,ge=1,le=24)
@app.middleware('http')
async def bounded_authenticated_body(request,call_next):
 if request.url.path=='/segment':
  from starlette.responses import JSONResponse
  token=os.environ.get('SEGMENTATION_TOKEN','')
  if not token or not hmac.compare_digest(request.headers.get('authorization',''),'Bearer '+token):return JSONResponse({'detail':'Unauthorized'},status_code=401)
  body=bytearray()
  async for chunk in request.stream():
   if len(body)+len(chunk)>9_000_000:return JSONResponse({'detail':'Request too large'},status_code=413)
   body.extend(chunk)
  request._body=bytes(body)
 return await call_next(request)
@app.on_event('startup')
def load():
 global predictor,detector,processor,ready
 torch.set_num_threads(4)
 predictor=SAM2ImagePredictor(build_sam2('configs/sam2.1/sam2.1_hiera_s.yaml','/service/models/sam2.1_hiera_small.pt',device='cuda'))
 processor=AutoProcessor.from_pretrained('/service/models/grounding-dino-tiny',local_files_only=True)
 detector=AutoModelForZeroShotObjectDetection.from_pretrained('/service/models/grounding-dino-tiny',local_files_only=True).to('cuda').eval();ready=True
@app.get('/health')
def health():return {'ready':ready,'models':['grounding-dino-tiny','sam2.1-hiera-small'],'device':torch.cuda.get_device_name(0) if ready else None,'allocatedMiB':round(torch.cuda.memory_allocated()/1024**2) if ready else 0,'reservedMiB':round(torch.cuda.memory_reserved()/1024**2) if ready else 0}
def png(image):
 stream=io.BytesIO();image.save(stream,format='PNG');return base64.b64encode(stream.getvalue()).decode()
def decode(data):
 try:
  raw=base64.b64decode(data.split(',')[-1],validate=True)
  if len(raw)>6_000_000:raise ValueError('image too large')
  with warnings.catch_warnings():
   warnings.simplefilter('error',Image.DecompressionBombWarning);im=Image.open(io.BytesIO(raw));im.load()
  if im.width>4096 or im.height>4096 or im.width*im.height>6_000_000:raise ValueError('maximum 4096 per side / 6M pixels')
  return im.convert('RGB')
 except Exception as e:raise HTTPException(400,'Invalid bounded image: '+str(e)[:120])
def coords(points,w,h):
 a=np.asarray(points,dtype=np.float32)
 if a.ndim!=2 or a.shape[1]!=3 or not np.isfinite(a).all() or not ((a[:,0]>=0)&(a[:,0]<w)&(a[:,1]>=0)&(a[:,1]<h)&np.isin(a[:,2],[0,1])).all() or not (a[:,2]==1).any():raise HTTPException(400,'points must be [x,y,0|1] in image pixels, including a positive point')
 return a
@app.post('/segment')
def segment(req:Request,authorization:str=Header(default='')):
 token=os.environ.get('SEGMENTATION_TOKEN','')
 if not token or not hmac.compare_digest(authorization,'Bearer '+token):raise HTTPException(401,'Unauthorized')
 image=decode(req.image);w,h=image.size
 if req.mode not in ['text','point','box']:raise HTTPException(400,'mode must be text, point or box')
 points=coords(req.points,w,h) if req.mode=='point' else None
 box=np.asarray(req.box,dtype=np.float32) if req.mode=='box' else None
 if box is not None and (box.shape!=(4,) or not np.isfinite(box).all() or not (0<=box[0]<box[2]<=w and 0<=box[1]<box[3]<=h)):raise HTTPException(400,'box must be valid [x1,y1,x2,y2] image pixels')
 text=req.text.strip().lower();aliases={'建筑物':'building','建筑':'building','房屋':'building','水体':'water','道路':'road','植被':'vegetation','车辆':'vehicle','农田':'farmland'}
 if req.mode=='text':
  for a,b in aliases.items():text=text.replace(a,b)
  if not text or any('\u4e00'<=c<='\u9fff' for c in text):raise HTTPException(400,'Use English phrases or common Chinese classes: 建筑物、水体、道路、植被、车辆、农田')
  text=text.rstrip('.')+' .'
 if not lock.acquire(blocking=False):raise HTTPException(429,'Segmentation is busy; no duplicate inference started')
 try:
  start=time.monotonic();boxes=None;labels=[];detection_scores=[];found=0;rejected=[];eligible_count=0
  with torch.inference_mode(),torch.autocast('cuda',dtype=torch.bfloat16):
   if req.mode=='text':
    inputs=processor(images=image,text=text,return_tensors='pt').to('cuda')
    with torch.autocast('cuda',enabled=False):outputs=detector(**inputs)
    results=processor.post_process_grounded_object_detection(outputs,inputs.input_ids,threshold=req.threshold,text_threshold=.25,target_sizes=[(h,w)])[0]
    found=len(results['boxes']);candidates=[]
    for index in results['scores'].argsort(descending=True).cpu().tolist():
     candidate=results['boxes'][index].float().cpu().tolist();area=max(0,candidate[2]-candidate[0])*max(0,candidate[3]-candidate[1])
     if area>.9*w*h:rejected.append({'box':candidate,'reason':'near_full_frame_detection','score':float(results['scores'][index])})
     else:candidates.append(index)
    eligible_count=len(candidates);order=candidates[:req.maxMasks];boxes=results['boxes'][order].float().cpu().numpy();detection_scores=results['scores'][order].float().cpu().tolist();labels=[str(results.get('text_labels',results.get('labels',[]))[i]) for i in order]
   if req.mode!='text' or len(boxes):
    predictor.set_image(np.asarray(image))
    if req.mode=='point':masks,scores,_=predictor.predict(point_coords=points[:,:2],point_labels=points[:,2].astype(int),multimask_output=True);best=int(np.argmax(scores));masks=masks[best:best+1];scores=scores[best:best+1]
    else:
     masks,scores,_=predictor.predict(box=boxes if req.mode=='text' else box,multimask_output=False)
     if masks.ndim==4:masks=masks[:,0]
    scores=np.asarray(scores).reshape(-1)
   else:masks=np.zeros((0,h,w),dtype=bool);scores=[]
  union=np.zeros((h,w),np.uint8);overlay=np.zeros((h,w,4),np.uint8);instances=[]
  for i,(mask,score) in enumerate(zip(masks,scores)):
   mask=mask.astype(bool);ys,xs=np.where(mask)
   if not len(xs):continue
   if req.mode=='text' and int(mask.sum())>.9*w*h:
    rejected.append({'reason':'near_full_frame_mask','samPredictedIoU':float(score)});continue
   union[mask]=255;overlay[mask]=[(37+i*73)%255,(180+i*43)%255,(235+i*97)%255,130]
   instances.append({'id':i+1,'label':labels[i] if labels else req.mode,'bbox':[int(xs.min()),int(ys.min()),int(xs.max()+1),int(ys.max()+1)],'areaPixels':int(mask.sum()),'samPredictedIoU':float(score),'detectionScore':detection_scores[i] if detection_scores else None,'promptBox':boxes[i].tolist() if req.mode=='text' else (req.box if req.mode=='box' else None)})
  warnings_out=[]
  if rejected:warnings_out.append(f'已排除{len(rejected)}个近全屏候选，不能作为可靠地物定位；可增加颜色/形状描述或改用点框。')
  if int((union>0).sum())>.9*w*h:warnings_out.append('掩膜覆盖截图超过90%，可能过度分割；请用更具体的文字、点选或框选校正。')
  return {'rejectedDetections':rejected[:24],'prompts':{'text':text if req.mode=='text' else None,'points':req.points if req.mode=='point' else None,'box':req.box if req.mode=='box' else None,'threshold':req.threshold},'warnings':warnings_out,'width':w,'height':h,'mode':req.mode,'normalizedText':text if req.mode=='text' else None,'instances':instances,'detectedCount':found if req.mode=='text' else None,'limited':eligible_count>req.maxMasks,'coordinateSystem':'image_pixels','georeferenced':False,'models':['grounding-dino-tiny','sam2.1-hiera-small'],'elapsedMs':round((time.monotonic()-start)*1000),'maskPng':png(Image.fromarray(union)),'overlayPng':png(Image.fromarray(overlay))}
 finally:lock.release()
