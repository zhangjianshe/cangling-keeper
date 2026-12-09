#!/usr/bin/env python3
"""User-local installation and direct launch; no service manager required."""
import argparse
import os
from pathlib import Path
import pwd
import shutil
import subprocess
import sys
import tempfile
import json
import time
import urllib.request


def main():
    parser = argparse.ArgumentParser(description='安装用户级快捷方式并直接启动 Keeper，不使用 systemd')
    parser.add_argument('binary', help=argparse.SUPPRESS)
    parser.add_argument('--http-port', type=int, default=7801)
    parser.add_argument('--https-port', type=int, default=None)
    parser.add_argument('--check', action='store_true', help='仅预检，不安装或启动')
    parser.add_argument('--uninstall', action='store_true', help=argparse.SUPPRESS)
    args = parser.parse_args()
    for port in (args.http_port, args.https_port):
        if port is not None and not 1 <= port <= 65535:
            parser.error('端口范围为 1–65535')
    if args.http_port == args.https_port:
        parser.error('HTTP 和 HTTPS 端口不能相同')
    # sudo compatibility: all files and the process belong to the invoking user.
    if os.geteuid() == 0:
        user = os.environ.get('SUDO_USER')
        if not user or pwd.getpwnam(user).pw_uid == 0:
            parser.error('请以普通用户运行，安装不需要 sudo')
        account = pwd.getpwnam(user)
        os.initgroups(user, account.pw_gid)
        os.setgid(account.pw_gid)
        os.setuid(account.pw_uid)
        os.environ['HOME'] = account.pw_dir
        for key in ('XDG_DATA_HOME', 'XDG_CONFIG_HOME', 'XDG_CACHE_HOME', 'XDG_RUNTIME_DIR'):
            os.environ.pop(key, None)
    home = Path.home()
    app = home / '.local/share/cangling-keeper/app/cangling-keeper'
    command = home / '.local/bin/cangling-keeper'
    launcher = home / '.local/bin/cangling-keeper-local'
    binary = Path(args.binary).resolve(strict=True)
    if not binary.is_file() or not os.access(binary, os.X_OK):
        parser.error('源程序不可执行')
    if args.check and args.uninstall:
        print('将移除用户快捷方式和命令入口，保留程序、运行进程及用户数据；未修改文件。')
        return
    if args.check:
        print(f'预检通过：程序 {app}；HTTP {args.http_port}；HTTPS {args.https_port or "关闭"}；直接启动，不创建 systemd 服务。未修改文件。')
        return
    if args.uninstall:
        # Never delete a custom desktop: resolve it using the same helper as installation.
        try:
            desktop = Path(subprocess.check_output(['xdg-user-dir', 'DESKTOP'], text=True).strip())
            if not desktop.is_absolute():
                raise ValueError('invalid desktop')
        except (OSError, subprocess.SubprocessError, ValueError):
            desktop = home / 'Desktop'
        for path in (launcher, home / '.local/share/applications/cangling-keeper.desktop', desktop / 'cangling-keeper.desktop'):
            path.unlink(missing_ok=True)
        if command.is_symlink() and command.resolve() == app:
            command.unlink()
        print('已移除用户快捷方式和命令入口；运行中的应用、程序和用户数据保留。')
        return
    if (command.exists() or command.is_symlink()) and (not command.is_symlink() or command.resolve() != app):
        parser.error(f'命令入口不是本安装器的链接：{command}')
    app.parent.mkdir(parents=True, exist_ok=True)
    if binary != app.resolve():
        if app.exists() and binary.read_bytes() != app.read_bytes():
            for entry in Path('/proc').iterdir():
                if not entry.name.isdigit():
                    continue
                try:
                    if (entry / 'exe').resolve(strict=True) == app.resolve():
                        parser.error('已安装的 Keeper 正在运行，请先关闭应用再重新安装')
                except (OSError, RuntimeError):
                    pass
        with tempfile.NamedTemporaryFile(dir=app.parent, delete=False) as tmp:
            temporary = Path(tmp.name)
        try:
            shutil.copyfile(binary, temporary)
            temporary.chmod(0o755)
            if app.exists():
                shutil.copy2(app, app.with_suffix('.previous'))
            temporary.replace(app)
        finally:
            temporary.unlink(missing_ok=True)
    command.parent.mkdir(parents=True, exist_ok=True)
    if command.exists() and not command.is_symlink():
        parser.error(f'命令入口已存在且不是链接：{command}')
    command.unlink(missing_ok=True)
    command.symlink_to(app)
    script = os.environ['KEEPER_DESKTOP_INSTALL_SCRIPT']
    env = dict(os.environ, KEEPER_DESKTOP_DIRECT_BINARY=str(app), KEEPER_DESKTOP_HTTPS_PORT=str(args.https_port or ''))
    subprocess.run(['python3', '-c', script, str(args.http_port)], env=env, check=True)
    # The launcher execs the binary and retains the actual process PID.
    log = home / '.local/state/cangling-keeper/launcher.log'
    log.parent.mkdir(parents=True, exist_ok=True)
    with log.open('ab') as output:
        process = subprocess.Popen([str(launcher)], stdin=subprocess.DEVNULL, stdout=output, stderr=output, start_new_session=True, cwd=app.parent)
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({}))
    deadline = time.monotonic() + 8
    while time.monotonic() < deadline:
        status = process.poll()
        if status is not None and status != 0:
            break
        try:
            with opener.open(f'http://127.0.0.1:{args.http_port}/api/health', timeout=0.5) as response:
                health = json.load(response)
            if health.get('ok') is True and health.get('version'):
                print(f'Keeper 已就绪：http://127.0.0.1:{args.http_port}；直接启动，无 systemd；启动日志：{log}')
                return
        except (OSError, ValueError):
            pass
        time.sleep(0.1)
    parser.error(f'应用未在指定端口就绪；若旧实例仍在其他端口运行，请先关闭它。查看 {log}')


if __name__ == '__main__':
    main()
