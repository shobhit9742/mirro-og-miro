# MongoDB storage

Users have a unique email and salted scrypt password hashes. Session and share credentials are stored as hashes with TTL indexes. Boards reference an owner and workspace and carry an indexed-by-ID member mapping. Comments are queried by board and creation time. Mention notifications are queried by user. Jobs are claimed by status and creation time.

Board updates and snapshots are indexed by board and sequence. A snapshot contains encoded Yjs state and a materialized object list for restoration. Snapshot compaction stores the checkpoint before removing older increments. Restoring applies a forward mutation. The configured sync service uses one writer per board. MongoDB does not enforce cross-collection foreign keys, so service-level checks protect user, workspace and board references.
