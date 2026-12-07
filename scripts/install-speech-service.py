#!/usr/bin/env python3
"""Install the already-provisioned self-hosted CPU ASR as a user systemd service."""
import argparse
from pathlib import Path
import shutil
import subprocess
p=argparse.ArgumentParser(description=__doc__)
p.add_argument('--install-dir',type=Path,default=Path.home()/'.local/share/cn.cangling.keeper/integrations/speech')
p.add_argument('--model',default='small',help='Whisper size or predownloaded model directory')
a=p.parse_args();root=a.install_dir.absolute();python=root/'.venv/bin/python'
assert python.is_file(),'Create .venv and install integrations/speech/requirements.txt first'
subprocess.run([str(python),'-c','import faster_whisper,fastapi,uvicorn'],check=True)
shutil.copy2(Path(__file__).resolve().parents[1]/'integrations/speech/server.py',root/'server.py')
def quoted(value):
 value=str(value)
 if any(c in value for c in '\n\r\0'):raise ValueError('Invalid service value')
 return '"'+value.replace('\\','\\\\').replace('"','\\"').replace('%','%%')+'"'
unit=Path.home()/'.config/systemd/user/keeper-speech.service';unit.parent.mkdir(parents=True,exist_ok=True)
unit.write_text('[Unit]\nDescription=Keeper self-hosted speech transcription\nAfter=network-online.target\n\n[Service]\nType=simple\nExecStart='+quoted(python)+' '+quoted(root/'server.py')+'\nEnvironment='+quoted('KEEPER_ASR_MODEL='+a.model)+'\nEnvironment=KEEPER_ASR_DEVICE=cpu\nEnvironment=KEEPER_ASR_COMPUTE=int8\nEnvironment=KEEPER_ASR_PORT=8179\nEnvironment=HF_HUB_OFFLINE=1\nRestart=on-failure\nRestartSec=5\nNoNewPrivileges=true\nPrivateTmp=true\n\n[Install]\nWantedBy=default.target\n')
subprocess.run(['systemctl','--user','daemon-reload'],check=True)
subprocess.run(['systemctl','--user','enable','--now','keeper-speech.service'],check=True)
print('Installed',unit,'(127.0.0.1:8179; predownload model required)')
