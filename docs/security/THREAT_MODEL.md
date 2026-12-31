# Didadi v1 Security Threat Model & Trust Boundaries

*Phase 4 · Self-Hosted Production & Ecosystem*

Didadi is an open-source, self-hostable Agent-native workspace where human teammates and external autonomous AI Agents turn conversations into traceable tasks and versioned Git Markdown deliverables. Because external Agents execute code and propose mutations to Git deliverables, Didadi's architecture enforces strict trust boundaries, least privilege, and human-in-the-loop review.

---

## 1. System Overview & Trust Boundaries

The system is partitioned into six distinct trust zones:

```
[ Untrusted Internet / Public Web ]
              │
              ▼
  ┌───────────────────────┐
  │  1. Browser Client    │  (Untrusted Client Environment)
  │     (Guest / Web)     │  - Strict CSP & frame options
  └───────────┬───────────┘  - Zero server secrets or Agent tokens in storage
              │ HTTPS / WSS
              ▼
  ┌──────────────────────────────────────────────────────────────┐
  │  2. API Gateway & Fastify HTTP Server (@didadi/server)       │
  │     - Rate limiting (ip / auth endpoints: 429 Retry-After)   │
  │     - JSON body size limits (1 MB cap: 413)                  │
  │     - Security headers (nosniff, DENY frame, referrer)       │
  └───────────────┬───────────────────────────────┬──────────────┘
                  │                               │
                  ▼                               ▼
  ┌───────────────────────────────┐  ┌───────────────────────────┐
  │  3. Database & Store          │  │ 4. Bare-Git Engine        │
  │     (@didadi/server/store)    │  │    (@didadi/git-engine)   │
  │     - PostgreSQL / Memory     │  │    - Plumbing commands    │
  │     - scrypt password salts   │  │    - No shell execution   │
  │     - SHA-256 session tokens  │  │    - Disabled hooks       │
  │     - SHA-256 Agent tokens    │  │    - Symlink/path defense │
  │     - Append-only Audit Log   │  │    - CAS concurrency      │
  └───────────────────────────────┘  └───────────────────────────┘
                  ▲                               ▲
                  │ REST / WSS                    │ Git Proposal
                  │ Bearer SHA-256 Token          │ (Human Review Required)
  ┌───────────────┴───────────────────────────────┴──────────────┐
  │  5. External Autonomous Agents (@didadi/agent-sdk)           │
  │     - Untrusted / Semi-trusted external runtimes             │
  │     - Restricted capability declarations                     │
  │     - Scoped, human-issued, time-bounded grants              │
  │     - Short-lived leased task queue (heartbeat & timeout)    │
  └───────────────────────────────┬──────────────────────────────┘
                                  │
                                  ▼ Outbound Webhook (HTTPS POST + HMAC-SHA256)
  ┌──────────────────────────────────────────────────────────────┐
  │  6. External Integrations (Slack / CI / Webhooks)            │
  │     - Asynchronous, non-blocking dispatch                    │
  │     - Standard headers & delivery UUID                       │
  │     - x-didadi-signature-256 HMAC verification               │
  └──────────────────────────────────────────────────────────────┘
```

---

## 2. Component Trust Boundaries

### 2.1 Browser Web Client (`@didadi/web`)
- **Trust Level:** Untrusted execution environment.
- **Threats:** XSS, CSRF, clickjacking, token extraction, DOM tampering, local draft leakage.
- **Controls & Invariants:**
  - Fastify sends HTTP headers: `X-Content-Type-Options: nosniff`, `X-Frame-Options: DENY`, `Referrer-Policy: strict-origin-when-cross-origin`.
  - Authentication tokens are sent as Bearer tokens in headers or HTTP-only cookies.
  - Agent runtime secret tokens and Git repository remote access tokens are **never** delivered to browser clients.
  - Guest mode simulates local storage without cross-workspace leakage; `Reset Demo` wipes all local draft caches (`#173`, `#185`).

### 2.2 API Gateway & Server (`@didadi/server`)
- **Trust Level:** Core enforcement boundary.
- **Threats:** Credential stuffing, brute-force attacks, JSON bomb denial-of-service, privilege escalation, unauthorized workspace cross-tenant access.
- **Controls & Invariants:**
  - Route-level and IP-level rate limiting on `/api/v1/auth/login` and `/api/v1/auth/register` returning `429 Too Many Requests` with `Retry-After` headers (`#121`).
  - Request body parser rejects JSON payloads exceeding 1MB with `413 Payload Too Large`.
  - Atomic session token rotation via `POST /api/v1/auth/session/rotate` to prevent session fixation and stale session reuse (`#175`).
  - Role-based human authorization (`owner`, `admin`, `member`) enforced on all workspace resources.

### 2.3 Bare-Git Document Engine (`@didadi/git-engine`)
- **Trust Level:** Trusted service-owned storage engine.
- **Threats:** Arbitrary code execution via Git hooks (`pre-commit`, `post-receive`), malicious symlink traversal, directory traversal (`../`), submodules vulnerabilities, CAS race conditions.
- **Controls & Invariants:**
  - Operates exclusively on bare repositories (`core.bare=true`).
  - Uses low-level Git plumbing commands only (`hash-object`, `mktree`, `commit-tree`, `update-ref`, `cat-file`). Never invokes porcelain commands that execute user-controlled scripts.
  - Hooks directory is disabled or empty.
  - Rejects absolute paths, path traversal sequences (`..`), hidden dotfiles (`.git`), backslashes, and invalid characters.
  - Enforces Compare-And-Swap (CAS) write semantics on all revisions with non-overlapping 3-way merge conflict detection (`409 Conflict`).

### 2.4 External Autonomous Agents (`@didadi/agent-sdk`)
- **Trust Level:** Semi-trusted or untrusted external software.
- **Threats:** Unauthorized reading of confidential documents, prompt injection hijacking, rogue repository tampering, task queue hoarding.
- **Controls & Invariants:**
  - Agents authenticate via secret tokens hashed with SHA-256; tokens can be rotated or revoked instantaneously by workspace admins (`#175`).
  - Revoked agents immediately lose WebSocket connectivity, cannot claim tasks, and cannot read rooms or documents.
  - **Grants:** Agents can ONLY access resources with an explicit, human-issued, active, non-expired grant matching `scope` (`document`, `repository`, `room`), `resource` (e.g. `docs/`), and `actions` (`read`, `propose`).
  - **Human Review Gate:** Agents cannot push directly to authoritative Git `main` branches. They must submit a `DocumentProposal` or `RepoProposal` which requires human member review (`accept` / `reject`).
  - **Task Leases:** Tasks are dispatched with short-lived leases (default 60s); unacknowledged tasks automatically expire and return to the queue without data loss (`#129`).

### 2.5 Bound External Git Repositories
- **Trust Level:** External codebases with server-managed credentials.
- **Threats:** Credential exfiltration, unauthorized branch creation, destructive force pushes.
- **Controls & Invariants:**
  - Bound repositories are read-only by default (`#133`).
  - Access tokens (Personal Access Tokens, SSH keys) are stored server-side and never exposed over client APIs.
  - Elevated permissions for Agent repository branch creation and pull request proposals require explicit elevated grants (`#181`).

### 2.6 Outbound Webhooks & Integration Bridges
- **Trust Level:** Outbound notifications to external endpoints.
- **Threats:** Server-Side Request Forgery (SSRF), secret leakage, delivery flood, denial of service from hanging endpoints.
- **Controls & Invariants:**
  - Webhooks are workspace-scoped and managed by workspace admins/owners only (`#183`).
  - Webhook secrets are never returned in `GET` list responses (`hasSecret: true` boolean indicator).
  - Outbound payloads are signed using HMAC-SHA256 (`x-didadi-signature-256`) with the shared secret.
  - Deliveries are non-blocking, asynchronous (`Promise.allSettled`), with strict 5000ms timeouts (`#187`).

---

## 3. STRIDE Threat Analysis & Mitigations

| Threat Category | Description / Attack Vector | Didadi v1 Architectural Mitigation |
|:---|:---|:---|
| **Spoofing** | Impersonating a human member or external Agent | `scrypt` password hashing with per-user random salts. SHA-256 storage for session tokens and Agent tokens. Token rotation APIs for sessions and agents (`#175`). |
| **Tampering** | Altering documents or Git commit history directly | Append-only Git commit DAG. CAS write validation. Proposal acceptance gate requiring human approval. Safe attachment downloads with `Content-Disposition: attachment`. |
| **Repudiation** | Claiming an action was not performed | Append-only Workspace Audit Log recording `actorKind`, `actorId`, `action`, `targetType`, `targetId`, `timestamp`, and `details`. Audit Explorer with action/actor filtering (`#177`, `#180`, `#185`). Outbound webhook signatures for independent delivery verification. |
| **Information Disclosure** | Unauthorized document or secret access | Scoped Agent grants checked on every read endpoint. Secret tokens stripped from all API outputs. Cross-workspace isolation in server and guest preview. |
| **Denial of Service** | Resource exhaustion, task lockups, slowloris | Rate limiting on auth endpoints (429 response, `#121`). Bounded JSON payload limits (1MB, 413 response). Task lease timeouts. Asynchronous webhook dispatch with 5s timeout. |
| **Elevation of Privilege** | An Agent or regular member performing admin actions | Strict role checks (`owner`, `admin`) on sensitive endpoints. External Agents completely restricted from administrative or direct commit operations. |

---

## 4. Incident Response & Operational Security Runbook

### 4.1 Compromised Agent Token
If an external Agent's token is suspected of being compromised:
1. Workspace Admin calls `POST /api/v1/workspaces/:workspaceId/agents/:agentId/rotate-token` or revokes the agent via `DELETE /api/v1/workspaces/:workspaceId/agents/:agentId`.
2. Existing WebSocket connections for that agent are closed immediately.
3. Check the Audit Log Explorer filtered by `actorKind: agent` and the affected `agentId` to verify all proposals, task completions, and comments submitted by the agent.

### 4.2 Stale Session Cleanup
1. Users can rotate their active session token at any time via `POST /api/v1/auth/session/rotate`.
2. Logging out immediately deletes the active session from the store.

### 4.3 Audit Log Forensic Export
All security-relevant actions produce structured `AuditEvent` records:
- `workspace.create` / `workspace.created`
- `member.add`
- `agent.register` / `agent.revoke` / `agent.token_rotated`
- `grant.issue` / `grant.revoke`
- `proposal.create` / `proposal.accept` / `proposal.reject`
- `repo.bind` / `repo.delete`
- `webhook.create` / `webhook.delete`

Admins can inspect the audit trail via the Web UI Audit Log Explorer or via `GET /api/v1/workspaces/:workspaceId/audit?action=...&actorKind=...`.
