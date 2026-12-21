#!/usr/bin/env python3
"""Install the reversible native read-only volatile-queue support for Volumio 4.

All stock files are validated before writing. The stock frontend bundle is kept;
index.html references a separately generated bundle so browser caches refresh.
"""
import hashlib
import json
import os
from pathlib import Path
import re
import stat
import subprocess
import sys
import tempfile

BACKUP = Path('var/lib/volumio-qobuz-native-queue')
TARGETS = ['volumio/app/statemachine.js', 'volumio/app/index.js', 'volumio/http/www/index.html']
ARTWORK_INDEX = 'data/plugins/user_interface/artwork_one/ui/index.html'

def sha(data):
    return hashlib.sha256(data).hexdigest()

def once(text, before, after):
    if text.count(before) != 1:
        raise RuntimeError('Unsupported Volumio version: expected queue integration point not found exactly once')
    return text.replace(before, after, 1)

def patch_state(text):
    text = once(text, '  this.volatileState = {};', '  this.volatileState = {};\n  this.volatileQueueProvider = null; // native read-only queue support')
    text = once(text, '      status: this.volatileState.status,', '''      status: this.volatileState.status,
      position: this.volatileState.position,
      queueReadOnly: this.isQueueReadOnly(),
      queueLabel: this.volatileState.queueLabel,''')
    before = '''  return this.playQueue.getQueue();
};'''
    after = '''  if (this.isQueueReadOnly()) {
    try {
      var queue = this.volatileQueueProvider();
      return Array.isArray(queue) ? queue : [];
    } catch (e) {
      this.logger.warn('Cannot retrieve the external read-only queue');
      return [];
    }
  }
  return this.playQueue.getQueue();
};

CoreStateMachine.prototype.isQueueReadOnly = function () {
  return this.isVolatile && typeof this.volatileQueueProvider === 'function';
};

CoreStateMachine.prototype.keepReadOnlyQueue = function () {
  this.commandRouter.pushToastMessage('info', 'File en lecture seule', 'La file est pilotée depuis son application de lecture.');
  return libQ.resolve(this.getQueue());
};'''
    text = once(text, before, after)
    for signature in ['addQueueItems = function (arrayItems)', 'playNextItems = function (arrayItems)',
                      'removeQueueItem = function (nIndex)', 'moveQueueItem = function (from, to)']:
        header = 'CoreStateMachine.prototype.' + signature + ' {'
        text = once(text, header, header + '\n  if (this.isQueueReadOnly()) return this.keepReadOnlyQueue();')
    text = once(text, 'CoreStateMachine.prototype.clearQueue = function (sendEmptyState) {', '''CoreStateMachine.prototype.clearQueue = function (sendEmptyState) {
  if (this.isQueueReadOnly()) {
    if (sendEmptyState !== false) return this.keepReadOnlyQueue();
    this.unSetVolatile(); // an explicit replace-and-play returns to the ordinary queue
  }''')
    text = once(text, '  this.volatileService = data.service;', '''  this.volatileQueueProvider = typeof data.queue === 'function' ? data.queue : null;
  this.volatileService = data.service;''')
    text = once(text, 'CoreStateMachine.prototype.unSetVolatile = function () {', '''CoreStateMachine.prototype.unSetVolatile = function () {
  var hadExternalQueue = this.isQueueReadOnly();''')
    text = once(text, '''  this.volatileService = undefined;
  this.isVolatile = false;
};''', '''  this.volatileService = undefined;
  this.isVolatile = false;
  this.volatileQueueProvider = null;
  if (hadExternalQueue) {
    this.commandRouter.volumioPushQueue(this.playQueue.getQueue());
    this.pushState().fail(this.pushError.bind(this));
  }
};''')
    return text

def patch_router(text):
    text = once(text, 'CoreCommandRouter.prototype.volumioPlay = function (N) {', '''CoreCommandRouter.prototype.volumioPlay = function (N) {
  if (N !== undefined && this.stateMachine.isQueueReadOnly()) return this.stateMachine.keepReadOnlyQueue();''')
    text = once(text, 'CoreCommandRouter.prototype.volumioSaveQueueToPlaylist = function (name) {', '''CoreCommandRouter.prototype.volumioSaveQueueToPlaylist = function (name) {
  if (this.stateMachine.isQueueReadOnly()) return this.stateMachine.keepReadOnlyQueue();''')
    text = once(text, 'CoreCommandRouter.prototype.addPlay = function (data) {', '''CoreCommandRouter.prototype.addPlay = function (data) {
    if (this.stateMachine.isQueueReadOnly()) this.stateMachine.unSetVolatile();''')
    return text

def patch_frontend(text):
    guard = 'if((this.playerService.state&&this.playerService.state.queueReadOnly)||(Array.isArray(this._queue)&&this._queue.some(function(item){return item.readOnly===true})))return;'
    for header in ['{key:"play",value:function(e){this.$log.debug("PlayQueueService play",e)',
                   '{key:"remove",value:function(e){this.$log.debug("removeFromQueue",e)',
                   '{key:"clearQueue",value:function(){this.$log.debug("clearQueue")']:
        at = header.index('this.$log')
        text = once(text, header, header[:at] + guard + header[at:])
    text = once(text, 'if(this.hilightCurrentTrack(!0),o){Sortable.create(o,',
                'if(this.hilightCurrentTrack(!0),o&&!(Array.isArray(this.playQueueService.queue)&&this.playQueueService.queue.some(function(item){return item.readOnly===true}))){Sortable.create(o,')
    text = once(text, '<div class="trackInfoBarButtons">',
                '<div class="trackInfoBarButtons" ng-if="!trackInfoBarButtons.playerService.state.queueReadOnly">')
    root = '<div id="playQueue">'
    if text.count(root) != 2:
        raise RuntimeError('Unsupported Volumio queue templates')
    text = text.replace(root, '<div id="playQueue" ng-class="{queueReadOnly:playQueue.playerService.state.queueReadOnly}"><div class="qobuz-queue-notice" ng-if="playQueue.playerService.state.queueReadOnly" ng-bind="playQueue.playerService.state.queueLabel"></div>')
    # Native queue HTML is constructed as a string. Encode metadata at this
    # output boundary, retaining raw catalog text in the backend queue API.
    escape = '''function queueText(v){return String(v==null?"":v).replace(/[&<>"']/g,function(c){return {"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]})}'''
    header = '{key:"renderPlayQueueTable",value:function(){'
    text = once(text, header, header + escape)
    before = 'var n=this.playQueueService.queue[i];this.list+='
    fields = ','.join(key+':queueText(n.'+key+')' for key in ['name','title','artist','album','albumart','icon'])
    text = once(text, before, 'var n=this.playQueueService.queue[i];n={'+fields+'};this.list+=')
    return text

def patch_artwork_frontend(text):
    helper = 'function qobuzQueueReadOnly(){let e=A.getState().state,t=F.getState().queue;return!!(e&&e.queueReadOnly)||t.some(e=>e.readOnly===!0)}'
    text = once(text, 'var P=0,F=l(()=>({queue:[],', helper+'var P=0,F=l(()=>({queue:[],')
    actions = ['play:e=>T(`play`,{value:e})', 'remove:e=>T(`removeFromQueue`,{value:e})',
               'move:(e,t)=>T(`moveQueue`,{from:e,to:t})', 'clear:()=>T(`clearQueue`)',
               'addToQueue:e=>T(`addToQueue`,e)', 'playNext:e=>T(`playNext`,e)',
               'saveAsPlaylist:e=>T(`saveQueueToPlaylist`,{name:e})']
    for action in actions:
        text = once(text, action, action.replace('=>T(', '=>qobuzQueueReadOnly()?void 0:T(', 1))
    text = once(text, 'let w=e=>ti(e,`.aw-queue__row`,(e,t)=>F.getState().move(e,t));',
                'let w=e=>!qobuzQueueReadOnly()&&ti(e,`.aw-queue__row`,(e,t)=>F.getState().move(e,t));')
    text = once(text, 'return(0,z.jsxs)(`div`,{className:`aw-queue`+',
                'return(0,z.jsxs)(`div`,{"data-qobuz-readonly":qobuzQueueReadOnly()?"true":"false",className:`aw-queue`+')
    text = once(text, 'className:`aw-queue__title`,children:`Queue`',
                'className:`aw-queue__title`,children:qobuzQueueReadOnly()?(l.queueLabel||`Qobuz Connect · Lecture seule`):`Queue`')
    text = once(text, '"aria-label":`Queue`,"aria-hidden":!s,ref:d',
                '"aria-label":qobuzQueueReadOnly()?(l.queueLabel||`Read-only queue`):`Queue`,"aria-hidden":!s,ref:d')
    return text

def atomic_write(path, data, mode=0o644):
    path.parent.mkdir(parents=True, exist_ok=True)
    previous = path.stat() if path.exists() else None
    fd, temporary = tempfile.mkstemp(prefix='.qobuz-queue-', dir=path.parent)
    try:
        with os.fdopen(fd, 'wb') as stream:
            if previous is not None and os.geteuid() == 0:
                os.fchown(stream.fileno(), previous.st_uid, previous.st_gid)
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
        os.chmod(temporary, mode)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)

def load_manifest(backup):
    if backup.is_symlink() or backup.stat().st_uid != os.geteuid() or stat.S_IMODE(backup.stat().st_mode) & 0o077:
        raise RuntimeError('The native queue backup is not private or has an unexpected owner')
    manifest = json.loads((backup/'manifest.json').read_text())
    paths = [item.get('path') for item in manifest.get('files', [])]
    if manifest.get('version') != 2 or paths not in [TARGETS, TARGETS+[ARTWORK_INDEX]]:
        raise RuntimeError('Invalid native queue backup manifest')
    expected = ['volumio/http/www/scripts']
    if ARTWORK_INDEX in paths:
        expected.append('data/plugins/user_interface/artwork_one/ui/assets')
    if len(manifest.get('bundles', [])) != len(expected):
        raise RuntimeError('Invalid queue frontend backup records')
    for bundle, directory in zip(manifest['bundles'], expected):
        if not re.fullmatch(re.escape(directory)+r'/qobuz-queue-[0-9a-f]{16}\.js', bundle.get('path', '')) or not re.fullmatch(r'[0-9a-f]{64}', bundle.get('sha256', '')):
            raise RuntimeError('Invalid generated queue frontend path')
    for item in manifest['files']:
        if not re.fullmatch(r'[0-9a-f]{64}', item.get('original', '')) or not re.fullmatch(r'[0-9a-f]{64}', item.get('patched', '')) or not isinstance(item.get('mode'), int) or not 0 <= item['mode'] <= 0o777:
            raise RuntimeError('Invalid native queue backup record')
    return manifest

def frontend_plan(root, index_path, artwork=False):
    index = (root/index_path).read_text()
    if artwork:
        scripts = re.findall(r'<script[^>]+src="(/assets/index-[^"/]+\.js)"', index)
        folder = Path(index_path).parent
        source = folder/scripts[0].lstrip('/') if len(scripts)==1 else None
        patcher = patch_artwork_frontend
        generated_dir = folder/'assets'
    else:
        scripts = re.findall(r'<script src="(scripts/app-[^"/]+\.js)"></script>', index)
        folder = Path(index_path).parent
        source = folder/scripts[0] if len(scripts)==1 else None
        patcher = patch_frontend
        generated_dir = folder/'scripts'
    if source is None or (root/source).is_symlink():
        raise RuntimeError('Unsupported Volumio frontend entry point')
    bundle = patcher((root/source).read_text()).encode()
    bundle_path = str(generated_dir/('qobuz-queue-'+sha(bundle)[:16]+'.js'))
    public_path = '/assets/'+Path(bundle_path).name if artwork else 'scripts/'+Path(bundle_path).name
    index = once(index, scripts[0], public_path)
    if artwork:
        css = '[data-qobuz-readonly="true"] .aw-queue__chips,[data-qobuz-readonly="true"] .aw-queue__hint,[data-qobuz-readonly="true"] .aw-queue__more,[data-qobuz-readonly="true"] .aw-queue__remove,[data-qobuz-readonly="true"] .aw-queue__play{display:none!important}[data-qobuz-readonly="true"] .aw-queue__row{cursor:default}'
    else:
        css = '#playQueue.queueReadOnly .commandButtons,#playQueue.queueReadOnly .rollover{display:none!important}#playQueue.queueReadOnly .image,#playQueue.queueReadOnly .titleArtist{cursor:default}.qobuz-queue-notice{padding:12px 20px;opacity:.8}'
    index = once(index, '</head>', '<style id="qobuz-native-queue">'+css+'</style></head>')
    return index.encode(), {'path':bundle_path, 'sha256':sha(bundle), 'data':bundle, 'module':artwork}

def install(root=Path('/')):
    backup = root/BACKUP; manifest_path = backup/'manifest.json'
    if manifest_path.exists():
        manifest = load_manifest(backup)
        for item in manifest['files']:
            if sha((root/item['path']).read_bytes()) != item['patched']:
                raise RuntimeError('Volumio changed since installation; refusing to overwrite its files')
        for bundle in manifest['bundles']:
            if sha((root/bundle['path']).read_bytes()) != bundle['sha256']:
                raise RuntimeError('The queue frontend changed since installation')
        return
    targets = TARGETS + ([ARTWORK_INDEX] if (root/ARTWORK_INDEX).exists() else [])
    for name in targets:
        path = root
        for part in Path(name).parts:
            path /= part
            if path.is_symlink():
                raise RuntimeError('Refusing to replace a symlink')
    originals = [(root/path).read_bytes() for path in targets]
    changed = [patch_state(originals[0].decode()).encode(), patch_router(originals[1].decode()).encode()]
    classic_index, classic_bundle = frontend_plan(root, TARGETS[2])
    changed.append(classic_index); bundles = [classic_bundle]
    if ARTWORK_INDEX in targets:
        artwork_index, artwork_bundle = frontend_plan(root, ARTWORK_INDEX, artwork=True)
        changed.append(artwork_index); bundles.append(artwork_bundle)
    with tempfile.TemporaryDirectory(prefix='qobuz-queue-check-') as directory:
        checks = [(data, False) for data in changed[:2]]+[(b['data'],b['module']) for b in bundles]
        for number, (content, module) in enumerate(checks):
            path = Path(directory)/(f'check-{number}'+('.mjs' if module else '.js')); path.write_bytes(content)
            subprocess.run(['node', '--check', str(path)], check=True, capture_output=True)
    for bundle in bundles:
        target = root/bundle['path']
        if target.exists() and target.read_bytes() != bundle['data']:
            raise RuntimeError('The generated frontend path is already occupied')
    backup.mkdir(parents=True, exist_ok=True); backup.chmod(0o700)
    manifest = {'version':2, 'bundles':[{k:b[k] for k in ['path','sha256']} for b in bundles], 'files':[]}
    for number, (path, content, new) in enumerate(zip(targets, originals, changed)):
        original_path = backup/f'{number}.original'
        if original_path.exists() and original_path.read_bytes() != content:
            raise RuntimeError('A previous queue backup does not match Volumio')
        atomic_write(original_path, content, 0o600)
        manifest['files'].append({'path':path, 'original':sha(content), 'patched':sha(new), 'mode':stat.S_IMODE((root/path).stat().st_mode)})
    try:
        for bundle in bundles:
            atomic_write(root/bundle['path'], bundle['data'])
        for item, content in zip(manifest['files'], changed):
            atomic_write(root/item['path'], content, item['mode'])
        atomic_write(manifest_path, (json.dumps(manifest, indent=2)+'\n').encode(), 0o600)
    except Exception:
        for item, content in zip(manifest['files'], originals):
            atomic_write(root/item['path'], content, item['mode'])
        for bundle in bundles:
            (root/bundle['path']).unlink(missing_ok=True)
        raise

def restore(root=Path('/')):
    backup = root/BACKUP; manifest_path = backup/'manifest.json'
    if not manifest_path.exists():
        return
    manifest = load_manifest(backup); originals = []
    for number, item in enumerate(manifest['files']):
        content = (backup/f'{number}.original').read_bytes()
        target = root/item['path']
        if sha(content) != item['original'] or target.is_symlink():
            raise RuntimeError('Invalid native queue original backup')
        if item['path'] in [TARGETS[2],ARTWORK_INDEX]:
            if not target.exists():
                originals.append(None); continue
            current = target.read_bytes()
            # A theme update may already have removed our complete adaptation.
            # Preserve the new owner's index instead of restoring an old theme.
            if sha(current) not in [item['original'],item['patched']] and b'qobuz-queue-' not in current and b'qobuz-native-queue' not in current:
                originals.append(None); continue
        if sha(target.read_bytes()) not in [item['original'],item['patched']]:
            raise RuntimeError('Volumio has other changes; original files were not overwritten')
        originals.append(content)
    for bundle in manifest['bundles']:
        target = root/bundle['path']
        if target.exists() and sha(target.read_bytes()) != bundle['sha256']:
            raise RuntimeError('Generated queue frontend has other changes; it was not removed')
    for item, content in zip(manifest['files'], originals):
        if content is not None:
            atomic_write(root/item['path'], content, item['mode'])
    for bundle in manifest['bundles']:
        (root/bundle['path']).unlink(missing_ok=True)
    for number in range(len(originals)):
        (backup/f'{number}.original').unlink()
    manifest_path.unlink(); backup.rmdir()

if __name__ == '__main__':
    if sys.argv[1:] == ['install']:
        install()
    elif sys.argv[1:] == ['restore']:
        restore()
    else:
        raise SystemExit('Usage: queue-support.py install|restore')
