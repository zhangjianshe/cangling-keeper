#!/usr/bin/env python3
"""Install the project-scoped GeoNeMo public Sentinel bridge into local Keeper."""
import argparse
import json
from pathlib import Path
import shutil
import urllib.request

p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--project-id',required=True)
p.add_argument('--project-root',required=True,type=Path)
p.add_argument('--geonemo-root',required=True,type=Path)
p.add_argument('--keeper',default='http://127.0.0.1')
p.add_argument('--api',default='http://127.0.0.1:8101')
p.add_argument('--install-dir',type=Path,default=Path.home()/'.local/share/cn.cangling.keeper/integrations/geonemo')
a=p.parse_args()
root=a.geonemo_root.resolve(strict=True)
python=root/'.venv/bin/python'
assert python.is_file(), 'GeoNeMo Python environment missing'
assert a.project_root.resolve(strict=True).is_dir()
a.install_dir.mkdir(parents=True,exist_ok=True)
helper=a.install_dir/'sentinel_mcp.py'
source=Path(__file__).resolve().parents[1]/'integrations/geonemo/sentinel_mcp.py'
temporary=helper.with_suffix(".new")
shutil.copy2(source,temporary)
temporary.replace(helper)
def call(name,args):
 request=urllib.request.Request(a.keeper+'/api/invoke/'+name,data=json.dumps(args).encode(),headers={'Content-Type':'application/json','Origin':a.keeper})
 with urllib.request.urlopen(request,timeout=30) as r: response=json.load(r)
 if not response['ok']:raise RuntimeError(response)
 return response['result']
name='GeoNeMo Sentinel · '+a.project_root.name
existing=next((s for s in call('agent_mcp_list',{}) if s['name']==name),{})
request={'name':name,'transport':'stdio','command':str(python),'args':[str(helper),'--project-root',str(a.project_root.resolve()),'--geonemo-root',str(root),'--api',a.api],'enabled':True,'environmentChanges':{'PYTHONPATH':str(root/'.build/local/python')},'projectIds':[a.project_id]}
if existing:request['id']=existing['id']
saved=call('agent_mcp_save',request)
servers=call('agent_mcp_refresh',{'id':saved['id']})
server=next(s for s in servers if s['id']==saved['id'])
print(json.dumps({'id':server['id'],'enabled':server['enabled'],'projectIds':server['projectIds'],'tools':[t['name'] for t in server['tools']]},ensure_ascii=False))
