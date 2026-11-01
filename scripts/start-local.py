#!/usr/bin/env python3
"""Start the original 广记 UI/API as detached local processes."""
import os
from pathlib import Path
import socket
import subprocess
import sys

ROOT = Path(__file__).resolve().parents[1]
LOGS = ROOT / 'logs'
LOGS.mkdir(exist_ok=True)


def listening(port):
    with socket.socket() as sock:
        sock.settimeout(.5)
        return sock.connect_ex(('127.0.0.1', port)) == 0


for name, port, command, cwd in [
    # uv keeps the backend environment in backend/.venv (see backend/pyproject.toml).
    ('backend', 8483, [str(ROOT / 'backend/.venv/bin/python'), 'main.py'], ROOT / 'backend'),
    ('frontend', 3015, ['npm', 'run', 'dev', '--', '--host', '127.0.0.1', '--strictPort'], ROOT / 'guangji_frontend'),
]:
    if listening(port):
        print(f'{name}: port {port} is already in use; left unchanged')
        continue
    with (LOGS / f'{name}.log').open('ab') as log:
        process = subprocess.Popen(command, cwd=cwd, env={**os.environ, 'BACKEND_HOST': '127.0.0.1'},
                                   stdin=subprocess.DEVNULL, stdout=log, stderr=log, start_new_session=True)
    (LOGS / f'{name}.pid').write_text(str(process.pid))
    print(f'{name}: starting, PID {process.pid}; log: {LOGS / (name + ".log")}')
print('广记: http://127.0.0.1:3015/ (allow time for backend startup)')
