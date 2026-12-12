# Contributing to Didadi

Thank you for your interest in contributing to Didadi! We welcome bug reports, architecture discussions, documentation improvements, Agent runtime examples, and pull requests.

## Development Setup

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
```

## Architecture Principles

Before opening a large PR, please review [`docs/architecture/README.md`](docs/architecture/README.md) and the ADRs:

1. **Shared contracts first:** All REST/WebSocket payloads and domain schemas live in `packages/protocol` using Zod.
2. **Git is canonical for Markdown:** Never store authoritative document bodies only in SQL; mutations must go through `@didadi/git-engine`.
3. **Least privilege:** Every endpoint and Agent action must derive authority server-side from workspace membership, room membership, and explicit grants.
4. **Tests are part of the change:** Add unit tests for `@didadi/git-engine`, `@didadi/protocol`, and `@didadi/agent-sdk`, and API/service integration tests for `@didadi/server`.

## Pull Request Checklist

- [ ] Keep PRs focused on one coherent change.
- [ ] Run `pnpm typecheck`, `pnpm test`, and `pnpm build` locally.
- [ ] Update relevant documentation or ADRs if architectural boundaries change.
- [ ] Include reproduction steps or test coverage for bug fixes and security-sensitive paths.

## Licensing

By contributing to Didadi, you agree that your contributions will be licensed under the [Apache License 2.0](LICENSE).
