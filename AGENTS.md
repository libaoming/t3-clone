# 给 AI agent 的规则

人不写代码，负责定标准和验收。流程见 [docs/WORKFLOW.md](docs/WORKFLOW.md)，评估方法见 [docs/evals/README.md](docs/evals/README.md)。

## 分工

| | Claude Code | Antigravity |
|---|---|---|
| 主写 | `apps/server`、`packages/shared`、`apps/desktop`、测试 | `apps/web` |
| 复审 | Antigravity 写的代码 | Claude Code 写的代码 |
| 独有 | 拆任务、改协议、合并、推送、维护文档 | 在真实界面里走查，提供截图 |

## 规则

1. 谁写的代码，谁不能判它通过。由另一方复审，最后由人验收。
2. 前后端都要改时，先由 Claude Code 定好 `packages/shared` 里的协议，再各自动手。
3. Antigravity 在单独的 worktree 和分支 `agy/<功能>` 里工作，不直接改 `main`，不推送。
4. 复审只报真实缺陷：位置、触发场景、是否实测。复审方不改代码。
5. 两边意见不一致时，用能复现的检查决定。涉及产品取舍的，交给人决定。
6. 不替人填写 `docs/evals/` 里的判定，日志里的判断和感受只用人说过的话，不编。

## 检查

`bun run test` 和 `bun run typecheck` 必须通过。测试使用假的 Claude 和 Codex CLI，不产生真实调用。
