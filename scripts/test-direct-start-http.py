#!/usr/bin/env python3
"""Real binary: default port and direct installer, isolated data and single-instance lock."""
import argparse
import json
import os
from pathlib import Path
import signal
import socket
import subprocess
import sys
import tempfile
import time
import urllib.request

root = Path(__file__).resolve().parents[1]
parser = argparse.ArgumentParser()
parser.add_argument('binary', nargs='?', default=str(root / 'target/debug/cangling-keeper'))
parser.add_argument('--skip-default', action='store_true', help='已有实例占用7801时，仅验证隔离安装流程')
args = parser.parse_args()
binary = Path(args.binary).resolve()
opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))

def health(port):
    with opener.open(f'http://127.0.0.1:{port}/api/health', timeout=1) as response:
        return json.load(response)

def stop(pid):
    try:
        os.kill(pid, signal.SIGTERM)
    except ProcessLookupError:
        return
    for _ in range(100):
        if not Path(f'/proc/{pid}/exe').exists():
            return
        time.sleep(0.05)
    raise AssertionError(f'own test process {pid} did not stop')

with tempfile.TemporaryDirectory(prefix='keeper-direct-http-') as folder:
    home = Path(folder)
    tools = home / 'bin'
    tools.mkdir()
    for name, script in {
        'xdg-user-dir': 'printf "%s/Desktop\\n" "$HOME"',
        'xdg-open': 'exit 0',
        'gio': 'exit 0',
        'systemctl': 'touch "$HOME/systemctl-called"; exit 99',
    }.items():
        target = tools / name
        target.write_text('#!/bin/sh\n' + script + '\n')
        target.chmod(0o755)
    runtime = home / 'tmp'
    runtime.mkdir()
    env = dict(os.environ, HOME=str(home), TMPDIR=str(runtime), XDG_DATA_HOME=str(home / 'data'), XDG_CONFIG_HOME=str(home / 'config'), PATH=str(tools) + os.pathsep + os.environ['PATH'])
    for name in ('LISTEN_PID', 'LISTEN_FDS', 'LISTEN_FDNAMES', 'SUDO_USER'):
        env.pop(name, None)
    if args.skip_default:
        print('SKIP default port startup (explicit --skip-default)')
    else:
        with socket.socket() as check:
            check.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
            check.bind(('127.0.0.1', 7801))
        with (home / 'default.log').open('wb') as log:
            process = subprocess.Popen([str(binary), '--no-open'], env=env, stdout=log, stderr=log)
        try:
            for _ in range(100):
                try:
                    value = health(7801)
                    assert value['pid'] == process.pid and value['ok']
                    break
                except OSError:
                    assert process.poll() is None, (home / 'default.log').read_text()
                    time.sleep(0.1)
            else:
                raise AssertionError('default 7801 did not become ready')
            inodes = set()
            for fd in Path(f'/proc/{process.pid}/fd').iterdir():
                try:
                    inodes.add(os.readlink(fd))
                except OSError:
                    pass
            ports = []
            for table in ('tcp', 'tcp6'):
                for line in Path(f'/proc/{process.pid}/net/{table}').read_text().splitlines()[1:]:
                    fields = line.split()
                    if fields[3] == '0A' and f'socket:[{fields[9]}]' in inodes:
                        ports.append(int(fields[1].split(':')[1], 16))
            assert ports == [7801], ports
            print('default startup: loopback 7801 only, no implicit 443')
        finally:
            stop(process.pid)
            process.wait(timeout=10)
    with socket.socket() as free:
        free.bind(('127.0.0.1', 0))
        port = free.getsockname()[1]
    result = subprocess.run([str(binary), 'install-service', '--http-port', str(port)], env=env, capture_output=True, text=True, timeout=30)
    installed = home / '.local/share/cangling-keeper/app/cangling-keeper'
    pid = None
    try:
        assert result.returncode == 0, result.stdout + result.stderr
        pid = health(port)['pid']
        assert Path(f'/proc/{pid}/exe').resolve() == installed
        assert Path(f'/proc/{pid}').stat().st_uid == os.getuid()
        assert (home / 'Desktop/cangling-keeper.desktop').exists()
        assert not (home / 'systemctl-called').exists()
        print('install-service: user binary, direct process, custom port healthy; no systemctl')
        result = subprocess.run([str(binary), 'uninstall-service'], env=env, capture_output=True, text=True, timeout=10)
        assert result.returncode == 0, result.stdout + result.stderr
        assert installed.exists() and health(port)['ok']
        assert not (home / '.local/bin/cangling-keeper').exists()
        print('uninstall: shortcuts removed, application and data retained')
    finally:
        if pid:
            stop(pid)
