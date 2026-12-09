#!/usr/bin/env python3
"""Reviewed agent actions against an isolated localhost model and project."""
import urllib.parse
import hashlib,sqlite3,http.server,json,os,socket,subprocess,tempfile,threading,time,urllib.request,urllib.error,sys
from pathlib import Path
from fixture_scope import respond_scope
if os.name!='posix':raise SystemExit('This isolated HTTP command fixture runs on POSIX; file tools also have portable Rust unit tests.')
root_id='main'
requests=[];preview='--preview' in sys.argv
class API(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  if respond_scope(self,body):return
  requests.append(body)
  assert self.headers['Authorization']=='Bearer fixture-only-key'
  prompt=next(m['content'] for m in reversed(body['messages']) if m['role']=='user' and not m['content'].startswith(('运行时反馈：','运行时收尾检查')))
  results=[m for m in body['messages'] if m['role']=='tool']
  self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
  def event(delta,reason=None):
   data=('data: '+json.dumps({'model':'review-fixture','choices':[{'delta':delta,'finish_reason':reason}]},ensure_ascii=False)+'\n\n').encode();self.wfile.write(data);self.wfile.flush()
  try:
   if 'repeat reject' in prompt and bool(results):
    event({'tool_calls':[{'index':0,'id':'different-call-id','type':'function','function':{'name':'write_file','arguments':json.dumps({'content':'hello v1\n','path':'rejected.txt'})}}]},'tool_calls')
   elif bool(results):
    result=json.loads(results[-1]['content']);
    if 'large output' in prompt:assert result['exitCode']==7 and result['stderr'].endswith('FINAL ERROR') and result['stdout'].endswith('END\n')
    assert result['keeperResult']['automaticRetry'] is False;assert result['keeperResult']['outcome']==('rejected' if result.get('rejected') else 'timeout' if result.get('timedOut') else 'failed' if result.get('error') or result.get('exitCode') not in (None,0) else 'truncated' if result.get('outputTruncated') or result.get('contextTruncated') else 'success');event({'content':'操作结果已保存。'+('用户拒绝，未执行。' if result.get('rejected') else '')},'stop')
   else:
    if 'read linked' in prompt:name,args='read_file',{'path':'ui.txt'}
    elif 'search linked' in prompt:name,args='search_files',{'query':'editor write'}
    elif 'create only' in prompt:name,args='write_file',{'path':'create-only.txt','content':'created safely','createOnly':True}
    elif 'multi patch' in prompt:name,args='apply_patch',{'path':'multi.txt','edits':[{'oldText':'first','newText':'ONE'},{'oldText':'absent' if 'invalid' in prompt else 'second','newText':'TWO'}]}
    elif 'stale revision' in prompt:name,args='write_file',{'path':'version.txt','content':'overwrite','expectedSha256':hashlib.sha256(b'old').hexdigest()}
    elif 'valid revision' in prompt:name,args='write_file',{'path':'version.txt','content':'updated','expectedSha256':hashlib.sha256(b'current').hexdigest()}
    elif 'patch' in prompt:name,args='apply_patch',{'path':'hello.txt','oldText':'hello v1','newText':'hello v2'}
    elif 'large output' in prompt:name,args='run_command',{'command':"python3 -c \"import sys; print('BEGIN'+'x'*100000+'END'); sys.stderr.write('ERROR-BEGIN'+'e'*100000+'FINAL ERROR'); sys.exit(7)\"",'timeoutSeconds':10}
    elif 'long' in prompt:name,args='run_command',{'command':"printf 'starting\\n'; sleep 120 & child=$!; echo $child > child.pid; wait $child; printf bad > after-stop.txt",'timeoutSeconds':120}
    elif 'timeout' in prompt:name,args='run_command',{'command':'sleep 10; printf bad > timeout-result.txt','timeoutSeconds':1}
    elif 'command' in prompt:name,args='run_command',{'command':"printf 'stream-out\\n'; printf 'stream-err\\n' >&2; printf completed > command-result.txt",'timeoutSeconds':10}
    elif 'parent' in prompt:name,args='write_file',{'path':'sub/child.txt','content':'new child\n'}
    else:
     filename='rejected.txt' if 'reject' in prompt else 'cancelled.txt' if 'cancel' in prompt else 'restart.txt' if 'restart' in prompt else 'hello.txt'
     name,args='write_file',{'path':filename,'content':'hello v1\n'}
    event({'content':'我会先展示操作内容，等待你确认。'})
    args['rootId']=root_id;raw=json.dumps(args,ensure_ascii=False);mid=len(raw)//2
    event({'tool_calls':[{'index':0,'id':'review-call','type':'function','function':{'name':name,'arguments':raw[:mid]}}]})
    event({'tool_calls':[{'index':0,'function':{'arguments':raw[mid:]}}]},'tool_calls')
   self.wfile.write(b'data: [DONE]\n\n');self.wfile.flush()
  except (BrokenPipeError,ConnectionResetError):pass
api=http.server.ThreadingHTTPServer(('127.0.0.1',0),API);threading.Thread(target=api.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='keeper-action-http-') as folder:
 with socket.socket() as s:s.bind(('127.0.0.1',0));port=s.getsockname()[1]
 base=f'http://127.0.0.1:{port}';process=None;log=open(Path(folder)/'server.log','wb')
 def call(name,args=None,expected=200,origin=None):
  req=urllib.request.Request(base+'/api/invoke/'+name,data=json.dumps(args or {}).encode(),headers={'Content-Type':'application/json','Origin':origin or base})
  try:
   with urllib.request.urlopen(req,timeout=10) as r:status=r.status;result=json.load(r)
  except urllib.error.HTTPError as e:status=e.code;result=json.load(e)
  assert status==expected,(name,status,result)
  return result.get('result') if status==200 else result
 def start():
  global process
  process=subprocess.Popen([str(Path('target/debug/cangling-keeper').resolve()),'--listen',f'127.0.0.1:{port}','--data-dir',folder,'--no-open'],env={**os.environ,'TMPDIR':folder},stdout=log,stderr=log)
  for _ in range(100):
   try:call('agent_bootstrap');return
   except Exception:time.sleep(.05)
  raise RuntimeError('Keeper failed to start')
 def wait(s,predicate):
  for _ in range(300):
   d=call('agent_session',{'sessionId':s})
   if predicate(d):return d
   time.sleep(.025)
  raise AssertionError('Agent state timed out: '+json.dumps(d,ensure_ascii=False))
 def pending(prompt):
  s=call('agent_new_session')['id'];call('agent_send_message',{'sessionId':s,'content':prompt});d=wait(s,lambda d:bool(d['runs']) and d['runs'][-1]['status']=='pending_approval' and d['tasks'][-1]['status']=='approval');return s,d['runs'][-1],d
 def approve(s,run,approved=True,expected=200,**extra):return call('agent_review_tool',{'sessionId':s,'runId':run['id'],'reviewHash':run['review']['hash'],'approved':approved,**extra},expected)
 def done(s):return wait(s,lambda d:not d['modelPending'])
 def alive(pid):
  try:
   stat=Path(f'/proc/{pid}/stat').read_text().split();return stat[2]!='Z'
  except FileNotFoundError:return False
 try:
  start();process.terminate();process.wait(timeout=10)
  main=Path(folder)/'main';main.mkdir();root=Path(folder)/'external';root.mkdir()
  (main/'hello.txt').write_text('main untouched')
  with sqlite3.connect(Path(folder)/'data.sql') as db:db.execute("UPDATE agent_projects SET directory=? WHERE id='general'",(str(main),))
  start()
  roots=call('agent_project_root_change',{'projectId':'general','action':'add','name':'external','directory':str(root)})
  root_id=roots[1]['id'];args={'projectId':'general','rootId':root_id}
  call('agent_model_save',{'name':'Root fixture','provider':'openai-compatible','enabled':True,'baseUrl':f'http://127.0.0.1:{api.server_port}','model':'fixture','apiKey':'fixture-only-key'})
  s,run,d=pending('write new file')
  assert run['review']['rootId']==root_id and run['review']['workspaceDirectory']==str(root)
  assert root_id in requests[-1]['messages'][0]['content']
  assert 'rootId' in next(t for t in requests[-1]['tools'] if t['function']['name']=='write_file')['function']['parameters']['properties']
  call('agent_project_root_change',{**args,'action':'remove'},400)
  assert not (root/'hello.txt').exists()
  assert call('agent_session',{'sessionId':s})['runs'][-1]['review']==run['review']
  approve(s,run);done(s);assert (root/'hello.txt').read_text()=='hello v1\n';assert (main/'hello.txt').read_text()=='main untouched'
  (root/'hello.txt').write_text('user changes');call('agent_undo_file_change',{'runId':run['id']},400)
  (root/'hello.txt').write_text('hello v1\n');call('agent_undo_file_change',{'runId':run['id']});assert not (root/'hello.txt').exists()
  assert (main/'hello.txt').read_text()=='main untouched'
  s,run,d=pending('command succeeds');assert run['review']['directory']==str(root);approve(s,run);done(s);assert (root/'command-result.txt').exists();assert not (main/'command-result.txt').exists()
  call('agent_project_entry_create',{**args,'kind':'file','name':'ui.txt','parent':'.'})
  doc=call('agent_project_browse',{**args,'path':'ui.txt','action':'edit'})
  call('agent_project_file_save',{**args,'path':'ui.txt','content':'editor write','sha256':doc['sha256']})
  assert (root/'ui.txt').read_text()=='editor write';assert not (main/'ui.txt').exists()
  call('agent_project_file_save',{**args,'path':'ui.txt','content':'bad','sha256':doc['sha256']},400)
  for prompt in ['read linked file','search linked files']:
   sid=call('agent_new_session')['id'];call('agent_send_message',{'sessionId':sid,'content':prompt});result=done(sid)
   assert result['runs'][0]['status']=='succeeded',result['runs']
   assert 'editor write' in result['runs'][0]['output']
   assert json.loads(result['runs'][0]['output'])['rootId']==root_id

  query=urllib.parse.urlencode({**args,'parent':'.','name':'upload.txt','account':'guest'})
  req=urllib.request.Request(base+'/api/projects/upload?'+query,data=b'uploaded external',headers={'Content-Type':'application/octet-stream','Origin':base})
  assert json.load(urllib.request.urlopen(req))['result']['uploaded'];assert (root/'upload.txt').read_text()=='uploaded external';assert not (main/'upload.txt').exists()
  call('agent_project_entry_trash',{**args,'action':'delete','path':'upload.txt','account':'guest'})
  trash=call('agent_project_entry_trash',{**args,'action':'list','account':'guest'})['entries']
  assert len(trash)==1;assert not (root/'upload.txt').exists()
  call('agent_project_entry_trash',{**args,'action':'restore','path':trash[0]['id'],'account':'guest'})
  assert (root/'upload.txt').read_text()=='uploaded external'
  other=call('agent_new_project',{'name':'root-isolation-'+str(time.time_ns())})['id']
  call('agent_project_browse',{'projectId':other,'rootId':root_id},400)
  for path in ['../main/hello.txt','/etc/passwd']:
   call('agent_project_browse',{**args,'path':path,'action':'read'},400)
  s,run,d=pending('cancel before approval');call('agent_stop_generation',{'sessionId':s,'messageId':d['streamingMessageId']});done(s);assert not (root/'cancelled.txt').exists()
  process.terminate();process.wait(timeout=10);start()
  assert call('agent_project_roots',{'projectId':'general'})[1]['id']==root_id
  assert call('agent_project_browse',{**args,'path':'ui.txt','action':'edit'})['content']=='editor write'
  call('agent_project_root_change',{**args,'action':'remove'})
  call('agent_project_browse',args,400);assert (root/'ui.txt').read_text()=='editor write'
  print('PASS multi-root approvals, command cwd, scoped editor, stale hash, foreign root, traversal, stop, restart, detach preserves data and safe undo')
 finally:
  if process and process.poll() is None:process.terminate();process.wait(timeout=10)
  log.close();api.shutdown();api.server_close()
