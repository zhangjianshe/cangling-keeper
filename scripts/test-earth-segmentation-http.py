#!/usr/bin/env python3
"""Exercise real Keeper HTTP/scoping/storage with a bounded fake inference provider."""
import base64,http.server,io,json,os,socket,sqlite3,subprocess,tempfile,threading,time,urllib.request,urllib.error
from pathlib import Path
from PIL import Image
hits=[];gate=threading.Event();gate.set();started=threading.Event()
buf=io.BytesIO();Image.new('RGB',(32,24),'white').save(buf,format='PNG');encoded=base64.b64encode(buf.getvalue()).decode()
class Provider(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_POST(self):
  assert self.headers['Authorization']=='Bearer fixture-secret';v=json.loads(self.rfile.read(int(self.headers['Content-Length'])));hits.append(v);started.set();gate.wait(5)
  b=json.dumps({'width':32,'height':24,'instances':[],'maskPng':encoded,'overlayPng':encoded,'coordinateSystem':'image_pixels','georeferenced':False}).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(b)
provider=http.server.ThreadingHTTPServer(('127.0.0.1',0),Provider);threading.Thread(target=provider.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='keeper-segment-http-')as tmp:
 root=Path(tmp)
 with socket.socket()as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
 base=f'http://127.0.0.1:{port}';p=None
 def request(path,payload=None,origin=None,expected=200,site=None):
  req=urllib.request.Request(base+path,data=None if payload is None else json.dumps(payload).encode(),headers={'Origin':origin or base,'Content-Type':'application/json',**({'Sec-Fetch-Site':site}if site else {})})
  try:
   with urllib.request.urlopen(req,timeout=10)as r:assert r.status==expected;return r.read()
  except urllib.error.HTTPError as e:assert e.code==expected,(e.code,e.read());return e.read()
 def call(name,args={}):return json.loads(request('/api/invoke/'+name,args))['result']
 try:
  (root/'segmentation.json').write_text(json.dumps({'url':f'http://127.0.0.1:{provider.server_port}','token':'fixture-secret'}))
  p=subprocess.Popen([str(Path('target/debug/cangling-keeper').resolve()),'--listen',f'127.0.0.1:{port}','--data-dir',tmp,'--no-open','--no-https'],env={**os.environ,'HOME':tmp,'TMPDIR':tmp},stdout=open("/tmp/keeper-seg-http-server.log","w"),stderr=subprocess.STDOUT)
  for _ in range(150):
   try:request('/api/health');break
   except Exception:
    if p.poll() is not None:raise RuntimeError(Path('/tmp/keeper-seg-http-server.log').read_text())
    time.sleep(.1)
  project=call('agent_new_project',{'name':'Segmentation HTTP test'});args={'projectId':project['id'],'accountKey':'guest','image':encoded,'mode':'point','points':[[8,8,1]]}
  request('/api/earth/segment',args,origin='https://other.invalid',expected=403)
  request('/api/earth/segment',{**args,'accountKey':'stale'},expected=400)
  request('/api/earth/segment',{**args,'image':'not png'},expected=400)
  assert not hits
  result=json.loads(request('/api/earth/segment',args))['result'];assert result['coordinateSystem']=='image_pixels' and not result['georeferenced'];assert request(result['maskUrl'])==buf.getvalue()
  metadata=json.loads(request(result['resultUrl']));assert 'maskPng'not in metadata and metadata['sourcePath'].startswith('tmp/keeper-segmentation/')
  disk=Path(project['directory']);assert (disk/result['maskPath']).read_bytes()==buf.getvalue()
  request(result['maskUrl'],origin='https://other.invalid',expected=403)
  request(result['maskUrl'],site='cross-site',expected=403)
  started.clear();gate.clear();errors=[]
  def pending():
   try:request('/api/earth/segment',args,expected=400)
   except Exception as e:errors.append(str(e))
  thread=threading.Thread(target=pending);thread.start();assert started.wait(5)
  with sqlite3.connect(root/'data.sql')as db:
   for k,v in [('login_token','fixture'),('login_user_id','123')]:db.execute('insert or replace into settings(key,value) values(?,?)',(k,v))
  gate.set();thread.join(10);assert not thread.is_alive() and not errors,errors
  request(result['maskUrl'],expected=404);request('/api/earth/segment',args,expected=400);assert len(hits)==2
  with sqlite3.connect(root/'data.sql')as db:db.execute("delete from settings where key='login_token'")
  saved=Path(project['directory'])/result['maskPath'];saved.unlink();saved.symlink_to(root/'data.sql');request(result['maskUrl'],expected=404)
  print('PASS: same-origin/account checks before inference; PNG bounds; generated files; scoped asset read; symlink rejection; pixel-only metadata')
 finally:
  if p:p.terminate();p.wait(15)
  provider.shutdown()
