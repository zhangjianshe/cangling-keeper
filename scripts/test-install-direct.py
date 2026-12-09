#!/usr/bin/env python3
"""Direct-install lifecycle in a private HOME; no real user data or system units."""
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import unittest
import urllib.request

ROOT = Path(__file__).resolve().parents[1]


class DirectInstallTests(unittest.TestCase):
    def test_preflight_launch_and_uninstall_without_service_manager(self):
        with tempfile.TemporaryDirectory(prefix='keeper-direct-install-') as folder:
            home = Path(folder)
            bin_dir = home / 'bin'
            bin_dir.mkdir()
            for name, body in {
                'xdg-user-dir': 'printf "%s/Desktop\\n" "$HOME"',
                'gio': 'exit 0',
                'systemctl': 'touch "$HOME/systemctl-called"; exit 99',
            }.items():
                path = bin_dir / name
                path.write_text('#!/bin/sh\n' + body + '\n')
                path.chmod(0o755)
            source = home / 'fixture keeper'
            source.write_text('#!' + sys.executable + '''
import http.server,sys,json,os
listen=sys.argv[sys.argv.index('--listen')+1];host,port=listen.split(':')
class Handler(http.server.BaseHTTPRequestHandler):
 def log_message(self,*args):pass
 def do_GET(self):
  self.send_response(200);self.end_headers();self.wfile.write(json.dumps({'ok':True,'version':'fixture','pid':os.getpid()}).encode())
http.server.HTTPServer((host,int(port)),Handler).serve_forever()
''')
            source.chmod(0o755)
            env = dict(os.environ, HOME=str(home), PATH=str(bin_dir) + os.pathsep + os.environ['PATH'],
                       KEEPER_DESKTOP_INSTALL_SCRIPT=(ROOT / 'scripts/install-desktop-linux.py').read_text(),
                       KEEPER_DESKTOP_ICON='<svg/>')
            def run(*args, success=True):
                result = subprocess.run([sys.executable, str(ROOT / 'scripts/install-direct-linux.py'), str(source), *args], env=env, capture_output=True, text=True, timeout=20)
                self.assertEqual(result.returncode == 0, success, result.stdout + result.stderr)
                return result
            check = run('--check')
            self.assertIn('7801', check.stdout)
            self.assertFalse((home / '.local').exists())
            for args in [('--http-port=0',), ('--http-port=65536',), ('--http-port=8001', '--https-port=8001')]:
                run(*args, success=False)
            self.assertFalse((home / '.local').exists())
            with socket.socket() as listener:
                listener.bind(('127.0.0.1', 0))
                port = listener.getsockname()[1]
            pid = None
            try:
                run('--http-port', str(port))
                opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
                health = json.load(opener.open(f'http://127.0.0.1:{port}/api/health'))
                pid = health['pid']
                installed = home / '.local/share/cangling-keeper/app/cangling-keeper'
                self.assertEqual(installed.read_bytes(), source.read_bytes())
                self.assertEqual((home / '.local/bin/cangling-keeper').resolve(), installed)
                launcher = (home / '.local/bin/cangling-keeper-local').read_text()
                self.assertIn('--no-https', launcher)
                self.assertNotIn('systemctl', launcher)
                self.assertTrue((home / 'Desktop/cangling-keeper.desktop').exists())
                run('--uninstall')
                self.assertFalse((home / 'Desktop/cangling-keeper.desktop').exists())
                self.assertFalse((home / '.local/bin/cangling-keeper').exists())
                self.assertTrue(installed.exists())
                self.assertFalse((home / 'systemctl-called').exists())
                # Uninstall does not kill a running app or touch data.
                self.assertTrue(json.load(opener.open(f'http://127.0.0.1:{port}/api/health'))['ok'])
            finally:
                if pid:
                    os.kill(pid, signal.SIGTERM)


if __name__ == '__main__':
    unittest.main()
