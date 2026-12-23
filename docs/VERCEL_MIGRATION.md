# Vercel migration and staging

The staging deployment uses the Vite frontend, an Express and WebSocket Function, and an AI worker triggered by a private Vercel Queue. MongoDB Atlas remains the managed database. This configuration uses the existing evaluator APIs and the same Yjs board model. The previously deployed Render configuration still uses the original standalone runtime.

## Verify locally

Run `npm ci` and `npm test`. On PowerShell, run the integrated distributed browser suite from the repository root.

```powershell
$env:MIRRO_VERCEL='1'
npm run test:browser
Remove-Item Env:MIRRO_VERCEL
```

The browser suite runs two backend processes on an isolated MongoDB replica set and a local AI provider stub. The original Render verification remains available with `MIRRO_VERCEL` unset.

## Staging settings

Use a separate Vercel project and an isolated MongoDB replica set. The staging database contains synthetic data. Configure `MONGO_URL` and `AI_API_KEY` as secrets, `MONGO_DB`, `AI_MODEL`, `AI_BASE_URL` and the exact origin `MIRRO_WEB_ORIGIN` as configuration. Set `EVAL_ENABLED=true` for evaluator verification. Unset `VITE_BACKEND_ORIGIN` for the same-origin Vercel build. Queue messages contain only the MongoDB job ID.

The application Function accepts the existing API and WebSocket paths through project routing. Socket connections authenticate first and may reconnect when Vercel retires an invocation. Each active instance reads ordered durable board events and short-lived cursor records from MongoDB. Transactions commit the latest state, update event and periodic history checkpoint together. The application restores from the latest state if a client falls behind retained updates. The private Queue Function claims jobs with a lease, and a transactional job marker prevents duplicate AI edits on repeat delivery.

## Production cutover prerequisites

1. Verify the actual staging domain, API, WSS, queue trigger, all six mandatory categories, and the 2,000-object threshold in fresh browsers.
2. Decide production Atlas connectivity and verify the Vercel Function can connect. The staging network rules apply to synthetic staging data.
3. Plan a short write pause, take a current backup, and migrate all production collections if using a replacement Atlas database. Preserve user IDs, password hashes, share grants, sessions and board/history IDs. Let the old worker finish queued jobs before taking the copy.
4. Enable the new backend only after legacy writers are paused. The first distributed access builds a head from legacy snapshots and updates. Running legacy and Vercel writers against one database would create independent state, so rollback must account for writes that landed after cutover.
5. After rerouting the production URL, recheck a migrated board, permissions, WebSockets and the AI worker. Keep the prior deployment and backup available.

References: [Vercel WebSockets](https://vercel.com/docs/functions/websockets), [Vercel Queues](https://vercel.com/docs/queues), and [Vercel static IPs](https://vercel.com/docs/networking/static-ips).
