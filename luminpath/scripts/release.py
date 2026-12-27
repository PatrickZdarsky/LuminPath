"""Prepare the next Home Assistant store update without publishing it."""
import json
import re
import subprocess
import sys
from pathlib import Path

root = Path(__file__).resolve().parents[1]
manifest = root / 'config.yaml'
version = json.loads((root / 'package.json').read_text())['version']
next_version = sys.argv[1] if len(sys.argv) == 2 else ''
if not re.fullmatch(r'(0|[1-9]\d*)(\.(0|[1-9]\d*)){2}', next_version):
    raise SystemExit('Specify a version such as 0.2.1')
if tuple(map(int, next_version.split('.'))) <= tuple(map(int, version.split('.'))):
    raise SystemExit('Version must increase')
old = f'version: "{version}"'
config = manifest.read_text()
if old not in config:
    raise SystemExit('App and npm versions differ')
subprocess.run(['npm', 'version', next_version, '--no-git-tag-version'], cwd=root, check=True)
manifest.write_text(config.replace(old, f'version: "{next_version}"'))
subprocess.run(['npm', 'test'], cwd=root, check=True)
