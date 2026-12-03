# Start a fresh local workspace

This is a loopback development workspace with synthetic test identities and a deterministic Agent. No LLM, production account, production credential or public deployment is required. Git is the only document content/version store. A source archive needs no `.git` directory.

## Single-command P0 acceptance (#72)

Use a separate fresh Git checkout on a disposable Linux or macOS machine. Install Python 3.11+, Node.js 24, Git and Docker Compose v2 first. Start the local Docker daemon. The runner rejects remote Docker contexts, occupied loopback ports and existing `.local`, `client/node_modules` or `client/dist` paths. It does not stop an unknown service.

After you obtain permission for isolated real tests, run this command from the checkout root:

```sh
python3 -m scripts.p072_clean_room --allow-real-matrix --approval-reference 'approved-isolated-P0-test'
```

The reference records permission. It does not grant permission. This command downloads public images and Node packages. It installs locked client dependencies and Playwright 1.56.1. It uses random Compose project names and only loopback ports 8008, 9000 and 8791. It fixes the repository Compose file, ignores default environment files and pins the verified local Docker context. Child processes receive only required runtime variables, not unrelated provider keys or external Compose overrides.

The runner creates real synthetic users on its own Synapse. It runs the existing #70/#71 HTTP and browser flows. It tests retained-volume restart. It then stops its own services and backs up four owned volumes and the private host files. It restores copies into different volumes and a separate host copy. The original volumes remain stopped during the restore test. The restored browser uses the original device cookies without another login. It reads both immutable Git documents and the original Matrix message, then tests private-room and unknown-session denial.

Read `.local/p072-report.json` for the source SHA, stage exit codes and timings. Read `.local/p072-private.log` and `.local/p072-client-private.log` only on the test machine for command failures. These files can contain synthetic credentials. Do not upload them. The private session proof, databases and backup archives must not leave the test machine. Share the public report, allowlisted Git proof JSON and synthetic PNG files. Use `passed: true`, the seven successful stage results and the full source SHA for maintainer sign-off under #72.

Cleanup removes only this run's random Compose projects and their volumes. It never erases another workspace to retry. The runner also repeats the command over its own state and requires a specific refusal, unchanged Git references and unchanged private cookie proof. This is a deliberate negative test, not permission to reuse user data. The private `.local` files remain for diagnostics. Use another fresh checkout for another run. The runner does not provide production backup, physical iOS/IME acceptance or a public backend. Read [#72](https://github.com/douyixuan/didadi/issues/72) for local regression commands, precise version evidence and the acceptance decision. The manual setup below remains available for development.

## Prerequisites and isolation

Use Python 3.11+, Node.js 22+ (CI uses 24), Git with `--no-lazy-fetch` support, and Docker with Compose v2 `--wait` support. Run these preflight checks in the terminal you will use:

```sh
python3 --version
node --version
git --version
docker compose version
docker info
```

Docker must be running. Its daemon connection and installed Compose plugin are platform prerequisites; an empty HOME may need those locations configured explicitly. Do not copy credentials or project state from another checkout. Dependencies/images come from public registries.

Extract the source or check out the candidate in a new directory, then `cd` to its `didadi` root. The commands use Compose project `didadi-bundle` and ports 8020 (Matrix), 9040 (Gateway), 9041 (WebSocket), 9042 (Document API), 8790 (client). Choose an unused project and ports if these already belong to another environment; update every matching command. Do not stop an unknown service or erase its volumes to free a port.

## Start Matrix and create isolated test data

Set both variables in the terminals that run Compose or the fixture helper:

```sh
export MATRIX_HTTP_PORT=8020
export GATEWAY_HTTP_PORT=9040
docker compose -p didadi-bundle config --quiet
docker compose -p didadi-bundle up -d --wait --wait-timeout 240
docker compose -p didadi-bundle --profile test run --rm smoke
mkdir -p .local/bundle
chmod 700 .local .local/bundle
docker compose -p didadi-bundle cp appservice:/config/agent-token .local/bundle/agent-token
docker compose -p didadi-bundle cp appservice:/config/smoke-state.json .local/bundle/smoke-state.json
docker compose -p didadi-bundle cp appservice:/config/smoke-passwords.json .local/bundle/smoke-passwords.json
chmod 600 .local/bundle/agent-token .local/bundle/smoke-state.json .local/bundle/smoke-passwords.json
```

The smoke creates two genuine, non-admin Matrix test accounts and a private unencrypted room only on this local test Synapse. Their randomly generated passwords are held separately in `.local/bundle/smoke-passwords.json` (mode 0600): never upload this file, enable a public demo with these test identities or copy it into git. Re-running the smoke creates a new fixture; do not run it over an active workspace whose identities you want to retain. Keep the copied state private.

## Install and build

```sh
python3 -m venv .venv-delivery
.venv-delivery/bin/python -m pip install -r requirements-runtime.txt
npm ci --prefix client
npm --prefix client run build
.venv-delivery/bin/python -m scripts.create_synthetic_source --matrix-url http://127.0.0.1:8020
```

The helper creates only `.local/bundle/synthetic-source`, a pinned `example.py` commit and an exact room/sender/file read grant. It refuses an existing source, grant output or symlink. It checks the state and Matrix identity before creating files. If it stops, fix the stated prerequisite; do not delete unknown data to retry. The fixture is synthetic and contains no user repository.

## Start four processes

Keep each process in its own terminal, at the same extracted source root. Start the client first:

```sh
.venv-delivery/bin/python -m src.client_server --state-file .local/bundle/smoke-state.json --token-file .local/bundle/agent-token --repo .local/bundle/documents.git --metadata .local/bundle/client.sqlite --repository-grants .local/bundle/repository-grants.json --matrix-url http://127.0.0.1:8020 --gateway-url http://127.0.0.1:9040 --port 8790
```

Wait until http://127.0.0.1:8790/api/session responds. The configured workspace binds its document repository to the seeded room. Then start the Document API, which reuses this binding:

```sh
.venv-delivery/bin/python -m src.agent_document_api --repo .local/bundle/documents.git --token-file .local/bundle/agent-token --gateway-url http://127.0.0.1:9040 --port 9042 --repository-grants .local/bundle/repository-grants.json
```

Start the WebSocket bridge:

```sh
.venv-delivery/bin/python -m scripts.runtime_socket --url http://127.0.0.1:9040 --port 9041 --token-file .local/bundle/agent-token
```

Start the external runtime. It has no document repository path or source grants:

```sh
.venv-delivery/bin/python -m scripts.websocket_worker --url ws://127.0.0.1:9041/runtime --token-file .local/bundle/agent-token --document-url http://127.0.0.1:9042
```

Human saves require only the client and Matrix. Explicit Agent source tasks require all four processes. Agent IO and Git recovery belong to the Document API. It derives room, document path and base version from Gateway storage and checks the current task lease and live Matrix authority. Read/source bodies return only in the HTTP response resource field. New writes use the metadata-only Matrix task and scoped HTTP body API described below. The existing single-runtime token and loopback services are development boundaries. Legacy `--repo` cohosting provides no OS isolation. Cancellation can race after the last authorization check; it does not undo an existing Git commit.

## Verify and use

With the four processes running, execute:

```sh
.venv-delivery/bin/python -m scripts.workspace_acceptance --url http://127.0.0.1:8790
node client/scripts/smoke.mjs http://127.0.0.1:8790
```

These commands modify only this synthetic workspace. The first verifies advertised source choice, source read, service-generated report and denied-path isolation. The SDK test then verifies real discussion/replay, human direct save/history/stale conflict and synthetic private room creation. This is HTTP/SDK automation, not browser or Chinese IME acceptance.

Open http://127.0.0.1:8790/. Below the document, open **Read-only source repository**, select `example.py`, and choose **Read source in discussion** or **Replace document with file report**. The report replaces the current document, so use it on this synthetic fixture. **Edit** and **Save changes** save human changes directly to Git. **History** opens immutable versions; **Discussion** contains version receipts. **Export Markdown** downloads the current editor text, including unsaved edits. Export and physical IME behavior require separate browser verification; passing the commands above does not certify them.

## Opt-in real Matrix sign-in (P0 #69 candidate)

The default port 8790 remains the legacy **fixture-mode** adapter, and its offline acceptance does not test real sign-in. To enable a separate, cookie-authenticated client for the same **isolated loopback fixture**, start a fifth terminal with:

```sh
.venv-delivery/bin/python -m src.client_server --auth-mode matrix \
  --state-file .local/bundle/smoke-state.json \
  --token-file .local/bundle/agent-token \
  --repo .local/bundle/documents.git --metadata .local/bundle/client.sqlite \
  --repository-grants .local/bundle/repository-grants.json \
  --matrix-url http://127.0.0.1:8020 --gateway-url http://127.0.0.1:9040 \
  --port 8791
```

Open **http://127.0.0.1:8791/** and enter each full Matrix ID and corresponding private password from the file. A real Matrix login creates a server-held token and an HttpOnly SameSite cookie. Session refresh revalidates the token; **Sign out** revokes the current Matrix device where reachable and clears the browser's current-user recovery drafts. The fixture's raw Matrix tokens are never used for authentication in `--auth-mode matrix`. The current single-document-repository / fixed initial-room binding and shared Agent gateway credential still restrict this to isolated local testing; it is **not a hardened/public multi-tenant service**. With `--auth-mode matrix`, session handles and Matrix tokens are stored server-side in a private (0600) SQLite file at `<metadata>.matrix-sessions.sqlite` by default, or `--session-store` if supplied. Only the SHA-256 digest of each browser handle is stored. Browser refresh and a loopback backend restart now retain the session (revalidated via Matrix `whoami`); offline logout deletes the handle even if Matrix revocation is unconfirmed. **The local database contains sensitive bearer tokens**: keep it on private storage, never commit, back up publicly or serve it, and do not use this prototype as a public multi-user service. Tokens may remain valid on Synapse if the local store is deleted or the network is unavailable when a session expires; operator cleanup may be necessary.

Run a reproducible **real Synapse + actual HTTP client + Git** check in this isolated environment. It covers two Matrix credentials, shared messages, two separate Git documents, metadata-only receipts, Bob's rejected document write, Bob-only room isolation, logout and invalid credentials. This is **not** a browser acceptance; real passwords stay local:

```sh
.venv-delivery/bin/python -m scripts.real_login_smoke \
  --url http://127.0.0.1:8791 \
  --credentials-file .local/bundle/smoke-passwords.json
```

The HTTP script saves **two** separate Git Markdown files through authenticated sessions, checks metadata-only receipts and forbidden edits, and verifies invalid credentials, private-room isolation and current-device logout. By itself, it does **not** prove browser UI or backend restart.

**Actual backend process restart:** Run the HTTP smoke above with the additional flag `--restart-proof .local/bundle/real-login-restart.json`. Stop only your own client_server process, without deleting the .local directory or Compose volumes. Restart exactly the same matrix-authenticated server with the same metadata/session-store/repo/port, then execute:

```sh
.venv-delivery/bin/python -m scripts.real_login_smoke \
  --url http://127.0.0.1:8791 \
  --check-restart-proof .local/bundle/real-login-restart.json
```

This check restores the same real Matrix cookie and CSRF, reads the same immutable Git document, revokes the device and deletes its private one-time cookie proof. Never upload the cookie proof or the session database as artifacts.

**Genuine browser E2E (not fixture mode):** With the isolated Synapse and matrix-authenticated client running, execute:

```sh
npm --prefix client install --no-save --package-lock=false --ignore-scripts \
  --no-audit --no-fund @playwright/test@1.56.1
./client/node_modules/.bin/playwright install chromium --with-deps
node client/scripts/real_login_browser.mjs \
  --url http://127.0.0.1:8791 \
  --credentials-file .local/bundle/smoke-passwords.json \
  --evidence-dir .local/bundle/real-login-browser
```

The browser runner uses two independent real Matrix accounts and isolated Chromium profiles: UI login, document create/edit/save to Git, read-only cross-user access, message delivery, private-room denial, refresh, incorrect-password rejection and UI logout. It writes a credential-free test-only `git-proof.json`: verify the marker with `git --git-dir=<documents.git> show <commit>:<path>`. Never run this on non-test users or public previews.

The [Real Matrix integration workflow](../.github/workflows/real-matrix.yml) combines HTTP, actual backend restart, Playwright and immutable Git assertions **only after its existing explicit workflow_dispatch approval**. The ordinary offline Test workflow only parses the browser runner; its green status cannot establish a real browser result. Physical IME testing and a public deployment remain separate acceptance requirements.

## Stop and recover

Press Control-C in the optional fifth Matrix-authenticated client terminal (port 8791) if started, then stop the four fixture-mode process terminals. Stop only this Compose project, retaining its data:

```sh
docker compose -p didadi-bundle down
```

Restart with the same directory, project, ports and volumes. Reuse the existing state/grants; do not rerun fixture creation. The configuration, database and Synapse volumes form one identity set. Preserve them together. `.local` contains test credentials, grants and document data; `.venv-delivery`, `node_modules` and `client/dist` are local build outputs. None belongs in a public source archive.

If startup fails, inspect `docker compose -p didadi-bundle ps -a` and service logs. Do not reset volumes as a generic repair. A PostgreSQL initialization race is prevented by TCP readiness; an unrelated port, missing tool or insufficient Docker resource issue still needs its own diagnosis.


## Agent body IO without Matrix document bodies

Recommended write task content: `org.didadi.document: {"action":"write","base_blob":null}` (or the current Git blob). Do not include document text in that Matrix event. After claiming the task over the outbound runtime connection, call `DocumentClient(document_url, token).write({"id":task["id"],"lease":task["lease"],"content":new_text})`. Only the Document API owns the Git repository. Path, room and base cannot be overridden by this request. The write remains strict CAS; retrying the same task/body is idempotent and changing an already fixed saved body returns HTTP409.

For document/source reads, `.execute({"id":...,"lease":...})` returns body text under `resource.content` over HTTP only. Use it inside the runtime; send only the returned `result` and `outcome` to Gateway completion. Gateway also canonicalizes resource-task results before sending, so an old/custom runtime echoing a body cannot put that result into the Matrix receipt. Source outcomes include only the granted repository alias, path, commit and blob. Document reads are bounded to64KiB.

Legacy inbound Matrix writes containing `content` still work for compatibility but are deprecated; they already place their input in Matrix. Existing historical messages cannot be retracted by this migration. Ordinary chat is unchanged. This is a development API and shared runtime-token boundary, not a production grant model.

Protocol acceptance: `python3 -m scripts.agent_body_api_smoke --state-file .local/bundle/smoke-state.json --token-file .local/bundle/agent-token --matrix-url http://127.0.0.1:8020 --gateway-url http://127.0.0.1:9040`. The subprocess has no Git path/grant, writes and reads through HTTP, deliberately sends raw synthetic resource text as completion, and verifies Matrix retained metadata only. Older document smoke scripts retain body-bearing inputs specifically as legacy compatibility fixtures.

## Local remote publication recovery

When a configured trusted local Git upstream diverges, retain/export the draft and use the [operator recovery procedure](GIT_REMOTE_RECOVERY.md). The client keeps the original save ID/body/base, displays retained version metadata, and retries only that request after reconciliation. Restart supports diagnosis, not automatic merging. Existing browser recovery drafts can be exported even if the first Git read is blocked. No force-push, shared-history rewrite, remote credential change or web recovery command is provided.

Task progress now separates Gateway acceptance, waiting for runtime, access verification, an active lease and retry/backoff. WebSocket connection observations are shown independently; an active lease is not proof of execution progress, and an unconfirmed/stale connection is not a definite offline assertion. Status errors keep the current task/draft instead of creating another request. See [MVP acceptance](MVP_ACCEPTANCE.md) for the finite remaining validation work and production boundaries.
