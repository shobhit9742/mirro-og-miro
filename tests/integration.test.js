import {test} from 'node:test';
import assert from 'node:assert/strict';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {setTimeout as delay} from 'node:timers/promises';
import {MongoMemoryServer} from 'mongodb-memory-server';
import WebSocket from 'ws';
import * as Y from 'yjs';

const api = 'http://127.0.0.1:13830';
const sync = 'ws://127.0.0.1:13831';
const object = (text) => ({type:'sticky',x:95,y:88,w:174,h:128,text});
async function waitFor(check, limit=12000) {
  const deadline=Date.now()+limit;
  while (Date.now()<deadline) {
    if (await check()) return;
    await delay(30);
  }
  assert.fail('Condition timed out');
}
async function request(path,method='GET',token,body) {
  const response=await fetch(api+'/api'+path,{
    method,headers:{'content-type':'application/json',...(token?{authorization:'Bearer '+token}:{})},body:body===undefined?undefined:JSON.stringify(body)
  });
  return {status:response.status, body:await response.json()};
}
async function peer(board,token,doc=new Y.Doc()) {
  const ws=new WebSocket(sync+'/sync/'+board);
  const messages=[];
  ws.on('message',(raw) => {
    const msg=JSON.parse(raw);
    messages.push(msg);
    if (msg.update) Y.applyUpdate(doc,Buffer.from(msg.update,'base64'));
  });
  await once(ws,'open');
  ws.send(JSON.stringify({type:'hello',token}));
  await waitFor(() => messages.some(({type}) => type==='ready'));
  return {ws,doc,messages};
}
const localUpdate = (client, work) => {
  let update;
  const capture = (bytes) => { update = bytes; };
  client.doc.on('update',capture);
  client.doc.transact(work);
  client.doc.off('update',capture);
  assert.ok(update);
  return update;
};
const send = (client, update) => client.ws.send(JSON.stringify({type:'update',update:Buffer.from(update).toString('base64')}));

test('MongoDB-backed evaluator, permissions, concurrent Yjs updates, history, worker and restart', {timeout:150000}, async (t) => {
  const mongo=await MongoMemoryServer.create();
  const children=[];
  const peers=[];
  const env={...process.env,MONGO_URL:mongo.getUri(),MONGO_DB:'mirro_integration',API_PORT:'13830',SYNC_PORT:'13831',API_ORIGIN:api,
    SYNC_ORIGIN:'http://127.0.0.1:13831',INTERNAL_SECRET:'integration-only-secret-with-over-32-characters',EVAL_ENABLED:'true',AI_API_KEY:''};
  function launch(service, overrides={}) {
    const child=spawn(process.execPath,['apps/'+service+'/src/index.js'],{env:{...env,...overrides},stdio:['ignore','ignore','inherit']});
    children.push(child);
    return child;
  }
  t.after(async () => {
    peers.forEach(({ws}) => ws.terminate());
    await Promise.all(children.map(async (child) => {
      if (child.exitCode===null && child.signalCode===null) {
        const exit=once(child,'exit'); child.kill(); await exit;
      }
    }));
    await mongo.stop();
  });
  launch('api');
  let server=launch('sync');
  launch('worker');
  await waitFor(async () => (await request('/health').catch(() => ({}))).status===200);
  await waitFor(async () => (await fetch('http://127.0.0.1:13831/health').catch(() => ({}))).status===200);
  const evalSession=await request('/eval/session','POST',undefined,{});
  assert.equal(evalSession.status,201);
  const {board_id:board,owner_token:owner,editor_token:editor,commenter_token:commenter,viewer_token:viewer}=evalSession.body;
  assert.deepEqual(Object.keys(evalSession.body).sort(),['board_id','commenter_token','editor_token','owner_token','viewer_token']);
  const path='/boards/'+board;
  const [alice,bob,readOnly]=await Promise.all([peer(board,owner),peer(board,editor),peer(board,viewer)]);
  peers.push(alice,bob,readOnly);
  const created=await request(path+'/objects','POST',owner,object('First thought'));
  assert.equal(created.status,201);
  const key=created.body.id;
  await waitFor(() => peers.every(({doc}) => doc.getMap('objects').has(key)));
  assert.equal((await request(path+'/objects','POST',viewer,object('denied'))).status,403);
  assert.equal((await request(path+'/objects','GET')).status,401);
  const another=(await request('/eval/session','POST',undefined,{})).body;
  assert.equal((await request(path+'/objects','GET',another.owner_token)).status,403);
  assert.equal((await request(path+'/access?state=1','GET',another.owner_token)).status,403);
  assert.equal((await request(path+'/access?state=1','GET')).status,401);
  const initial = await request(path+'/access?state=1','GET',viewer);
  assert.equal(initial.status,200);
  const initialDoc = new Y.Doc();
  try {
    Y.applyUpdate(initialDoc,Buffer.from(initial.body.update,'base64'));
    assert.equal(initialDoc.getMap('objects').get(key).get('text'),'First thought');
  } finally {
    initialDoc.destroy();
  }
  assert.equal((await request(path+'/access','GET',viewer)).body.update,undefined);
  assert.equal((await request(path+'/objects/'+key,'PATCH',commenter,{text:'denied'})).status,403);
  assert.equal((await request(path+'/comments','POST',commenter,{object:key,text:'A comment'})).status,201);
  assert.equal((await request(path+'/comments','POST',viewer,{object:key,text:'Denied'})).status,403);
  const rejected=once(readOnly.ws,'close');
  send(readOnly,localUpdate(readOnly,() => readOnly.doc.getMap('objects').get(key).set('text','forbidden')));
  assert.equal((await rejected)[0],1008);
  const update1=localUpdate(alice,() => alice.doc.getMap('objects').get(key).set('text','Concurrent text'));
  const update2=localUpdate(bob,() => bob.doc.getMap('objects').get(key).set('x',240));
  send(alice,update1);send(bob,update2);
  await waitFor(() => [alice,bob].every(({doc}) => {
    const entry=doc.getMap('objects').get(key);
    return entry.get('x')===240 && entry.get('text')==='Concurrent text';
  }));
  const tokens=await Promise.all(Array.from({length:10},async (_,i) => {
    const email='scale-editor-'+i+'@example.com';
    const account=await request('/auth/register','POST',undefined,{name:'Scale editor '+i,email,password:'scale-editor-password'});
    assert.equal(account.status,201);
    assert.equal((await request(path+'/members','POST',owner,{email,role:'editor'})).status,200);
    return account.body.token;
  }));
  const extra=await Promise.all(tokens.map((token) => peer(board,token)));
  peers.push(...extra);
  for (const [index,client] of extra.entries()) {
    send(client,localUpdate(client,() => {
      const map=new Y.Map();
      for (const [field,value] of Object.entries(object('client '+index))) map.set(field,value);
      client.doc.getMap('objects').set(crypto.randomUUID(),map);
    }));
  }
  await waitFor(() => [alice,bob,...extra].every(({doc}) => doc.getMap('objects').size===11));
  const disconnect=once(bob.ws,'close'); bob.ws.close(); await disconnect;
  const offline=localUpdate(bob,() => bob.doc.getMap('objects').get(key).set('y',320));
  assert.equal((await request(path+'/objects/'+key,'PATCH',owner,{w:222})).status,200);
  const rejoined=await peer(board,editor,bob.doc);
  peers.push(rejoined);
  send(rejoined,offline);
  await waitFor(() => alice.doc.getMap('objects').get(key).get('y')===320);
  assert.equal(rejoined.doc.getMap('objects').get(key).get('w'),222);
  const saved=await request(path+'/history','POST',owner,{});
  assert.equal(saved.status,201);
  assert.equal((await request(path+'/objects/'+key,'PATCH',owner,{text:'After checkpoint'})).status,200);
  assert.equal((await request(path+'/restore','POST',owner,{seq:saved.body.seq})).status,200);
  await waitFor(() => alice.doc.getMap('objects').get(key).get('text')==='Concurrent text');
  for (const kind of ['cluster','diagram','summary']) {
    const result=await request(path+'/jobs','POST',owner,{kind,selection:[key],prompt:'Draw the architecture of a URL shortener'});
    assert.equal(result.status,202);
    await waitFor(async () => (await request(path+'/jobs/'+result.body.id,'GET',owner)).body.status==='done');
  }
  const materialized=(await request(path+'/objects','GET',viewer)).body.objects;
  assert.ok(materialized.some(({type,text}) => type==='rect' && text==='Redirect cache'));
  assert.ok(materialized.some(({type,text}) => type==='sticky' && text.startsWith('Summary')));
  assert.ok(materialized.some(({type}) => type==='frame'));
  for (let index=0; index<105; index++) {
    assert.equal((await request(path+'/objects/'+key,'PATCH',owner,{x:index})).status,200);
  }
  assert.ok((await request(path+'/history','GET',owner)).body.versions.some(({reason}) => reason==='checkpoint'));
  for (const {ws} of peers) ws.terminate();
  const stopped=once(server,'exit'); server.kill(); await stopped;
  server=launch('sync');
  await waitFor(async () => (await fetch('http://127.0.0.1:13831/health').catch(() => ({}))).status===200);
  const persisted=(await request(path+'/objects','GET',viewer)).body.objects;
  assert.equal(persisted.length,materialized.length);
  assert.equal(persisted.find((item) => item.id===key).x,104);
  const aliceAccount=await request('/auth/register','POST',undefined,{name:'Alice',email:'alice@example.com',password:'alice-test-passphrase'});
  const benAccount=await request('/auth/register','POST',undefined,{name:'Ben',email:'ben@example.com',password:'ben-test-passphrase'});
  assert.equal(aliceAccount.status,201);
  assert.equal(benAccount.status,201);
  const loggedIn=await request('/auth/login','POST',undefined,{email:'alice@example.com',password:'alice-test-passphrase'});
  assert.equal(loggedIn.status,200);
  const loginToken=loggedIn.body.token;
  const space=(await request('/workspaces','GET',loginToken)).body.workspaces[0];
  const sharedBoard=await request('/boards','POST',loginToken,{workspace:space._id,title:'Team board'});
  assert.equal(sharedBoard.status,201);
  const sharedPath='/boards/'+sharedBoard.body.board._id;
  assert.equal((await request(sharedPath+'/members','POST',loginToken,{email:'ben@example.com',role:'commenter'})).status,200);
  const discussed=await request(sharedPath+'/objects','POST',loginToken,object('Discuss'));
  assert.equal(discussed.status,201);
  assert.equal((await request(sharedPath+'/comments','POST',loginToken,{object:discussed.body.id,text:'Feedback please @ben@example.com'})).status,201);
  const inbox=await request('/notifications','GET',benAccount.body.token);
  assert.equal(inbox.body.notifications.length,1);
  const share=await request(sharedPath+'/shares','POST',loginToken,{role:'viewer'});
  const guest=await request(share.body.path+'/redeem','POST',undefined,{name:'Guest'});
  assert.equal(guest.status,200);
  assert.equal((await request(sharedPath+'/objects','GET',guest.body.token)).status,200);
  assert.equal((await request(sharedPath+'/objects','POST',guest.body.token,object('Forbidden'))).status,403);
  const ownerApi=children[0];
  const apiStopped=once(ownerApi,'exit'); ownerApi.kill(); await apiStopped;
  launch('api',{EVAL_ENABLED:'false'});
  await waitFor(async () => (await request('/health').catch(() => ({}))).status===200);
  assert.equal((await request('/eval/session','POST',undefined,{})).status,404);
});
