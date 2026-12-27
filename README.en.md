# DSH Forge

DSH Forge — An independent plugin for DeepSeek Harness with editable stage plans, per-stage model selection, parallel execution, and acceptance checks.<br>
DSH Forge 是为 DeepSeek Harness 独立开发的插件，支持编辑阶段计划、逐阶段选择模型、并行执行和验收检查。

项目地址 / Project links: [GitHub](https://github.com/BuXiuDN/dsh-forge) · [CNB](https://cnb.cool/BuXiuDN/dsh-forge)

[简体中文](README.md) · **English** · Download v0.2.4 [GitHub](https://github.com/BuXiuDN/dsh-forge/releases/tag/v0.2.4) / [CNB](https://cnb.cool/BuXiuDN/dsh-forge/-/releases/tag/v0.2.4)

Forge lets you review a plan before any stage starts. Choose the stages to run, edit their instructions and acceptance criteria, and assign a model to each one. Follow progress, handle stage issues, and review delivery in the root conversation. Open individual subagent sessions when you need more detail.

Forge is an independent third-party plugin. The `0.2.4` package declares compatibility with DSH `>=0.2.2-rc.5 <0.3.0-0`, `>=0.3.0-rc.1 <0.4.0-0`, and `>=0.4.0-rc.1 <0.5.0-0`.

This version was tested on Windows DSH `0.4.0-rc.1` using synthetic sessions for host integration and an isolated Web client for plugin loading and the Typert connection. End-to-end workflows with the desktop UI and live models remain unverified. Forge `0.2.2` was manually tested on DSH Desktop `0.3.0-rc.2` for Windows. The full Forge `0.2.0` workflow was tested on DSH Desktop `0.2.2-rc.5` for Windows.

## Install

In DSH Desktop, open **Plugins → Add plugin**. Choose one source:

| Source | What to enter |
|---|---|
| Release package | Download `buxiudn-dsh-forge-0.2.4.tgz` from [GitHub Releases](https://github.com/BuXiuDN/dsh-forge/releases/tag/v0.2.4) or [CNB Releases](https://cnb.cool/BuXiuDN/dsh-forge/-/releases/tag/v0.2.4) and enter its absolute path. |
| GitHub main branch | `git+https://github.com/BuXiuDN/dsh-forge.git` — keep the `git+` prefix. |
| CNB main branch | `git+https://cnb.cool/BuXiuDN/dsh-forge.git` — keep the `git+` prefix. |
| Local checkout | The absolute path to the source directory, preferably separate from your task workspace. |

Verify the package name `@buxiudn/dsh-forge` and follow the prompts to install, enable or restart. Forge has used this package name since `0.2.3`. If you have Forge `0.2.2` or earlier, finish active Forge tasks, then remove the old version in the plugin manager before installing the new one. This also applies to older versions installed from a repository link or local checkout.

## Try a read-only task

1. Open a root conversation in a small demo project without sensitive data. Select an available model and send:

   ```text
   /forge Review this demo in two stages. First identify the test commands, then list the main modules. Cite file paths for both. Do not edit files or run commands.
   ```

2. Review dependencies, write scopes and acceptance criteria. Edit instructions or change models as needed. Request a new plan to add or remove stages or change dependencies. Start only after preflight succeeds.
3. Follow progress in the root conversation. Forge alerts you when a stage is waiting for a model choice, fails or is interrupted, reports failed checks, or finishes without a report. Use the progress card to act on an issue or open the subagent conversation. Expand a stage for its recent retry count and reasons, even after it finishes. A different model requires your confirmation.
4. Once the selected stages finish, the root conversation shows stage completion, acceptance results, deliveries, and remaining issues based on the stage reports. Each completed stage with a delivery note counts once, and deliveries without a structured report are marked unverified. The acceptance count covers the selected stage criteria and highlights additional failed checks separately. The Lead receives reported workspace paths and check evidence and can independently review them with its existing permissions. Retest verifies the specified checks and preserves the original stage status. Stage rework uses the confirmed criteria, write scopes, and original task constraints. To change those, choose **Replan** and confirm the new plan. Forge stays enabled after acceptance. Send `/forge off` when done.

The summary lists affected downstream stages before you submit rework. **Request a plan for failed checks** asks the Lead to propose a plan for confirmation. The summary details can show resolved tool incidents. The remaining issue count covers work that still needs attention.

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
- A failed check or missing report flags the stage for review. By default, downstream work continues. Enable the failed-check gate in Forge settings to pause for a decision. Forge uses the automatic retry budget for connection failures or timeouts it can safely retry. If the outcome is uncertain, review the workspace for existing changes before retrying.
- If cards are unavailable, use `/forge status` and `/forge doctor`. A host that supports text prompts may offer fallback decisions, but not per-stage model selection in those prompts.
- Task files are off by default. If enabled, they go under `docs/forge-runs/<planId>/` in the task project. Review them before committing. Forge does not provide independent Windows notifications, cross-session progress or per-stage usage totals.

Common options are in **Settings → Forge**. Advanced settings live in `$DSH_HOME/storages/dsh-forge/config.json` (`DSH_HOME` defaults to `~/.dsh`). Defaults include four parallel stages, up to twelve initial stages, a shared retry budget of two per stage and a 60-minute plan timeout. See the [configuration table and default JSON](README.md#配置参考) for all keys.

## Development

Use Node.js 22.8+ and npm. Run `npm run check`, `npm run scan-secrets`, `npm run coverage` and `npm run package-check` in the repository root. The default tests use synthetic host modules and require neither a desktop installation nor model access. `npm run pack` writes a local archive under `dist/` without publishing it.

See `DEVELOPMENT.md` in the source repository for contribution guidelines. [Troubleshooting](TROUBLESHOOTING.md) and the [changelog](CHANGELOG.md) are in Chinese.

## License

[MIT](LICENSE)
