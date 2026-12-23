import {send} from '@vercel/queue';
import {createVercelServer} from '../apps/api/src/vercel-server.js';

export default await createVercelServer(({id})=>send('mirro-facilitator',{id},{idempotencyKey:id}));
