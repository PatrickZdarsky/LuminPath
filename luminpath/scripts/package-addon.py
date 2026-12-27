#!/usr/bin/env python3
"""Create a local-installable HA app and Git-repository source ZIP."""
import json
from pathlib import Path
from zipfile import ZipFile, ZIP_DEFLATED

root = Path(__file__).resolve().parents[1]
version = json.loads((root / 'package.json').read_text())['version']
if f'version: "{version}"' not in (root / 'config.yaml').read_text():
    raise SystemExit('package.json and config.yaml versions must match')
dist = root / 'dist'
dist.mkdir(exist_ok=True)
archive = dist / f'luminpath-ha-addon-{version}.zip'
files = ['config.yaml', 'Dockerfile', 'run.sh', '.dockerignore',
         'package.json', 'package-lock.json', 'server.js', 'index.html', 'style.css',
         'README.md', 'DOCS.md', 'CHANGELOG.md', 'icon.png', 'logo.png']
with ZipFile(archive, 'w', compression=ZIP_DEFLATED) as output:
    for name in ['repository.yaml', 'README.md']:
        output.write(root.parent / name, name)
    output.write(root.parent / '.gitignore', 'luminpath/.gitignore')
    for name in files:
        output.write(root / name, f'luminpath/{name}')
    for directory in ['backend', 'src', 'docs', 'tests', 'scripts']:
        for path in sorted((root / directory).rglob('*')):
            if path.is_file() and '__pycache__' not in path.parts:
                output.write(path, f'luminpath/{path.relative_to(root)}')
print(archive)
