'use strict';

const SOURCE = 'qobuz_connect';

function cover(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && url.hostname === 'static.qobuz.com' && !url.username && !url.password ? url.href : '';
  } catch { return ''; }
}

class QobuzQueue {
  constructor() { this.reset(); }

  reset() {
    this.revision = -1;
    this.available = false;
    this.items = [];
    this.currentId = null;
  }

  update(event) {
    if (!Number.isSafeInteger(event.revision) || event.revision < 0 || event.revision <= this.revision ||
        typeof event.available !== 'boolean' || !Array.isArray(event.items) || event.items.length > 10_000) return false;
    const ids = new Set();
    const items = [];
    for (const item of event.items) {
      if (!item || typeof item.id !== 'string' || !/^\d{1,20}$/.test(item.id) || ids.has(item.id) ||
          typeof item.title !== 'string' || typeof item.artist !== 'string' || typeof item.album !== 'string' ||
          !Number.isSafeInteger(item.duration) || item.duration < 0) return false;
      ids.add(item.id);
      items.push({ id: item.id, title: item.title.slice(0, 1024), artist: item.artist.slice(0, 512),
        album: item.album.slice(0, 1024), duration: item.duration, albumart: cover(item.albumart) });
    }
    if (event.current_id !== null && (typeof event.current_id !== 'string' || !ids.has(event.current_id))) return false;
    this.revision = event.revision;
    this.available = event.available;
    this.items = event.available ? items : [];
    this.currentId = event.available ? event.current_id : null;
    return true;
  }

  get position() {
    const index = this.items.findIndex(item => item.id === this.currentId);
    return index < 0 ? null : index;
  }

  toVolumioQueue() {
    return this.items.map(track => ({
      service: SOURCE, type: 'song', uri: `${SOURCE}/queue/${track.id}`,
      name: track.title || 'Titre indisponible', title: track.title || 'Titre indisponible',
      artist: track.artist, album: track.album, albumart: track.albumart, duration: track.duration,
      qobuzQueueId: track.id, readOnly: true
    }));
  }
}

module.exports = QobuzQueue;
