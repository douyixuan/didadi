# Security Policy

## Reporting a Vulnerability

Please **do not** open public GitHub issues for security vulnerabilities.
Instead, report suspected vulnerabilities privately via GitHub Security Advisories on the repository.

We will acknowledge receipt within 72 hours and coordinate a fix and disclosure timeline with you.

## Security Boundaries

Didadi is designed with the following security invariants:

- **No plaintext credentials in storage:** User passwords are hashed with `scrypt` (per-user random salt); session tokens and Agent runtime tokens are stored as SHA-256 digests.
- **No repository or Agent credentials in browsers:** Web clients never receive Agent tokens, Git remote credentials, or filesystem paths.
- **Bare-Git object isolation:** `@didadi/git-engine` operates exclusively on service-owned bare repositories using Git plumbing (`hash-object`, `mktree`, `commit-tree`, `update-ref`), disabling Git hooks, symlinks, submodules, and path traversal.
- **Server-enforced grants:** Agents can only read rooms/documents or propose changes within active, non-expired, non-revoked grants issued by an authorized human member.
- **Audit trail:** Security-sensitive operations (grant issuance/revocation, task lifecycle, document commits, proposal decisions) are recorded in an append-only audit log.

For the comprehensive trust boundary analysis, STRIDE threat taxonomy, and operational security runbooks, see [docs/security/THREAT_MODEL.md](docs/security/THREAT_MODEL.md).
