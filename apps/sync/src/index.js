import express from 'express';
import * as Y from 'yjs';
import { randomUUID } from 'node:crypto';
import { WebSocketServer } from 'ws';
import { assert, canEdit, connect, errorHandler, id, internalSecret, isInternal, object, patch } from '../../../packages/shared/index.js';

const db = await connect();
internalSecret();
const events = db.collection('board_updates');
const snapshots = db.collection('board_snapshots');
await events.createIndex({ board: 1, seq: 1 }, { unique: true });
await snapshots.createIndex({ board: 1, seq: -1 }, { unique: true });

const rooms = new Map();
const encode = (bytes) => Buffer.from(bytes).toString('base64');
const decode = (bytes) => Buffer.from(bytes, 'base64');
const values = (doc) => Array.from(doc.getMap('objects'), ([id, value]) => ({ id, ...value.toJSON() }));
const broadcast = (room, message) => {
  const data = JSON.stringify(message);
  for (const peer of room.peers) {
    if (peer.readyState !== 1) continue;
    if (peer.bufferedAmount > 8_000_000) peer.close(1013, 'Reconnect to catch up');
    else peer.send(data);
  }
};

async function load(board) {
  const doc = new Y.Doc();
  doc.getMap('objects');
  const snapshot = await snapshots.find({ board }).sort({ seq: -1 }).limit(1).next();
  let seq = snapshot?.seq ?? 0;
  if (snapshot) Y.applyUpdate(doc, decode(snapshot.state));
  for await (const event of events.find({ board, seq: { $gt: seq } }).sort({ seq: 1 })) {
    Y.applyUpdate(doc, decode(event.update));
    seq = event.seq;
  }
  return { doc, seq, peers: new Set(), tail: Promise.resolve() };
}

async function run(board, task) {
  id.parse(board);
  if (!rooms.has(board)) {
    const loading = load(board).catch((error) => {
      rooms.delete(board);
      throw error;
    });
    rooms.set(board, loading);
  }
  const room = await rooms.get(board);
  const result = room.tail.then(() => task(room));
  room.tail = result.catch(() => {});
  return result;
}

function upsert(doc, key, fields, create) {
  const map = doc.getMap('objects');
  let entry = map.get(key);
  if (!entry && create) {
    entry = new Y.Map();
    map.set(key, entry);
  }
  assert(entry, 404, 'Object not found');
  for (const [field, value] of Object.entries(fields)) entry.set(field, value);
}

async function change(board, room, edit, meta = {}) {
  const candidate = new Y.Doc();
  try {
    Y.applyUpdate(candidate, Y.encodeStateAsUpdate(room.doc));
    await edit(candidate);
    const map = candidate.getMap('objects');
    assert(map.size <= 10000, 413, 'Board object limit reached');
    assert(candidate.share.size === 1 && candidate.store.pendingStructs === null && candidate.store.pendingDs === null, 400, 'Invalid or incomplete board update');
    for (const [key, entry] of map) {
      id.parse(key);
      assert(entry instanceof Y.Map, 400, 'Invalid object');
      object.parse(entry.toJSON());
    }
    const update = Y.encodeStateAsUpdate(candidate, Y.encodeStateVector(room.doc));
    if (update.length === 2) return;
    const seq = room.seq + 1;
    assert(update.length < 8_000_000, 413, 'Update too large');
    await events.insertOne({ board, seq, update: encode(update), at: new Date(), ...meta });
    Y.applyUpdate(room.doc, update);
    room.seq = seq;
    broadcast(room, { type: 'update', update: encode(update), ...meta });
    if (seq % 100 === 0) {
      const state = encode(Y.encodeStateAsUpdate(room.doc));
      const checkpoint = { board, seq, state, objects: values(room.doc), at: new Date(), reason: 'checkpoint' };
      if (Buffer.byteLength(JSON.stringify(checkpoint)) < 15_000_000) {
        try {
          await snapshots.insertOne(checkpoint);
          await events.deleteMany({ board, seq: { $lte: seq } });
        } catch (error) {
          console.error('Board compaction failed', error.name);
        }
      }
    }
  } finally {
    candidate.destroy();
  }
}

const app = express();
app.get('/health', (_, res) => res.json({ ok: true }));
app.use(express.json({ limit: '10mb' }));
app.use('/internal', (req, res, next) => {
  assert(isInternal(req.get('x-internal-secret')), 403, 'Internal access required');
  next();
});
app.get('/internal/:board/state', async (req, res) => {
  const update = await run(req.params.board, ({doc}) => encode(Y.encodeStateAsUpdate(doc)));
  res.json({update});
});

app.get('/internal/:board/objects', async (req, res) => {
  res.json(await run(req.params.board, ({doc}) => ({ objects: values(doc) })));
});
app.post('/internal/:board/objects', async (req, res) => {
  const key = randomUUID();
  const fields = object.parse(req.body);
  await run(req.params.board, (room) => change(req.params.board, room, (doc) => upsert(doc, key, fields, true)));
  res.status(201).json({ id: key });
});
app.patch('/internal/:board/objects/:key', async (req, res) => {
  const fields = patch.parse(req.body);
  const key = id.parse(req.params.key);
  await run(req.params.board, (room) => change(req.params.board, room, (doc) => upsert(doc, key, fields, false)));
  res.json({ id: key });
});
app.post('/internal/:board/batch', async (req, res) => {
  assert(Array.isArray(req.body.objects) && req.body.objects.length <= 200, 400, 'Invalid batch');
  const items = req.body.objects.map(({id: key, createId, ...fields}) => [id.parse(key || createId || randomUUID()), key ? patch.parse(fields) : object.parse(fields), !key]);
  await run(req.params.board, (room) => change(req.params.board, room, (doc) => {
    doc.transact(() => {
      for (const [key, fields, create] of items) {
        if (create || doc.getMap('objects').has(key)) upsert(doc, key, fields, create);
      }
    });
  }, { actor: req.body.actor, job: req.body.job }));
  res.json({ ids: items.map(([key]) => key) });
});
app.get('/internal/:board/history', async (req, res) => {
  const versions = await snapshots.find({board: id.parse(req.params.board)}, {projection: {state: 0, objects: 0}}).sort({seq: -1}).limit(50).toArray();
  res.json({ versions });
});
app.post('/internal/:board/history', async (req, res) => {
  const board = req.params.board;
  const seq = await run(board, async (room) => {
    const version = { board, seq: room.seq, state: encode(Y.encodeStateAsUpdate(room.doc)), objects: values(room.doc), at: new Date(), reason: 'saved' };
    assert(Buffer.byteLength(JSON.stringify(version)) < 15_000_000, 413, 'Version too large');
    await snapshots.updateOne({board, seq: room.seq}, {$setOnInsert: version}, {upsert: true});
    return room.seq;
  });
  res.status(201).json({ seq });
});
app.post('/internal/:board/restore', async (req, res) => {
  const board = req.params.board;
  await run(board, async (room) => {
    const version = await snapshots.findOne({board, seq: req.body.seq});
    assert(version, 404, 'Version not found');
    await change(board, room, (doc) => doc.transact(() => {
      const map = doc.getMap('objects');
      const keys = new Set(version.objects.map(({id}) => id));
      for (const key of map.keys()) if (!keys.has(key)) map.delete(key);
      for (const {id: key, ...fields} of version.objects) {
        const entry = map.get(key);
        if (entry) for (const field of entry.keys()) if (!(field in fields)) entry.delete(field);
        upsert(doc, key, fields, true);
      }
    }));
  });
  res.json({ ok: true });
});
app.use(errorHandler);
const server = app.listen(Number(process.env.SYNC_PORT || 3001), process.env.BIND_HOST || '127.0.0.1');
const sockets = new WebSocketServer({ noServer: true, maxPayload: 8_000_000 });
const apiOrigin = process.env.API_ORIGIN || 'http://127.0.0.1:3000';
const webOrigin = process.env.MIRRO_WEB_ORIGIN;

async function permission(board, token) {
  const response = await fetch(apiOrigin + '/api/boards/' + board + '/access', {
    headers: { authorization: 'Bearer ' + token }, signal: AbortSignal.timeout(5000)
  });
  if (!response.ok) throw Error('Access denied');
  return response.json();
}

server.on('upgrade', (req, socket, head) => {
  if (webOrigin && req.headers.origin && req.headers.origin !== webOrigin) return socket.destroy();
  const path = new URL(req.url, 'http://localhost').pathname;
  const board = path.split('/').at(-1);
  if (!path.startsWith('/sync/') || !id.safeParse(board).success) return socket.destroy();
  sockets.handleUpgrade(req, socket, head, (peer) => {
    let identity;
    let bearer;
    let room;
    let queue = Promise.resolve();
    let alive = true;
    const peerId = randomUUID();
    const timer = setTimeout(() => peer.close(1008, 'Authentication required'), 7000);
    const heartbeat = setInterval(() => {
      if (!alive) return peer.terminate();
      alive = false;
      peer.ping();
    }, 30000);
    peer.on('pong', () => { alive = true; });
    peer.on('error', () => peer.terminate());
    peer.on('close', () => {
      clearTimeout(timer);
      clearInterval(heartbeat);
      if (room) {
        room.peers.delete(peer);
        broadcast(room, { type: 'leave', peerId });
      }
    });
    peer.on('message', (raw) => {
      queue = queue.then(async () => {
        const message = JSON.parse(raw.toString());
        if (!identity) {
          assert(message.type === 'hello' && typeof message.token === 'string', 401, 'Authentication required');
          bearer = message.token;
          identity = await permission(board, bearer);
          await run(board, (active) => {
            if (peer.readyState !== 1) return;
            room = active;
            room.peers.add(peer);
            clearTimeout(timer);
            peer.send(JSON.stringify({ type: 'ready', role: identity.role, userId: identity.userId, peerId,
              update: encode(Y.encodeStateAsUpdate(room.doc)), vector: encode(Y.encodeStateVector(room.doc)) }));
          });
          return;
        }
        if (message.type === 'update') {
          const access = await permission(board, bearer);
          assert(canEdit(access.role), 403, 'Editing permission required');
          assert(typeof message.update === 'string', 400, 'Invalid update');
          await run(board, (active) => change(board, active, (doc) => {
            doc.getMap('objects');
            Y.applyUpdate(doc, decode(message.update));
          }));
          peer.send(JSON.stringify({type: 'ack'}));
        }
        if (message.type === 'cursor' && Number.isFinite(message.x) && Number.isFinite(message.y)) {
          broadcast(room, {type: 'cursor', peerId, name: identity.name, x: message.x, y: message.y});
        }
      }).catch(() => peer.close(1008, 'Message rejected'));
    });
  });
});
