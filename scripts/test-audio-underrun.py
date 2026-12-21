#!/usr/bin/env python3
"""Silent ALSA regression test on the Pi, with a forced 500 ms process stall.

Usage: python3 scripts/test-audio-underrun.py /path/to/audio-underrun-probe
Stop playback first: this test briefly opens the configured ALSA output.
"""
import json
import select
import signal
import subprocess
import sys
import time

if len(sys.argv) != 2:
    raise SystemExit('Supply the path to the audio-underrun-probe executable')
process = subprocess.Popen([sys.argv[1]], stdout=subprocess.PIPE, stderr=subprocess.PIPE, text=True)
try:
    if not select.select([process.stdout], [], [], 5)[0] or process.stdout.readline().strip() != 'READY':
        raise RuntimeError('Audio probe failed to open ALSA')
    time.sleep(0.6)
    process.send_signal(signal.SIGSTOP)
    time.sleep(0.5)
    process.send_signal(signal.SIGCONT)
    output, errors = process.communicate(timeout=8)
    result = json.loads(output.strip())
    result['success'] = process.returncode == 0
    print(json.dumps(result))
    if errors:
        print(errors.strip(), file=sys.stderr)
    if process.returncode:
        raise SystemExit(process.returncode)
finally:
    if process.poll() is None:
        process.kill()
        process.wait()
