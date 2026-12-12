# ADR 0003: External Agent Gateway, Scoped Grants & Durable Tasks

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

Didadi is not a model-hosting platform or sandbox. Teams bring their own Agents (Claude Code, Codex, LangGraph, custom Python/TS workers) running in their own environments. The workspace must provide identity, least-privilege authorization, durable task dispatch, real progress visibility, and accountability.

## Decision

1. **First-class Agent Identity:**
   - Workspace admins register an Agent (`name`, `description`, `capabilities[]`) and receive a one-time bearer token (`dda_...`). Only the SHA-256 hash is stored in the database.
   - Agents appear in the workspace member roster with live online/offline presence derived from outbound runtime heartbeats/WebSocket sessions.
2. **Server-Enforced Scoped Grants:**
   - Human members with write permission issue explicit Grants binding `(agentId, resourceType, resourceId/pathPrefix, actions[], expiresAt)`.
   - Every Agent API call (reading room messages, reading documents, submitting proposals) is validated server-side against active, non-expired, non-revoked Grants.
3. **Durable Leased Task Ledger:**
   - Mentioning an Agent in a room (or explicitly assigning a task) creates a durable `Task` linked to `(workspaceId, roomId, threadId, sourceMessageId, agentId)` with idempotency key `sourceMessageId`.
   - External runtimes claim tasks via `@didadi/agent-sdk` with a time-bounded **lease** (`leaseToken`, `leaseExpiresAt`).
   - Runtimes report genuine progress (`progressMessage`, `progressPercent`) and either complete with structured `outcome` (e.g., linked `proposalId` or `commitSha`), fail (`retryable: true|false`), or observe cooperative cancellation.
   - Expired leases automatically return tasks to `queued` up to `maxAttempts`; permanent failures or cancellations terminate cleanly.

## Consequences

- **Positive:** Any language/runtime can connect outbound without inbound firewall ports; restarts never lose tasks; revocation takes effect immediately on the next API/validate call.
- **Negative:** Cancellation of external side effects remains cooperative; external runtimes must deduplicate their own side effects by `task.id`.
