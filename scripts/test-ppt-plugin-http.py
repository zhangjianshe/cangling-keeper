#!/usr/bin/env python3
"""Keeper + plugin installer + Skill + ReAct + real PPT/PDF conversion. Fake local model only."""
import http.server
import importlib.util
import json
import os
from pathlib import Path
import socket
import subprocess
import sys
import tempfile
import threading
import time
import urllib.request
from fixture_scope import respond_scope

repo=Path(__file__).resolve().parents[1]
spec=importlib.util.spec_from_file_location('ppt_fixture',repo/'integrations/ppt/test_ppt_mcp.py');fixture=importlib.util.module_from_spec(spec);spec.loader.exec_module(fixture)
spec=importlib.util.spec_from_file_location('ppt_install',repo/'scripts/install-ppt-plugin.py');installer=importlib.util.module_from_spec(spec);spec.loader.exec_module(installer)
sequence=[];seen=[];errors=[];mcp_ident="";next_index=0
class Model(http.server.BaseHTTPRequestHandler):
    def log_message(self,*a):pass
    def do_POST(self):
        global next_index
        body=json.loads(self.rfile.read(int(self.headers['Content-Length'])))
        if respond_scope(self,body):return
        if not body.get('stream'):
            self.send_response(200);self.send_header('Content-Type','application/json');self.end_headers()
            self.wfile.write(json.dumps({'choices':[{'message':{'content':'Local PPT workflow: original retained; continue remaining export operations.'},'finish_reason':'stop'}]}).encode());return
        try:
            results=[m for m in body['messages'] if m['role']=='tool']
            index=next_index;names=[t['function']['name'] for t in body.get('tools',[])]
            if index<len(sequence):
                suffix,args=sequence[index]
                index_map={'ppt_inspect':0,'ppt_edit':1,'ppt_apply_template':2,'ppt_preview':3,'ppt_export':4}
                prefix='mcp_'+mcp_ident+'_'+str(index_map.get(suffix,-1))+'_'
                name=next((n for n in names if n.startswith(prefix)),suffix)
                assert name in names,(suffix,names)
                seen.append(suffix);next_index+=1
                delta={'tool_calls':[{'index':0,'id':'ppt-'+str(index),'type':'function','function':{'name':name,'arguments':json.dumps(args)}}]};reason='tool_calls'
            else:delta={'content':'PPT workflow complete; original retained.'};reason='stop'
            self.send_response(200);self.send_header('Content-Type','text/event-stream');self.end_headers()
            self.wfile.write(('data: '+json.dumps({'choices':[{'delta':delta,'finish_reason':reason}]})+'\n\ndata: [DONE]\n\n').encode());self.wfile.flush()
        except Exception as e:errors.append(str(e));self.send_error(500)

api=http.server.ThreadingHTTPServer(('127.0.0.1',0),Model);api.daemon_threads=True;threading.Thread(target=api.serve_forever,daemon=True).start()
with tempfile.TemporaryDirectory(prefix='keeper-ppt-e2e-') as tmp:
    root=Path(tmp);data=root/'data';data.mkdir()
    with socket.socket() as sock:sock.bind(('127.0.0.1',0));port=sock.getsockname()[1]
    base=f'http://127.0.0.1:{port}';opener=urllib.request.build_opener(urllib.request.ProxyHandler({}))
    log=(root/'keeper.log').open('wb')
    proc=subprocess.Popen([str(repo/'target/debug/cangling-keeper'),'--listen',f'127.0.0.1:{port}','--data-dir',str(data),'--no-open'],env={**os.environ,'HOME':str(root),'TMPDIR':str(root),'KEEPER_MAP_MCP_URL':'','KEEPER_SEARCH_MCP_URL':''},stdout=log,stderr=log)
    def call(name,args={}):
        req=urllib.request.Request(base+'/api/invoke/'+name,data=json.dumps(args).encode(),headers={'Content-Type':'application/json','Origin':base})
        with opener.open(req,timeout=30) as r:value=json.load(r)
        assert value.get('ok'),value
        return value['result']
    try:
        for _ in range(150):
            try:call('agent_bootstrap');break
            except Exception:time.sleep(.05)
        project=call('agent_new_project',{'name':'PPT integration'})
        folder=Path(project['directory']);title,image=fixture.fixture(folder)
        source_hash=fixture.module.digest(folder/'template.pptx')
        installed=installer.install(project['id'],folder,sys.executable,base,root/'plugin')
        # Reinstall is idempotent and keeps plugin receipt/project selection.
        assert installer.install(project['id'],folder,sys.executable,base,root/'plugin')['id']==installed['id']
        server=next(s for s in call('agent_mcp_list') if s['id']==installed['id'])
        assert server['enabled'] and server['plugin']['manifest']['version']=='1.0.0'
        mcp_ident=installed['id']
        sequence[:]=[('load_skill',{'name':'ppt-workbench'}),('ppt_inspect',{'path':'template.pptx'}),
            ('ppt_apply_template',{'template':'template.pptx','output':'resources/presentations/report.pptx','text_edits':[{'slide':1,'shape_id':title,'old':'{{TITLE}}','new':'Keeper MCP delivery'}]}),
            ('ppt_edit',{'path':'resources/presentations/report.pptx','output':'resources/presentations/final.pptx','image_edits':[{'slide':1,'shape_id':image,'image':'replacement.png'}]}),
            ('ppt_preview',{'path':'resources/presentations/final.pptx','slide':1}),
            ('ppt_preview',{'path':'resources/presentations/final.pptx','slide':2}),
            ('ppt_export',{'path':'resources/presentations/final.pptx','format':'pdf','output':'resources/presentations/delivery.pdf'}),
            ('ppt_export',{'path':'resources/presentations/final.pptx','format':'pptx','output':'resources/presentations/delivery.pptx'})]
        model=call('agent_model_save',{'name':'PPT local fixture','enabled':True,'baseUrl':f'http://127.0.0.1:{api.server_port}','model':'ppt-fixture','apiKey':'fixture-only','contextLimit':131072,'supportsImages':True})['savedServerId']
        session=call('agent_new_session',{'projectId':project['id']})['id']
        call('agent_session_model',{'sessionId':session,'id':model})
        call('agent_send_message',{'sessionId':session,'content':'Use ppt-workbench for the supplied local fixture workflow.'})
        approved=set();deadline=time.monotonic()+120
        while time.monotonic()<deadline:
            detail=call('agent_session',{'sessionId':session})
            for run in detail['runs']:
                if run['status']=='pending_approval' and run['id'] not in approved:
                    call('agent_review_tool',{'sessionId':session,'runId':run['id'],'reviewHash':run['review']['hash'],'approved':True});approved.add(run['id'])
            if not detail['modelPending']:break
            time.sleep(.1)
        assert not detail['modelPending'],detail['runs']
        assert not errors,errors
        assert seen==[n for n,_ in sequence],seen
        assert all(r['status']=='succeeded' for r in detail['runs']),[(r['tool'],r['status'],r.get('output','')[:300]) for r in detail['runs']]
        assert (folder/'resources/presentations/delivery.pdf').read_bytes().startswith(b'%PDF')
        assert 'Keeper MCP delivery' in subprocess.check_output(['pdftotext',str(folder/'resources/presentations/delivery.pdf'),'-']).decode()
        assert source_hash==fixture.module.digest(folder/'template.pptx')
        assert fixture.module.Bridge(folder).inspect('resources/presentations/delivery.pptx')['slide_count']==2
        assert len(list((folder/'resources/presentations/previews').glob('*/*.png')))==2
        print('PASS: plugin review/install/discovery, idempotent installation, project Skill, eight-step ReAct/MCP/approval workflow, two PNG pages, PPTX/PDF delivery and original SHA256 retained. Local deterministic model, not live LLM quality evaluation.')
    finally:
        proc.terminate();proc.wait(timeout=10);log.close();api.shutdown();api.server_close()
