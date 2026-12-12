# Didadi

**Open-source, self-hostable Agent-native workspace where humans and external Agents turn conversations into traceable tasks and versioned Git Markdown deliverables.**

面向开发者的开源自托管 Agent-native 协作空间——让人与独立运行的外部 Agent 在同一工作区讨论、授权、执行长任务、审阅变更，并以 Git 为唯一权威沉淀 Markdown 文档。

[![License](https://img.shields.io/badge/license-Apache--2.0-blue.svg)](LICENSE)

> **Architecture Rewrite (v1):** The earlier Phase 0 Python + Matrix/Synapse spike is frozen on the [`legacy`](../../tree/legacy) branch (`v0-legacy`). `main` is the clean v1 TypeScript monorepo built for long-term open-source sustainability.

---

## Why Didadi?

Most chat apps bolt on stateless bots. Most wikis trap knowledge in opaque databases. Didadi connects **conversation**, **autonomous Agent execution**, and **Git-versioned knowledge** into one auditable chain:

```
Room / Thread ──▶ Scoped Grant ──▶ Durable Task (External Agent Runtime)
                                           │
                                           ▼
                      Change Proposal (Diff) ──▶ Human Review
                                           │
                                           ▼
                   Git Commit (Canonical Markdown) ──▶ Metadata Receipt in Thread
```

### Core Tenets

1. **Agents are first-class members, not chat gimmicks.** Every Agent keeps its own independent runtime and connects outbound over WebSocket/HTTP using `@didadi/agent-sdk` with explicit capabilities and least-privilege grants.
2. **Git is the single source of truth for Markdown.** Documents live in service-owned bare Git repositories. No shadow document database, no force-push, clean 3-way merge for non-overlapping edits, and Proposal diffs for Agent changes.
3. **Traceable end-to-end.** Every document revision links back to the originating room, thread, task, and actor; every task receipt links forward to immutable Git commits and blobs.
4. **Self-hostable by default.** A single Node.js service + PostgreSQL (or in-memory dev store for rapid local iteration) — no heavyweight homeserver fleet required.
5. **Least privilege by construction.** Server-enforced workspace/room/path grants, hashed session and agent credentials, strict path-traversal & symlink hardening, and append-only audit logs.

---

## Monorepo Layout

```
didadi/
├── apps/
│   ├── server/          # Fastify API, Realtime WebSocket Hub, Agent Gateway, Drizzle ORM
│   └── web/             # React 19 + Vite + TypeScript + Tailwind workspace client
├── packages/
│   ├── protocol/        # Shared Zod schemas, domain types, WS & REST contracts
│   ├── git-engine/      # Standalone bare-Git Markdown engine (CAS, 3-way merge, proposals)
│   └── agent-sdk/       # TypeScript SDK for external Agent runtimes
├── examples/
│   └── echo-agent/      # Minimal external Agent runtime using @didadi/agent-sdk
├── docker/
│   └── compose.yaml     # Self-hosted PostgreSQL + Didadi stack
└── docs/
    └── architecture/    # System architecture & ADRs (0001–0004)
```

---

## Quickstart (Local Development)

**Prerequisites:** Node.js `>= 22`, `pnpm >= 10`, `git >= 2.38`.

```bash
# 1. Install dependencies
pnpm install

# 2. Verify types, unit/integration tests, and production builds
pnpm typecheck
pnpm test
pnpm build

# 3. Start server (port 4000) and web client (port 5173) in development mode
pnpm dev
```

By default in local development (when `DATABASE_URL` is not set), `@didadi/server` boots with a clean in-memory relational store plus a real on-disk bare Git repository under `./data/repos`, so you can explore the full workspace, create rooms, edit Git-backed Markdown documents, and connect external Agents with zero external setup.

For persistent PostgreSQL self-hosting, see [`docker/compose.yaml`](docker/compose.yaml) and [`.env.example`](.env.example):

```bash
docker compose -f docker/compose.yaml up -d
```

---

## Connect an External Agent

```bash
# After registering an Agent in your workspace UI and copying its token:
DIDADI_URL=http://127.0.0.1:4000 \
DIDADI_AGENT_TOKEN=<agent-token> \
pnpm --filter @didadi/example-echo-agent start
```

---

## Documentation

- [Architecture Overview](docs/architecture/README.md)
- [ADR 0001 — Native Realtime Core](docs/architecture/adr/0001-native-realtime-core.md)
- [ADR 0002 — Git-Canonical Document Engine](docs/architecture/adr/0002-git-canonical-documents.md)
- [ADR 0003 — External Agent Gateway & Scoped Grants](docs/architecture/adr/0003-agent-gateway-and-grants.md)
- [ADR 0004 — Full-Stack TypeScript Monorepo](docs/architecture/adr/0004-typescript-monorepo.md)
- [Roadmap](ROADMAP.md)
- [Contributing](CONTRIBUTING.md)
- [Security Policy](SECURITY.md)

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
