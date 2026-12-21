'use strict';

const fs = require('fs');
const path = require('path');
const http = require('http');
const crypto = require('crypto');
const readline = require('readline');
const { spawn } = require('child_process');
const Q = require('kew');
const Config = require('v-conf');
const QobuzQueue = require('./queue');
const SERVICE = 'qobuz_connect';
const defer = fn => {
  const d = Q.defer();
  Promise.resolve().then(fn).then(v => d.resolve(v), e => d.reject(e));
  return d.promise;
};
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));

class QobuzConnect {
  constructor(context) {
    this.context = context;
    this.commandRouter = context.coreCommand;
    this.logger = context.logger;
    this.queue = new QobuzQueue();
    this.enabled = false;
    this.claimed = false;
    this.generation = 0;
    this.state = { service: SERVICE, status: 'pause', title: 'Qobuz Connect', seek: 0 };
  }

  onVolumioStart() {
    return defer(() => {
      this.configFile = this.commandRouter.pluginManager.getConfigurationFile(this.context, 'config.json');
      this.config = new Config();
      this.config.loadFile(this.configFile);
      this.stateDir = path.join(path.dirname(this.configFile), 'receiver');
      this.audioLock = path.join(this.stateDir, 'audio.open');
      fs.mkdirSync(this.stateDir, { recursive: true, mode: 0o700 });
      fs.chmodSync(this.stateDir, 0o700);
    });
  }

  getConfigurationFiles() { return ['config.json']; }

  getUIConfig() {
    return defer(() => {
      const ui = JSON.parse(fs.readFileSync(path.join(__dirname, 'UIConfig.json'), 'utf8'));
      ui.sections[0].content[0].value = this.config.get('name') || 'Volumio';
      return ui;
    });
  }

  saveSettings(data) {
    return defer(async () => {
      const name = typeof data?.name === 'string' ? data.name.trim() : '';
      if (!name || Buffer.byteLength(name) > 63 || /[\x00-\x1f\x7f]/.test(name)) {
        throw new Error('Choisissez un nom de 1 à 63 octets, sans caractères de contrôle.');
      }
      const restart = this.enabled;
      if (restart) await this.onStop();
      this.config.set('name', name);
      if (restart) await this.onStart();
      this.commandRouter.pushToastMessage('success', 'Qobuz Connect', 'Nom enregistré.');
    });
  }

  onStart() {
    return defer(async () => {
      if (this.enabled) return;
      if (!this.config) await this.onVolumioStart();
      if (!Object.prototype.hasOwnProperty.call(this.commandRouter.stateMachine, 'volatileQueueProvider')) {
        throw new Error('Le support de la file native est absent. Réinstallez le plugin puis redémarrez Volumio.');
      }
      fs.accessSync(path.join(__dirname, 'bin/volumio-qobuz-receiver'), fs.constants.X_OK);
      this.enabled = true;
      this.failures = 0;
      this.bridgeToken = crypto.randomBytes(32).toString('hex');
      this.server = http.createServer((request, response) => {
        if (request.method !== 'GET' || request.url !== '/acquire' ||
            request.headers.authorization !== `Bearer ${this.bridgeToken}`) {
          response.writeHead(403).end();
          return;
        }
        this.acquire().then(() => response.writeHead(200).end('OK'), () => response.writeHead(409).end());
      });
      this.server.requestTimeout = 10_000;
      this.server.headersTimeout = 10_000;
      this.server.maxHeadersCount = 20;
      try {
        await new Promise((resolve, reject) => {
          this.server.once('error', reject);
          this.server.listen(0, '127.0.0.1', resolve);
        });
        await this.startReceiver();
      } catch (error) {
        await this.onStop();
        throw error;
      }
    });
  }

  startReceiver() {
    return new Promise((resolve, reject) => {
      if (!this.enabled) return reject(new Error('Récepteur désactivé'));
      this.queue.reset();
      fs.rmSync(this.audioLock, { force: true });
      const binary = path.join(__dirname, 'bin/volumio-qobuz-receiver');
      const child = spawn(binary, [], {
        stdio: ['pipe', 'pipe', 'pipe'],
        env: { ...process.env,
          DATABASE_URL: path.join(this.stateDir, 'data.db'),
          XDG_DATA_HOME: this.stateDir,
          XDG_CONFIG_HOME: this.stateDir,
          QOBUZ_VOLUMIO_CACHE: path.join(this.stateDir, 'cache'),
          QOBUZ_VOLUMIO_AUDIO_LOCK: this.audioLock,
          QOBUZ_VOLUMIO_NAME: this.config.get('name') || 'Volumio',
          QOBUZ_VOLUMIO_BRIDGE_PORT: String(this.server.address().port),
          QOBUZ_VOLUMIO_BRIDGE_TOKEN: this.bridgeToken,
          RUST_LOG: 'error'
        }
      });
      this.child = child;
      let ready = false;
      const timer = setTimeout(() => { child.kill('SIGTERM'); reject(new Error('Le récepteur ne démarre pas')); }, 20_000);
      const lines = readline.createInterface({ input: child.stdout });
      lines.on('line', line => {
        if (this.child !== child || line.length > 4 * 1024 * 1024) return;
        let event;
        try { event = JSON.parse(line); } catch { return; }
        if (event.event === 'ready') {
          ready = true;
          clearTimeout(timer);
          this.logger.info('Qobuz Connect: receiver started');
          resolve();
        } else if (event.event === 'state') {
          this.updateState(event);
        } else if (event.event === 'queue') {
          this.updateQueue(event);
        } else if (event.event === 'notice' || event.event === 'error') {
          // Never forward arbitrary provider responses or bearer credentials.
          if (Date.now() - (this.lastNotice || 0) > 10_000) {
            this.lastNotice = Date.now();
            this.commandRouter.pushToastMessage('warning', 'Qobuz Connect', 'Lecture interrompue. Réessayez depuis Qobuz.');
          }
        }
      });
      // Native dependencies can include provider URLs in diagnostics. Drain
      // stderr without persisting it in Volumio's public journal.
      child.stderr.resume();
      child.stdin.on('error', () => {});
      child.on('error', () => { clearTimeout(timer); reject(new Error('Impossible de lancer le récepteur')); });
      child.on('exit', () => {
        clearTimeout(timer);
        lines.close();
        if (this.child !== child) return;
        this.child = null;
        this.queue.reset();
        fs.rmSync(this.audioLock, { force: true });
        this.release();
        if (!ready) reject(new Error('Le récepteur a quitté pendant le démarrage'));
        if (this.enabled) {
          this.logger.warn('Qobuz Connect: receiver exited; restarting');
          const wait = Math.min(30_000, 1_000 * 2 ** Math.min(this.failures++, 5));
          this.restartTimer = setTimeout(() => {
            this.startReceiver().catch(() => {});
          }, wait);
        }
      });
    });
  }

  mpd() { return this.commandRouter.pluginManager.getPlugin('music_service', 'mpd'); }

  ownsPlayback() {
    const sm = this.commandRouter.stateMachine;
    return this.claimed && sm.isVolatile && sm.volatileService === SERVICE;
  }

  updateQueue(event) {
    if (!this.queue.update(event)) return;
    if (this.ownsPlayback() && !this.waitingForAudio && this.state.uri) {
      this.state = { ...this.state, position: this.queue.position };
      this.commandRouter.servicePushState({ ...this.state }, SERVICE);
      this.publishQueue();
    }
  }

  publishQueue() {
    const sm = this.commandRouter.stateMachine;
    if (!this.claimed || this.waitingForAudio || !sm.isVolatile || sm.volatileService !== SERVICE ||
        this.publishedQueueRevision === this.queue.revision) return;
    this.publishedQueueRevision = this.queue.revision;
    this.commandRouter.volumioPushQueue(this.queue.toVolumioQueue());
  }

  audioStatusPath() {
    const alsa = this.commandRouter.pluginManager.getPlugin('audio_interface', 'alsa_controller');
    const output = String(alsa?.config?.get('outputdevice') ?? '');
    const device = /^(\d+)(?:,(\d+))?$/.exec(output);
    if (!device) throw new Error('La sortie ALSA configurée est indisponible');
    const status = `/proc/asound/card${device[1]}/pcm${device[2] || '0'}p/sub0/status`;
    if (!fs.existsSync(status)) throw new Error('Le périphérique audio est déconnecté');
    return status;
  }

  audioOwner(statusPath) {
    const status = fs.readFileSync(statusPath, 'utf8');
    const thread = /^owner_pid\s*:\s*(\d+)/m.exec(status);
    if (!thread) return null;
    try {
      // ALSA can report a thread ID. Resolve its process before identifying
      // the source which owns the reservation.
      const task = fs.readFileSync(`/proc/${thread[1]}/status`, 'utf8');
      const processId = /^Tgid:\s*(\d+)/m.exec(task)?.[1] || thread[1];
      return fs.readFileSync(`/proc/${processId}/comm`, 'utf8').trim();
    } catch { return null; }
  }

  async releaseAudioHolder(statusPath) {
    // A Connect service can retain its PCM reservation after Volumio has
    // forgotten the active service (for example after a backend restart).
    // Ask that source's controller to yield; never kill another source.
    const owner = this.audioOwner(statusPath);
    const plugins = { soloist: 'soloist_connect', 'launch-soloist.sh': 'soloist_connect',
      'shairport-sync': 'airplay_emulation' };
    const name = plugins[owner];
    if (!name) return;
    const holder = this.commandRouter.pluginManager.getPlugin('music_service', name);
    if (holder && typeof holder.stop === 'function') await holder.stop();
  }

  acquire() {
    if (this.acquiring) return this.acquiring;
    const generation = this.generation;
    this.acquiring = this.acquireAudio(generation).finally(() => { this.acquiring = null; });
    return this.acquiring;
  }

  async acquireAudio(generation) {
    if (!this.enabled || !this.child || this.yielding) throw new Error('Récepteur indisponible');
    if (this.claimed) return;
    const sm = this.commandRouter.stateMachine;
    const mpd = this.mpd();
    try {
      mpd.ignoreUpdate(true);
      await this.commandRouter.volumioStop();
      if (sm.isVolatile && sm.volatileService !== SERVICE) sm.unSetVolatile();
      await mpd.stop();
      const statusPath = this.audioStatusPath();
      await this.releaseAudioHolder(statusPath);
      const deadline = Date.now() + 2_500;
      while (!fs.readFileSync(statusPath, 'utf8').startsWith('closed')) {
        if (Date.now() >= deadline) throw new Error('Sortie audio occupée');
        await delay(25);
      }
      if (!this.enabled || generation !== this.generation) throw new Error('Prise de contrôle annulée');
      mpd.ignoreUpdate(true);
      sm.setConsumeUpdateService(undefined);
      sm.setVolatile({ service: SERVICE, callback: () => this.yieldAudio(), queue: () => this.queue.toVolumioQueue() });
      this.claimed = true;
      this.publishedQueueRevision = null;
      this.waitingForAudio = true;
      this.lastState = null;
      clearTimeout(this.audioStartTimer);
      this.audioStartTimer = setTimeout(() => {
        if (this.waitingForAudio) this.release();
      }, 15_000);
      this.ignoreStopUntil = Date.now() + 1_500;
    } catch (error) {
      if (!sm.isVolatile) mpd.ignoreUpdate(false);
      throw error;
    }
  }

  yieldAudio() {
    // Core invokes volatile callbacks synchronously before opening the next
    // source. SIGUSR1 reaches the helper even while Node waits for ALSA close.
    this.generation++;
    this.claimed = false;
    this.waitingForAudio = false;
    clearTimeout(this.audioStartTimer);
    this.yielding = true;
    if (this.child) {
      this.child.kill('SIGUSR1');
      const deadline = Date.now() + 2_000;
      const sleeper = new Int32Array(new SharedArrayBuffer(4));
      while (fs.existsSync(this.audioLock) && Date.now() < deadline) Atomics.wait(sleeper, 0, 0, 20);
      if (fs.existsSync(this.audioLock)) {
        this.child.kill('SIGKILL');
        // Ensure the process has closed the DAC before core opens another source.
        const killed = Date.now() + 1_000;
        while (Date.now() < killed) {
          try { process.kill(this.child.pid, 0); } catch { break; }
          Atomics.wait(sleeper, 0, 0, 20);
        }
      }
    }
    const sm = this.commandRouter.stateMachine;
    if (sm.isVolatile && sm.volatileService === SERVICE && this.state.uri) {
      this.state = { ...this.state, status: 'pause' };
      this.commandRouter.servicePushState({ ...this.state }, SERVICE);
    }
    this.mpd()?.ignoreUpdate(false);
    this.yielding = false;
  }

  release() {
    if (!this.claimed) return;
    this.claimed = false;
    const sm = this.commandRouter.stateMachine;
    if (sm.isVolatile && sm.volatileService === SERVICE) sm.unSetVolatile();
    if (!sm.isVolatile) this.mpd()?.ignoreUpdate(false);
  }

  updateState(event) {
    if (!this.ownsPlayback() || !this.enabled) return;
    if (event.audio_open) {
      this.waitingForAudio = false;
      clearTimeout(this.audioStartTimer);
    }
    if (this.waitingForAudio) return;
    if (!event.audio_open && event.status === 'pause') { this.release(); return; }
    const track = event.track || {};
    this.state = {
      service: SERVICE, status: event.status === 'play' ? 'play' : 'pause',
      position: this.queue.position, queueLabel: 'Qobuz Connect · Lecture seule',
      title: track.title || 'Qobuz Connect', artist: track.artist_name || '', album: track.album_title || '',
      albumart: track.image || '', uri: track.id ? `qobuz-connect/${track.id}` : '',
      duration: track.duration_seconds || 0, seek: event.position || 0,
      trackType: 'Qobuz', type: 'track', streaming: true,
      samplerate: track.sampling_rate ? `${track.sampling_rate} kHz` : '',
      bitdepth: track.bit_depth ? `${track.bit_depth} bit` : '', channels: 2
    };
    const key = JSON.stringify(this.state);
    if (key !== this.lastState) {
      this.lastState = key;
      this.commandRouter.servicePushState({ ...this.state }, SERVICE);
      this.publishQueue();
    }
  }

  command(command, extra = {}) {
    if (!this.child || !this.enabled) return Q.reject(new Error('Récepteur indisponible'));
    this.child.stdin.write(`${JSON.stringify({ command, ...extra })}\n`);
    return Q.resolve();
  }
  play() { return this.command('play'); }
  pause() { return this.command('pause'); }
  resume() { return this.play(); }
  next() { return this.command('next'); }
  previous() { return this.command('previous'); }
  seek(position) {
    if (!Number.isFinite(position) || position < 0 || position > 86_400_000) return Q.reject(new Error('Position invalide'));
    return this.command('seek', { position: Math.round(position) });
  }
  getState() { return Q.resolve({ ...this.state }); }
  stop() {
    if (Date.now() < (this.ignoreStopUntil || 0)) return Q.resolve();
    return defer(() => {
      const sm = this.commandRouter.stateMachine;
      if (sm.isVolatile && sm.volatileService === SERVICE) sm.unSetVolatile();
      else this.yieldAudio();
    });
  }

  onStop() {
    return defer(async () => {
      this.enabled = false;
      this.generation++;
      clearTimeout(this.restartTimer);
      clearTimeout(this.audioStartTimer);
      const sm = this.commandRouter.stateMachine;
      if (sm.isVolatile && sm.volatileService === SERVICE) sm.unSetVolatile();
      else if (this.claimed) this.yieldAudio();
      const child = this.child;
      if (child) {
        child.kill('SIGTERM');
        await Promise.race([new Promise(resolve => child.once('exit', resolve)), delay(2_000)]);
        if (this.child === child) child.kill('SIGKILL');
      }
      if (this.server) {
        this.server.closeAllConnections();
        await new Promise(resolve => this.server.close(resolve));
        this.server = null;
      }
      this.queue.reset();
    });
  }
}

module.exports = QobuzConnect;
