# Didadi Roadmap

Didadi evolves in focused, verifiable milestones. Every feature must connect to the core primitives:
**Workspace · Member (Human / Agent) · Room / Thread · Document · Proposal · Grant · Task · Git Revision · Audit Log**.

---

## Phase 1 — Core Foundation (Current)
*Clean v1 architecture, vertical slice end-to-end, real Git backing.*

- [x] Monorepo architecture (`@didadi/protocol`, `@didadi/git-engine`, `@didadi/agent-sdk`, `@didadi/server`, `@didadi/web`)
- [x] Native authentication & session management (scrypt password hashing, hashed bearer/cookie sessions)
- [x] Workspaces, Rooms (DM / Group / Channel), Messages & Threaded replies over REST + WebSocket
- [x] Bare-Git Document Engine: portable path hardening, CAS writes, non-overlapping 3-way merge, rename/move, version history, unified diff
- [x] Stable Document IDs & database metadata index (decoupled from Git history scans)
- [x] External Agent registration, capability declaration, scoped grants, durable leased task queue, progress reporting & cancellation
- [x] Agent Document Proposals: branch/commit-backed diff review with human Accept / Reject
- [ ] PostgreSQL Drizzle migrations & automated integration suite against real Postgres in CI

## Phase 2 — Rich Collaborative Workspace
*Daily-driver editing, search, attachments, and bidirectional traceability.*

- [ ] Rich block Markdown editor (Milkdown/ProseMirror) with per-block source preservation & local draft recovery
- [ ] Full-text search across messages and Git Markdown documents (PostgreSQL FTS / `tsvector`)
- [ ] File attachments with server-side authorization and safe download headers
- [ ] Message quotes, unread markers & read receipts across devices
- [ ] "Create document from selected messages" with bidirectional source-thread links
- [ ] Responsive desktop + mobile web experience

## Phase 3 — Developer & Git Repository Workflow
*Connecting external codebases with least-privilege citations.*

- [ ] Bind external GitHub / GitLab / self-hosted Git repositories (read-only by default, server-held credentials)
- [ ] Immutable file/line-range & commit citations in discussions and documents
- [ ] Scoped Agent repository read grants (`repo + fixed commit + path prefix + expiry`)
- [ ] Elevated explicit grants for branch creation & Pull Request proposals
- [ ] MCP (Model Context Protocol) adapter exposing Didadi rooms, docs, and tasks to external AI tools

## Phase 4 — Self-Hosted Production & Ecosystem
*Hardening, real-time collaboration, and bridges.*

- [ ] One-command Docker Compose deployment, upgrade runbooks & consistent DB + Git backup/restore
- [ ] Threat model, audit log explorer, token rotation & rate limiting
- [ ] Optional CRDT hot layer (Yjs) for live multi-cursor document editing with explicit Git checkpoints
- [ ] Optional protocol bridges (Matrix, Slack, Webhook) without polluting the core domain model
- [ ] Official Python & TypeScript Agent SDK packages published to PyPI / npm
