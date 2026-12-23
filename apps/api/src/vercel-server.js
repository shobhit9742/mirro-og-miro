import {createServer} from 'node:http';
import {createBoardStore} from '../../sync/src/distributed.js';
import {attachDistributedSockets} from '../../sync/src/distributed-sockets.js';

export async function createVercelServer(enqueue) {
  process.env.MIRRO_VERCEL='1';
  const {app,db,configureRuntime,permission}=await import('./index.js');
  const store=await createBoardStore(db);
  configureRuntime({transport:store.rpc,enqueue:id=>enqueue({db,store,id})});
  const server=createServer((req,res)=>{
    const url=new URL(req.url,'http://localhost');
    if (url.pathname==='/api/mirro') {
      const route=url.searchParams.get('__route');
      if (!route || !/^(auth|eval|boards|workspaces|share|notifications|health|me)(\/|$)/.test(route)) {
        res.writeHead(404).end();
        return;
      }
      url.searchParams.delete('__route');
      req.url='/api/'+route+url.search;
    }
    app(req,res);
  });
  attachDistributedSockets(server,store,permission);
  return server;
}
