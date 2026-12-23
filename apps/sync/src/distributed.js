import {randomUUID} from 'node:crypto';
import * as Y from 'yjs';
import {assert,id,object,patch} from '../../../packages/shared/index.js';

const encode = bytes => Buffer.from(bytes).toString('base64');
const decode = text => Buffer.from(text,'base64');
const values = doc => Array.from(doc.getMap('objects'),([id,value]) => ({id,...value.toJSON()}));

function open(state) {
  const doc = new Y.Doc();
  doc.getMap('objects');
  if (state) Y.applyUpdate(doc,decode(state));
  return doc;
}

function put(doc,key,fields,create) {
  const objects = doc.getMap('objects');
  let item = objects.get(key);
  if (!item && create) {
    item = new Y.Map();
    objects.set(key,item);
  }
  assert(item,404,'Object not found');
  for (const [field,value] of Object.entries(fields)) item.set(field,value);
}

function validate(doc) {
  const objects = doc.getMap('objects');
  assert(objects.size<=10000,413,'Board object limit reached');
  assert(doc.share.size===1 && doc.store.pendingStructs===null && doc.store.pendingDs===null,400,'Invalid board update');
  for (const [key,item] of objects) {
    id.parse(key);
    assert(item instanceof Y.Map,400,'Invalid board object');
    object.parse(item.toJSON());
  }
}

export async function createBoardStore(db) {
  const heads = db.collection('board_heads');
  const events = db.collection('board_updates');
  const snapshots = db.collection('board_snapshots');
  const cursors = db.collection('board_cursors');
  const appliedJobs = db.collection('applied_board_jobs');
  await Promise.all([
    events.createIndex({board:1,seq:1},{unique:true}),
    snapshots.createIndex({board:1,seq:-1},{unique:true}),
    cursors.createIndex({board:1,expires:1}),
    cursors.createIndex({expires:1},{expireAfterSeconds:0})
  ]);

  function revision(head) {
    const doc = open(head?.state);
    try { return {seq:head?.seq ?? 0,update:encode(Y.encodeStateAsUpdate(doc)),vector:encode(Y.encodeStateVector(doc))}; }
    finally { doc.destroy(); }
  }

  // During cutover, legacy writers must be stopped before importing their snapshots/events.
  async function ensure(board) {
    if (await heads.findOne({_id:board},{projection:{_id:1}})) return;
    const latest = await snapshots.find({board}).sort({seq:-1}).limit(1).next();
    const doc = open(latest?.state);
    try {
      let seq = latest?.seq ?? 0;
      for await (const item of events.find({board,seq:{$gt:seq}}).sort({seq:1})) {
        Y.applyUpdate(doc,decode(item.update));
        seq = item.seq;
      }
      try {
        await heads.updateOne({_id:board},{$setOnInsert:{seq,state:encode(Y.encodeStateAsUpdate(doc))}},{upsert:true});
      } catch (error) {
        if (error.code!==11000) throw error;
      }
    } finally { doc.destroy(); }
  }

  async function state(board) {
    await ensure(id.parse(board));
    return revision(await heads.findOne({_id:board}));
  }

  async function mutate(board,edit,meta={}) {
    await ensure(id.parse(board));
    return db.client.withSession(session=>session.withTransaction(async()=>{
      if (meta.job && await appliedJobs.findOne({_id:meta.job},{session})) return;
      const head = await heads.findOne({_id:board},{session});
      const doc = open(head.state);
      try {
        const before = Y.encodeStateVector(doc);
        doc.transact(()=>edit(doc));
        validate(doc);
        const update = encode(Y.encodeStateAsUpdate(doc,before));
        if (update!=='AAA=') {
          const seq = head.seq+1;
          const state = encode(Y.encodeStateAsUpdate(doc));
          assert(Buffer.byteLength(state)<15_000_000,413,'Board state is too large');
          await heads.updateOne({_id:board},{$set:{seq,state}},{session});
          await events.insertOne({board,seq,update,at:new Date(),...meta},{session});
          if (seq%100===0) {
            const checkpoint={board,seq,state,objects:values(doc),at:new Date(),reason:'checkpoint'};
            if (Buffer.byteLength(JSON.stringify(checkpoint))<15_000_000) {
              await snapshots.updateOne({board,seq},{$setOnInsert:checkpoint},{upsert:true,session});
              await events.deleteMany({board,seq:{$lt:seq-99}},{session});
            }
          }
        }
        if (meta.job) await appliedJobs.insertOne({_id:meta.job,board},{session});
      } finally { doc.destroy(); }
    },{readConcern:{level:'snapshot'},writeConcern:{w:'majority'}}));
  }

  async function rpc(path,body,method='POST') {
    const [,namespace,board,operation,key] = path.split('/');
    assert(namespace==='internal',404,'Board operation not found');
    id.parse(board);
    if (operation==='state' && method==='GET') return state(board);
    if (operation==='objects' && method==='GET') {
      const doc=open((await state(board)).update);
      try { return {objects:values(doc)}; } finally { doc.destroy(); }
    }
    if (operation==='objects' && method==='POST') {
      const key=randomUUID(), fields=object.parse(body);
      await mutate(board,doc=>put(doc,key,fields,true));
      return {id:key};
    }
    if (operation==='objects' && method==='PATCH') {
      const fields=patch.parse(body);
      await mutate(board,doc=>put(doc,id.parse(key),fields,false));
      return {id:key};
    }
    if (operation==='batch' && method==='POST') {
      assert(Array.isArray(body.objects)&&body.objects.length<=200,400,'Invalid batch');
      const items=body.objects.map(({id:key,createId,...fields})=>[id.parse(key||createId||randomUUID()),key?patch.parse(fields):object.parse(fields),!key]);
      await mutate(board,doc=>{
        for (const [key,fields,create] of items) {
          if (create || doc.getMap('objects').has(key)) put(doc,key,fields,create);
        }
      },{actor:id.parse(body.actor),job:id.parse(body.job)});
      return {ids:items.map(([key])=>key)};
    }
    if (operation==='history' && method==='GET') {
      const versions=await snapshots.find({board},{projection:{state:0,objects:0}}).sort({seq:-1}).limit(50).toArray();
      return {versions};
    }
    if (operation==='history' && method==='POST') {
      const {seq,update}=await state(board);
      const doc=open(update);
      try {
        const version={board,seq,state:update,objects:values(doc),at:new Date(),reason:'saved'};
        assert(Buffer.byteLength(JSON.stringify(version))<15_000_000,413,'Version too large');
        await snapshots.updateOne({board,seq},{$setOnInsert:version},{upsert:true});
        return {seq};
      } finally { doc.destroy(); }
    }
    if (operation==='restore' && method==='POST') {
      const version=await snapshots.findOne({board,seq:body.seq});
      assert(version,404,'Version not found');
      await mutate(board,doc=>{
        const objects=doc.getMap('objects'), keys=new Set(version.objects.map(({id})=>id));
        for (const key of objects.keys()) if (!keys.has(key)) objects.delete(key);
        for (const {id:key,...fields} of version.objects) {
          const item=objects.get(key);
          if (item) for (const field of item.keys()) if (!(field in fields)) item.delete(field);
          put(doc,key,fields,true);
        }
      });
      return {ok:true};
    }
    throw Object.assign(new Error('Board operation not found'),{status:404});
  }

  return {
    rpc,state,cursors,
    update:(board,update)=>mutate(board,doc=>Y.applyUpdate(doc,decode(update))),
    eventsAfter:(board,seq)=>events.find({board,seq:{$gt:seq}}).sort({seq:1}).limit(100).toArray()
  };
}
