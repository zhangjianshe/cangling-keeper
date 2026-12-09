#!/usr/bin/env python3
"""Live Keeper process + local authenticated CIS/MCP fixtures. No real accounts or user database."""
import copy,http.server,json,os,pathlib,signal,socket,sqlite3,subprocess,sys,tempfile,threading,time,urllib.error,urllib.request
ROOT=pathlib.Path(__file__).resolve().parents[1]
BINARY=pathlib.Path(sys.argv[1] if len(sys.argv)>1 else ROOT/'target/debug/cangling-keeper').resolve()
def agent(identifier,owner,shared):
 return {'id':identifier,'name':identifier,'icon':'','systemPrompt':'Use evidence before conclusions.','modelId':'','revision':'r1','enabled':True,'ownerId':owner,'ownerName':'fixture','shared':shared,'skills':[{'ref':'analysis','name':'Analysis','description':'Read statistical data','content':'Read data before calculating.'},{'ref':'system:earth-workbench','content':''}],'mcps':[{'serviceId':('stats' if shared else 'personal-'+('alice' if owner==2 else 'bob')),'tools':['query_data']}]}
shared=agent('shared',1,True)
catalogs={'alice':[shared,agent('alice-only',2,False)],'bob':[shared,agent('bob-only',3,False)]}
requests=[]
class CIS(http.server.BaseHTTPRequestHandler):
 def log_message(self,*a):pass
 def send(self,value,status=200,headers=None):
  self.send_response(status);self.send_header('Content-Type','application/json')
  for k,v in (headers or {}).items():self.send_header(k,v)
  self.end_headers();self.wfile.write(json.dumps(value).encode())
 def do_GET(self):
  user=self.headers.get('API-TOKEN');requests.append((user,self.path))
  if user not in catalogs:return self.send({},401)
  if self.path=='/api/v1/keeper/agents':return self.send({'success':True,'code':200,'data':{'schemaVersion':1,'items':catalogs[user]}})
  if self.path=='/api/v1/keeper/mcps':return self.send({'success':True,'code':200,'data':{'items':[{'id':'stats','name':'Statistics','description':'fixture statistics','revision':'r1','shared':True},{'id':'personal-'+user,'name':'Personal '+user,'description':'private fixture','revision':'r1','shared':False}]}})
  return self.send({},404)
 def do_POST(self):
  user=self.headers.get('API-TOKEN')
  if user not in catalogs:return self.send({},401)
  if '/personal-' in self.path and not self.path.endswith('/personal-'+user+'/mcp'):return self.send({},404)
  body=json.loads(self.rfile.read(int(self.headers.get('Content-Length',0))) or '{}')
  if body.get('method')=='notifications/initialized':self.send_response(204);self.end_headers();return
  if body.get('method')=='initialize':result={'protocolVersion':'2025-03-26','capabilities':{'tools':{}},'serverInfo':{'name':'statistics-fixture','version':'1'}}
  elif body.get('method')=='tools/list':result={'tools':[{'name':name,'description':name,'inputSchema':{'type':'object','properties':{}}} for name in ['query_data','other_tool']]}
  else:return self.send({},400)
  return self.send({'jsonrpc':'2.0','id':body['id'],'result':result},headers={'Mcp-Session-Id':'fixture-'+user})
server=http.server.ThreadingHTTPServer(('127.0.0.1',0),CIS);threading.Thread(target=server.serve_forever,daemon=True).start()
base='http://127.0.0.1:'+str(server.server_port)
with tempfile.TemporaryDirectory(prefix='keeper-cis-agents-') as folder:
 home=pathlib.Path(folder);data=home/'data';data.mkdir();tools=home/'bin';tools.mkdir();runtime=home/'tmp';runtime.mkdir()
 for name,script in {'xdg-user-dir':'printf "%s/Desktop\\n" "$HOME"','xdg-open':'exit 0','gio':'exit 0'}.items():
  path=tools/name;path.write_text('#!/bin/sh\n'+script+'\n');path.chmod(0o755)
 env=dict(os.environ,HOME=str(home),TMPDIR=str(runtime),XDG_DATA_HOME=str(home/'share'),XDG_CONFIG_HOME=str(home/'config'),PATH=str(tools)+os.pathsep+os.environ['PATH'])
 for name in ['LISTEN_PID','LISTEN_FDS','LISTEN_FDNAMES']:env.pop(name,None)
 with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
 url='http://127.0.0.1:'+str(port);opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
 def call(command,args=None,success=True):
  req=urllib.request.Request(url+'/api/invoke/'+command,data=json.dumps(args or {}).encode(),headers={'Origin':url,'Content-Type':'application/json'})
  try:
   with opener.open(req,timeout=30) as response:value=json.load(response)
  except urllib.error.HTTPError as error:value=json.loads(error.read())
  assert bool(value.get('ok'))==success,(command,value)
  return value.get('result',value)
 with (home/'keeper.log').open('wb') as output:p=subprocess.Popen([str(BINARY),'--listen','127.0.0.1:'+str(port),'--data-dir',str(data),'--no-open','--no-https'],env=env,stdout=output,stderr=output)
 try:
  for _ in range(100):
   try:
    with opener.open(url+'/api/health',timeout=.5) as response:assert json.load(response)['pid']==p.pid
    break
   except OSError:assert p.poll() is None,(home/'keeper.log').read_text();time.sleep(.1)
  else:raise AssertionError('Keeper did not start')
  db=sqlite3.connect(data/'data.sql')
  def identity(user,number):
   for key,value in {'server_url':base,'login_token':user,'login_user_id':str(number),'login_username':user}.items():db.execute('insert into settings(key,value) values (?,?) on conflict(key) do update set value=excluded.value',(key,value))
   db.commit()
  def create(user,number):
   identity(user,number);project=call('agent_new_project',{'name':'fixture-'+user});session=call('agent_new_session',{'projectId':project['id']})['id']
   call('agent_cis_mcps_refresh');call('agent_cis_agents_refresh')
   private_config=json.loads(db.execute('select plugin_manifest from agent_mcp_servers where name=?',('Personal '+user,)).fetchone()[0]);assert private_config['cisShared'] is False
   options=call('agent_profile_options',{'sessionId':session});profiles=options['profiles'];assert {x['name'] for x in profiles}=={'shared',user+'-only'},profiles
   for profile in profiles:
    assert profile['cisManaged'] and len(profile['mcpTools'])==1 and not profile['cisSyncWarning']
    tool=next(t for t in options['mcpTools'] if t['function']['name']==profile['mcpTools'][0]);assert 'query_data' in tool['function']['description']
   return project,session,profiles
  project,a,profiles=create('alice',2);private=next(p for p in profiles if p['name']=='alice-only');call('agent_profile_select',{'sessionId':a,'id':private['id']})
  marker=pathlib.Path(project['directory'])/'keep.txt';marker.write_text('project file retained')
  db.execute('insert into agent_messages(id,session_id,role,content,created_at) values (?,?,?,?,?)',('history',a,'user','history remains',int(time.time())));db.commit()
  call('agent_profile_delete',{'sessionId':a,'id':private['id'],'detachSessions':True},success=False)
  edit=dict(private,sessionId=a);call('agent_profile_save',edit,success=False)
  assert db.execute('select count(*) from agent_skill_versions').fetchone()[0]==2
  catalogs['alice']=[shared];call('agent_cis_agents_refresh');detail=call('agent_session',{'sessionId':a});assert detail['agentProfile'] is None;assert any(m['content']=='history remains' for m in detail['messages']);assert marker.read_text()=='project file retained'
  _,b,bob=create('bob',3);assert not {p['id'] for p in profiles}&{p['id'] for p in bob};assert not {p['mcpTools'][0] for p in profiles}&{p['mcpTools'][0] for p in bob}
  call('agent_profile_options',{'sessionId':a},success=False)
  assert ('alice','/api/v1/keeper/agents') in requests and ('bob','/api/v1/keeper/agents') in requests
  print('PASS: authenticated shared/personal MCP catalogs, discovery and portable tool mapping')
  print('PASS: shared/private mirrors and skills are account-isolated; CIS mirrors reject local edits')
  print('PASS: remote removal clears future selection, preserving messages, sessions and project files')
 finally:
  p.terminate()
  try:p.wait(timeout=10)
  except subprocess.TimeoutExpired:p.kill();p.wait()
  server.shutdown()
