import assert from 'node:assert/strict';
import {test} from 'node:test';
import {randomUUID} from 'node:crypto';
import {MongoClient} from 'mongodb';
import {MongoMemoryReplSet} from 'mongodb-memory-server';
import * as Y from 'yjs';
import {createBoardStore} from '../apps/sync/src/distributed.js';

test('independent Vercel writers merge concurrent updates, checkpoint and deduplicate jobs', {timeout:60000}, async () => {
  const mongo=await MongoMemoryReplSet.create({replSet:{count:1}});
  const clientA=await new MongoClient(mongo.getUri()).connect();
  const clientB=await new MongoClient(mongo.getUri()).connect();
  const board=randomUUID();
  const note={type:'sticky',x:0,y:0,w:160,h:100,text:'Initial'};
  try {
    const [a,b]=await Promise.all([createBoardStore(clientA.db('mirro_test')),createBoardStore(clientB.db('mirro_test'))]);
    const path='/internal/'+board;
    const {id}=await a.rpc(path+'/objects',note);
    const {update}=await b.state(board);
    const patch=work=>{
      const doc=new Y.Doc();
      Y.applyUpdate(doc,Buffer.from(update,'base64'));
      const before=Y.encodeStateVector(doc);
      work(doc.getMap('objects').get(id));
      try { return Buffer.from(Y.encodeStateAsUpdate(doc,before)).toString('base64'); }
      finally { doc.destroy(); }
    };
    await Promise.all([a.update(board,patch(item=>item.set('x',12))),b.update(board,patch(item=>item.set('text','Concurrent change')))]);
    assert.deepEqual((await a.rpc(path+'/objects',undefined,'GET')).objects,[{id,...note,x:12,text:'Concurrent change'}]);
    const job={job:randomUUID(),actor:randomUUID(),objects:[{...note,text:'AI result'}]};
    await Promise.all([a.rpc(path+'/batch',job),b.rpc(path+'/batch',job)]);
    assert.equal((await b.rpc(path+'/objects',undefined,'GET')).objects.length,2);
    const {seq:saved}=await a.rpc(path+'/history',{});
    for(let n=1;n<103;n++) await (n%2?a:b).rpc(path+'/objects/'+id,{x:n},'PATCH');
    const {versions}=await b.rpc(path+'/history',undefined,'GET');
    assert.ok(versions.some(v=>v.seq===100&&v.reason==='checkpoint'));
    assert.equal((await b.rpc(path+'/objects',undefined,'GET')).objects.find(o=>o.id===id).x,102);
    await a.rpc(path+'/restore',{seq:saved});
    assert.equal((await b.rpc(path+'/objects',undefined,'GET')).objects.find(o=>o.id===id).x,12);
  } finally {
    await Promise.all([clientA.close(),clientB.close()]);
    await mongo.stop();
  }
});
