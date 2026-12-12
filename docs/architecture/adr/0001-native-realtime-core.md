# ADR 0001: Native Realtime Core (Replacing Matrix/Synapse)

- **Status:** Accepted
- **Date:** 2026-12-11
- **Supersedes:** Legacy ADR 0001 (`v0-legacy`)

## Context

In the `v0-legacy` prototype, Didadi delegated identity, rooms, and messaging to a self-hosted Matrix Synapse server integrated via a custom Application Service. While Matrix validated the early communication concept, it introduced severe operational and architectural friction:

1. **Deployment tax:** Running a single workspace required PostgreSQL + Synapse + custom init containers + AppService + Document API + Client proxy.
2. **Authorization split-brain:** Workspace permissions, Agent grants, and document access could not be enforced atomically with Matrix room state, forcing brittle live-membership polling and workarounds.
3. **Protocol impedance:** E2EE rooms broke Agent participation; unread counters, thread pagination, and message search required complex proxy filters; custom metadata had to be shoehorned into Matrix events.

## Decision

Build a **native, domain-first realtime communication and identity core** inside `@didadi/server` backed by PostgreSQL and WebSockets:

- Workspaces, Human/Agent Members, Rooms (`dm | group | channel`), Messages, Threads, Mentions, and Unread Markers are first-class relational entities.
- Realtime fan-out uses an authenticated WebSocket hub scoped by workspace and room membership.
- External chat protocol compatibility (Matrix, Slack, Discord, Webhooks) is deferred to optional **Bridge** adapters rather than dictating the core schema.

## Consequences

- **Positive:** Single-service + PostgreSQL self-hosting; atomic authorization across rooms, grants, tasks, and documents; clean open-source onboarding.
- **Negative:** No out-of-the-box Matrix federation or standard Matrix client compatibility (explicitly non-goals for v1).
