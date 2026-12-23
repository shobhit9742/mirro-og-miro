import {useEffect, useState} from 'react';
import * as Y from 'yjs';
import {IndexeddbPersistence} from 'y-indexeddb';
import {apiOrigin,boardSocketUrl} from './endpoints.js';

const encode = (data) => {
  let binary = '';
  for (let i = 0; i < data.length; i += 8192) binary += String.fromCharCode(...data.subarray(i,i+8192));
  return btoa(binary);
};
const decode = (data) => Uint8Array.from(atob(data), (char) => char.charCodeAt(0));
export const editable = (role) => role === 'owner' || role === 'editor';

export function useBoard(board, token) {
  const [session,setSession] = useState(null);
  const [objects,setObjects] = useState([]);
  const [title,setTitle] = useState('Whiteboard');
  const [presence,setPresence] = useState({});
  const [role,setRole] = useState(null);
  const [status,setStatus] = useState('Connecting');
  useEffect(() => {
    const doc = new Y.Doc();
    const map = doc.getMap('objects');
    const local = Symbol('local');
    const remote = Symbol('remote');
    const ai = Symbol('facilitator');
    const undo = new Y.UndoManager(map,{trackedOrigins:new Set([local,ai]),captureTimeout:0});
    const prefetched = window.takeMirroBoardPrefetch?.(board,token);
    const initialRequest = prefetched?.controller || new AbortController();
    let persistence;
    let ws, timer, render, ready = false, closed = false, rejected = false, lastCursor = 0, userId, currentRole, ownPeer;
    const schedule = () => {
      if (render) return;
      render = requestAnimationFrame(() => {
        render = null;
        setObjects([...map].map(([id,value]) => ({id,...value.toJSON()})));
      });
    };
    const send = (message) => {
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message));
    };
    const connect = () => {
      if (closed || rejected || !navigator.onLine || (ws && ws.readyState < WebSocket.CLOSED)) return;
      ws = new WebSocket(boardSocketUrl(board));
      ws.onopen = () => send({type:'hello',token});
      ws.onmessage = ({data}) => {
        const message = JSON.parse(data);
        if (message.type === 'ready') {
          userId = message.userId;
          ownPeer = message.peerId;
          currentRole = message.role;
          setRole(currentRole);
          Y.applyUpdate(doc,decode(message.update),remote);
          if (editable(currentRole)) {
            const pending = Y.encodeStateAsUpdate(doc,decode(message.vector));
            if (pending.length > 2) send({type:'update',update:encode(pending)});
          }
          ready = true;
          setStatus('Live');
          schedule();
        }
        if (message.type === 'update') {
          Y.applyUpdate(doc,decode(message.update),message.actor === userId ? ai : remote);
        }
        if (message.type === 'cursor' && message.peerId !== ownPeer) {
          setPresence((previous) => ({...previous,[message.peerId]:message}));
        }
        if (message.type === 'leave') {
          setPresence((previous) => {
            const copy = {...previous};
            delete copy[message.peerId];
            return copy;
          });
        }
      };
      ws.onclose = ({code}) => {
        ready = false;
        if (closed) return;
        setPresence({});
        if (code === 1008) {
          rejected = true;
          currentRole = null;
          setRole(null);
          setStatus('Access or update rejected');
          return;
        }
        setStatus('Offline');
        if (navigator.onLine) timer = setTimeout(connect,1200);
      };
    };
    const offline = () => {
      ready = false;
      clearTimeout(timer);
      ws?.close();
      setStatus('Offline');
    };
    window.addEventListener('offline',offline);
    window.addEventListener('online',connect);
    doc.on('update',(update,origin) => {
      schedule();
      if (ready && editable(currentRole) && (origin === local || origin === undo)) {
        send({type:'update',update:encode(update)});
      }
    });
    setSession({
      change(work) {
        if (editable(currentRole)) doc.transact(() => work(map),local);
      },
      create(fields) {
        const key = crypto.randomUUID();
        this.change((map) => {
          const entry = new Y.Map();
          for (const [field,value] of Object.entries(fields)) entry.set(field,value);
          map.set(key,entry);
        });
        return key;
      },
      cursor(point) {
        const now = performance.now();
        if (ready && now - lastCursor >= 55) {
          lastCursor = now;
          send({type:'cursor',...point});
        }
      },
      undo:() => { if (editable(currentRole)) undo.undo(); },
      redo:() => { if (editable(currentRole)) undo.redo(); }
    });
    const initialState = prefetched?.response || fetch(apiOrigin + '/api/boards/' + board + '/access?state=1', {
      headers:{authorization:'Bearer ' + token}, signal:initialRequest.signal
    });
    initialState.then(async (response) => {
      if (!response?.ok) return;
      const access = await response.json();
      if (closed) return;
      setTitle(access.title);
      if (!ready && access.update) Y.applyUpdate(doc,decode(access.update),remote);
    }).catch(() => {
      // The WebSocket and local cache remain available when the initial request fails.
    });
    crypto.subtle.digest('SHA-256',new TextEncoder().encode(token)).then(async (hash) => {
      if (closed) return;
      persistence = new IndexeddbPersistence('mirro:' + board + ':' + encode(new Uint8Array(hash)),doc);
      await persistence.whenSynced;
      if (!closed) { schedule(); if (navigator.onLine) connect(); else offline(); }
    }).catch(() => { if (!closed) connect(); });
    return () => {
      closed = true;
      initialRequest.abort();
      clearTimeout(timer);
      window.removeEventListener('offline',offline);
      window.removeEventListener('online',connect);
      cancelAnimationFrame(render);
      ws?.close();
      persistence?.destroy();
      doc.destroy();
    };
  },[board,token]);
  return {session,objects,presence,role,status,title};
}
