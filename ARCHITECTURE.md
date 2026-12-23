# Mirro architecture

The browser renders the canvas and keeps a local Yjs document with IndexedDB persistence. The API enforces roles and owns access, comments, history endpoints, and AI job creation. A single sync process owns in-memory board rooms and serializes writes per board. The worker claims queue jobs independently.

```mermaid
flowchart LR
  V["Vercel static frontend"] --> B["Browser canvas + IndexedDB"]
  B -->|HTTPS /api| C["Caddy on managed backend"]
  B <-->|WSS /sync| C
  C --> A["Express API"]
  C --> S["Yjs sync process"]
  S -->|Check board access| A
  A -->|Private object mutations| S
  W["Async AI worker"] -->|Private CRDT batch| S
  A --> M[("MongoDB")]
  S --> M
  W --> M
  W --> P["AI provider"]
```

## Data and request flows

- **Auth and roles.** Users own workspaces. Boards belong to a workspace and hold an owner and role assignments. The API checks credentials, session scope, share grants, and board membership. The sync process checks board access before sending protected state and enforces edit permission on updates.
- **Board state.** A Yjs map stores an entry per canvas object. Nested maps let independent field edits merge across peers. The sync process persists accepted updates before broadcasting. REST writes and AI results enter through the same private sync interface. At startup, the browser requests a compressed Yjs snapshot through the authorized board access API while the WebSocket connects. The WebSocket still enables editing and supplies ongoing updates.
- **Durability.** MongoDB holds snapshots and ordered incremental board updates. A room loads its latest snapshot and replays later updates. Compaction persists a checkpoint before removing old increments. Restore writes a forward change so connected peers see the restored state.
- **Comments and jobs.** Comments reference board objects. Mentions create per-user notifications. Jobs record board, actor, input, status, and progress. The worker writes results through the sync service, which broadcasts an edit the initiating user can undo.
- **Hosted trust boundary.** The browser uses the Vercel build's public backend URL. Caddy exposes only API and WebSocket routes. The API, sync, and worker use loopback URLs, and private sync requests require a shared secret. The configured Vercel origin controls browser cross-origin access. Bearer tokens still enforce user access.

## Trade-offs

One sync replica owns all active boards. MongoDB makes changes durable, while WebSocket presence and active room state live in the sync process. A restart drops presence temporarily and browsers reconnect. Multiple sync replicas would require dedicated board ownership and coordination. Backend releases can interrupt in-flight AI jobs. The current worker does not reclaim a job if its process stops after claiming it, so schedule restarts after active jobs finish.

See the [API contract](docs/API_DOCUMENTATION.md), [MongoDB storage model](docs/DATABASE_DOCUMENTATION.md), and [deployment configuration](docs/DEPLOYMENT.md).
