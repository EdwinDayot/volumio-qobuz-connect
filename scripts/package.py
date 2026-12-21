#!/usr/bin/env python3
"""Package the receiver and its exact local source adaptations."""
import hashlib
import json
from pathlib import Path
import shutil
import tarfile
import zipfile

def source_filter(info):
    return None if '__pycache__' in Path(info.name).parts or info.name.endswith('.pyc') else info

ROOT = Path(__file__).resolve().parent.parent
ARTIFACTS = ROOT / 'artifacts'
ARTIFACTS.mkdir(exist_ok=True)
VERSION = json.loads((ROOT / 'package.json').read_text())['version']
STAGE = ROOT / '.build/plugin'
if STAGE.exists():
    shutil.rmtree(STAGE)
STAGE.mkdir(parents=True)
FILES = ['index.js', 'queue.js', 'queue-support.py', 'config.json', 'UIConfig.json', 'package.json',
         'package-lock.json', 'install.sh', 'uninstall.sh', 'LICENSE', 'README.md', 'VERIFICATION.md']
for name in FILES:
    shutil.copy2(ROOT / name, STAGE / name)
shutil.copytree(ROOT / 'node_modules', STAGE / 'node_modules', dirs_exist_ok=True)
(STAGE / 'bin').mkdir(exist_ok=True)
shutil.copy2(ROOT / 'bin/volumio-qobuz-receiver', STAGE / 'bin/volumio-qobuz-receiver')

with zipfile.ZipFile(ARTIFACTS / f'qobuz_connect-{VERSION}-armhf.zip', 'w', zipfile.ZIP_DEFLATED) as archive:
    for file in sorted(STAGE.rglob('*')):
        if file.is_file():
            archive.write(file, file.relative_to(STAGE))

with tarfile.open(ARTIFACTS / f'qobuz_connect-{VERSION}-sources.tar.gz', 'w:gz') as archive:
    for name in FILES + ['native', 'scripts', 'test']:
        archive.add(ROOT / name, arcname='volumio-qobuz-connect/' + name, filter=source_filter)
    source = ROOT / '.build/qobine'
    for file in sorted(source.rglob('*')):
        if any(part in ['.git', 'target', '__pycache__'] for part in file.relative_to(source).parts):
            continue
        if file.is_file():
            archive.add(file, arcname='volumio-qobuz-connect/upstream/qobine/' + str(file.relative_to(source)), recursive=False)

checksums = {file.name: hashlib.sha256(file.read_bytes()).hexdigest()
             for file in ARTIFACTS.iterdir() if file.suffix in ['.zip', '.gz']}
(ARTIFACTS / 'SHA256SUMS.json').write_text(json.dumps(checksums, indent=2) + '\n')
print('Created:', ', '.join(checksums))
