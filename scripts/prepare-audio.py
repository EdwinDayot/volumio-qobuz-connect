#!/usr/bin/env python3
"""Apply the armhf buffer, timestamp and ALSA XRUN fixes to pinned CPAL."""
import hashlib
import pathlib
import shutil
import subprocess
import tarfile

ROOT = pathlib.Path(__file__).resolve().parent.parent
WORKSPACE = ROOT / '.build/qobine'
DEST = WORKSPACE / 'volumio-cpal'
archive = ROOT / '.build/cpal-0.17.3.crate'
if not archive.exists():
    subprocess.run(['curl', '--fail', '--location', '--silent', '--show-error',
                    'https://crates.io/api/v1/crates/cpal/0.17.3/download', '-o', str(archive)], check=True)
assert hashlib.sha256(archive.read_bytes()).hexdigest() == 'd8942da362c0f0d895d7cac616263f2f9424edc5687364dfd1d25ef7eba506d7'
if not DEST.exists():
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
with tarfile.open(archive) as source:
    original = source.extractfile('cpal-0.17.3/src/host/alsa/mod.rs')
    assert original is not None
    text = original.read().decode()
assert text.count(before) == 1, 'CPAL buffer conversion changed upstream'
text = text.replace(before, after, 1)

# Query ALSA status and avail before interpreting POLLERR. An exhausted buffer
# reports POLLERR; avail() supplies EPIPE and reaches CPAL's existing XRun
# prepare/restart path. Rejecting POLLERR first made that path unreachable.
function = text.index('fn poll_descriptors_and_prepare_buffer(')
start = text.index('    if revents.contains(alsa::poll::Flags::ERR) {', function)
queries = text.index('    let status = stream.channel.status()?;', start)
end = text.index('    let delay_frames = match status.get_delay()', queries)
assert 'Err(err) if err.errno() == libc::EPIPE' in text[queries:end]
text = text[:start] + text[queries:end] + text[start:queries] + text[end:]
# After prepare(), some ALSA plugin descriptors still report POLLERR until
# their first write. A prepared PCM with enough available frames can be primed;
# retaining the period-size check below prevents writes without buffer space.
function = text.index('fn poll_descriptors_and_prepare_buffer(')
start = text.index('    if revents.contains(alsa::poll::Flags::ERR) {', function)
text = text[:start] + text[start:].replace(
    '    if revents.contains(alsa::poll::Flags::ERR) {',
    '''    let prepared = revents.contains(alsa::poll::Flags::ERR)
        && stream.channel.state() == alsa::pcm::State::Prepared;
    if revents.contains(alsa::poll::Flags::ERR) && !prepared {''', 1)
start = text.index('    // Check if data is ready for processing', function)
text = text[:start] + text[start:].replace(
    '    if !revents.contains(alsa::poll::Flags::IN) && !revents.contains(alsa::poll::Flags::OUT) {',
    '    if !revents.contains(alsa::poll::Flags::IN) && !revents.contains(alsa::poll::Flags::OUT) && !prepared {', 1)

# libc timespec fields are 32-bit on armhf. Widen BEFORE multiplying seconds:
# widening the already-overflowed result made valid monotonic times negative.
before = '''    let nanos = ts.tv_sec * 1_000_000_000 + ts.tv_nsec;
    #[cfg(target_pointer_width = "64")]
    return nanos;
    #[cfg(not(target_pointer_width = "64"))]
    return nanos.into();'''
after = '''    i64::from(ts.tv_sec) * 1_000_000_000 + i64::from(ts.tv_nsec)'''
assert text.count(before) == 1, 'CPAL timestamp conversion changed upstream'
text = text.replace(before, after, 1)
text += '''
#[cfg(test)]
mod volumio_armhf_regressions {
    use super::*;
    #[test]
    fn monotonic_timestamps_are_widened_before_arithmetic() {
        let ts = libc::timespec { tv_sec: 18_000, tv_nsec: 999_999_999 };
        assert_eq!(timespec_to_nanos(ts), 18_000_999_999_999);
        let start = libc::timespec { tv_sec: 17_880, tv_nsec: 500_000_000 };
        assert_eq!(timespec_diff_nanos(ts, start), 120_499_999_999);
    }
}
'''
target.write_text(text)

manifest = WORKSPACE / 'Cargo.toml'
text = manifest.read_text()
patch = '\n[patch.crates-io]\ncpal = { path = "volumio-cpal" }\n'
if patch not in text:
    assert '[patch.crates-io]' not in text
    text += patch
manifest.write_text(text)
print('Prepared CPAL armhf buffer limits, monotonic timestamps and ALSA recovery')
