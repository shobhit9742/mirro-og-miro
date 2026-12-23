# Mirro developer instructions

Use the standing Codex software engineering standards. Preserve the exact evaluation API and require EVAL_ENABLED=true to expose session provisioning. Keep canvas, evaluator and facilitator mutations on the same Yjs document. Validate role access in both the API and realtime paths.

Run npm ci, npm run build, and npm test before reporting a change as verified. Run npm run dev for local development. Read docs/ARCHITECTURE.md and docs/API_DOCUMENTATION.md before changing transport or storage.
