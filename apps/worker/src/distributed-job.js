import {randomUUID} from 'node:crypto';
import {id} from '../../../packages/shared/index.js';
import {plan} from './plan.js';

export async function runFacilitatorJob(db,store,jobId) {
  id.parse(jobId);
  const jobs=db.collection('jobs');
  const lease=randomUUID();
  const now=new Date();
  const job=await jobs.findOneAndUpdate({
    _id:jobId,$or:[{status:'queued'},{status:'running',leaseUntil:{$lte:now}}]
  },{$set:{status:'running',progress:15,lease,leaseUntil:new Date(+now+100000)}},{returnDocument:'after'});
  if (!job) {
    if ((await jobs.findOne({_id:jobId},{projection:{status:1}}))?.status==='running') throw new Error('Job is still leased');
    return;
  }
  const filter={_id:jobId,lease};
  try {
    if (!await db.collection('applied_board_jobs').findOne({_id:jobId})) {
      const internal='/internal/'+job.board;
      const {objects}=await store.rpc(internal+'/objects',undefined,'GET');
      const result=await plan(job,objects);
      const claim=await jobs.updateOne(filter,{$set:{progress:80}});
      if (!claim.matchedCount) throw new Error('Facilitator job lease lost');
      await store.rpc(internal+'/batch',{objects:result,actor:job.actor,job:jobId});
    }
    await jobs.updateOne(filter,{$set:{status:'done',progress:100,finished:new Date()},$unset:{lease:1,leaseUntil:1}});
  } catch (error) {
    await jobs.updateOne(filter,{$set:{status:'queued',progress:0},$unset:{lease:1,leaseUntil:1}});
    throw error;
  }
}
