#!/usr/bin/env python3
"""Install the project-scoped Keeper PPT MCP manifest and companion Skill."""
import argparse
import json
from pathlib import Path
import shutil
import subprocess
import urllib.parse
import urllib.request


def install(project_id, project_root, python, keeper, install_dir):
    root = Path(project_root).absolute()
    if not root.is_dir() or any(p.is_symlink() for p in (root, *root.parents)):
        raise ValueError('Project root must exist and have no symlink components')
    python = Path(python).absolute()
    subprocess.run([str(python), '-c', 'import pptx; from PIL import Image'], check=True, capture_output=True)
    if not shutil.which('libreoffice') or not shutil.which('pdftoppm'):
        raise ValueError('Install LibreOffice Impress and Poppler first')
    url = urllib.parse.urlsplit(keeper)
    if url.scheme not in ('http', 'https') or url.hostname not in ('localhost', '127.0.0.1', '::1') or url.username or url.password or url.path not in ('', '/') or url.query or url.fragment:
        raise ValueError('Keeper must be a credential-free localhost HTTP(S) origin')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    def call(name, args=None):
        request = urllib.request.Request(keeper.rstrip('/') + '/api/invoke/' + name, data=json.dumps(args or {}).encode(), headers={'Content-Type': 'application/json', 'Origin': keeper.rstrip('/')})
        with opener.open(request, timeout=30) as r: response = json.load(r)
        if not response.get('ok'): raise RuntimeError(response)
        return response['result']
    bootstrap = call('agent_bootstrap')
    project = next((p for p in bootstrap['projects'] if p['id'] == project_id), None)
    if project is None or Path(project['directory']).resolve() != root.resolve():
        raise ValueError('project-id and project-root do not match Keeper')
    repo = Path(__file__).resolve().parents[1]
    skill_source = (repo / 'skills/ppt-workbench/SKILL.md').read_bytes()
    skill_dir = root / '.agents/skills/ppt-workbench'
    for p in (skill_dir, *skill_dir.parents):
        if p.is_symlink(): raise ValueError('Skill destination has a symlink component')
        if p == root: break
    skill = skill_dir / 'SKILL.md'
    if skill.is_symlink() or skill.exists() and skill.read_bytes() != skill_source:
        raise ValueError('Existing custom ppt-workbench skill differs; refusing to overwrite')
    target = Path(install_dir).absolute()
    for p in (target, *target.parents):
        if p.is_symlink(): raise ValueError('Install path must not use symlinks')
    target.mkdir(parents=True, exist_ok=True)
    helper = target / 'ppt_mcp.py'
    if helper.is_symlink(): raise ValueError('Helper must not be a symlink')
    helper.write_bytes((repo / 'integrations/ppt/ppt_mcp.py').read_bytes())
    manifest = {'schemaVersion': 1, 'id': 'keeper-ppt-' + project_id, 'name': 'PPT · ' + root.name,
                'version': '1.0.0', 'source': 'https://github.com/zhangjianshe/cangling-keeper/tree/main/integrations/ppt',
                'permissions': ['executeLocal'], 'mcp': {'transport': 'stdio', 'command': str(python), 'args': [str(helper), '--project-root', str(root)]}}
    existing = next((s for s in call('agent_mcp_list') if s.get('plugin', {}).get('manifest', {}).get('id') == manifest['id']), None)
    if existing:
        if existing['plugin']['manifest'] != manifest or existing.get('projectIds') != [project_id]:
            raise ValueError('Existing plugin configuration differs; review it in Keeper first')
        ident = existing['id']
    else:
        args = {'manifest': manifest, 'projectIds': [project_id]}
        reviewed = call('agent_plugin_preview', args)
        ident = call('agent_plugin_install', {**args, 'review': reviewed['review'], 'confirmed': True})['id']
    skill_dir.mkdir(parents=True, exist_ok=True); skill.write_bytes(skill_source)
    call('agent_mcp_save', {'id': ident, 'name': manifest['name'], **manifest['mcp'], 'enabled': True, 'projectIds': [project_id]})
    servers = call('agent_mcp_refresh', {'id': ident})
    server = next(s for s in servers if s['id'] == ident)
    names = [t['name'] for t in server['tools']]
    if len(names) != 5: raise RuntimeError('Plugin did not expose all five PPT tools: ' + str(names))
    return {'id': ident, 'project_id': project_id, 'tools': names, 'skill': str(skill), 'manifest': manifest}


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--project-id', required=True); p.add_argument('--project-root', required=True)
    p.add_argument('--python', required=True); p.add_argument('--keeper', default='http://127.0.0.1')
    p.add_argument('--install-dir', default=str(Path.home()/'.local/share/cn.cangling.keeper/integrations/ppt'))
    a = p.parse_args()
    print(json.dumps(install(a.project_id, a.project_root, a.python, a.keeper, a.install_dir), ensure_ascii=False, indent=2))
