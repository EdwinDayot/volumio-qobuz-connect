'use strict';
// Integration checks against a patched copy of the actual Volumio installation.
// Usage: node scripts/test-native-queue.js .build/volumio-queue-test
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('node:assert/strict');
const Q = require('kew');
const root = path.resolve(process.argv[2]);

function backend(file) {
  const module = { exports:{} };
  const context = { module, exports:module.exports, console,
    require: name => name === 'kew' ? Q : function Stub() {}, process:{env:{}} };
  vm.runInNewContext(fs.readFileSync(path.join(root,file),'utf8'), context, {filename:file});
  return module.exports;
}

(async () => {
  const StateMachine = backend('volumio/app/statemachine.js');
  const Router = backend('volumio/app/index.js');
  const ordinary = [{name:'Original radio',uri:'radio/original',service:'webradio'}];
  const displayed = [{name:'Qobuz one',uri:'qobuz/one'}, {name:'Qobuz two',uri:'qobuz/two'}];
  const pushed = [];
  const sm = Object.create(StateMachine.prototype);
  Object.assign(sm, { isVolatile:false, volatileQueueProvider:null, currentPosition:7,
    volatileState:{service:'qobuz_connect',status:'play',position:1},
    logger:{warn(){},verbose(){}},
    playQueue:{getQueue:()=>ordinary, addQueueItems:()=>assert.fail('Ordinary queue modified'),
      playNextItems:()=>assert.fail('Ordinary queue modified'), clearPlayQueue:()=>assert.fail('Ordinary queue cleared'),
      removeQueueItem:()=>assert.fail('Ordinary item removed'), moveQueueItem:()=>assert.fail('Ordinary item moved')},
    commandRouter:{pushConsoleMessage(){},pushDebugConsoleMessage(){},pushToastMessage(){},
      volumioPushQueue: queue => {pushed.push(queue);return Q.resolve();}},
    pushState:()=>Q.resolve(), stop:()=>assert.fail('Read-only command must not stop audio')
  });
  let yielded = 0;
  sm.setVolatile({service:'qobuz_connect',queue:()=>displayed,callback:()=>yielded++});
  assert.equal(sm.getQueue(), displayed);
  assert.equal(sm.getState().position, 1);
  assert.equal(sm.getState().queueReadOnly, true);
  assert.equal(sm.currentPosition, 7);
  for (const operation of [()=>sm.clearQueue(),()=>sm.removeQueueItem({value:0}),()=>sm.moveQueueItem(0,1),
    ()=>sm.addQueueItems([]),()=>sm.playNextItems([])]) await Promise.resolve(operation());
  const router = Object.create(Router.prototype);
  router.stateMachine = sm;
  router.pushConsoleMessage = ()=>{};
  await Promise.resolve(router.volumioPlay(0));
  await Promise.resolve(router.volumioSaveQueueToPlaylist('Should not be saved'));
  assert.equal(yielded, 0);
  assert.equal(sm.getQueue(), displayed);
  sm.unSetVolatile();
  assert.equal(yielded, 1);
  assert.equal(sm.getQueue(), ordinary);
  assert.equal(pushed.at(-1), ordinary);
  assert.equal(sm.currentPosition, 7);
  sm.setVolatile({service:'other_source',callback:()=>{}});
  assert.equal(sm.getQueue(), ordinary);
  sm.unSetVolatile();
  sm.setVolatile({service:'qobuz_connect',queue:()=>{throw new Error('Unavailable metadata');},callback:()=>{}});
  assert.equal(sm.getQueue().length, 0);
  await Promise.resolve(sm.clearQueue());
  assert.deepEqual(ordinary, [{name:'Original radio',uri:'radio/original',service:'webradio'}]);
  sm.unSetVolatile();
  sm.setVolatile({service:'qobuz_connect',queue:()=>displayed,callback:()=>{}});
  let added = false;
  router.addQueueItems = () => {
    assert.equal(sm.isQueueReadOnly(), false);
    added = true;
    return Q.resolve({firstItemIndex:0});
  };
  router.volumioPlay = () => Q.resolve();
  router.addPlay({uri:'radio/another'});
  assert.equal(added, true);
  assert.equal(sm.getQueue(), ordinary);

  const index = fs.readFileSync(path.join(root,'volumio/http/www/index.html'),'utf8');
  const bundlePath = /<script src="(scripts\/qobuz-queue-[^"]+)"><\/script>/.exec(index)[1];
  let bundle = fs.readFileSync(path.join(root,'volumio/http/www',bundlePath),'utf8');
  assert.ok(bundle.includes('t.p="",t(0)'));
  bundle = bundle.replace('t.p="",t(0)','t.p="",globalThis.__queueTestRequire=t');
  let rendered = '';
  let sortables = 0;
  const templates = new Map();
  const document = { createElement:()=>({}), querySelector:()=>({}), getElementById:()=>null };
  const context = { console, document, Sortable:{create(){sortables++;}},
    angular:{element:()=>({append:html=>{rendered=html;},replaceWith(){}}),
      module:()=>({run(handler){
        (Array.isArray(handler)?handler.at(-1):handler)({put:(key,value)=>templates.set(key,value)});
        return this;
      }})} };
  vm.runInNewContext(bundle, context, {filename:'volumio-queue-ui.js',displayErrors:false});
  assert.ok(templates.get('app/themes/volumio3/play-queue/volumio3-play-queue.html').includes('queueReadOnly'));
  assert.ok(templates.get('app/themes/volumio/play-queue/volumio-play-queue.html').includes('queueReadOnly'));
  const requireUI = context.__queueTestRequire;
  const serviceId = requireUI.m.findIndex(fn => fn.toString().includes('PlayQueueService play'));
  const QueueService = requireUI(serviceId);
  const emitted = [];
  const player = {state:{queueReadOnly:true,status:'play',position:0}, getAlbumart:value=>value};
  const socket = {on(){},emit:(name,data)=>emitted.push([name,data])};
  const queueService = new QueueService({$on(){}},{debug(){}},socket,player);
  emitted.length=0;
  queueService.play(0);queueService.remove(0);queueService.clearQueue();
  assert.deepEqual(emitted, []);
  player.state.queueReadOnly=false;
  queueService._queue=[{readOnly:true}];
  queueService.play(0);queueService.remove(0);queueService.clearQueue();
  assert.deepEqual(emitted, []);
  queueService._queue=[];
  queueService.play(0);queueService.remove(0);queueService.clearQueue();
  assert.deepEqual(emitted.map(row=>row[0]), ['play','removeFromQueue','clearQueue']);
  player.state.queueReadOnly=true;
  const controllerId = requireUI.m.findIndex(fn => fn.toString().includes('renderPlayQueueTable') && fn.toString().includes('hilightCurrentTrack'));
  const Controller = requireUI(controllerId);
  const controller = Object.create(Controller.prototype);
  player.state.queueReadOnly=false;
  Object.assign(controller, {playerService:player,playQueueService:{queue:[{name:'<img onerror="bad">',title:'"quoted"',artist:'A & B',album:'Album',albumart:'',readOnly:true}]},
    $document:[{querySelector:()=>null,getElementById:()=>null}],socketService:socket});
  controller.renderPlayQueueTable();
  assert.equal(sortables, 0);
  assert.ok(rendered.includes('&lt;img onerror=&quot;bad&quot;&gt;'));
  assert.ok(rendered.includes('A &amp; B'));
  assert.ok(!rendered.includes('<img onerror="bad">'));
  player.state.queueReadOnly=true;
  controller.playQueueService.queue=[{name:'Ordinary queue',readOnly:false}];
  controller.renderPlayQueueTable();
  assert.equal(sortables, 1);
  console.log('Native queue: projection, read-only guards, restoration, frontend controls and HTML encoding passed');
})().catch(error=>{console.error(error.message);console.error(String(error.stack).split('\n').slice(-7).join('\n'));process.exit(1);});
