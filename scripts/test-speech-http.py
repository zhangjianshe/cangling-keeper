#!/usr/bin/env python3
"""Isolated Keeper -> self-hosted ASR HTTP contract; no microphones or user data."""
import base64,http.server,json,os,socket,subprocess,tempfile,threading,time,urllib.request,urllib.error
from pathlib import Path
calls=[];mode='ok'
class ASR(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_GET(self):self.send_response(200);self.end_headers();self.wfile.write(b'{"ready":true}')
 def do_POST(self):
  calls.append((self.headers['Content-Type'],self.rfile.read(int(self.headers['Content-Length']))))
  if mode=='fail':self.send_response(503);self.end_headers();self.wfile.write(b'private diagnostic');return
  self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers();self.wfile.write(json.dumps({'text':' 测试语音输入 '}).encode())
asr=http.server.ThreadingHTTPServer(('127.0.0.1',0),ASR);asr.daemon_threads=True;threading.Thread(target=asr.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='keeper-speech-test-') as tmp:
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
 base=f'http://127.0.0.1:{port}';opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
 proc=subprocess.Popen([str(Path('target/debug/cangling-keeper').resolve()),'--listen',f'127.0.0.1:{port}','--data-dir',tmp,'--no-open'],env={**os.environ,'HOME':tmp,'TMPDIR':tmp,'KEEPER_ASR_URL':f'http://127.0.0.1:{asr.server_port}'},stdout=open('/tmp/keeper-speech-http-child.log','wb'),stderr=subprocess.STDOUT)
 def call(name,args={}):
  req=urllib.request.Request(base+'/api/invoke/'+name,data=json.dumps(args).encode(),headers={'Content-Type':'application/json','Origin':base})
  try:
   with opener.open(req,timeout=10) as r:return r.status,json.load(r)
  except urllib.error.HTTPError as e:return e.code,json.load(e)
 try:
  for _ in range(300):
   try:
    if call('agent_speech_status')[0]==200:break
   except Exception:pass
   time.sleep(.05)
  assert call('agent_speech_status')[1]['result']['available']
  args={'mimeType':'audio/webm;codecs=opus','audio':base64.b64encode(b'audio bytes').decode()}
  result=call('agent_transcribe_audio',args);assert result[0]==200 and result[1]['result']['text']=='测试语音输入',result
  assert calls==[('audio/webm;codecs=opus',b'audio bytes')]
  for bad in [{**args,'audio':'%%%'},{**args,'mimeType':'text/plain'},{**args,'audio':''},{**args,'audio':'a'*(1500000)}]:assert call('agent_transcribe_audio',bad)[0]==400
  assert len(calls)==1
  mode='fail';failed=call('agent_transcribe_audio',args);assert failed[0]==400 and 'private diagnostic' not in str(failed)
  print('PASS: ASR availability, MIME/audio forwarding, transcript-only result, malformed/oversize rejection before forwarding, safe upstream error.')
 finally:proc.terminate();proc.wait(timeout=10);asr.shutdown();asr.server_close()
