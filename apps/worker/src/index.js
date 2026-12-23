import { setTimeout as delay } from 'node:timers/promises';
import { plan } from './plan.js';
import { connect, internalSecret, sync } from '../../../packages/shared/index.js';

const db = await connect();
internalSecret();
const jobs = db.collection('jobs');

while (true) {
  try {
    const job = await jobs.findOneAndUpdate({status:'queued'}, {$set:{status:'running',progress:15,started:new Date()}}, {sort:{created:1},returnDocument:'after'});
    if (!job) { await delay(550); continue; }
    try {
      const path = '/internal/' + job.board;
      const {objects} = await sync(path + '/objects',undefined,'GET');
      const result = await plan(job,objects);
      await jobs.updateOne({_id:job._id},{$set:{progress:80}});
      await sync(path + '/batch',{objects:result,actor:job.actor,job:job._id});
      await jobs.updateOne({_id:job._id},{$set:{status:'done',progress:100,finished:new Date()}});
    } catch (error) {
      console.error('Facilitator job failed', job._id, error.name);
      await jobs.updateOne({_id:job._id},{$set:{status:'failed',error:'Facilitator could not complete this job. Please try again.',finished:new Date()}});
    }
  } catch (error) {
    console.error('Facilitator queue unavailable',error.name);
    await delay(2000);
  }
}
