# ADR 0004: Full-Stack TypeScript Monorepo

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

The `v0-legacy` repository split logic across untyped Python standard-library HTTP servers (`src/*.py`) and untyped JavaScript/JSX (`client/src/*.jsx`), duplicating validation rules, error shapes, and Markdown schemas across languages.

## Decision

Standardize on a **strict TypeScript Monorepo** managed with `pnpm` workspaces:

- **`@didadi/protocol`**: Single source of truth for Zod schemas, TypeScript domain types, REST payloads, and WebSocket event envelopes.
- **`@didadi/git-engine`**: Pure Node.js/TypeScript bare-Git document engine with zero web framework dependencies, usable standalone or embedded in `@didadi/server`.
- **`@didadi/agent-sdk`**: Zero-bloat TypeScript SDK for external Agent runtimes, sharing types directly from `@didadi/protocol`.
- **`@didadi/server`**: Fastify + `@fastify/websocket` + Drizzle ORM (PostgreSQL) with clean repository interfaces for fast unit/integration testing.
- **`@didadi/web`**: React 19 + Vite + TypeScript + Tailwind CSS consuming `@didadi/protocol` directly.

## Consequences

- **Positive:** End-to-end compile-time type safety from DB/Git to Web UI and Agent SDK; single toolchain (`pnpm install && pnpm test && pnpm build`); easy for open-source contributors to run everything in seconds.
- **Negative:** Python Agent developers will need a thin Python SDK wrapper in Phase 4 (planned, backed by the same HTTP/WS protocol).
