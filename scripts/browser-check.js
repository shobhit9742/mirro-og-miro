import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {spawn} from 'node:child_process';
import {setTimeout as delay} from 'node:timers/promises';
import {MongoMemoryReplSet,MongoMemoryServer} from 'mongodb-memory-server';
import {MongoClient} from 'mongodb';
import * as Y from 'yjs';
import {createBoardStore} from '../apps/sync/src/distributed.js';
import {chromium} from '@playwright/test';

const distributed=process.env.MIRRO_VERCEL==='1';
const mongo=distributed ? await MongoMemoryReplSet.create({replSet:{count:1}}) : await MongoMemoryServer.create();
const api='http://127.0.0.1:13840';
const sync='http://127.0.0.1:13841';
const web='http://127.0.0.1:13842';
const secret='localhost-browser-test-internal-secret';
const gateway = process.env.MIRRO_TEST_CADDY_PATH;
const backend = 'http://127.0.0.1:13843';
const providerCalls=[];
const provider=createServer(async (req,res) => {
  const chunks=[];
  for await (const chunk of req) chunks.push(chunk);
  const body=JSON.parse(Buffer.concat(chunks).toString());
  const [instructions,input]=body.messages.map(({content}) => content);
  const data=JSON.parse(input);
  assert.equal(req.url,'/v1/chat/completions');
  assert.equal(req.headers.authorization,'Bearer local-provider-test-key');
  let output;
  if (instructions.includes('"themes"')) {
    providerCalls.push('cluster');
    output={themes:[{label:'Test theme',ids:data.map(({id}) => id)}]};
  } else if (instructions.includes('"nodes"')) {
    providerCalls.push('diagram');
    output={nodes:['URL client','Redirect API','Mapping store'],edges:[[0,1],[1,2]]};
  } else {
    providerCalls.push('summary');
    output={summary:'The team documented the idea.',actions:['Review the proposal']};
  }
  await delay(350);
  res.writeHead(200,{'content-type':'application/json'});
  res.end(JSON.stringify({choices:[{message:{content:JSON.stringify(output)}}]}));
});
provider.listen(0,'127.0.0.1');
await once(provider,'listening');
const providerUrl='http://127.0.0.1:'+provider.address().port+'/v1';
const env={...process.env,MONGO_URL:mongo.getUri(),MONGO_DB:'mirro_browser',EVAL_ENABLED:'true',
  API_PORT:'13840',API_ORIGIN:api,SYNC_PORT:'13841',SYNC_ORIGIN:sync,INTERNAL_SECRET:secret,AI_API_KEY:'local-provider-test-key',AI_BASE_URL:providerUrl,MIRRO_WEB_ORIGIN:gateway ? web : ''};
const serverArgs=distributed ? [
  ['scripts/serve-vercel-local.js','13840'],['scripts/serve-vercel-local.js','13841']
] : [['apps/api/src/index.js'],['apps/sync/src/index.js'],['apps/worker/src/index.js']];
const children=[...serverArgs,
  ['node_modules/vite/bin/vite.js','preview','apps/web','--host','127.0.0.1','--port','13842','--strictPort']
].map((args) => spawn(process.execPath,args,{env,stdio:['ignore','ignore','inherit']}));
if (gateway) {
  const gatewayEnv = {...env, MIRRO_BACKEND_SITE:backend};
  children.push(spawn(gateway,['run','--config','deploy/Caddyfile','--adapter','caddyfile'],
    {env:gatewayEnv,stdio:['ignore','ignore','inherit']}));
}
let browser;
const stop=async (child) => {
  if (child.exitCode===null && child.signalCode===null) {
    const done=once(child,'exit'); child.kill(); await done;
  }
};
async function get(url) {
  for (let count=0;count<100;count++) {
    if ((await fetch(url).catch(() => ({}))).ok) return;
    await delay(70);
  }
  assert.fail('Service did not start at '+url);
}

try {
  const syncHealth=sync+(distributed?'/api/health':'/health');
  await Promise.all([get(api+'/api/health'),get(syncHealth),get(web)]);
  if (gateway) {
    await get(backend+'/api/health');
    const blocked = await fetch(backend+'/internal/anything');
    assert.equal(blocked.status,404);
    const invalidOrigin = await fetch(backend+'/api/health',{headers:{origin:'http://unapproved.invalid'}});
    assert.equal(invalidOrigin.status,403);
    const preflight = await fetch(backend+'/api/health',{method:'OPTIONS',headers:{
      origin:web,'access-control-request-method':'GET','access-control-request-headers':'authorization'
    }});
    assert.equal(preflight.status,204);
    assert.equal(preflight.headers.get('access-control-allow-origin'),web);
    console.log('Production gateway: API forwarding, allowed preflight, origin rejection and private-route isolation passed.');
  }
  const provision=async () => {
    const response=await fetch(api+'/api/eval/session',{method:'POST'});
    assert.equal(response.status,201);
    return response.json();
  };
  const session=await provision();
  const endpoint=api+'/api/boards/'+session.board_id+'/objects';
  async function boardObjects() {
    const response=await fetch(endpoint,{headers:{authorization:'Bearer '+session.viewer_token}});
    assert.equal(response.status,200);
    return (await response.json()).objects;
  }
  async function hasObject(predicate) {
    for (let count=0;count<100;count++) {
      const item=(await boardObjects()).find(predicate);
      if (item) return item;
      await delay(35);
    }
    assert.fail('Object state did not propagate');
  }
  const apiWrite=async (text,x=260,y=180) => {
    const response=await fetch(endpoint,{method:'POST',headers:{'content-type':'application/json',authorization:'Bearer '+session.editor_token},
      body:JSON.stringify({type:'sticky',x,y,w:180,h:128,text})});
    assert.equal(response.status,201);
    return response.json();
  };
  browser=await chromium.launch(process.env.MIRRO_BROWSER_PATH ? {executablePath:process.env.MIRRO_BROWSER_PATH} : {});
  const ownerContext=await browser.newContext({viewport:{width:1440,height:900}});
  const editorContext=await browser.newContext({viewport:{width:1440,height:900}});
  const viewerContext=await browser.newContext({viewport:{width:400,height:850}});
  for (const context of [ownerContext,editorContext,viewerContext]) context.setDefaultTimeout(9000);
  const owner=await ownerContext.newPage();
  const editor=await editorContext.newPage();
  const viewer=await viewerContext.newPage();
  const open=(page,board,token) => page.goto(web+'/boards/'+board+'?token='+token,{waitUntil:'domcontentloaded'});
  await Promise.all([[owner,session.owner_token],[editor,session.editor_token],[viewer,session.viewer_token]]
    .map(([page,token]) => open(page,session.board_id,token)));
  await Promise.all([owner,editor,viewer].map((page) => page.getByText('Live',{exact:true}).waitFor()));
  const created=await apiWrite('Live from the evaluator');
  await Promise.all([owner,editor,viewer].map((page) => page.getByText('Live from the evaluator',{exact:true}).waitFor()));
  assert.equal(await viewer.getByRole('button',{name:'Sticky note',exact:true}).isDisabled(),true);
  const lobby=await (await browser.newContext()).newPage();
  await lobby.goto(web);
  await lobby.getByRole('button',{name:'Create an account'}).click();
  await lobby.getByLabel('Name',{exact:true}).fill('Browser Owner');
  await lobby.getByLabel('Email',{exact:true}).fill('browser-owner@example.com');
  await lobby.getByLabel('Password',{exact:true}).fill('browser-password-123');
  await lobby.getByRole('button',{name:'Create account'}).click();
  await lobby.getByRole('heading',{name:'Your boards'}).waitFor();
  await lobby.getByLabel('New workspace').fill('Research');
  await lobby.getByRole('button',{name:'Create workspace'}).click();
  await lobby.getByRole('option',{name:'Research'}).waitFor({state:'attached'});
  await lobby.getByLabel('Board name').fill('Team brainstorm');
  await lobby.getByRole('button',{name:'Create board'}).click();
  await lobby.getByText('Team brainstorm',{exact:true}).waitFor();
  await lobby.getByText('Live',{exact:true}).waitFor();
  await lobby.goto(web);
  await lobby.getByRole('link',{name:/Team brainstorm/}).waitFor();
  await lobby.getByRole('button',{name:'Sign out'}).click();
  await lobby.getByLabel('Email',{exact:true}).fill('browser-owner@example.com');
  await lobby.getByLabel('Password',{exact:true}).fill('browser-password-123');
  await lobby.getByRole('button',{name:'Sign in',exact:true}).click();
  await lobby.getByRole('link',{name:/Team brainstorm/}).waitFor();
  await owner.getByRole('button',{name:'Share',exact:true}).click();
  await owner.getByLabel('Link permission').selectOption('commenter');
  await owner.getByRole('button',{name:'Create share link'}).click();
  const href=await owner.getByLabel('Share link',{exact:true}).inputValue();
  assert.match(href,/\/share\//);
  const guest=await (await browser.newContext()).newPage();
  await guest.goto(href);
  await guest.getByLabel('Name',{exact:true}).fill('Browser Commenter');
  await guest.getByRole('button',{name:'Join board'}).click();
  await guest.getByText('Live',{exact:true}).waitFor();
  assert.equal(await guest.getByRole('button',{name:'Sticky note',exact:true}).isDisabled(),true);
  await owner.getByRole('button',{name:'Close panel'}).click();
  console.log('M1: browser registration, sign out, login, workspace and board creation, and commenter share redemption passed.');
  await owner.getByRole('button',{name:'Sticky note',exact:true}).click();
  await owner.mouse.click(610,340);
  await owner.getByRole('textbox',{name:'Object text'}).fill('Owner browser note');
  await owner.getByRole('textbox',{name:'Object text'}).press('Control+Enter');
  await editor.getByText('Owner browser note',{exact:true}).waitFor();
  await owner.getByRole('button',{name:'Undo',exact:true}).click();
  await editor.getByText('Owner browser note',{exact:true}).waitFor({state:'detached'});
  await owner.getByRole('button',{name:'Redo',exact:true}).click();
  await editor.getByText('Owner browser note',{exact:true}).waitFor();
  for (const [label,type,x,y] of [['Rectangle','rect',510,195],['Ellipse','ellipse',720,195],['Text','text',920,200],['Frame','frame',80,460]]) {
    await owner.getByRole('button',{name:label,exact:true}).click();
    await owner.mouse.click(x,y);
    if (type==='text') {
      await owner.getByRole('textbox',{name:'Object text'}).fill('Standalone text');
      await owner.getByRole('textbox',{name:'Object text'}).press('Control+Enter');
    }
    await editor.locator('[data-object-type="'+type+'"]').waitFor();
  }
  const rectangle=await hasObject(({type}) => type==='rect');
  const ellipse=await hasObject(({type}) => type==='ellipse');
  await owner.getByRole('button',{name:'Connector',exact:true}).click();
  await owner.mouse.click(540,220);
  await owner.mouse.click(780,237);
  await hasObject(({type,from,to}) => type==='connector' && from===rectangle.id && to===ellipse.id);
  await owner.mouse.move(540,220);
  await owner.mouse.down();
  await owner.mouse.move(600,250,{steps:5});
  await owner.mouse.up();
  const moved=await hasObject(({id,x,y}) => id===rectangle.id && x===rectangle.x+60 && y===rectangle.y+30);
  const handle=await owner.locator('[data-object-id="'+rectangle.id+'"] [aria-label="Resize object"]').boundingBox();
  assert.ok(handle);
  await owner.mouse.move(handle.x+6,handle.y+6);
  await owner.mouse.down();
  await owner.mouse.move(handle.x+46,handle.y+26,{steps:5});
  await owner.mouse.up();
  await hasObject(({id,w,h}) => id===rectangle.id && w===moved.w+40 && h===moved.h+20);
  await owner.getByRole('button',{name:'Pan',exact:true}).click();
  const beforePan=await owner.locator('[data-object-id="'+rectangle.id+'"]').boundingBox();
  await owner.mouse.move(1000,600);
  await owner.mouse.down();
  await owner.mouse.move(1070,640,{steps:4});
  await owner.mouse.up();
  const afterPan=await owner.locator('[data-object-id="'+rectangle.id+'"]').boundingBox();
  assert.equal(Math.round(afterPan.x-beforePan.x),70);
  await owner.getByRole('button',{name:'Zoom in',exact:true}).click();
  assert.equal(await owner.getByRole('button',{name:'Reset view'}).innerText(),'125%');
  await owner.getByRole('button',{name:'Reset view'}).click();
  await owner.getByRole('button',{name:'Select',exact:true}).click();
  console.log('M2: all six object types, linked connector, select, move, resize, pan, zoom, and synced undo/redo passed.');
  await owner.mouse.move(1100,420);
  await editor.locator('[aria-label="Cursor: Eval owner"]').waitFor();
  await editorContext.setOffline(true);
  await editor.getByText('Offline',{exact:true}).waitFor();
  await editor.getByRole('button',{name:'Sticky note',exact:true}).click();
  await editor.mouse.click(850,340);
  await editor.getByRole('textbox',{name:'Object text'}).fill('Editor offline note');
  await editor.getByRole('textbox',{name:'Object text'}).press('Control+Enter');
  assert.equal(await owner.getByText('Editor offline note',{exact:true}).count(),0);
  await apiWrite('Online while editor is offline',1050,450);
  await editorContext.setOffline(false);
  await editor.getByText('Live',{exact:true}).waitFor();
  await owner.getByText('Editor offline note',{exact:true}).waitFor();
  await editor.getByText('Online while editor is offline',{exact:true}).waitFor();
  console.log('M3: named live cursor and real offline/reconnect with edits on both sides passed.');
  const patch=await fetch(endpoint+'/'+created.id,{method:'PATCH',headers:{'content-type':'application/json',authorization:'Bearer '+session.owner_token},body:JSON.stringify({text:'Updated from API'})});
  assert.equal(patch.status,200);
  await viewer.getByText('Updated from API',{exact:true}).waitFor();
  await owner.getByRole('button',{name:'History',exact:true}).click();
  await owner.getByRole('button',{name:'Save current version'}).click();
  await owner.getByRole('button',{name:'Restore',exact:true}).waitFor();
  await apiWrite('Created after version save',1050,600);
  await editor.getByText('Created after version save',{exact:true}).waitFor();
  await owner.getByRole('button',{name:'Restore',exact:true}).click();
  const restore=owner.getByRole('dialog',{name:/Restore version/});
  await restore.getByRole('button',{name:'Cancel'}).click();
  await restore.waitFor({state:'hidden'});
  assert.equal(await editor.getByText('Created after version save',{exact:true}).count(),1);
  await owner.getByRole('button',{name:'Restore',exact:true}).click();
  await restore.getByRole('button',{name:'Restore version',exact:true}).click();
  await editor.getByText('Created after version save',{exact:true}).waitFor({state:'detached'});
  await owner.getByRole('button',{name:'Close panel'}).click();
  console.log('M4: browser save and restore propagated live.');
  const me=await fetch(api+'/api/me',{headers:{authorization:'Bearer '+session.owner_token}});
  const {user}=await me.json();
  await guest.locator('[data-object-id="'+created.id+'"]').click();
  await guest.getByRole('button',{name:'Comments',exact:true}).click();
  await guest.getByLabel('Comment',{exact:true}).fill('Could you review this? @'+user.email);
  await guest.getByRole('button',{name:'Post comment'}).click();
  await guest.getByText(/Could you review this/).waitFor();
  const toast=owner.getByRole('status').filter({hasText:'Browser Commenter mentioned you'});
  await toast.waitFor();
  await owner.getByRole('button',{name:'Notifications',exact:true}).click();
  await owner.getByRole('link',{name:'Browser Commenter mentioned you'}).waitFor();
  await toast.getByRole('link',{name:'View comment'}).click();
  await owner.getByText(/Could you review this/).waitFor();
  await owner.getByRole('button',{name:'Close panel'}).click();
  console.log('M5: shared commenter posted an object mention, and owner opened the comment from the notification.');
  await owner.locator('[data-object-id="'+created.id+'"]').click();
  await owner.getByRole('button',{name:'Facilitator'}).click();
  await owner.getByRole('button',{name:'Cluster selected notes'}).click();
  await owner.getByRole('progressbar').waitFor();
  await editor.getByText('Test theme',{exact:true}).waitFor({state:'attached'});
  await owner.getByRole('progressbar').waitFor({state:'detached'});
  await owner.getByRole('button',{name:'Undo',exact:true}).click();
  await editor.getByText('Test theme',{exact:true}).waitFor({state:'detached'});
  await owner.getByLabel('Diagram prompt').fill('Draw the architecture of a URL shortener');
  await owner.getByRole('button',{name:'Generate diagram'}).click();
  await editor.getByText('Redirect API',{exact:true}).waitFor({state:'attached'});
  await owner.getByRole('progressbar').waitFor({state:'detached'});
  await owner.getByText('Redirect API',{exact:true}).scrollIntoViewIfNeeded();
  const positioned = await owner.getByText('Redirect API',{exact:true}).boundingBox();
  assert.ok(positioned && positioned.x >= 0 && positioned.x + positioned.width <= 1440);
  assert.ok((await boardObjects()).some(({type,from,to}) => type==='connector' && from && to));
  await owner.getByRole('button',{name:'Undo',exact:true}).click();
  await editor.getByText('Redirect API',{exact:true}).waitFor({state:'detached'});
  await owner.getByRole('button',{name:'Summarize board'}).click();
  await editor.locator('.object-text').filter({hasText:'Action items'}).waitFor();
  await owner.getByRole('button',{name:'Undo',exact:true}).click();
  await editor.locator('.object-text').filter({hasText:'Action items'}).waitFor({state:'detached'});
  assert.deepEqual(providerCalls,['cluster','diagram','summary']);
  console.log('M6: all three provider-backed worker jobs passed using a local provider stub; results synced and each was undoable.');

  const large=await provision();
  if (distributed) {
    const client=await new MongoClient(env.MONGO_URL).connect();
    const doc=new Y.Doc();
    try {
      const store=await createBoardStore(client.db(env.MONGO_DB));
      const map=doc.getMap('objects');
      for (let n=0;n<2000;n++) {
        map.set(crypto.randomUUID(),new Y.Map(Object.entries({
          type:'sticky',x:n%50*180,y:Math.floor(n/50)*130,w:160,h:106,text:'Object '+(n+1)
        })));
      }
      await store.update(large.board_id,Buffer.from(Y.encodeStateAsUpdate(doc)).toString('base64'));
    } finally {
      doc.destroy();
      await client.close();
    }
  } else for (let page=0;page<10;page++) {
    const objects=Array.from({length:200},(_,i) => {
      const n=page*200+i;
      return {type:'sticky',x:n%50*180,y:Math.floor(n/50)*130,w:160,h:106,text:'Object '+(n+1)};
    });
    const response=await fetch(sync+'/internal/'+large.board_id+'/batch',{
      method:'POST',headers:{'content-type':'application/json','x-internal-secret':secret},body:JSON.stringify({objects})
    });
    assert.equal(response.status,200);
  }
  await stop(children[1]);
  children[1]=spawn(process.execPath,serverArgs[1],{env,stdio:['ignore','ignore','inherit']});
  await get(syncHealth);
  const fresh=await browser.newContext({viewport:{width:1440,height:900}});
  const benchmark=await fresh.newPage();
  await benchmark.routeWebSocket('**/sync/**', () => {});
  let requestedBeforeBundle = false;
  let bundleReleased = false;
  let releaseBundle;
  const release = new Promise(resolve => { releaseBundle = resolve; });
  benchmark.on('request', (req) => {
    if (req.url().endsWith('/access?state=1') && req.method() === 'GET') {
      requestedBeforeBundle = !bundleReleased;
      releaseBundle();
    }
  });
  if (gateway || distributed) {
    await benchmark.route('**/assets/*.js', async (route) => {
      await Promise.race([release,delay(1500)]);
      bundleReleased = true;
      await route.continue();
    });
  }
  const stateResponse = benchmark.waitForResponse(
    response => response.url().endsWith('/access?state=1') && response.request().method() === 'GET'
  );
  const started=performance.now();
  await open(benchmark,large.board_id,large.viewer_token);
  await benchmark.waitForFunction(() => document.querySelectorAll('.object-text').length===2000);
  const elapsed=Math.round(performance.now()-started);
  console.log('Cold browser navigation to 2,000 rendered objects: '+elapsed+' ms');
  const stateHeaders = (await stateResponse).headers();
  assert.equal(stateHeaders['cache-control'],'private, no-store');
  if (gateway) assert.equal(stateHeaders['content-encoding'],'gzip');
  if (gateway || distributed) assert.ok(requestedBeforeBundle,'Board snapshot should start before the application bundle is released');
  await benchmark.getByText('Connecting',{exact:true}).waitFor();
  assert.ok(elapsed < 2000,'2,000-object benchmark exceeded 2 seconds');
} finally {
  if (browser) await browser.close();
  await Promise.all(children.map(stop));
  await new Promise((resolve) => provider.close(resolve));
  await mongo.stop();
}
