# Didadi Architecture (v1)

## System Overview

```
                    ┌──────────────────────────────────────────┐
                    │         Web Client (@didadi/web)         │
                    │   React 19 · TypeScript · Tailwind CSS   │
                    └──────────────┬────────────┬──────────────┘
                             REST  │            │ WebSocket
                                   ▼            ▼
┌────────────────────────────────────────────────────────────────────────────┐
│                       Didadi Server (@didadi/server)                       │
│                                                                            │
│  ┌──────────────┐  ┌──────────────────┐  ┌──────────────────────────────┐  │
│  │ Auth & RBAC  │  │ Messaging & Hub  │  │ Agent Gateway & Task Ledger  │  │
│  │ (Sessions,   │  │ (Workspaces,     │  │ (Agent Auth, Scoped Grants,  │  │
│  │  Roles)      │  │  Rooms, Threads, │  │  Leased Tasks, Progress,     │  │
│  │              │  │  WS Fan-out)     │  │  Idempotent Completion)      │  │
│  └──────┬───────┘  └────────┬─────────┘  └──────────────┬───────────────┘  │
│         │                   │                           │                  │
│         └───────────────────┼──────────────┬────────────┘                  │
│                             ▼              ▼                               │
│                  ┌───────────────────┐  ┌──────────────────────────────┐   │
│                  │ Document Service  │  │ Audit Log & Event Outbox     │   │
│                  │ (Stable IDs,      │  └──────────────┬───────────────┘   │
│                  │  Proposals, Diff) │                 │                   │
│                  └────────┬──────────┘                 │                   │
└───────────────────────────┼────────────────────────────┼───────────────────┘
                            │                            │
                            ▼                            ▼
            ┌───────────────────────────┐    ┌───────────────────────┐
            │   @didadi/git-engine      │    │      PostgreSQL       │
            │  (Service-owned Bare Git  │    │  (Users, Workspaces,  │
            │   Repos, CAS, 3-way Merge)│    │   Rooms, Messages,    │
            └───────────────────────────┘    │   Doc Index, Grants,  │
                                             │   Tasks, Audit)       │
                                             └───────────────────────┘
                                                         ▲
                                        Outbound WS/HTTP │ (@didadi/agent-sdk)
                                             ┌───────────┴───────────┐
                                             │ External Agent        │
                                             │ Runtime(s)            │
                                             └───────────────────────┘
```

## Domain Primitives

| Primitive | Authority | Responsibility |
| --- | --- | --- |
| **Workspace** | PostgreSQL | Isolation boundary for members, rooms, documents, grants, and Git repos |
| **Member** | PostgreSQL | Human user or registered external Agent with role & capabilities |
| **Room / Thread** | PostgreSQL + WS | Private DM, group, or channel discussion; structured mentions trigger tasks |
| **Document** | Git (content) + PG (index) | Stable UUID identity mapped to a canonical relative `.md` path in a bare Git repo |
| **Proposal** | Git (proposal blob/commit) + PG | Reviewable change set (diff against base blob) submitted by an Agent or human |
| **Grant** | PostgreSQL | Explicit least-privilege permission (`scope`, `resource`, `actions`, `expiresAt`, `revokedAt`) |
| **Task** | PostgreSQL | Durable, leased, idempotent work item created from a room mention or explicit assignment |
| **Audit Event** | PostgreSQL | Append-only record of who authorized, executed, or accepted what |

## Architecture Decision Records

- [ADR 0001: Native Realtime Core over Matrix/Synapse](adr/0001-native-realtime-core.md)
- [ADR 0002: Git-Canonical Documents with DB Index & Proposal Flow](adr/0002-git-canonical-documents.md)
- [ADR 0003: External Agent Gateway, Scoped Grants & Durable Tasks](adr/0003-agent-gateway-and-grants.md)
- [ADR 0004: Full-Stack TypeScript Monorepo](adr/0004-typescript-monorepo.md)
