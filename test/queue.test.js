'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const Queue = require('../queue');
const song = (id, title = 'Same track') => ({ id: String(id), title, artist: 'Artist', album: 'Album', duration: 240, albumart: 'https://static.qobuz.com/images/cover.jpg' });
const event = (revision, items, current_id = null) => ({ revision, available: true, items, current_id });

test('native queue rows retain distinct duplicate occurrences', () => {
  const queue = new Queue();
  queue.update(event(1, [song('9007199254740993'), song('9007199254740994')], '9007199254740994'));
  const rows = queue.toVolumioQueue();
  assert.equal(rows[0].name, 'Same track');
  assert.notEqual(rows[0].uri, rows[1].uri);
  assert.equal(rows[0].qobuzQueueId, '9007199254740993');
  assert.equal(queue.position, 1);
  assert.ok(rows.every(row => row.readOnly === true));
});

test('Qobuz edits replace the displayed snapshot without retaining removed rows', () => {
  const queue = new Queue();
  queue.update(event(1, [song(1), song(2), song(3)], '2'));
  queue.update(event(2, [song(3), song(1)], '3'));
  assert.deepEqual(queue.toVolumioQueue().map(row => row.qobuzQueueId), ['3', '1']);
  assert.equal(queue.position, 0);
  assert.equal(queue.update(event(1, [song(2)], '2')), false);
  assert.deepEqual(queue.items.map(row => row.id), ['3', '1']);
});

test('invalid snapshots cannot corrupt the last accepted queue', () => {
  const queue = new Queue();
  queue.update(event(1, [song(1)], '1'));
  assert.equal(queue.update(event(2, [song(2), song(2)], '2')), false);
  assert.equal(queue.update(event(2, [song(2)], 'missing')), false);
  assert.equal(queue.update(event(2, [{ ...song(2), duration: -1 }], '2')), false);
  assert.equal(queue.currentId, '1');
});

test('new receiver lifetime clears old metadata and revision counters', () => {
  const queue = new Queue();
  queue.update(event(20, [song(1)], '1'));
  queue.reset();
  assert.equal(queue.available, false);
  assert.equal(queue.toVolumioQueue().length, 0);
  assert.equal(queue.position, null);
  assert.equal(queue.update(event(0, [song(2)], '2')), true);
});

test('consumers cannot mutate the cache and images cannot load local resources', () => {
  const queue = new Queue();
  queue.update(event(1, [{ ...song(1), title: 'A & B', albumart: 'http://127.0.0.1/private' }], '1'));
  const rows = queue.toVolumioQueue();
  assert.equal(rows[0].name, 'A & B');
  assert.equal(rows[0].albumart, '');
  rows[0].name = 'Changed by consumer';
  rows.splice(0, 1);
  assert.equal(queue.toVolumioQueue()[0].name, 'A & B');
});
