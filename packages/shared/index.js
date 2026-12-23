import { MongoClient } from 'mongodb';
import { z } from 'zod';
import { timingSafeEqual } from 'node:crypto';

export const id = z.uuid();
export const role = z.enum(['owner', 'editor', 'commenter', 'viewer']);
export const canEdit = (role) => role === 'owner' || role === 'editor';
export const object = z.strictObject({
  type: z.enum(['sticky','rect','ellipse','text','connector','frame']),
  x: z.number().min(-1e7).max(1e7), y: z.number().min(-1e7).max(1e7),
  w: z.number().positive().max(1e5), h: z.number().positive().max(1e5),
  text: z.string().max(8000),
  color: z.string().regex(/^#[0-9a-f]{6}$/i).optional(),
  from: id.optional(), to: id.optional()
});
export const patch = object.partial();

export async function connect() {
  if (!process.env.MONGO_URL) throw Error('MONGO_URL is required');
  const client = await new MongoClient(process.env.MONGO_URL).connect();
  return client.db(process.env.MONGO_DB || 'mirro');
}

export function internalSecret() {
  const secret = process.env.INTERNAL_SECRET;
  if (!secret || secret.length < 32) throw Error('INTERNAL_SECRET must contain at least 32 characters');
  return secret;
}

export function isInternal(value) {
  const actual = Buffer.from(value || '');
  const expected = Buffer.from(internalSecret());
  return actual.length === expected.length && timingSafeEqual(actual, expected);
}

export async function sync(path, payload, method = 'POST') {
  const response = await fetch((process.env.SYNC_ORIGIN || 'http://127.0.0.1:3001') + path, {
    method,
    headers: { 'content-type': 'application/json', 'x-internal-secret': internalSecret() },
    body: payload === undefined ? undefined : JSON.stringify(payload),
    signal: AbortSignal.timeout(15000)
  });
  const result = await response.json();
  if (!response.ok) throw Object.assign(Error(result.error), { status: response.status });
  return result;
}

export function errorHandler(error, req, res, next) {
  const status = error instanceof z.ZodError ? 400 : error.code === 11000 ? 409 : error.status || 500;
  if (status >= 500) console.error(req.method, req.path, error.name, error.code || '');
  res.status(status).json({ error: status >= 500 ? 'Service unavailable' : error.message });
}

export function assert(condition, status, message) {
  if (!condition) throw Object.assign(Error(message), { status });
}
