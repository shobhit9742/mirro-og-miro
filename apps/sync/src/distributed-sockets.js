import {randomUUID} from 'node:crypto';
import {WebSocketServer} from 'ws';
import {assert,canEdit,id} from '../../../packages/shared/index.js';

export function attachDistributedSockets(server,store,permission) {
  const sockets=new WebSocketServer({noServer:true,maxPayload:8_000_000});
  const rooms=new Map();

  function send(peer,message) {
    if (peer.socket.readyState!==1) return;
    if (peer.socket.bufferedAmount>8_000_000) peer.socket.close(1013,'Reconnect to catch up');
    else peer.socket.send(JSON.stringify(message));
  }

  async function poll(board,room) {
    try {
      if (!room.peers.size) return;
      const peers=[...room.peers];
      const since=Math.min(...peers.map(peer=>peer.seq));
      const [events,cursors]=await Promise.all([
        store.eventsAfter(board,since),
        store.cursors.find({board,expires:{$gt:new Date()}},{projection:{name:1,x:1,y:1,updated:1}}).toArray()
      ]);
      for (const peer of peers) {
        if (events[0]?.seq>peer.seq+1) {
          const state=await store.state(board);
          send(peer,{type:'update',update:state.update});
          peer.seq=state.seq;
        } else {
          for (const event of events) {
            if (event.seq<=peer.seq) continue;
            send(peer,{type:'update',update:event.update,actor:event.actor,job:event.job});
            peer.seq=event.seq;
          }
        }
        const current=new Map();
        for (const {_id:peerId,name,x,y,updated} of cursors) {
          if (peerId===peer.id) continue;
          current.set(peerId,updated.getTime());
          if (current.get(peerId)!==peer.cursors.get(peerId)) send(peer,{type:'cursor',peerId,name,x,y});
        }
        for (const peerId of peer.cursors.keys()) if (!current.has(peerId)) send(peer,{type:'leave',peerId});
        peer.cursors=current;
      }
    } catch (error) {
      console.error('Board polling failed',error.name);
      for (const peer of room.peers) peer.socket.close(1013,'Reconnect to catch up');
    } finally {
      if (room.peers.size) room.timer=setTimeout(()=>poll(board,room),200);
    }
  }

  server.on('upgrade',(req,socket,head)=>{
    const url=new URL(req.url,'http://localhost');
    const board=url.pathname.startsWith('/sync/') ? url.pathname.slice(6) : url.searchParams.get('__board');
    const origin=req.headers.origin;
    const allowed=process.env.MIRRO_WEB_ORIGIN;
    if (!id.safeParse(board).success || (allowed && origin && origin!==allowed)) return socket.destroy();
    sockets.handleUpgrade(req,socket,head,socket=>{
      const peer={id:randomUUID(),socket,seq:0,cursors:new Map()};
      let token, identity, room, lastCursor=0, work=Promise.resolve();
      let alive=true;
      const authenticate=setTimeout(()=>socket.close(1008,'Authentication required'),7000);
      const heartbeat=setInterval(()=>{
        if (!alive) return socket.terminate();
        alive=false;
        socket.ping();
      },30000);
      socket.on('pong',()=>{alive=true;});
      socket.on('error',()=>socket.terminate());
      socket.on('close',()=>{
        clearTimeout(authenticate);
        clearInterval(heartbeat);
        if (!room) return;
        room.peers.delete(peer);
        if (!room.peers.size) {
          clearTimeout(room.timer);
          rooms.delete(board);
        }
        store.cursors.deleteOne({_id:peer.id}).catch(()=>{});
      });
      socket.on('message',raw=>{
        work=work.then(async()=>{
          const message=JSON.parse(raw.toString());
          if (!identity) {
            assert(message.type==='hello'&&typeof message.token==='string',401,'Authentication required');
            token=message.token;
            identity=await permission(board,token);
            const state=await store.state(board);
            if (socket.readyState!==1) return;
            clearTimeout(authenticate);
            peer.seq=state.seq;
            if (!rooms.has(board)) rooms.set(board,{peers:new Set()});
            room=rooms.get(board);
            room.peers.add(peer);
            send(peer,{type:'ready',role:identity.role,userId:identity.userId,peerId:peer.id,update:state.update,vector:state.vector});
            if (room.peers.size===1) room.timer=setTimeout(()=>poll(board,room),0);
            return;
          }
          if (message.type==='update') {
            const access=await permission(board,token);
            assert(canEdit(access.role),403,'Editing permission required');
            assert(typeof message.update==='string',400,'Invalid update');
            await store.update(board,message.update);
            send(peer,{type:'ack'});
          }
          if (message.type==='cursor'&&Number.isFinite(message.x)&&Number.isFinite(message.y)&&Date.now()-lastCursor>=125) {
            lastCursor=Date.now();
            await store.cursors.updateOne({_id:peer.id},{$set:{
              board,name:identity.name,x:message.x,y:message.y,updated:new Date(),expires:new Date(lastCursor+30000)
            }},{upsert:true});
          }
        }).catch(error=>socket.close(error.status && error.status<500 ? 1008 : 1013,'Board message rejected'));
      });
    });
  });
}
