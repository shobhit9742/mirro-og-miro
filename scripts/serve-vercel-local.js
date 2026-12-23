import {createVercelServer} from '../apps/api/src/vercel-server.js';
import {runFacilitatorJob} from '../apps/worker/src/distributed-job.js';

const server=await createVercelServer(({db,store,id})=>{
  setImmediate(()=>{
    runFacilitatorJob(db,store,id).catch(async error=>{
      console.error('Local facilitator failed',error.name);
      await db.collection('jobs').updateOne({_id:id,status:'queued'},{$set:{status:'failed',error:'Facilitator could not complete this job. Please try again.'}});
    });
  });
});
server.listen(Number(process.argv[2]||3000),'127.0.0.1');
