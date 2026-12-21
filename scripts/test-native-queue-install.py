#!/usr/bin/env python3
"""Validate installation, native behavior and rollback on a stock Volumio copy.

Usage: python3 scripts/test-native-queue-install.py .build/volumio-original
The copy must contain the three stock files and their referenced app JS bundle.
"""
import importlib.util
import re
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile

PROJECT = Path(__file__).resolve().parent.parent
spec = importlib.util.spec_from_file_location('queue_support', PROJECT/'queue-support.py')
support = importlib.util.module_from_spec(spec)
spec.loader.exec_module(support)
if len(sys.argv) != 2:
    raise SystemExit('Supply a stock Volumio filesystem copy')

with tempfile.TemporaryDirectory(prefix='volumio-native-queue-test-') as directory:
    root = Path(directory)/'root'
    stock = Path(sys.argv[1])
    targets = support.TARGETS + ([support.ARTWORK_INDEX] if (stock/support.ARTWORK_INDEX).exists() else [])
    for name in targets:
        target = root/name
        target.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(stock/name, target)
    index = (stock/'volumio/http/www/index.html').read_text()
    bundles = re.findall(r'<script src="(scripts/app-[^"/]+\.js)"></script>', index)
    assert len(bundles) == 1, 'Supply an unpatched Volumio frontend'
    bundle = Path('volumio/http/www')/bundles[0]
    (root/bundle).parent.mkdir(parents=True, exist_ok=True)
    shutil.copy2(stock/bundle, root/bundle)
    if support.ARTWORK_INDEX in targets:
        artwork = (stock/support.ARTWORK_INDEX).read_text()
        bundles = re.findall(r'<script[^>]+src="(/assets/index-[^"/]+\.js)"', artwork)
        assert len(bundles) == 1
        bundle = Path(support.ARTWORK_INDEX).parent/bundles[0].lstrip('/')
        (root/bundle).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(stock/bundle, root/bundle)
    original = {name:(root/name).read_bytes() for name in targets}
    support.install(root)
    installed = {name:(root/name).read_bytes() for name in targets}
    support.install(root)
    assert installed == {name:(root/name).read_bytes() for name in targets}
    subprocess.run(['node', str(PROJECT/'scripts/test-native-queue.js'), str(root)], check=True)
    if support.ARTWORK_INDEX in targets:
        subprocess.run(['node', str(PROJECT/'scripts/test-artwork-queue.js'), str(root)], check=True)
    changed = root/support.TARGETS[1]
    changed.write_bytes(changed.read_bytes()+b'\n// An unrelated user modification\n')
    before = {name:(root/name).read_bytes() for name in targets}
    try:
        support.restore(root)
        raise AssertionError('Modified Volumio files must not be overwritten')
    except RuntimeError:
        pass
    assert before == {name:(root/name).read_bytes() for name in targets}
    changed.write_bytes(installed[support.TARGETS[1]])
    support.restore(root)
    assert original == {name:(root/name).read_bytes() for name in targets}
    assert not (root/support.BACKUP).exists()
    if support.ARTWORK_INDEX in targets:
        support.install(root)
        updated_theme = b'<html><head></head><body>New interface from its owner</body></html>'
        (root/support.ARTWORK_INDEX).write_bytes(updated_theme)
        support.restore(root)
        assert (root/support.ARTWORK_INDEX).read_bytes() == updated_theme
        for name in support.TARGETS:
            assert (root/name).read_bytes() == original[name]
        (root/support.ARTWORK_INDEX).write_bytes(original[support.ARTWORK_INDEX])
    changed.write_bytes(original[support.TARGETS[1]].replace(b'prototype.volumioPlay', b'prototype.incompatiblePlay', 1))
    before = {name:(root/name).read_bytes() for name in targets}
    try:
        support.install(root)
        raise AssertionError('Incompatible Volumio must not be patched')
    except RuntimeError:
        pass
    assert before == {name:(root/name).read_bytes() for name in targets}
    print('Native queue installer: idempotence, guarded rollback, full restoration and incompatible-version safety passed')
