import React, {useEffect,useRef,useState} from 'react';
import {createRoot} from 'react-dom/client';
import {editable,useBoard} from './realtime.js';
import {apiOrigin} from './endpoints.js';

const templates = [
  ['select','↖','Select'],['pan','✥','Pan'],['sticky','▤','Sticky note'],['rect','▭','Rectangle'],
  ['ellipse','◯','Ellipse'],['text','T','Text'],['connector','↗','Connector'],['frame','▣','Frame']
];
const defaults = {
  sticky:[180,144,'#fff1a8'], rect:[168,92,'#e9dcff'], ellipse:[148,100,'#d7f9e8'],
  text:[200,78,'#ffffff'], frame:[340,235,'#e9dcff'], connector:[140,80,'#514b68']
};
const request = async (token,path,method='GET',data) => {
  const response = await fetch(apiOrigin+'/api'+path,{
    method,headers:{'content-type':'application/json',...(token ? {authorization:'Bearer '+token} : {})},
    body:data === undefined ? undefined : JSON.stringify(data)
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || 'Request failed');
  return result;
};

function Brand() { return <span className="brand"><span className="logo">m</span> Mirro</span>; }

function Lobby({token,onToken,share}) {
  const [mode,setMode] = useState('login');
  const [workspace,setWorkspace] = useState('');
  const [title,setTitle] = useState('');
  const [spaces,setSpaces] = useState([]);
  const [boards,setBoards] = useState([]);
  const [status,setStatus] = useState('');
  const refresh = async () => {
    const [list,ws] = await Promise.all([request(token,'/boards'),request(token,'/workspaces')]);
    setBoards(list.boards); setSpaces(ws.workspaces);
    setWorkspace((value) => value || ws.workspaces[0]?._id || '');
  };
  useEffect(() => { if (token) refresh().catch((error) => setStatus(error.message)); },[token]);
  async function authenticate(event) {
    event.preventDefault();
    setStatus('');
    const data = Object.fromEntries(new FormData(event.currentTarget));
    try {
      const result = share ? await request(null,'/share/'+share+'/redeem','POST',data) : await request(null,'/auth/'+mode,'POST',data);
      onToken(result.token);
      if (share) location.assign('/boards/'+result.board_id);
    } catch (error) { setStatus(error.message); }
  }
  async function create(event) {
    event.preventDefault();
    try {
      const {board} = await request(token,'/boards','POST',{title,workspace});
      location.assign('/boards/'+board._id);
    } catch (error) { setStatus(error.message); }
  }
  async function newWorkspace(event) {
    event.preventDefault();
    const form = event.currentTarget;
    try {
      const {workspace} = await request(token,'/workspaces','POST',{name:new FormData(form).get('name')});
      setWorkspace(workspace._id);
      form.reset();
      await refresh();
    } catch (error) { setStatus(error.message); }
  }
  return <main className="lobby">
    <header><Brand />{token && <button onClick={async () => {
      try { await request(token,'/auth/logout','POST',{}); } finally { onToken(''); }
    }}>Sign out</button>}</header>
    {(!token || share) ? <section className="welcome">
      <div className="welcome-copy"><h1>Good ideas need room.</h1><p>A shared whiteboard for thinking through what comes next.</p>
      <form onSubmit={authenticate}>
        {(share || mode === 'register') && <label>Name<input name="name" required maxLength="100" autoComplete="name"/></label>}
        {!share && <><label>Email<input name="email" type="email" required autoComplete="email"/></label>
        <label>Password<input name="password" type="password" minLength="10" required autoComplete={mode === 'register' ? 'new-password' : 'current-password'}/></label></>}
        <button className="primary">{share ? 'Join board' : mode === 'login' ? 'Sign in' : 'Create account'}</button>
      </form>
      {!share && <button className="quiet" onClick={() => setMode(mode === 'login' ? 'register' : 'login')}>{mode === 'login' ? 'Create an account' : 'Back to sign in'}</button>}</div>
      <div className="sample" aria-hidden="true"><div className="note note-one">What could we try next?</div><div className="note note-two">Sketch the idea</div><div className="note note-three">Find the first step</div></div>
    </section> : <section className="dashboard"><h1>Your boards</h1>
      {spaces.length > 0 && <form className="inline" onSubmit={create}><label>Workspace<select value={workspace} onChange={(event) => setWorkspace(event.target.value)}>{spaces.map((space) => <option key={space._id} value={space._id}>{space.name}</option>)}</select></label><label>Board name<input value={title} onChange={(event) => setTitle(event.target.value)} required/></label><button className="primary">Create board</button></form>}
      <form className="inline" onSubmit={newWorkspace}><label>New workspace<input name="name" required maxLength="100"/></label><button>Create workspace</button></form>
      <div className="board-list">{boards.map((board) => <a key={board._id} href={'/boards/'+board._id}>{board.title}<span>↗</span></a>)}</div>
    </section>}
    {status && <div className="toast" role="status">{status}</div>}
  </main>;
}

function Board({board,token}) {
  const {session,objects,presence,role,status} = useBoard(board,token);
  const [title,setTitle] = useState('Whiteboard');
  const [view,setView] = useState({x:0,y:0,k:1});
  const [tool,setTool] = useState('select');
  const [selected,setSelected] = useState(() => { const id = new URLSearchParams(location.search).get("object"); return id ? [id] : []; });
  const [editing,setEditing] = useState(null);
  const [preview,setPreview] = useState(null);
  const [panel,setPanel] = useState(() => new URLSearchParams(location.search).has('object') ? 'comments' : '');
  const [notice,setNotice] = useState('');
  const [versions,setVersions] = useState([]);
  const [comments,setComments] = useState([]);
  const [notifications,setNotifications] = useState([]);
  const [mentionToast,setMentionToast] = useState(null);
  const [restoreVersion,setRestoreVersion] = useState(null);
  const notificationIds = useRef(null);
  const restoreDialog = useRef(null);
  const [job,setJob] = useState(null);
  const jobObjects = useRef(new Set());
  const [progress,setProgress] = useState(0);
  const [prompt,setPrompt] = useState('');
  const [shareRole,setShareRole] = useState('viewer');
  const [link,setLink] = useState('');
  const svg = useRef(null);
  const gesture = useRef(null);
  const connector = useRef(null);
  const space = useRef(false);
  const path = '/boards/'+board;
  const mayEdit = editable(role);
  const first = selected[0];
  const map = new Map(objects.map((item) => [item.id,item]));
  const call = (suffix,method='GET',data) => request(token,path+suffix,method,data);
  const safe = async (action) => {
    try { await action(); } catch (error) { setNotice(error.message); }
  };
  useEffect(() => { call('/access').then(({title}) => setTitle(title)).catch((error) => setNotice(error.message)); },[board,token]);
  useEffect(() => {
    if (panel !== 'comments') return;
    const refresh = () => safe(async () => {
      setComments((await call('/comments')).comments);
    });
    refresh();
    const timer = setInterval(refresh,2200);
    return () => clearInterval(timer);
  },[panel,board,token]);
  useEffect(() => {
    let active = true;
    let timer;
    async function refresh() {
      try {
        const {notifications:items} = await request(token,'/notifications');
        if (!active) return;
        const previous = notificationIds.current;
        const latest = items.find(({_id}) => previous && !previous.has(_id));
        notificationIds.current = new Set(items.map(({_id}) => _id));
        setNotifications(items);
        if (latest) setMentionToast(latest);
      } catch {
        // Retry transient network errors in the next poll.
      } finally {
        if (active) timer = setTimeout(refresh,2200);
      }
    }
    refresh();
    return () => { active = false; clearTimeout(timer); };
  },[token]);
  useEffect(() => {
    if (!mentionToast) return;
    const timer = setTimeout(() => setMentionToast(null),6500);
    return () => clearTimeout(timer);
  },[mentionToast]);
  useEffect(() => {
    if (restoreVersion !== null) restoreDialog.current.showModal();
  },[restoreVersion]);
  useEffect(() => {
    if (!job) return;
    const timer = setInterval(() => safe(async () => {
      const result = await call('/jobs/'+job);
      setProgress(result.progress);
      if (result.status === 'done' || result.status === 'failed') {
        setJob(null);
        if (result.status === 'done') {
          setNotice('Facilitator result added to the board.');
          const previous = jobObjects.current;
          const {objects:current} = await call('/objects');
          fit(current.filter((item) => !previous.has(item.id)));
        } else setNotice(result.error);
      }
    }),600);
    return () => clearInterval(timer);
  },[job]);
  useEffect(() => {
    function keydown(event) {
      if (/INPUT|TEXTAREA|SELECT/.test(event.target.tagName)) return;
      if (event.code === 'Space') { event.preventDefault(); space.current = true; }
      if (event.key === 'Escape') { setSelected([]); setEditing(null); }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'z') {
        event.preventDefault(); if (event.shiftKey) session?.redo(); else session?.undo();
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === 'y') {
        event.preventDefault(); session?.redo();
      }
      if (event.key === 'Delete' || event.key === 'Backspace') {
        session?.change((map) => { for (const id of selected) map.delete(id); });
        setSelected([]);
      }
    }
    const keyup = (event) => { if (event.code === 'Space') space.current = false; };
    window.addEventListener('keydown',keydown);
    window.addEventListener('keyup',keyup);
    return () => { window.removeEventListener('keydown',keydown); window.removeEventListener('keyup',keyup); };
  },[session,selected]);
  const position = (event) => {
    const bounds = svg.current.getBoundingClientRect();
    return {x:(event.clientX-bounds.left-view.x)/view.k,y:(event.clientY-bounds.top-view.y)/view.k};
  };
  function start(event,item,resize=false) {
    if (event.button !== 0 && event.button !== 1) return;
    if (event.target.tagName === 'TEXTAREA') return;
    event.stopPropagation();
    const point = position(event);
    if (tool === 'pan' || event.button === 1 || space.current) {
      gesture.current = {kind:'pan',x:event.clientX,y:event.clientY,view};
    } else if (tool === 'connector' && item && mayEdit) {
      if (!connector.current) { connector.current = item.id; setSelected([item.id]); setNotice('Select the destination object.'); return; }
      if (connector.current !== item.id) {
        const id = session.create({type:'connector',x:point.x,y:point.y,w:1,h:1,text:'',from:connector.current,to:item.id});
        setSelected([id]);
      }
      connector.current = null; setTool('select');
      return;
    } else if (tool !== 'select' && mayEdit) {
      const [w,h,color] = defaults[tool];
      const key = session.create({type:tool,x:point.x,y:point.y,w,h,text:'',color});
      setSelected([key]); setTool('select');
      if (tool === 'sticky' || tool === 'text') setEditing(key);
      return;
    } else if (item) {
      const next = event.shiftKey ? (selected.includes(item.id) ? selected.filter((id) => id !== item.id) : [...selected,item.id]) : (selected.includes(item.id) ? selected : [item.id]);
      setSelected(next);
      if (!mayEdit || event.shiftKey) return;
      gesture.current = {kind:resize ? 'resize' : 'move',point,ids:resize ? [item.id] : next};
    } else { setSelected([]); return; }
    svg.current.setPointerCapture(event.pointerId);
  }
  function move(event) {
    const point = position(event);
    session?.cursor(point);
    const current = gesture.current;
    if (!current) return;
    if (current.kind === 'pan') {
      setView({...current.view,x:current.view.x+event.clientX-current.x,y:current.view.y+event.clientY-current.y});
    } else {
      setPreview({ids:current.ids,kind:current.kind,dx:point.x-current.point.x,dy:point.y-current.point.y});
    }
  }
  function stop(event) {
    const current = gesture.current;
    gesture.current = null;
    setPreview(null);
    if (!current || current.kind === 'pan' || event.type === 'pointercancel') return;
    const point = position(event);
    const dx = point.x-current.point.x;
    const dy = point.y-current.point.y;
    if (Math.abs(dx)+Math.abs(dy) < 2) return;
    session.change((map) => {
      for (const key of current.ids) {
        const entry = map.get(key);
        if (!entry) continue;
        if (current.kind === 'resize') {
          entry.set('w',Math.max(36,entry.get('w')+dx)); entry.set('h',Math.max(28,entry.get('h')+dy));
        } else {
          entry.set('x',entry.get('x')+dx); entry.set('y',entry.get('y')+dy);
        }
      }
    });
  }
  function fit(items) {
    const bounds = items.filter((item) => item.type !== 'connector');
    if (!bounds.length || !svg.current) return;
    const minX = Math.min(...bounds.map(({x}) => x));
    const minY = Math.min(...bounds.map(({y}) => y));
    const maxX = Math.max(...bounds.map(({x,w}) => x+w));
    const maxY = Math.max(...bounds.map(({y,h}) => y+h));
    const width = svg.current.clientWidth;
    const height = svg.current.clientHeight;
    const k = Math.max(.12,Math.min(1,(width-60)/(maxX-minX),(height-120)/(maxY-minY)));
    setView({k,x:(width-(maxX+minX)*k)/2,y:(height-(maxY+minY)*k)/2});
  }
  function zoom(factor,px=svg.current.clientWidth/2,py=svg.current.clientHeight/2) {
    setView((old) => {
      const k = Math.max(.12,Math.min(4,old.k*factor));
      return {k,x:px-(px-old.x)*k/old.k,y:py-(py-old.y)*k/old.k};
    });
  }
  useEffect(() => {
    const canvas = svg.current;
    const wheel = (event) => {
      event.preventDefault();
      if (event.ctrlKey || event.metaKey) {
        const bounds = canvas.getBoundingClientRect();
        zoom(Math.exp(-event.deltaY*.008),event.clientX-bounds.left,event.clientY-bounds.top);
      } else setView((old) => ({...old,x:old.x-event.deltaX,y:old.y-event.deltaY}));
    };
    canvas.addEventListener('wheel',wheel,{passive:false});
    return () => canvas.removeEventListener('wheel',wheel);
  },[]);
  async function facilitator(kind) {
    setNotice('');
    await safe(async () => {
      jobObjects.current = new Set(objects.map(({id}) => id));
      const {id} = await call('/jobs','POST',{kind,selection:selected,prompt});
      setJob(id); setProgress(0);
    });
  }
  function box(item) {
    if (!preview?.ids.includes(item.id)) return item;
    return preview.kind === 'resize' ? {...item,w:Math.max(36,item.w+preview.dx),h:Math.max(28,item.h+preview.dy)} :
      {...item,x:item.x+preview.dx,y:item.y+preview.dy};
  }
  function draw(original) {
    const item = box(original);
    const {id,type,x,y,w,h,text,color} = item;
    const active = selected.includes(id);
    const stroke = active ? '#7052d4' : type === 'frame' ? '#a99bc9' : '#37295122';
    const handlers = {onPointerDown:(event) => start(event,item),onDoubleClick:() => { if (mayEdit) setEditing(id); }};
    if (type === 'connector') {
      const from = map.has(item.from) ? box(map.get(item.from)) : null;
      const to = map.has(item.to) ? box(map.get(item.to)) : null;
      const x1=from ? from.x+from.w/2 : x, y1=from ? from.y+from.h/2 : y;
      let x2=to ? to.x+to.w/2 : x+w, y2=to ? to.y+to.h/2 : y+h;
      if (to && (x1!==x2 || y1!==y2)) {
        const scale=Math.min(to.w/2/Math.abs(x1-x2),to.h/2/Math.abs(y1-y2));
        x2+=(x1-x2)*scale; y2+=(y1-y2)*scale;
      }
      return <g key={id} data-object-id={id} data-object-type={type} {...handlers}><line x1={x1} y1={y1} x2={x2} y2={y2} stroke="transparent" strokeWidth="14"/><line x1={x1} y1={y1} x2={x2} y2={y2} stroke={active ? '#7052d4' : color || '#514b68'} strokeWidth="2" markerEnd="url(#arrow)" pointerEvents="none"/></g>;
    }
    return <g key={id} data-object-id={id} data-object-type={type} transform={'translate('+x+' '+y+')'} {...handlers}>
      {type === 'ellipse' ? <ellipse cx={w/2} cy={h/2} rx={w/2} ry={h/2} fill={color || '#d7f9e8'} stroke={stroke} strokeWidth={active ? 2 : 1}/> :
        <rect width={w} height={h} rx={type === 'sticky' ? 4 : 8} fill={type === 'frame' ? '#fbf8ff' : type === 'text' ? 'transparent' : color || defaults[type][2]} stroke={type === 'text' && !active ? 'transparent' : stroke} strokeWidth={active ? 2 : 1}/>}
      <foreignObject x="10" y="8" width={Math.max(10,w-20)} height={Math.max(10,h-16)} pointerEvents={editing === id ? 'all' : 'none'}>
        {editing === id ? <textarea aria-label="Object text" autoFocus maxLength="8000" defaultValue={text} onBlur={(event) => {
          const value=event.target.value;
          session.change((map) => { if (map.has(id)) map.get(id).set('text',value); });
          setEditing(null);
        }} onKeyDown={(event) => { if (event.key==='Escape' || (event.key==='Enter' && (event.ctrlKey || event.metaKey))) event.currentTarget.blur(); }}/> :
          <div className={'object-text '+type}>{text}</div>}
      </foreignObject>
      {active && mayEdit && <rect aria-label="Resize object" x={w-6} y={h-6} width="12" height="12" rx="2" fill="#fff" stroke="#7052d4" onPointerDown={(event) => start(event,item,true)} style={{cursor:'nwse-resize'}}/>}
    </g>;
  }
  return <main className="editor">
    <header className="topbar"><a href="/" aria-label="All boards"><Brand /></a><div className="board-name">{title}</div>
      <span className={status==='Live' ? 'status live' : 'status'}><i/>{status}</span>
      <div className="head-actions">
        <button onClick={() => setPanel(panel==='notifications'?'':'notifications')} aria-label="Notifications">♢</button>
        <button onClick={() => { setPanel(panel==='history'?'':'history'); safe(async () => setVersions((await call('/history')).versions)); }}>History</button>
        {role==='owner' && <button className="primary" onClick={() => setPanel(panel==='share'?'':'share')}>Share</button>}
      </div>
    </header>
    <svg ref={svg} className={'canvas '+(tool==='pan'?'grab':'')} style={{backgroundSize:(22*view.k)+'px '+(22*view.k)+'px',backgroundPosition:view.x+'px '+view.y+'px'}} aria-label="Collaborative whiteboard"
      onPointerDown={(event) => start(event)} onPointerMove={move} onPointerUp={stop} onPointerCancel={stop}>
      <defs><marker id="arrow" markerWidth="7" markerHeight="7" refX="6" refY="3.5" orient="auto"><path d="M0 0 L7 3.5 L0 7 Z" fill="#514b68"/></marker></defs>
      <g transform={'translate('+view.x+' '+view.y+') scale('+view.k+')'}>
        {objects.filter((item) => item.type==='frame').map(draw)}
        {objects.filter((item) => item.type==='connector').map(draw)}
        {objects.filter((item) => item.type!=='frame' && item.type!=='connector').map(draw)}
        {Object.values(presence).map((cursor) => <g key={cursor.peerId} aria-label={'Cursor: '+cursor.name} transform={'translate('+cursor.x+' '+cursor.y+')'} pointerEvents="none"><path d="M0 0 L14 8 L7 9 L5 15 Z" fill="#7052d4"/><text x="15" y="18" fill="#4e33a0" fontSize="13">{cursor.name}</text></g>)}
      </g>
    </svg>
    {objects.length===0 && status==='Live' && <div className="empty"><strong>A little room to think</strong><span>{mayEdit ? 'Pick a tool and click anywhere to get started.' : 'This board is empty.'}</span></div>}
    <nav className="toolbar" aria-label="Canvas tools">{templates.map(([key,icon,label]) => <button key={key} title={label} aria-label={label} aria-pressed={tool===key} disabled={!mayEdit && !['select','pan'].includes(key)} onClick={() => {connector.current=null;setTool(key);}}>{icon}</button>)}</nav>
    <div className="zoom" aria-label="Zoom controls"><button aria-label="Zoom out" onClick={() => zoom(.8)}>−</button><button aria-label="Reset view" onClick={() => setView({x:0,y:0,k:1})}>{Math.round(view.k*100)}%</button><button aria-label="Fit board" title="Fit board" onClick={() => fit(objects)}>Fit</button><button aria-label="Zoom in" onClick={() => zoom(1.25)}>+</button></div>
    <div className="quick">
      {mayEdit && <><button aria-label="Undo" title="Undo" onClick={() => session?.undo()}>↶</button><button aria-label="Redo" title="Redo" onClick={() => session?.redo()}>↷</button></>}
      <button onClick={() => setPanel(panel==='comments'?'':'comments')}>Comments</button>
      {mayEdit && <button className="accent" onClick={() => setPanel(panel==='ai'?'':'ai')}>✦ Facilitator</button>}
    </div>
    {panel && <aside className="panel" aria-label={panel} key={panel}><div className="panel-head"><h2>{{ai:'Facilitator',share:'Share board',history:'Version history',comments:'Comments',notifications:'Notifications'}[panel]}</h2><button aria-label="Close panel" onClick={() => setPanel('')}>×</button></div>
      {panel==='ai' && <><label>Diagram prompt<textarea value={prompt} onChange={(event) => setPrompt(event.target.value)} placeholder="Draw the architecture of a URL shortener"/></label>
        <button disabled={!!job || !prompt.trim()} onClick={() => facilitator('diagram')}>Generate diagram</button>
        <button disabled={!!job || !selected.some((key) => map.get(key)?.type==='sticky')} onClick={() => facilitator('cluster')}>Cluster selected notes</button>
        <button disabled={!!job} onClick={() => facilitator('summary')}>Summarize board</button>
        {job && <label>Facilitator progress<progress value={progress} max="100"/></label>}</>}
      {panel==='share' && <><label>Link permission<select value={shareRole} onChange={(event) => setShareRole(event.target.value)}><option>viewer</option><option>commenter</option><option>editor</option></select></label>
        <button className="primary" onClick={() => safe(async () => {const result=await call('/shares','POST',{role:shareRole});setLink(location.origin+result.path);})}>Create share link</button>
        {link && <label>Share link<input readOnly value={link} onFocus={(event) => event.target.select()}/></label>}
        <form onSubmit={(event) => {event.preventDefault();const data=Object.fromEntries(new FormData(event.currentTarget));safe(async () => {await call('/members','POST',data);setNotice('Board access updated.');});}}>
          <label>Member email<input name="email" type="email" required/></label><label>Role<select name="role"><option>viewer</option><option>commenter</option><option>editor</option></select></label><button>Grant access</button>
        </form></>}
      {panel==='history' && <>{mayEdit && <button onClick={() => safe(async () => {await call('/history','POST',{});setVersions((await call('/history')).versions);})}>Save current version</button>}
        {versions.length===0 && <p>No saved versions yet.</p>}
        {versions.map((version) => <div className="entry" key={version.seq}><strong>Version {version.seq}</strong><span>{new Date(version.at).toLocaleString()}</span>
          {role==='owner' && <button onClick={() => setRestoreVersion(version.seq)}>Restore</button>}</div>)}</>}
      {panel==='comments' && <>{!first && <p>Select an object to open its comments.</p>}{first && <>
        {comments.filter((comment) => comment.object===first).map((comment) => <div className="entry" key={comment._id}><strong>{comment.author}</strong><span>{comment.text}</span></div>)}
        {role && role!=='viewer' && <form onSubmit={(event) => {
          event.preventDefault();const form=event.currentTarget;const text=new FormData(form).get('text');
          safe(async () => {const {comment}=await call('/comments','POST',{object:first,text});setComments((list) => [...list,comment]);form.reset();});
        }}><label>Comment<textarea name="text" maxLength="2000" required placeholder="Use @name@example.com to mention a board member"/></label><button className="primary">Post comment</button></form>}</>}</>}
      {panel==='notifications' && <>{notifications.length===0 && <p>No mentions yet.</p>}{notifications.map((item) => <a className="entry" key={item._id} href={'/boards/'+item.board+'?object='+item.object}>{item.from} mentioned you</a>)}</>}
    </aside>}
    <dialog ref={restoreDialog} className="confirm-dialog" aria-labelledby="restore-title" aria-describedby="restore-description" onClose={() => setRestoreVersion(null)}>
      <form method="dialog" onSubmit={(event) => {
        if (event.nativeEvent.submitter?.value !== 'restore') return;
        const seq = restoreVersion;
        safe(async () => { await call('/restore','POST',{seq}); setNotice('Version restored.'); });
      }}>
        <h2 id="restore-title">Restore version {restoreVersion}?</h2>
        <p id="restore-description">Everyone on this board will see the restored objects.</p>
        <div className="confirm-actions"><button value="cancel" autoFocus>Cancel</button><button className="primary" value="restore">Restore version</button></div>
      </form>
    </dialog>
    <div className="toast-stack">
      {notice && <div className="toast" role="status">{notice}<button aria-label="Dismiss" onClick={() => setNotice('')}>×</button></div>}
      {mentionToast && <div className="toast" role="status">
        <span>{mentionToast.from} mentioned you</span>
        <a href={'/boards/'+mentionToast.board+'?object='+mentionToast.object}>View comment</a>
        <button aria-label="Dismiss notification" onClick={() => setMentionToast(null)}>×</button>
      </div>}
    </div>
  </main>;
}

function App() {
  const parts = location.pathname.split('/');
  const board = ['board','boards','b'].includes(parts[1]) ? parts[2] : null;
  const share = parts[1]==='share' ? parts[2] : null;
  const [token,setToken] = useState(() => {
    const url=new URL(location.href);
    const supplied=url.searchParams.get('token') || new URLSearchParams(url.hash.replace(/^#/,'')).get('token');
    if (supplied) {
      sessionStorage.setItem('mirro-token',supplied);
      url.searchParams.delete('token'); url.hash=''; history.replaceState(null,'',url);
      return supplied;
    }
    return sessionStorage.getItem('mirro-token') || '';
  });
  const save = (value) => { sessionStorage.setItem('mirro-token',value); setToken(value); };
  return board && token ? <Board key={board+token} board={board} token={token}/> : <Lobby token={token} onToken={save} share={share}/>;
}

createRoot(document.getElementById('root')).render(<App/>);
