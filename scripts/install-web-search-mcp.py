#!/usr/bin/env python3
"""Connect the official Exa search/read MCP to the current Keeper account."""
import argparse
import json
import urllib.parse
import urllib.request

EXA_URL = 'https://mcp.exa.ai/mcp?tools=web_search_exa,web_fetch_exa'
TOOLS = ['web_search_exa', 'web_fetch_exa']
NAME = '网页搜索 · Exa'


def install(keeper):
    url = urllib.parse.urlsplit(keeper)
    if url.scheme not in ('http', 'https') or url.hostname not in ('localhost', '127.0.0.1', '::1') or url.username or url.password or url.path not in ('', '/') or url.query or url.fragment:
        raise ValueError('Keeper must be a credential-free localhost HTTP(S) origin')
    base = keeper.rstrip('/')
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

    def call(name, args=None):
        request = urllib.request.Request(base + '/api/invoke/' + name, data=json.dumps(args or {}).encode(), headers={'Content-Type': 'application/json', 'Origin': base})
        with opener.open(request, timeout=90) as response:
            value = json.load(response)
        if not value.get('ok'):
            raise RuntimeError(value)
        return value['result']

    servers = call('agent_mcp_list')
    matches = [s for s in servers if s.get('transport') == 'http' and s.get('command') == EXA_URL]
    if len(matches) > 1:
        raise ValueError('Multiple Exa connections exist; review them in Keeper first')
    if not matches and any(s['name'] == NAME for s in servers):
        raise ValueError('An existing service with this name has different settings; refusing to overwrite')
    args = {'name': NAME, 'transport': 'http', 'command': EXA_URL, 'args': [], 'enabled': True, 'projectIds': None}
    if matches:
        existing = matches[0]
        if existing.get('args') or existing.get('projectIds') is not None:
            raise ValueError('Existing Exa headers or project scope differ; review them in Keeper first')
        args['id'] = existing['id']
    ident = call('agent_mcp_save', args)['id']
    discovered = next(s for s in call('agent_mcp_refresh', {'id': ident}) if s['id'] == ident)
    names = {t['name'] for t in discovered['tools']}
    if not set(TOOLS) <= names:
        call('agent_mcp_save', {**args, 'id': ident, 'enabled': False})
        raise RuntimeError('Exa did not expose both required tools; discovered: ' + str(sorted(names)))
    selected = next(s for s in call('agent_mcp_tools', {'id': ident, 'tools': TOOLS}) if s['id'] == ident)
    if not selected['enabled']:
        raise RuntimeError('Exa connection is not enabled')
    return {'id': ident, 'name': selected['name'], 'transport': selected['transport'], 'url': EXA_URL, 'projectIds': selected['projectIds'], 'tools': [t['name'] for t in selected['tools'] if t.get('enabled')]}


if __name__ == '__main__':
    p = argparse.ArgumentParser(description=__doc__)
    p.add_argument('--keeper', default='http://127.0.0.1')
    a = p.parse_args()
    print(json.dumps(install(a.keeper), ensure_ascii=False, indent=2))
