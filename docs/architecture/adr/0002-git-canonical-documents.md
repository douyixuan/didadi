# ADR 0002: Git-Canonical Document Engine with DB Index & Proposal Flow

- **Status:** Accepted
- **Date:** 2026-12-11

## Context

Git is Didadi's non-negotiable source of truth for Markdown documents. However, the `v0-legacy` Python `GitDocs` spike revealed three structural bottlenecks:

1. **Linear history scans under a global lock:** Storing idempotency metadata and notification outbox state inside Git commits and private refs forced full history walks.
2. **Path-bound identity:** Renaming or moving a document broke stable references and required expensive `--follow` heuristics.
3. **Unreviewed Agent writes:** Allowing Agents to overwrite `main` directly conflicted with human review expectations.

## Decision

Separate **content authority** from **indexing and workflow state**:

1. **Git owns content & revisions (`@didadi/git-engine`):**
   - Each workspace has a dedicated, service-owned **bare Git repository**.
   - All reads/writes operate strictly on Git objects (`hash-object`, `mktree`, `commit-tree`, `update-ref` with CAS) — never a filesystem checkout.
   - Strict portable path validation rejects traversal, `.git`, control characters, Windows reserved names, symlinks, and case-insensitive collisions.
   - Non-overlapping concurrent human edits are resolved via `git merge-file` 3-way merge; overlapping edits return a structured conflict with unified diff while preserving user drafts.
   - Per-repository async mutex serializes writes within a process; `update-ref <ref> <new> <old>` guards against external races.
2. **PostgreSQL owns stable identity & fast indexes:**
   - Every document has an immutable UUID (`document.id`) mapped to its current `path`, `headCommit`, `headBlob`, and `sourceMessageId`.
   - Renames/moves update `document.path` atomically while preserving `document.id` and full revision lineage in `document_revisions`.
   - Operation idempotency (`operation_id`) and notification outbox live in SQL, not Git refs.
3. **Agent Proposal workflow:**
   - External Agents submit **Document Proposals** (`baseBlob`, `proposedContent`, unified `diff`, linked `taskId`).
   - Humans inspect the diff in the UI and explicitly **Accept** (committing to Git with 3-way merge / CAS) or **Reject**.
4. **CRDT extension seam:**
   - The `DocumentEngine` interface separates live draft sessions from committed Git revisions so a future Yjs hot layer can checkpoint into Git without changing the storage contract.
5. **Document comments & inline annotations live in Didadi's PostgreSQL (anchored to Git):**
   - Comments, inline review threads, and resolution state (`open | resolved | outdated`) are stored in Didadi's own PostgreSQL database—never committed into Git history and never delegated to external GitHub/GitLab Issues as primary storage.
   - Each comment stores immutable Git anchors (`documentId`, `commitSha`, `blobSha`, plus optional `lineStart`, `lineEnd`, `quoteText`). When a subsequent Git commit modifies the anchored lines, open line-anchored comments transition to `outdated` while retaining one-click traceability back to their original `commitSha`.
   - Mentioning an Agent inside a document comment dispatches a durable Task with full document + anchor context.

## Consequences

- **Positive:** O(1) document lookup and idempotency; stable IDs across renames; safe human-in-the-loop review for Agent edits; clean path to full-text search and CRDTs.
- **Negative:** Requires keeping the DB document index synchronized with Git commits (guaranteed by committing through `DocumentService` and providing a reindex command for disaster recovery).
