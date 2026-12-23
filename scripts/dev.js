import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';

let mongo;
if (!process.env.MONGO_URL) {
  const { MongoMemoryServer } = await import('mongodb-memory-server');
  const dbPath = resolve('.local-data/mongo');
  await mkdir(dbPath, { recursive: true });
  mongo = await MongoMemoryServer.create({ instance: { dbPath, storageEngine: 'wiredTiger' } });
  process.env.MONGO_URL = mongo.getUri();
  console.log('Started local MongoDB with data in .local-data/mongo.');
}
process.env.INTERNAL_SECRET ||= randomBytes(32).toString('hex');
const ports = { api: process.env.API_PORT || 3000, sync: process.env.SYNC_PORT || 3001 };
process.env.API_ORIGIN ||= 'http://127.0.0.1:' + ports.api;
process.env.SYNC_ORIGIN ||= 'http://127.0.0.1:' + ports.sync;
const paths = ['apps/api/src/index.js', 'apps/sync/src/index.js', 'apps/worker/src/index.js', 'node_modules/vite/bin/vite.js'];
const children = paths.map((path, i) => spawn(process.execPath, i === 3 ? [path, 'apps/web', '--host', '127.0.0.1'] : [path], {stdio:'inherit', env: process.env}));
let closing = false;
async function close(code = 0) {
  if (closing) return;
  closing = true;
  children.forEach((child) => child.kill());
  if (mongo) await mongo.stop();
  process.exit(code);
}
children.forEach((child) => child.on('exit', (code) => close(code ?? 1)));
process.on('SIGINT', () => close());
process.on('SIGTERM', () => close());
