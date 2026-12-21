#!/usr/bin/env python3
"""Prepare a pinned upstream receiver; never modify Cargo's shared checkout."""
import pathlib, shutil, subprocess, sys
ROOT = pathlib.Path(__file__).resolve().parent.parent
DEST = ROOT / '.build' / 'qobine'
REV = '4ef5284d75226358e7b7dc02c46efb43e9d465fb'
if not DEST.exists():
    DEST.parent.mkdir(exist_ok=True)
    source = sys.argv[1] if len(sys.argv) > 1 else 'https://github.com/SofusA/qobine.git'
    subprocess.run(['git', 'clone', '--no-hardlinks', '--no-checkout', source, str(DEST)], check=True)
subprocess.run(['git', '-C', str(DEST), 'checkout', '--force', '--detach', REV], check=True)
assert subprocess.check_output(['git', '-C', str(DEST), 'rev-parse', 'HEAD'], text=True).strip() == REV

def replace(path, before, after):
    target = DEST / path
    text = target.read_text()
    assert text.count(before) == 1, (path, 'upstream changed')
    target.write_text(text.replace(before, after, 1))

# Session-based playback uses delegated credentials. It does not need an app
# secret, web-player bundle inspection, or a password stored on the receiver.
replace('player-module/src/client.rs', 'Ok(self.secrets().await?.app_id)', 'Ok("798273057".to_owned())')
target = DEST / 'player-module/src/client.rs'
text = target.read_text()
start = text.index('        let secrets = self.secrets().await?;', text.index('    async fn init_client'))
end = text.index('\n    async fn get_client', start)
target.write_text(text[:start] + '''        Ok(QobuzClient::new_session(token, credentials.user_id, &self.app_id().await?)?)
    }
''' + text[end:])

replace('player-module/src/lib.rs', 'mod sink;', 'mod sink;\npub mod volumio_audio;')
replace('player-module/src/sink.rs', '            let mut mixer = if let Some(preferred_device_name)', '            crate::volumio_audio::acquire()?;\n            let mut mixer = if let Some(preferred_device_name)')
replace('player-module/src/sink.rs', '''            let mut mixer = if let Some(preferred_device_name) = self.preferred_device_id.as_deref()
            {
                silence_stderr(|| open_preferred_stream(sample_rate, preferred_device_name))?
            } else {
                open_default_stream(sample_rate)?
            };''', '''            let mut mixer = rodio::DeviceSinkBuilder::from_default_device()?
                .with_sample_rate(sample_rate)
                .with_buffer_size(rodio::cpal::BufferSize::Fixed(4096))
                .open_stream()?;''')
replace('player-module/src/sink.rs', '            mixer.log_on_drop(false);', '            mixer.log_on_drop(false);\n            crate::volumio_audio::opened()?;')
replace('player-module/src/sink.rs', '        self.playback = None;', '        self.playback = None;\n        crate::volumio_audio::released();')
shutil.copy2(ROOT / 'native/src/volumio_audio.rs', DEST / 'player-module/src/volumio_audio.rs')
shutil.copytree(ROOT / 'native', DEST / 'volumio-bridge', dirs_exist_ok=True)
replace('Cargo.toml', 'members = [', 'members = [\n  "volumio-bridge",')
# Rustls handles TLS; avoid an unnecessary target OpenSSL dependency.
replace('Cargo.toml', 'reqwest = { version = "0.12", features', 'reqwest = { version = "0.12", default-features = false, features')
print('Native receiver prepared at', DEST)
subprocess.run([sys.executable, str(ROOT / 'scripts/prepare-audio.py')], check=True)
