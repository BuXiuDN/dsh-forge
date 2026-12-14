# DSH Forge

DSH Forge — An independent plugin for DeepSeek Harness with editable stage plans, per-stage model selection, parallel execution, and acceptance checks.<br>
DSH Forge 是为 DeepSeek Harness 独立开发的插件，支持编辑阶段计划、逐阶段选择模型、并行执行和验收检查。

项目地址 / Project links: [GitHub](https://github.com/BuXiuDN/dsh-forge) · [CNB](https://cnb.cool/BuXiuDN/dsh-forge)

[简体中文](README.md) · **English** · Download released v0.2.1: [GitHub](https://github.com/BuXiuDN/dsh-forge/releases/tag/v0.2.1) / [CNB](https://cnb.cool/BuXiuDN/dsh-forge/-/releases/tag/v0.2.1)

Forge lets you review a plan before any stage starts. Choose the stages to run, edit their instructions and acceptance criteria, and assign a model to each one. Follow progress in the same conversation, inspect individual subagent sessions, then accept the result or ask for more work.

This is an independent third-party plugin, not an official DeepSeek component. **On DSH Desktop `0.3.0-rc.2`, use Forge `0.2.2` from the main branch or a local build**; the released `v0.2.1` package above supports up to `0.3.0-rc.1`. Forge `0.2.2` accepts DSH `0.3.0-rc.1` through the `0.3.x` line and keeps support for older `0.2.2-rc.5` and later hosts. It was tested for loading and session writes against host modules from `0.2.2-rc.5`, `0.3.0-rc.1` and `0.3.0-rc.2`; the `0.3.0-rc.2` desktop panel has not been tested yet. Windows desktop verification covers component startup and settings retrieval on `0.3.0-rc.1`. The main workflow of **Forge 0.2.0** was tested on **DSH Desktop 0.2.2-rc.5 for Windows**.

## Install

In DSH Desktop, open **Plugins → Add plugin**. Choose one source:

| Source | What to enter |
|---|---|
| Release package | Download `kfz-dsh-forge-mode-0.2.1.tgz` from [GitHub Releases](https://github.com/BuXiuDN/dsh-forge/releases/tag/v0.2.1) or [CNB Releases](https://cnb.cool/BuXiuDN/dsh-forge/-/releases/tag/v0.2.1) and enter its absolute path. Do not use the automatically generated source archives. |
| GitHub main branch | `git+https://github.com/BuXiuDN/dsh-forge.git` — keep the `git+` prefix. |
| CNB main branch | `git+https://cnb.cool/BuXiuDN/dsh-forge.git` — keep the `git+` prefix. |
| Local checkout | The absolute path to the source directory, preferably separate from your task workspace. |

Verify the package name `@kfz/dsh-forge-mode` and follow the prompts to install, enable or restart. To upgrade, finish active Forge tasks before removing the old version and installing the new one in the plugin manager.

## Try a read-only task

1. Open a root conversation in a small demo project without sensitive data. Select an available model and send:

   ```text
   /forge Review this demo in two stages. First identify the test commands, then list the main modules. Cite file paths for both. Do not edit files or run commands.
   ```

2. Review dependencies, write scopes and acceptance criteria. Edit instructions or change models as needed. Request a new plan to add or remove stages or change dependencies. Start only after preflight succeeds.
3. Open the progress card to inspect checks and subagent conversations. Independent stages can run in parallel; overlapping write scopes are queued. If a model differs from your selection, accept the actual model or retry with the original route.
4. In the summary, accept the result, request additional checks or select stages for rework. Accepting ends the round, **not** Forge mode. Send `/forge off` when done.

| Command | Action |
|---|---|
| `/forge <request>` | Enable Forge and submit a task. |
| `/forge status` | Show progress, blockers and available actions. |
| `/forge doctor` | Check plugin readiness, communication and write leases. |
| `/forge help` | List commands and decision options. |
| `/forge use "template name"` | Load a saved local plan into an idle root conversation. Review it before execution. |
| `/forge off` | Turn off Forge mode. |

## Settings and limits

- Subagents share the workspace. Write scopes help scheduling; they are **not a permissions sandbox**. DSH approvals still apply. Review the actual changes and test results independently.
- A failed check or missing report does not automatically mean execution failed. By default, downstream work continues. Enable the failed-check gate in Forge settings to pause for a decision. Execution errors may be retried separately.
- If cards are unavailable, use `/forge status` and `/forge doctor`. A host that supports text prompts may offer fallback decisions, but not per-stage model selection in those prompts.
- Task files are off by default. If enabled, they go under `docs/forge-runs/<planId>/` in the task project. Review them before committing. Forge does not provide independent Windows notifications, cross-session progress or per-stage usage totals.

Common options are in **Settings → Forge**. Advanced settings live in `$DSH_HOME/storages/dsh-forge/config.json` (`DSH_HOME` defaults to `~/.dsh`). Defaults include four parallel stages, up to twelve initial stages, a shared retry budget of two per stage and a 60-minute plan timeout. See the [configuration table and default JSON](README.md#配置参考) for all keys.

## Development

Use Node.js 22.8+ and npm. Run `npm run check`, `npm run scan-secrets`, `npm run coverage` and `npm run package-check` in the repository root. The default tests use synthetic host modules and require neither a desktop installation nor model access. `npm run pack` writes a local archive under `dist/` without publishing it.

See `DEVELOPMENT.md` in the source repository for contribution guidelines. [Troubleshooting](TROUBLESHOOTING.md) and the [changelog](CHANGELOG.md) are in Chinese.

## License

[MIT](LICENSE)
