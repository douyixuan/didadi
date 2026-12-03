# P0 TDD 与验收契约（#85）

## #72 本地验收（2026-12-03）

[#72 的当前验收合同](https://github.com/douyixuan/didadi/issues/72) 定义执行命令、必需证据和签核规则。先在真实隔离测试机上，以当前 `main` 的准确 SHA 执行[干净安装和独立恢复](LOCAL_WORKSPACE.md#single-command-p0-acceptance-72)及本地回归。合并候选的 head 与 base 均需绑定实测记录。维护者核对准确 SHA、七阶段报告和脱敏证据并签核。GitHub Actions 结果作为补充诊断。

进度台账的下一步是让 `scripts/check_roadmap.py` 校验 #72 的本地报告及本 Issue 的签核记录。报告的 SHA、阶段和结果核对通过后，才可记录为已验收。#69–#71 使用各自已归档的验收证据。

## 历史基线（2026-11-04）

> 历史核验基线（2026-11-04）：`main` `53ec637ae39134b04df613571be9bc116a255a5a`；P0 [#85](https://github.com/douyixuan/didadi/issues/85) 当前 **1/4**（[#69](https://github.com/douyixuan/didadi/issues/69) 已验收、[#70](https://github.com/douyixuan/didadi/issues/70)–[#72](https://github.com/douyixuan/didadi/issues/72) 未验收）。本段及旧 CI 门禁记录对应当时的交付状态。

### 当时的能力与缺口

- [`test.yml`](../.github/workflows/test.yml)：自动在 push/PR 执行隔离的 Python 临时 Git/注入 Matrix 测试、真实登录 HTTP mock、React/Vitest 选定测试，以及浏览器 runner **语法**检查；过去缺少前端 production build 和全源码语法门禁。本规划 PR 补上两者，仍不把离线 mock 说成 E2E。
- [`real-matrix.yml`](../.github/workflows/real-matrix.yml)：已经有 Docker Compose 下真实 Synapse/PostgreSQL、Gateway、Document API、Git 和 Playwright/Chromium 测试，且 [#69 对应真实 CI](https://github.com/douyixuan/didadi/actions/runs/41587178841) 通过。但之前自动触发**只支持历史 PR #90**；本规划 PR 将真实 `matrix-smoke` 运行推广到可信同仓库的相关代码 PR，以及 `main` 上相关代码 push。手动触发仍要求明确审批引用，fork PR 不自动启动真实集成环境。
- 已有脚本：`scripts/real_login_smoke.py`、`client/scripts/real_login_browser.mjs`、`scripts/room_types_smoke.py`、`client/scripts/documents-smoke.mjs`、`client/scripts/move-smoke.mjs`、`scripts/concurrent_merge_smoke.py`；**这些脚本已有不等于 #70–#72 的全部验收覆盖**。不要继续为 #69 重复建登录系统。
- GitHub branch protection API 对当前连接返回 403，**无法证明所需检查已被设置为合并阻断规则**。CI 运行与 GitHub 强制拒绝合并是两个不同事实。当时由执行者核实精确 PR head 和合并后 `main` 的实际检查结果。

## 每个子 Issue 的 Red → Green → Refactor → Evidence

1. **Red（先写失败的行为契约）**：在真实功能改动前，为本 Issue 至少增加一个新的、可复现、指向真实需求的失败测试；附上失败的具体断言、命令和 commit/日志。失败应来自**缺少产品行为**，不是 Docker 没启动、凭据错误或环境超时。先复用已有测试/脚本，避免同名重复。
2. **Green**：以最小生产代码让新测试及既有回归测试通过。不得用 skip、放松断言、mock 掉被验收的路径或把真账号替换成假状态来伪造通过。
3. **Refactor**：不扩大信任边界、不放宽 Matrix 授权或 Git CAS、不重构无关架构。补足负例（越权、重复、断线、版本冲突）、幂等和恢复，并保持测试绿。
4. **Evidence（合入门槛）**。PR 附 Red→Green 证据、测试命令、精确 head SHA 及对应 Issue 所要求的实测结果。合入后绑定准确 `main` SHA。主线交付并通过全部行为验收后，在 #85 勾选该项。

## P0 测试矩阵

| Issue / 测试 ID | 首先写的 Red 行为测试 | Green 和实际验收必须证明 | 推荐层级 / 位置 |
| --- | --- | --- | --- |
| **#69 已验收，回归** | 不重新开启已完成 Slice | 真实 Alice/Bob 登录、cookie/CSRF、会话重启、退出、私有房间隔离和固定 Git 提交仍通过 | `test_real_matrix_client_server.py`, `real_login_smoke.py`, `real_login_browser.mjs` |
| **#70 ROOM-01** | 新登录用户不应从另一人账号恢复房间列表/未读状态 | Alice/Bob 独立 session、DM/群组/频道 UI 列表/新建/进入与刷新后上下文正确 | Python room/session 单元 + React 注入测试 + Playwright 真实两浏览器 |
| **#70 ROOM-02** | 从房间被踢出或主动离开后旧页面不应继续读消息/搜索/附件 | 后端 live membership 拒绝 403、前端清除失效房间数据并提示，重新加入后可重试 | Matrix 真实成员撤权 + HTTP 负例 + browser stale-state |
| **#70 ROOM-03** | 发出消息后未读数、房间切换、会话重载不应错记另一房间 | 真实 Matrix 未读/通知计数来自服务器/SDK 已观测状态，刷新后状态一致；不以 UI 假数字当验收 | UI 状态单测 + 真 Synapse/Chromium |
| **#70 ROOM-04** | 非成员/另一账号不能访问私有 group/direct/channel | 真实邀请/加入/撤权/无权限访问的正负例；引用、附件、历史消息无跨房间泄漏 | `room_types_smoke.py` 扩展 + Playwright |
| **#71 DOC-01** | 连续创建两个独立 Markdown 后历史/路径不能混淆 | 各自内容、blob、历史和 Git immutable revision 一致，创建重试幂等、重命名/移动不丢文件 | `test_document_service.py`, `documents-smoke.mjs`, `move-smoke.mjs` + browser |
| **#71 DOC-02** | 两用户同基线编辑/离线草稿不能无提示覆盖 | 非重叠变更安全合并、重叠冲突提示并保留两份草稿，重启后仍可恢复/导出 | concurrency/Git unit + 故障注入 + 真实双浏览器 |
| **#71 DOC-03** | 新文档正文不应出现在 Matrix 事件中 | 浏览器直接 API 保存，Git 有提交；Matrix 仅含路径、blob/commit、作者等元数据回执，正文不存在 | `real_login_smoke.py` + Git/MX 事件审计 |
| **#71 DOC-04** | 未授权者不能写另一房间文档，重试不能重复提交 | 403/409/路径穿越拒绝，固定操作 ID 不产生重复 Git effect；浏览器下载导出内容字节一致 | API 负例 + client download + real E2E |
| **#72 RELEASE-01** | 全新 checkout 不允许依赖开发者原有 `.local`、私有 token 或已启动服务 | 按 `LOCAL_WORKSPACE.md` 在隔离测试机的干净 checkout 用 Compose 启动、2 位非管理员账号、真实浏览器执行 #70/#71，失败则诊断 | 独立 clean-install/Compose/Playwright |
| **#72 RELEASE-02** | 后端/Synapse/存储重启后会话和文档不能丢失 | 保留卷重启，对照 Matrix 身份、权限、任务/Git 版本与浏览器刷新；恢复从独立备份需另有真实记录 | 真实 Docker lifecycle + backup/restore 检查 |
| **#72 RELEASE-03** | 缺报告、错 SHA 或缺失阶段时应拒绝验收 | 本地回归和真实流程均通过，记录准确 SHA、退出码、阶段报告、脱敏 Git/浏览器证据及维护者签核 | 本地报告与进度台账 |

## 执行与证据

ddd 从 #85 首个未通过的子任务开始，按 [#72](https://github.com/douyixuan/didadi/issues/72) 复验已有安装和恢复实现。沙箱或 Docker 不可用时，记录准确环境错误。出现产品回归时按上述行为测试流程修复。

真实 E2E 使用本地隔离 Compose、loopback 和临时非管理员账号。可共享报告与截图使用合成数据。Cookie、令牌、私有日志、数据库和备份留在测试机。记录 Chromium 的实际观察与物理设备、IME 的待验范围。

历史 [#92](https://github.com/douyixuan/didadi/pull/92) 和 [#94](https://github.com/douyixuan/didadi/pull/94) 提供 CI 基线。必需状态的原计划和验证切片见 [#108](https://github.com/douyixuan/didadi/issues/108) 和 [#109](https://github.com/douyixuan/didadi/issues/109) 的历史记录。
