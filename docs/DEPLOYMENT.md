# Deployment configuration

The intended frontend destination is the personal Vercel project. The backend uses one managed, continuously running container and an external MongoDB instance. Use one backend replica because active board ownership and presence are in the sync process. Provisioning these resources requires a hosting decision and credentials.

## Managed backend

Build the root `Dockerfile` on a managed container service that supports WebSocket upgrades and public HTTPS. Configure the health route as `/api/health`. The launcher binds the API and sync servers to loopback and starts Caddy on the platform's `PORT`, defaulting to 8080. Use managed TLS and leave `MIRRO_BACKEND_SITE` unset on that platform unless it requires a custom listener. Configure a WebSocket timeout and idle policy compatible with long-running collaborative sessions.

| Variable | Setting |
| --- | --- |
| `MONGO_URL` and `MONGO_DB` | Durable backend MongoDB connection and database name. Store the URI as a secret. |
| `INTERNAL_SECRET` | At least 32 characters, shared by the three app processes through their inherited environment. |
| `MIRRO_WEB_ORIGIN` | Exact permitted frontend origin, such as `https://your-project.vercel.app`, without a trailing slash. |
| `EVAL_ENABLED` | Default is off. Set to `true` for the evaluator environment. Restrict exposure and monitor use during evaluation. |
| `AI_API_KEY`, `AI_MODEL`, `AI_BASE_URL` | Worker provider credentials and model configuration. Set all required values for real AI review. |

The gateway exposes `/api/*` and `/sync/*`. `/internal/*` stays on loopback. [Caddy routing patterns](https://caddyserver.com/docs/caddyfile/patterns)

## Vercel frontend

Use repository root as the Vercel project root and select Node.js 22. The checked-in `vercel.json` installs the lockfile, runs the Vite build, serves `apps/web/dist`, and serves the SPA for direct board and share links. Set `VITE_BACKEND_ORIGIN` to the managed backend's HTTPS origin and rebuild after changing it. The browser uses WSS to the same backend hostname. On Vercel the initial authenticated board snapshot uses a same-origin rewrite so the browser can reuse its existing connection. Update the snapshot rewrite destination in vercel.json when changing the production backend hostname. The backend marks snapshot responses private and non-cacheable. Vite reads this public variable at build time. Keep MongoDB, internal, and AI credentials in the backend environment. Use the same stable Vercel origin in `MIRRO_WEB_ORIGIN`; preview domains need a matching test backend configuration.

Vercel Functions support WebSockets with bounded connection duration. Mirro's present sync process has in-memory board ownership and its worker polls continuously, so this deployment keeps those processes in the managed container. [Vercel WebSocket runtime](https://vercel.com/docs/functions/websockets)

## Local production-style verification

Run the normal integration and browser suites first. To test the Vercel split locally, use a local Caddy binary and this PowerShell sequence from the repo root. The suite starts isolated MongoDB and a provider stub, runs the Caddy gateway, serves the production bundle with Vite preview and removes its child processes afterwards.

```powershell
$env:MIRRO_TEST_CADDY_PATH = 'C:/path/to/caddy.exe'
$env:VITE_BACKEND_ORIGIN = 'http://127.0.0.1:13843'
try { npm run test:browser } finally {
  Remove-Item Env:MIRRO_TEST_CADDY_PATH, Env:VITE_BACKEND_ORIGIN
}
```

Before release, confirm the deployed frontend and direct links in an incognito session, check that `/internal/*` returns 404 from public ingress, exercise the exact evaluator contract, verify ten editors and offline reconnect, time a 2,000-object cold board against the two-second target, and run all three AI actions using the real configured provider. Keep the previous backend image and Vercel build available for rollback, and take a MongoDB backup before any storage changes.
