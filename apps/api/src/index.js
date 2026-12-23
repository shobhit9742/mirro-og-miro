import express from 'express';
import { randomUUID, randomBytes, createHash, scrypt as derive, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { z } from 'zod';
import { assert, canEdit, connect, errorHandler, id, internalSecret, role, sync } from '../../../packages/shared/index.js';

export const db = await connect();
if (process.env.MIRRO_VERCEL !== '1') internalSecret();
export const app = express();
let boardTransport = sync;
let enqueueJob;
export function configureRuntime({transport,enqueue}) {
  boardTransport = transport;
  enqueueJob = enqueue;
}
const store = (name) => db.collection(name);
const users = store('users');
const sessions = store('sessions');
const boards = store('boards');
const workspaces = store('workspaces');
const shares = store('shares');
const comments = store('comments');
const notifications = store('notifications');
const jobs = store('jobs');
const scrypt = promisify(derive);
const digest = (token) => createHash('sha256').update(token).digest('hex');
const secret = () => randomBytes(32).toString('base64url');
const name = z.string().trim().min(1).max(100);
const email = z.email().max(254).transform((value) => value.toLowerCase());
const credentials = z.object({ email, password: z.string().min(10).max(200) });
const publicUser = ({_id, name, email}) => ({id: _id, name, email});
await Promise.all([
  users.createIndex({email: 1}, {unique: true}),
  sessions.createIndex({expires: 1}, {expireAfterSeconds: 0}),
  shares.createIndex({expires: 1}, {expireAfterSeconds: 0}),
  jobs.createIndex({status: 1, created: 1}),
  boards.createIndex({workspace: 1}),
  comments.createIndex({board: 1, created: 1}),
  notifications.createIndex({user: 1, created: -1})
]);

app.disable('x-powered-by');
const webOrigin = process.env.MIRRO_WEB_ORIGIN;
if (webOrigin) {
  app.use('/api', (req, res, next) => {
    res.vary('Origin');
    const origin = req.get('origin');
    if (!origin) return next();
    if (origin !== webOrigin) return res.status(403).json({error:'Browser origin is not allowed'});
    res.set({
      'Access-Control-Allow-Origin': webOrigin,
      'Access-Control-Allow-Methods': 'GET, POST, PATCH',
      'Access-Control-Allow-Headers': 'Authorization, Content-Type'
    });
    if (req.method === 'OPTIONS') return res.sendStatus(204);
    next();
  });
}
app.use(express.json({limit: '256kb'}));
async function session(user, board, grant) {
  const token = secret();
  await sessions.insertOne({_id: digest(token), user, board, grant, expires: new Date(Date.now() + (board ? 1 : 14) * 86400000)});
  return token;
}
async function sessionIdentity(token) {
  assert(typeof token==='string' && /^[A-Za-z0-9_-]{43}$/.test(token), 401, 'Bearer token required');
  const current = await sessions.findOne({_id: digest(token), expires: {$gt: new Date()}});
  assert(current, 401, 'Session expired');
  const user = await users.findOne({_id: current.user});
  assert(user, 401, 'User not found');
  return {user,session:current};
}
async function authenticate(req, res, next) {
  const token = /^Bearer (.+)$/.exec(req.get('authorization') || '')?.[1];
  Object.assign(req,await sessionIdentity(token));
  next();
}
async function findBoardAccess(boardId,user,session) {
  const board = await boards.findOne({_id:id.parse(boardId)});
  assert(board, 404, 'Board not found');
  assert(!session.board || session.board === board._id, 403, 'Board access denied');
  const share = session.grant && await shares.findOne({_id: session.grant, board: board._id, expires: {$gt: new Date()}});
  const access = board.owner === user._id ? 'owner' : board.members[user._id] || share?.role;
  assert(access, 403, 'Board access denied');
  return {board,role:access};
}
async function boardAccess(req,res,next) {
  Object.assign(req,await findBoardAccess(req.params.board,req.user,req.session));
  next();
}
export async function permission(boardId, token) {
  const {user,session}=await sessionIdentity(token);
  const {role}=await findBoardAccess(boardId,user,session);
  return {role,name:user.name,userId:user._id};
}
const requireEdit = (req, res, next) => { assert(canEdit(req.role), 403, 'Editing permission required'); next(); };
const requireOwner = (req, res, next) => { assert(req.role === 'owner', 403, 'Owner permission required'); next(); };
async function makeBoard(owner, workspace, title, members = {}) {
  const board = {_id: randomUUID(), owner, workspace, title, members, created: new Date()};
  await boards.insertOne(board);
  return board;
}

app.get('/api/health', (_, res) => res.json({ok: true}));
app.post('/api/auth/register', async (req, res) => {
  const input = credentials.extend({name}).parse(req.body);
  const salt = secret();
  const hash = (await scrypt(input.password, salt, 64)).toString('hex');
  const user = {_id: randomUUID(), email: input.email, name: input.name, salt, hash};
  await users.insertOne(user);
  await workspaces.insertOne({_id: randomUUID(), owner: user._id, name: 'My workspace'});
  res.status(201).json({user: publicUser(user), token: await session(user._id)});
});
app.post('/api/auth/login', async (req, res) => {
  const input = credentials.parse(req.body);
  const user = await users.findOne({email: input.email});
  const hash = await scrypt(input.password, user?.salt || 'unavailable-account', 64);
  const expected = user?.hash ? Buffer.from(user.hash, 'hex') : Buffer.alloc(64);
  assert(timingSafeEqual(hash, expected) && user?.hash, 401, 'Invalid credentials');
  res.json({user: publicUser(user), token: await session(user._id)});
});
app.post('/api/eval/session', async (req, res) => {
  assert(process.env.EVAL_ENABLED === 'true', 404, 'Not found');
  const identities = Object.fromEntries(['owner', 'editor', 'commenter', 'viewer'].map((kind) => {
    const key = randomUUID();
    return [kind, {_id: key, name: 'Eval ' + kind, email: key + '@eval.invalid'}];
  }));
  await users.insertMany(Object.values(identities));
  const workspace = {_id: randomUUID(), owner: identities.owner._id, name: 'Evaluation workspace'};
  await workspaces.insertOne(workspace);
  const members = Object.fromEntries(['editor','commenter','viewer'].map((kind) => [identities[kind]._id, kind]));
  const board = await makeBoard(identities.owner._id, workspace._id, 'Evaluation board', members);
  const tokens = await Promise.all(Object.values(identities).map((user) => session(user._id, board._id)));
  res.status(201).json({board_id: board._id, owner_token: tokens[0], editor_token: tokens[1], commenter_token: tokens[2], viewer_token: tokens[3]});
});
app.post('/api/share/:key/redeem', async (req, res) => {
  assert(/^[A-Za-z0-9_-]{43}$/.test(req.params.key), 404, 'Share link not found');
  const share = await shares.findOne({_id: digest(req.params.key), expires: {$gt: new Date()}});
  assert(share, 404, 'Share link not found');
  const guest = {_id: randomUUID(), name: name.parse(req.body.name), email: randomUUID() + '@guest.invalid'};
  await users.insertOne(guest);
  res.json({board_id: share.board, token: await session(guest._id, share.board, share._id), user: publicUser(guest)});
});

app.use('/api', authenticate);
app.get('/api/me', (req, res) => res.json({user: publicUser(req.user), board: req.session.board}));
app.post('/api/auth/logout', async (req, res) => {
  await sessions.deleteOne({_id: req.session._id});
  res.json({ok: true});
});
app.get('/api/workspaces', async (req, res) => {
  const list = req.session.board ? [] : await workspaces.find({owner: req.user._id}).toArray();
  res.json({workspaces: list});
});
app.post('/api/workspaces', async (req, res) => {
  assert(!req.session.board, 403, 'Workspace access required');
  const workspace = {_id: randomUUID(), owner: req.user._id, name: name.parse(req.body.name)};
  await workspaces.insertOne(workspace);
  res.status(201).json({workspace});
});
app.get('/api/boards', async (req, res) => {
  const filter = req.session.board ? {_id: req.session.board} : {$or: [{owner: req.user._id}, {['members.' + req.user._id]: {$exists: true}}]};
  const list = await boards.find(filter, {projection: {members: 0}}).sort({created: -1}).toArray();
  res.json({boards: list});
});
app.post('/api/boards', async (req, res) => {
  assert(!req.session.board, 403, 'Workspace access required');
  const workspace = id.parse(req.body.workspace);
  assert(await workspaces.findOne({_id: workspace, owner: req.user._id}), 403, 'Workspace access required');
  res.status(201).json({board: await makeBoard(req.user._id, workspace, name.parse(req.body.title))});
});
const route = app.route.bind(app);
const prefix = '/api/boards/:board';
app.use(prefix, boardAccess);
app.get(prefix + '/access', async (req, res) => {
  const access = {role: req.role, name: req.user.name, userId: req.user._id, title: req.board.title};
  if (req.query.state === '1') {
    res.set('Cache-Control', 'private, no-store');
    const state = await boardTransport(internal(req, '/state'), undefined, 'GET');
    return res.json({...access, update: state.update});
  }
  res.json(access);
});
app.post(prefix + '/members', requireOwner, async (req, res) => {
  const target = await users.findOne({email: email.parse(req.body.email)});
  assert(target && target._id !== req.user._id, 404, 'Member not found');
  const grant = role.exclude(['owner']).parse(req.body.role);
  await boards.updateOne({_id: req.board._id}, {$set: {['members.' + target._id]: grant}});
  res.json({ok: true});
});
app.post(prefix + '/shares', requireOwner, async (req, res) => {
  const token = secret();
  const grant = role.exclude(['owner']).parse(req.body.role);
  await shares.insertOne({_id: digest(token), board: req.board._id, role: grant, expires: new Date(Date.now() + 7 * 86400000)});
  res.status(201).json({path: '/share/' + token});
});
const internal = (req, tail) => '/internal/' + req.board._id + tail;
route(prefix + '/objects')
  .get(async (req, res) => res.json(await boardTransport(internal(req, '/objects'), undefined, 'GET')))
  .post(requireEdit, async (req, res) => res.status(201).json(await boardTransport(internal(req, '/objects'), req.body)));
app.patch(prefix + '/objects/:key', requireEdit, async (req, res) => {
  res.json(await boardTransport(internal(req, '/objects/' + id.parse(req.params.key)), req.body, 'PATCH'));
});
app.get(prefix + '/history', async (req, res) => res.json(await boardTransport(internal(req, '/history'), undefined, 'GET')));
app.post(prefix + '/history', requireEdit, async (req, res) => res.status(201).json(await boardTransport(internal(req, '/history'), {})));
app.post(prefix + '/restore', requireOwner, async (req, res) => {
  res.json(await boardTransport(internal(req, '/restore'), {seq: z.number().int().nonnegative().parse(req.body.seq)}));
});
app.get(prefix + '/comments', async (req, res) => {
  res.json({comments: await comments.find({board: req.board._id}).sort({created: 1}).limit(2000).toArray()});
});
app.post(prefix + '/comments', async (req, res) => {
  assert(req.role !== 'viewer', 403, 'Commenting permission required');
  const object = id.parse(req.body.object);
  const text = z.string().trim().min(1).max(2000).parse(req.body.text);
  const {objects} = await boardTransport(internal(req, '/objects'), undefined, 'GET');
  assert(objects.some(({id}) => id === object), 404, 'Object not found');
  const mentioned = [...text.matchAll(/@([\w.+-]+@[\w.-]+\.[a-z]{2,})/gi)].map((match) => match[1].toLowerCase());
  const eligible = [req.board.owner, ...Object.keys(req.board.members)].filter((key) => key !== req.user._id);
  const recipients = await users.find({_id: {$in: eligible}, email: {$in: mentioned}}).project({_id: 1}).toArray();
  const comment = {_id: randomUUID(), board: req.board._id, object, text, author: req.user.name, created: new Date()};
  await comments.insertOne(comment);
  if (recipients.length) await notifications.insertMany(recipients.map(({_id}) => ({user: _id, board: req.board._id, object, comment: comment._id, from: req.user.name, created: new Date()})));
  res.status(201).json({comment});
});
app.get('/api/notifications', async (req, res) => res.json({notifications: await notifications.find({user: req.user._id}).sort({created: -1}).limit(30).toArray()}));
app.post(prefix + '/jobs', requireEdit, async (req, res) => {
  const input = z.object({kind: z.enum(['cluster','diagram','summary']), selection: z.array(id).max(100).default([]), prompt: z.string().trim().max(3000).default('')}).parse(req.body);
  assert(input.kind !== 'cluster' || input.selection.length, 400, 'Select sticky notes to cluster');
  assert(input.kind !== 'diagram' || input.prompt.length, 400, 'Describe your diagram');
  const job = {_id: randomUUID(), board: req.board._id, actor: req.user._id, ...input, status: 'queued', progress: 0, created: new Date()};
  await jobs.insertOne(job);
  if (enqueueJob) {
    try {
      await enqueueJob(job._id);
    } catch (error) {
      await jobs.updateOne({_id:job._id,status:'queued'},{$set:{status:'failed',error:'Could not queue the facilitator job.'}});
      throw error;
    }
  }
  res.status(202).json({id: job._id});
});
app.get(prefix + '/jobs/:job', async (req, res) => {
  const job = await jobs.findOne({_id: id.parse(req.params.job), board: req.board._id});
  assert(job, 404, 'Job not found');
  res.json({status: job.status, progress: job.progress, error: job.error});
});
app.use(errorHandler);
if (process.env.MIRRO_VERCEL !== '1') app.listen(Number(process.env.API_PORT || 3000), process.env.BIND_HOST || '127.0.0.1');
