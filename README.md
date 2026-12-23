# Mirro

Mirro is a real-time whiteboard for retrospectives, brainstorms, and system design. Participants can edit an infinite canvas together, work offline and merge on reconnect, and use an AI facilitator to group notes, create editable diagrams, and summarize action items.

## Run locally

Use Node.js 22 or newer.

```sh
npm ci
npm run dev
```

Open http://127.0.0.1:5173. Register an account, create a board in **My workspace**, and invite a second user with **Share**. Use a separate browser profile for each person. The development launcher starts MongoDB with persistent data under `.local-data/mongo` when `MONGO_URL` is unset. Copy `.env.example` to `.env` if you want to configure an existing MongoDB instance or a real AI provider.

### Test accounts for review

For a disposable test board, set `EVAL_ENABLED=true` in the intended environment. POST to `/api/eval/session` on the API origin. The response contains a board ID and separate owner, editor, commenter, and viewer tokens. To review the UI, open `/boards/<board_id>?token=<role_token>` on the frontend in separate browser contexts. The client removes the token from the URL after importing it into tab session storage. Treat the tokens as credentials. [API contract](docs/API_DOCUMENTATION.md)

### Feature status

| Area | Implemented behavior |
| --- | --- |
| M1 | Accounts, workspaces, boards, share links, and four server-enforced roles |
| M2 | Infinite pan and zoom, six object types, selection, movement, resizing, and per-user undo/redo |
| M3 | Yjs sync, named live cursors, and IndexedDB-backed offline merge |
| M4 | MongoDB update logs, snapshot compaction, version history, and restore |
| M5 | Object comments, mentions, notification history, and toast navigation |
| M6 | Async note clustering, editable text-to-diagram, and summaries with action items. Results sync as undoable board edits. |

### AI usage

Codex assisted with application implementation, tests, and documentation. The worker can call an OpenAI-compatible chat completions endpoint using `AI_API_KEY`, `AI_MODEL`, and `AI_BASE_URL`. Without a key, it uses deterministic local behavior. Automated browser tests use a provider stub.

### Verify

```sh
npm run build
npm test
npx playwright install chromium
npm run test:browser
```

The browser suite checks sharing, sync, offline edits, restoration, mentions, undoable facilitator edits, and a 2,000-object cold load. See [architecture](ARCHITECTURE.md) and [deployment setup](docs/DEPLOYMENT.md) for the Vercel and managed backend layout and local gateway checks.
