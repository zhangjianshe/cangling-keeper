#!/usr/bin/env python3
"""Built-in search bootstrap + real HTTP MCP + two-project ReAct fixtures; no public network/model."""
import http.server,json,os,socket,sqlite3,subprocess,tempfile,threading,time,urllib.request
from pathlib import Path
from fixture_scope import respond_scope

counts={};calls=[];offline=False;step=0
schemas=[
 {'name':'web_search_exa','description':'Search fixture pages','inputSchema':{'type':'object','properties':{'query':{'type':'string'},'objective':{'type':'string'}},'required':['query','objective']}},
 {'name':'web_fetch_exa','description':'Read fixture pages','inputSchema':{'type':'object','properties':{'urls':{'type':'array','items':{'type':'string'}}},'required':['urls']}},
 {'name':'unexpected_agent','description':'Must remain disabled','inputSchema':{'type':'object','properties':{}}}]
class MCP(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_POST(self):
  body=json.loads(self.rfile.read(int(self.headers['Content-Length'])));method=body['method'];counts[method]=counts.get(method,0)+1
  if method=='notifications/initialized':self.send_response(202);self.end_headers();return
  if offline:
   # Simulate a provider that stalls rather than a fast connection refusal.
   time.sleep(6);self.send_response(503);self.end_headers();return
  if method=='initialize':result={'protocolVersion':'2025-06-18','capabilities':{'tools':{},'resources':{}},'serverInfo':{'name':'search-fixture','version':'1'}}
  elif method=='tools/list':result={'tools':schemas}
  elif method=='tools/call':
   calls.append(body['params']);name=body['params']['name']
   assert name in ['web_search_exa','web_fetch_exa'],name
   result={'content':[{'type':'text','text':'URL: https://example.com/fixture\n'+('Fixture search result' if name=='web_search_exa' else 'Fixture webpage full text')}],'isError':False}
  else:raise AssertionError(method)
  data=json.dumps({'jsonrpc':'2.0','id':body['id'],'result':result}).encode();self.send_response(200);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(data)));self.end_headers()
  try:self.wfile.write(data)
  except (BrokenPipeError,ConnectionResetError):pass
class Model(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def do_POST(self):
  global step
  body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
  if respond_scope(self,body):return
  names=[t['function'] for t in body['tools']]
  assert not any('unexpected_agent' in t['description'] for t in names)
  target=['web_search_exa','web_fetch_exa'][step] if step<2 else None
  if target:
   name=next(t['name'] for t in names if '/ '+target+':' in t['description'])
   args={'query':'fixture search','objective':'Find the fixture page'} if step==0 else {'urls':['https://example.com/fixture']}
   delta={'tool_calls':[{'index':0,'id':f'call-{step}','type':'function','function':{'name':name,'arguments':json.dumps(args)}}]}
  else:delta={'content':'Search and full webpage read complete: https://example.com/fixture'}
  step+=1;self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers();self.wfile.write(('data: '+json.dumps({'choices':[{'delta':delta,'finish_reason':'tool_calls' if target else 'stop'}]})+'\n\ndata: [DONE]\n\n').encode())
mcp=http.server.ThreadingHTTPServer(('127.0.0.1',0),MCP);model=http.server.ThreadingHTTPServer(('127.0.0.1',0),Model)
for server in [mcp,model]:server.daemon_threads=True;threading.Thread(target=server.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='keeper-built-in-search-') as tmp:
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
 base=f'http://127.0.0.1:{port}';op=urllib.request.build_opener(urllib.request.ProxyHandler({}));proc=None;log=open('/tmp/keeper-built-in-search-http.log','wb')
 def call(n,a=None):
  q=urllib.request.Request(base+'/api/invoke/'+n,data=json.dumps(a or {}).encode(),headers={'Content-Type':'application/json','Origin':base})
  with op.open(q,timeout=12) as r:d=json.load(r)
  assert d.get('ok'),d
  return d['result']
 def start(folder=tmp,endpoint=None):
  global proc
  env={**os.environ,'HOME':folder,'TMPDIR':folder,'KEEPER_MAP_MCP_URL':'','KEEPER_SEARCH_MCP_URL':endpoint or f'http://127.0.0.1:{mcp.server_port}/mcp'}
  proc=subprocess.Popen([str(Path(os.environ.get('KEEPER_TEST_BINARY','target/debug/cangling-keeper')).resolve()),'--listen',f'127.0.0.1:{port}','--data-dir',folder,'--no-open'],env=env,stdout=log,stderr=log)
  for _ in range(100):
   try:call('agent_bootstrap');return
   except OSError:
    if proc.poll() is not None:raise AssertionError('Keeper exited; see /tmp/keeper-built-in-search-http.log')
    time.sleep(.05)
  raise AssertionError('startup timed out')
 def stop():proc.terminate();proc.wait(timeout=12)
 try:
  start();servers=call('agent_mcp_list');assert len(servers)==1
  server=servers[0];assert server['enabled'] and server['defaultServiceKind']=='search' and server['projectIds'] is None
  assert [t['name'] for t in server['tools'] if t.get('enabled')]==['web_search_exa','web_fetch_exa']
  before=dict(counts)
  for _ in range(3):call('agent_bootstrap');assert len(call('agent_mcp_list'))==1
  assert counts==before,'bootstrap rediscovered an already initialized service'
  call('agent_model_save',{'name':'Search fixture','enabled':True,'baseUrl':f'http://127.0.0.1:{model.server_port}','model':'fixture','apiKey':'fixture-only'})
  project=call('agent_new_project',{'name':'Second project'})
  for project_id in ['general',project['id']]:
   step=0;session=call('agent_new_session',{'projectId':project_id})['id']
   call('agent_send_message',{'sessionId':session,'content':'Search and read the public fixture webpage'})
   approved=set();deadline=time.monotonic()+30
   while time.monotonic()<deadline:
    detail=call('agent_session',{'sessionId':session})
    for r in detail['runs']:
     if r['status']=='pending_approval' and r['id'] not in approved:
      assert r['tool'].startswith('mcp_'+server['id']+'_');approved.add(r['id'])
      call('agent_review_tool',{'sessionId':session,'runId':r['id'],'reviewHash':r['review']['hash'],'approved':True})
    if not detail['modelPending']:break
    time.sleep(.05)
   assert not detail['modelPending'] and len(approved)==2 and len(detail['runs'])==2,detail['runs']
   assert all(r['status']=='succeeded' for r in detail['runs'])
  assert [c['name'] for c in calls]==['web_search_exa','web_fetch_exa']*2
  call('agent_mcp_save',{**server,'name':'Custom disabled search','enabled':False});stop();start()
  assert not call('agent_mcp_list')[0]['enabled'] and call('agent_mcp_list')[0]['name']=='Custom disabled search'
  call('agent_mcp_delete',{'id':server['id']});stop();start();assert call('agent_mcp_list')==[]
  with sqlite3.connect(Path(tmp)/'data.sql') as db:
   for k,v in [('login_token','fixture'),('login_username','other'),('server_url','http://127.0.0.1:1')]:db.execute('INSERT OR REPLACE INTO settings(key,value) VALUES (?,?)',(k,v))
  other=call('agent_mcp_list');assert len(other)==1 and other[0]['enabled'] and other[0]['id']!=server['id']
  stop()
  with tempfile.TemporaryDirectory(prefix='keeper-search-offline-') as off:
   offline=True;t=time.monotonic();start(off);elapsed=time.monotonic()-t
   assert elapsed<5.5,elapsed
   pending=call('agent_mcp_list')[0];assert not pending['enabled'] and pending.get('discoveryError')
   attempts=counts.get('initialize',0);call('agent_bootstrap');assert counts.get('initialize',0)==attempts
   offline=False
   with sqlite3.connect(Path(off)/'data.sql') as db:
    key='search_mcp_default_v1:guest';value=json.loads(db.execute('SELECT value FROM settings WHERE key=?',(key,)).fetchone()[0]);value['attemptedAt']=0;db.execute('UPDATE settings SET value=? WHERE key=?',(json.dumps(value),key))
   assert call('agent_mcp_list')[0]['enabled'];stop()
  print('PASS: built-in search bootstrap, only two selected tools, no repeated discovery, two projects search/read via MCP approvals, restart, disable/delete preservation, account isolation, bounded offline startup and recovery. Local deterministic model; no public provider calls.')
 finally:
  if proc and proc.poll() is None:stop()
  log.close()
for server in [mcp,model]:server.shutdown();server.server_close()
