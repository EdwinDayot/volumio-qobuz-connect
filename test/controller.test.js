'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const Controller = require('../index');

function fixture(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'qobuz-connect-test-'));
  const calls = [];
  const sm = { isVolatile: false, volatileService: undefined,
    setConsumeUpdateService: () => {},
    setVolatile(data) { calls.push('claim'); this.isVolatile = true; this.volatileService = data.service; this.callback = data.callback; },
    unSetVolatile() { const cb = this.callback; this.callback = null; cb?.(); this.isVolatile = false; this.volatileService = undefined; }
  };
  const mpd = { ignoreUpdate: value => calls.push(`ignore:${value}`), stop: async () => { calls.push('mpd:stop'); } };
  const router = { stateMachine: sm,
    pluginManager: { getPlugin: category => category === 'music_service' ? mpd : null },
    volumioStop: async () => { calls.push('stop:previous'); },
    servicePushState: state => calls.push({ ...state }),
    volumioPushQueue: queue => calls.push({ queue }), pushToastMessage: () => {} };
  const plugin = new Controller({ coreCommand: router, logger: { info() {}, warn() {} } });
  const audioStatus = path.join(directory, 'alsa.status');
  fs.writeFileSync(audioStatus, 'closed\n');
  plugin.audioStatusPath = () => audioStatus;
  plugin.audioLock = path.join(directory, 'audio.open');
  plugin.enabled = true;
  plugin.child = { kill: signal => { calls.push(signal); fs.rmSync(plugin.audioLock, { force: true }); }, stdin: { write: data => calls.push(data) } };
  t.after(() => { clearTimeout(plugin.audioStartTimer); fs.rmSync(directory, { recursive: true, force: true }); });
  return { plugin, calls, sm, router };
}

test('previous source is stopped before Volumio grants ALSA ownership', async t => {
  const { plugin, calls, sm } = fixture(t);
  await plugin.acquire();
  assert.deepEqual(calls.slice(0, 5), ['ignore:true', 'stop:previous', 'mpd:stop', 'ignore:true', 'claim']);
  assert.equal(sm.volatileService, 'qobuz_connect');
  assert.equal(plugin.claimed, true);
});

test('Volumio card,device identifiers resolve to the selected PCM', t => {
  const { plugin, router } = fixture(t);
  router.pluginManager.getPlugin = () => ({ config: { get: () => '4,0' } });
  const realExists = fs.existsSync;
  fs.existsSync = value => value === '/proc/asound/card4/pcm0p/sub0/status' || realExists(value);
  try {
    assert.equal(Controller.prototype.audioStatusPath.call(plugin), '/proc/asound/card4/pcm0p/sub0/status');
  } finally { fs.existsSync = realExists; }
});

test('a Spotify reservation is yielded even when Volumio has no volatile source', async t => {
  const { plugin, router, calls } = fixture(t);
  fs.writeFileSync(plugin.audioStatusPath(), 'state: RUNNING\nowner_pid: 123\n');
  const getPlugin = router.pluginManager.getPlugin;
  plugin.audioOwner = () => 'soloist';
  router.pluginManager.getPlugin = (category, name) => name === 'soloist_connect'
    ? { stop: async () => {
      calls.push('soloist:yield');
      fs.writeFileSync(plugin.audioStatusPath(), 'closed\n');
    } } : getPlugin(category, name);
  await plugin.acquire();
  assert.ok(calls.indexOf('soloist:yield') < calls.indexOf('claim'));
});

test('a delayed takeover cannot claim audio after the plugin was disabled', async t => {
  const { plugin, router, calls } = fixture(t);
  let unblock;
  router.volumioStop = () => new Promise(resolve => { unblock = resolve; });
  const pending = plugin.acquire();
  plugin.enabled = false;
  plugin.generation++;
  unblock();
  await assert.rejects(pending, /annulée/);
  assert.equal(calls.includes('claim'), false);
});

test('initial paused status cannot revoke an outstanding ALSA grant', async t => {
  const { plugin, sm } = fixture(t);
  await plugin.acquire();
  plugin.updateState({ status: 'pause', audio_open: false });
  assert.equal(sm.isVolatile, true);
  plugin.updateState({ status: 'play', audio_open: true, track: { title: 'Test', id: 42 } });
  assert.equal(plugin.waitingForAudio, false);
  assert.equal(plugin.state.title, 'Test');
});

test('idle discovery never interrupts a different source', t => {
  const { plugin, calls } = fixture(t);
  plugin.updateState({ status: 'pause', audio_open: false });
  assert.deepEqual(calls, []);
});

test('source switch synchronously releases the DAC before core continues', async t => {
  const { plugin, sm, calls } = fixture(t);
  await plugin.acquire();
  fs.writeFileSync(plugin.audioLock, 'open');
  sm.unSetVolatile();
  assert.equal(fs.existsSync(plugin.audioLock), false);
  assert.equal(plugin.claimed, false);
  assert.equal(sm.isVolatile, false);
  assert.equal(calls.includes('SIGUSR1'), true);
});

test('stop clears volatile mode without clearing the existing Volumio queue', async t => {
  const { plugin, sm, calls } = fixture(t);
  await plugin.acquire();
  plugin.state = { service: 'qobuz_connect', status: 'play', uri: 'qobuz-connect/42' };
  plugin.ignoreStopUntil = 0;
  await plugin.stop();
  assert.equal(sm.isVolatile, false);
  assert.ok(calls.some(value => value?.service === 'qobuz_connect' && value.status === 'pause'));
});

test('settings reject names that cannot fit an mDNS instance', async t => {
  const { plugin } = fixture(t);
  await assert.rejects(Promise.resolve(plugin.saveSettings({ name: '\n' })), /Choisissez/);
  await assert.rejects(Promise.resolve(plugin.saveSettings({ name: 'é'.repeat(32) })), /Choisissez/);
});

test('invalid seek is rejected instead of sent to the receiver', async t => {
  const { plugin, calls } = fixture(t);
  await assert.rejects(Promise.resolve(plugin.seek(-1)), /Position/);
  assert.deepEqual(calls, []);
});

test('Volumio volatile playback uses play, while queue playback can use resume', async t => {
  const { plugin, calls } = fixture(t);
  await plugin.play();
  await plugin.resume();
  assert.deepEqual(calls.map(line => JSON.parse(line)), [{ command: 'play' }, { command: 'play' }]);
});

test('Qobuz snapshots update the native queue and selected position only during ownership', async t => {
  const { plugin, calls } = fixture(t);
  const song = id => ({ id: String(id), title: 'Track '+id, artist:'Artist', album:'Album', duration:120, albumart:'' });
  plugin.updateQueue({ revision:1, available:true, items:[song(1),song(2)], current_id:'2' });
  assert.deepEqual(calls, []);
  await plugin.acquire();
  plugin.updateState({ status:'play', audio_open:true, track:{id:42,title:'Track 2'} });
  assert.equal(plugin.state.position, 1);
  assert.equal(calls.filter(item => item?.queue).at(-1).queue.length, 2);
  plugin.updateQueue({ revision:2, available:true, items:[song(2)], current_id:'2' });
  assert.equal(plugin.state.position, 0);
  assert.equal(calls.filter(item => item?.queue).at(-1).queue.length, 1);
});

test('late native events cannot take over another volatile service', async t => {
  const { plugin, calls, sm } = fixture(t);
  await plugin.acquire();
  sm.volatileService = 'soloist_connect';
  calls.length = 0;
  plugin.updateQueue({ revision:1, available:true, items:[], current_id:null });
  plugin.updateState({ status:'play', audio_open:true, track:{id:42,title:'Late update'} });
  assert.deepEqual(calls, []);
});
