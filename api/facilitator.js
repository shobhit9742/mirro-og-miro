import {handleCallback} from '@vercel/queue';
import {connect,id} from '../packages/shared/index.js';
import {createBoardStore} from '../apps/sync/src/distributed.js';
import {runFacilitatorJob} from '../apps/worker/src/distributed-job.js';

let runtime;
function initialize() {
  return runtime ??= connect().then(async db=>({db,store:await createBoardStore(db)})).catch(error=>{
    runtime=undefined;
    throw error;
  });
}

export const POST=handleCallback(async (message,metadata)=>{
  const parsed=id.safeParse(message?.id);
  if (!parsed.success) return;
  const {db,store}=await initialize();
  try {
    await runFacilitatorJob(db,store,parsed.data);
  } catch (error) {
    if (metadata.deliveryCount < 4) throw error;
    await db.collection('jobs').updateOne({_id:parsed.data,status:'queued'},{$set:{
      status:'failed',error:'Facilitator could not complete this job. Please try again.',finished:new Date()
    }});
  }
},{visibilityTimeoutSeconds:125});
