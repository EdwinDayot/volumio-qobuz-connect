#!/usr/bin/env python3
"""Apply the armhf ALSA buffer-limit fix to the pinned CPAL source."""
import hashlib
import pathlib
import shutil
import subprocess
import tarfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORKSPACE = ROOT / '.build/qobine'
DEST = WORKSPACE / 'volumio-cpal'
if not DEST.exists():
    archive = ROOT / '.build/cpal-0.17.3.crate'
    subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                    'https://crates.io/api/v1/crates/cpal/0.17.3/download', '-o', str(archive)], check=True)
    assert hashlib.sha256(archive.read_bytes()).hexdigest() == 'd8942da362c0f0d895d7cac616263f2f9424edc5687364dfd1d25ef7eba506d7'
    with tarfile.open(archive) as source:
        source.extractall(ROOT / '.build', filter='data')
    shutil.move(str(ROOT / '.build/cpal-0.17.3'), DEST)

target = DEST / 'src/host/alsa/mod.rs'
before = '''    let max_buf = hw_params
        .get_buffer_size_max()
        .map(clamp_frame_count)
        .unwrap_or(FrameCount::MAX);'''
after = '''    // ALSA's unsigned frame maximum can exceed i32::MAX on armhf (the
    // plug PCM reports 0xfffffffe). alsa-rs exposes it through signed Frames.
    // A wrapped negative upper limit is unbounded, not a one-frame maximum.
    let max_buf = hw_params
        .get_buffer_size_max()
        .map(|frames| FrameCount::try_from(frames).unwrap_or(FrameCount::MAX))
        .unwrap_or(FrameCount::MAX);'''
text = target.read_text()
if after not in text:
    assert text.count(before) == 1, 'CPAL buffer conversion changed upstream'
    target.write_text(text.replace(before, after, 1))

manifest = WORKSPACE / 'Cargo.toml'
text = manifest.read_text()
patch = '\n[patch.crates-io]\ncpal = { path = "volumio-cpal" }\n'
if patch not in text:
    assert '[patch.crates-io]' not in text
    manifest.write_text(text + patch)
print('Prepared CPAL armhf ALSA buffer correction')
