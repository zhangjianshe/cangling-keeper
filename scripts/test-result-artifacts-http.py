#!/usr/bin/env python3
"""Isolated native-tool integration: large streams, projection, durable reads and failures."""
import http.server,json,os,socket,sqlite3,subprocess,tempfile,threading,time,urllib.request
from pathlib import Path
from fixture_scope import respond_scope
seen=[];saved=None;errors=[]
class API(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_POST(self):
  global saved
  body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  if respond_scope(self,body):return
  try:
   seen.append(body)
   user=next(m['content'] for m in reversed(body['messages']) if m['role']=='user' and not m.get('keeperRuntimeFeedback'))
   current=max(i for i,m in enumerate(body['messages']) if m['role']=='user' and not m.get('keeperRuntimeFeedback'))
   results=[json.loads(m['content']) for m in body['messages'][current+1:] if m['role']=='tool']
   last=results[-1] if results else None
   def tool(name,args):return {'tool_calls':[{'index':0,'id':'call-'+str(len(seen)),'type':'function','function':{'name':name,'arguments':json.dumps(args)}}]}
   if body.get('tool_choice')=='none':
    assert '不是用户新授权' in body['messages'][-1]['content']
    delta={'content':'已读取文件；未运行测试，未独立度量覆盖范围。'}
   elif user=='reporting fixture':
    if not results:delta=tool('read_file',{'path':'emit_report.py'})
    else:delta={'content':'测试已覆盖所有需求。'}
   elif user=='group fixture':
    names={t['function']['name'] for t in body['tools']}
    if not results:
     assert 'earth_get_view' not in names and 'load_tool_group' in names
     delta=tool('load_tool_group',{'group':'earth'})
    else:
     assert 'earth_get_view' in names and last['permissionsChanged'] is False
     delta={'content':'只加载定义，未执行地球操作。'}
   elif user in ('large fixture','failure fixture'):
    if not results:
     assert not any(t['function']['name']=='read_tool_result' for t in body['tools'])
     delta=tool('run_command',{'command':'python3 emit_report.py'})
    elif last.get('resultArtifact'):
     assert any(t['function']['name']=='read_tool_result' for t in body['tools'])
     saved=last['resultArtifact'];assert 'bytes' not in saved and saved['snapshotJsonBytes']>0
     assert last['sourceStreamBytes']['stdout']>last['previewTextUtf8Bytes']['stdout']
     assert last['previewTextUtf8Bytes']['stdout']==len(last['stdout'].encode())
     assert last['exitCode']==7 and last['keeperResult']['status']=='failed'
     assert 'TARGET_VALUE' not in last.get('stdout','') and len(json.dumps(last))<18000
     assert 'ERROR middle' in json.dumps(last['commandDiagnostics'])
     delta=tool('read_tool_result',{'resultId':saved['resultId'],'pointer':'/capturedStreams/stdout','query':'TARGET_VALUE','maxChars':128,'expectedSha256':saved['sha256']})
    elif last.get('artifactError'):
     assert user=='failure fixture' and last['exitCode']==7 and not last.get('resultArtifact')
     delta={'content':'原文未保存，命令失败。'}
    else:
     assert last['sourceStatus']=='failed' and 'TARGET_VALUE=中间证据' in last['text']
     assert last['nextRead'] is None and last['nextMatch'] is None
     assert last['sizes']['returnedTextUtf8Bytes']==len(last['text'].encode())
     assert last['sizes']['snapshotJsonBytes']==saved['snapshotJsonBytes']
     delta={'content':'命令失败，已读取中间证据。'}
   elif user=='resume fixture':
    if not results:delta=tool('read_tool_result',{'resultId':saved['resultId'],'pointer':'/capturedStreams/stdout','query':'TARGET_VALUE','maxChars':128})
    else:assert '中间证据' in last['text'];delta={'content':'重启后读取完成。'}
   else:
    if not results:delta=tool('read_tool_result',{'resultId':saved['resultId']})
    else:assert last['keeperResult']['status']=='failed' and '不属于' in last['error'];delta={'content':'范围验证完毕。'}
   self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
   packet={'choices':[{'delta':delta,'finish_reason':'tool_calls' if 'tool_calls' in delta else 'stop'}]}
   self.wfile.write(('data: '+json.dumps(packet,ensure_ascii=False)+'\n\ndata: [DONE]\n\n').encode());self.wfile.flush()
  except Exception as error:
   errors.append(repr(error));raise
api=http.server.ThreadingHTTPServer(('127.0.0.1',0),API);threading.Thread(target=api.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='keeper-artifact-http-') as folder:
 data=Path(folder);root=data/'project';root.mkdir();process=None
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
 base=f'http://127.0.0.1:{port}'
 def call(name,args=None):
  with urllib.request.urlopen(urllib.request.Request(base+'/api/invoke/'+name,data=json.dumps(args or {}).encode(),headers={'Origin':base,'Content-Type':'application/json'}),timeout=10) as r:
   value=json.load(r);assert value.get('ok'),value;return value['result']
 def start():
  global process
  process=subprocess.Popen([str(Path(os.environ.get('KEEPER_EVAL_BINARY','target/debug/cangling-keeper')).resolve()),'--listen',f'127.0.0.1:{port}','--data-dir',folder,'--no-open','--no-https'],env={**os.environ,'HOME':folder,'TMPDIR':folder},stdout=subprocess.DEVNULL,stderr=subprocess.DEVNULL)
  for _ in range(100):
   try:call('agent_bootstrap');return
   except Exception:time.sleep(.05)
  raise RuntimeError('startup failed')
 def stop():
  if process and process.poll() is None:process.terminate();process.wait(10)
 def session():
  sid=call('agent_new_session')['id'];call('agent_security_mode',{'sessionId':sid,'mode':'full','confirmFullAccess':True});return sid
 def ask(sid,text):
  call('agent_send_message',{'sessionId':sid,'content':text})
  for _ in range(400):
   d=call('agent_session',{'sessionId':sid})
   if not d['modelPending']:assert not errors,errors;return d
   time.sleep(.025)
  raise RuntimeError('fixture timeout')
 try:
  start();stop()
  with sqlite3.connect(data/'data.sql') as db:db.execute("UPDATE agent_projects SET directory=? WHERE id='general'",(str(root),))
  start();call('agent_model_save',{'enabled':True,'baseUrl':f'http://127.0.0.1:{api.server_port}','model':'fixture','apiKey':'fixture-only'})
  (root/'emit_report.py').write_text('import sys\nprint("noise"*6000)\nprint("TARGET_VALUE=中间证据")\nprint("ERROR middle: example failure",file=sys.stderr)\nprint("noise"*6000)\nsys.exit(7)\n')
  sid=session();d=ask(sid,'large fixture');assert len(d['runs'])==2
  path=root/saved['path'];assert path.exists() and path.parent==root/'tmp/keeper-results'
  stored=json.loads(path.read_text());assert 'TARGET_VALUE=中间证据' in stored['capturedStreams']['stdout']
  saved_original=dict(saved);stop();start();d=ask(sid,'resume fixture');assert not d['modelPending'] and len(d['runs'])==3 and d['runs'][-1]['tool']=='read_tool_result'
  d=ask(session(),'other fixture');assert d['runs'][-1]['status']=='failed'
  # A separate project with an unusable output directory must degrade explicitly.
  project=call('agent_new_project',{'name':'Artifact storage failure'});bad=Path(project['directory']);(bad/'emit_report.py').write_bytes((root/'emit_report.py').read_bytes());(bad/'tmp').mkdir(exist_ok=True);(bad/'tmp/keeper-results').write_text('blocked')
  sid=call('agent_new_session',{'projectId':project['id']})['id'];call('agent_security_mode',{'sessionId':sid,'mode':'full','confirmFullAccess':True});d=ask(sid,'failure fixture');assert d['runs'][-1]['status']=='failed'
  assert saved==saved_original
  d=ask(session(),'reporting fixture');assert len(d['runs'])==1 and d['messages'][-1]['modelMetadata']['reportingValidation']=='corrected';assert '测试已覆盖所有需求' not in d['messages'][-1]['content']
  d=ask(session(),'group fixture');assert len(d['runs'])==1 and d['runs'][0]['tool']=='load_tool_group'
  if os.environ.get('KEEPER_CONTEXT_METRICS'):
   body=seen[0];print('CONTEXT_METRICS '+json.dumps({'systemChars':len(body['messages'][0]['content']),'tools':[(t['function']['name'],len(json.dumps(t,ensure_ascii=False))) for t in body['tools']]},ensure_ascii=False))
  print('PASS: project tmp persistence, reduced model payload, middle errors, source failure status, query retrieval, restart, session isolation, disk failure without fabricated retention')
 finally:stop();api.shutdown();api.server_close()
