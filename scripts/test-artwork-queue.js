'use strict';
// Test the actual Artwork One queue store and queue component without loading
// its application, router, sockets or unrelated browser services.
const fs = require('fs');
const path = require('path');
const vm = require('vm');
const assert = require('node:assert/strict');
const root = path.join(path.resolve(process.argv[2]), 'data/plugins/user_interface/artwork_one/ui');
const index = fs.readFileSync(path.join(root,'index.html'),'utf8');
const asset = /src="(\/assets\/qobuz-queue-[^"]+)"/.exec(index)[1];
const text = fs.readFileSync(path.join(root,asset.slice(1)),'utf8');
const begin = text.indexOf('function qobuzQueueReadOnly(){');
const end = text.indexOf('w(`pushQueue`',begin);
assert.ok(begin >= 0 && end > begin);
const sent = [];
const player = {state:{queueReadOnly:true,queueLabel:'Qobuz Connect · Lecture seule',status:'play',position:0},elapsedMs:0};
const A = select=>select(player);A.getState=()=>player;
const l = factory=>{
  const state=factory();
  const store=select=>select(state);store.getState=()=>state;return store;
};
let drags = 0;
const context={console,A,l,T:(name,data)=>sent.push([name,data]),
  n:()=>()=>{},er:select=>select({mark:null}),K:select=>select({dockRoom:false,queueOpen:true}),
  Vr:()=>false,v:{useRef:()=>({current:null}),useEffect(){}},
  z:{jsx:(type,props)=>({type,props}),jsxs:(type,props)=>({type,props})},
  U:'Icon',W:'Loading',Qr:'Menu',Ii:()=>[],Pi:value=>String(value),ti:()=>drags++};
vm.createContext(context);
vm.runInContext(text.slice(begin,end),context);
const queue=context.F.getState();
const commands=()=>{queue.play(0);queue.remove(0);queue.move(0,1);queue.clear();queue.addToQueue({});queue.playNext({});queue.saveAsPlaylist('Test');};
commands();assert.deepEqual(sent,[]);
player.state.queueReadOnly=false;queue.queue=[{readOnly:true}];
commands();assert.deepEqual(sent,[]);
queue.queue=[];commands();
assert.deepEqual(sent.map(row=>row[0]),['play','removeFromQueue','moveQueue','clearQueue','addToQueue','playNext','saveQueueToPlaylist']);
const start=text.indexOf('function Li({page:e}){');
const stop=text.indexOf('function Ri()',start);
assert.ok(start>0&&stop>start);
vm.runInContext(text.slice(start,stop),context);
queue.queue=[{name:'Qobuz track',duration:120,readOnly:true}];
const view=context.Li({page:true});
assert.equal(view.props['data-qobuz-readonly'],'true');
const find=(node,cls)=>{
  if(!node||typeof node!=='object')return null;
  if(node.props?.className===cls)return node;
  const children=node.props?.children;
  for(const child of Array.isArray(children)?children.flat():[children]){const result=find(child,cls);if(result)return result;}
  return null;
};
assert.equal(find(view,'aw-queue__title').props.children,'Qobuz Connect · Lecture seule');
find(view,'aw-queue__row is-current').props.onPointerDown({});
assert.equal(drags,0);
queue.queue=[{name:'Normal track',duration:120,readOnly:false}];
const normal=context.Li({page:true});
assert.equal(normal.props['data-qobuz-readonly'],'false');
assert.equal(find(normal,'aw-queue__title').props.children,'Queue');
assert.ok(index.includes('[data-qobuz-readonly="true"] .aw-queue__remove'));
console.log('Artwork One: read-only actions, drag prevention, queue page and normal-source fallback passed');
