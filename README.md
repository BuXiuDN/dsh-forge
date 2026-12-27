# DSH Forge

DSH Forge — An independent plugin for DeepSeek Harness with editable stage plans, per-stage model selection, parallel execution, and acceptance checks.<br>
DSH Forge 是为 DeepSeek Harness 独立开发的插件，支持编辑阶段计划、逐阶段选择模型、并行执行和验收检查。

项目地址 / Project links: [GitHub](https://github.com/BuXiuDN/dsh-forge) · [CNB](https://cnb.cool/BuXiuDN/dsh-forge)

**简体中文** · [English](README.en.md) · 下载 v0.2.4：[GitHub](https://github.com/BuXiuDN/dsh-forge/releases/tag/v0.2.4) / [CNB](https://cnb.cool/BuXiuDN/dsh-forge/-/releases/tag/v0.2.4)

Forge 是独立开发的第三方插件。`0.2.4` 安装包声明兼容 DSH `>=0.2.2-rc.5 <0.3.0-0`、`>=0.3.0-rc.1 <0.4.0-0` 和 `>=0.4.0-rc.1 <0.5.0-0`。

本版在 Windows DSH `0.4.0-rc.1` 上用合成会话验证了宿主接口，并在隔离的 Web 客户端验证了插件加载和 Typert 连接。真实模型和桌面界面的端到端流程尚未验证。Forge `0.2.2` 曾在 Windows 版 DSH Desktop `0.3.0-rc.2` 上手动测试，Forge `0.2.0` 的完整任务流程曾在 Windows 版 DSH Desktop `0.2.2-rc.5` 上验证。

## 适合什么任务？

- **能分步骤验收的工作**：例如先定位改动点，再实现，再按清单验证。确认卡能编辑阶段标题、指令和验收项，按依赖勾选阶段，或为各阶段选模型。
- **需要跟踪的并行工作**：依赖满足的独立阶段可以并行，重叠写入会排队。根会话展示阶段进度并通知需要处理的问题，详情可从进度卡展开。
- **需要补测或重复执行的工作**：小结列出交付、检查与遗留项，可接受、补测或选择阶段返工。已接受的计划可以另存本机模板，复用仍需重新确认。

## 安装

打开 **DSH 桌面端 → 插件 → 添加插件**，任选一种来源：

| 来源 | 在「添加插件」填写 |
|---|---|
| GitHub 仓库 | `git+https://github.com/BuXiuDN/dsh-forge.git`（跟随主线，保留 `git+`） |
| CNB 仓库 | `git+https://cnb.cool/BuXiuDN/dsh-forge.git`（跟随主线，保留 `git+`） |
| 已下载的安装包 | 从 [GitHub Releases](https://github.com/BuXiuDN/dsh-forge/releases/tag/v0.2.4) 或 [CNB Releases](https://cnb.cool/BuXiuDN/dsh-forge/-/releases/tag/v0.2.4) 下载 `buxiudn-dsh-forge-0.2.4.tgz`，填写文件的绝对路径（维护者可用 `npm run pack` 从源码生成） |
| 本地源码 | 插件源码目录的绝对路径，建议与任务工作区分开 |

核对包名 `@buxiudn/dsh-forge`，按桌面提示安装、启用或重启。该包名自 `0.2.3` 起使用。已安装 Forge `0.2.2` 或更早版本时，先结束运行中的 Forge 任务，再通过插件页卸载旧版后安装新版。用仓库链接或本地源码安装的旧版同样先卸载。

## 第一次使用

1. 在一个不含敏感数据的 demo 工作区打开**根会话**，选一个可用模型并输入：

   ```text
   /forge 只读检查这个 demo：第一阶段列出测试命令，第二阶段列出主要模块。每阶段注明文件位置，不改文件、不运行命令。
   ```

2. 在确认卡核对依赖、写入范围和验收项。可以勾选阶段、编辑指令或换模型；增删阶段或调整依赖时，点「重新规划」并填写反馈。预检通过后，点击 **开始执行**。
3. 留在根会话跟踪进度。运行中若有阶段等待选择模型、失败、中断、有检查未通过或缺少报告，Forge 会通知需要查看的问题。可以在进度卡处理阶段并按需打开子会话。展开阶段详情，可查看最近的重试次数与原因，阶段完成后仍可查看。选定模型未经确认不会替换。
4. 所选阶段结束后，根会话按阶段报告显示完成阶段数、验收通过数、交付和遗留事项。交付数按有交付说明的已完成阶段计数，缺少结构化报告的阶段标记为交付未核实。验收按所选阶段的验收项计算，额外检查未通过时另行提示。主智能体会收到报告中的工作区文件与检查线索，可在现有权限内独立复核并说明无法核实的事项。小结可立即处理。补测验证指定检查项并保留原阶段状态。选择阶段返工会沿用已确认的验收项、写入范围和原任务限制。需要改变这些约定时，选择「重新规划」并确认新计划。接受后 Forge 继续开启，试用结束时输入 `/forge off`。

小结会在返工提交前列出受影响的下游阶段。「按失败项请求新计划」由主智能体提出计划，执行前需要确认。已经解决的历史工具问题可在详情查看，仍需处理的事项计入遗留。

| 命令 | 用途 |
|---|---|
| `/forge <需求>` | 开启 Forge，并提交本轮需求 |
| `/forge status` | 查看当前进度、原因和下一步 |
| `/forge doctor` | 检查插件就绪状态、通信和写入租约 |
| `/forge help` | 查看完整命令与处理选项 |
| `/forge use "模板名称"` | 在空闲根会话加载本机模板草稿，确认前不执行 |
| `/forge off` | 关闭 Forge 模式 |

## 使用边界

- 子代理共用任务工作目录；写入范围用于调度，**不是文件权限隔离**。Forge 不替代 DSH 的权限与审批。阶段报告是验收线索，不替代人工审查或独立测试。
- 检查未通过或缺少报告时，默认标记需查看，允许下游继续执行。可在 **设置 → Forge 模式** 开启「检查未通过时暂停下游」，等待用户决定。可确认能安全重跑的连接失败或超时才会使用自动重试预算。执行结果未能确认时，请先核对工作区已有改动。
- 卡片不可用时，若宿主提供通用问答，可用文字处理相应决策；文字确认不支持逐阶段选模。先用 `/forge status` 和 `/forge doctor` 诊断。
- 任务文档默认关闭。开启后会写入任务项目的 `docs/forge-runs/<planId>/`，提交前应核对内容。Forge 不提供独立的 Windows 通知、跨会话进度或按阶段用量统计。

## 配置参考

常用选项可在 **设置 → Forge 模式** 修改。高级配置位于 `$DSH_HOME/storages/dsh-forge/config.json`（`DSH_HOME` 默认 `~/.dsh`）。

| 配置项 | 默认值 | 范围与含义 |
|---|---|---|
| `version` | `2` | 配置格式版本 |
| `enabled` | `true` | 是否允许开启 Forge |
| `provider` | `spawn` | 子代理后端 `spawn` / `fork`，与模型 provider 区分 |
| `maxParallel` | `4` | 同时执行的阶段数，1–8 |
| `maxStages` | `12` | 初始阶段计划上限，2–12 |
| `maxRetries` | `2` | 0–5；每阶段手动和自动共享的总重试预算。自动次数另取 `min(maxRetries, 2)`，实际尝试至多 maxRetries + 1 次 |
| `autoRetry` | `true` | 是否自动重试可确认能安全重跑的连接失败或超时。旧配置缺少此项时默认开启 |
| `gateOnFailedChecks` | `false` | 阶段有未通过的检查或没有结构化报告时（`needs_attention`）是否暂停下游阶段和小结，等待继续、重跑或跳过；关闭时只标记，不阻塞。可在 Forge 设置页开关，在进度卡或用根会话命令处理待决定阶段 |
| `planIdleMinutes` | `60` | 待确认计划过期时间，5–1440 分钟 |
| `artifacts` | `{"enabled":false,"dir":"docs/forge-runs"}` | 任务文档开关与业务项目内的相对输出目录 |
| `memory` | `{"stages":[],"roles":{}}` | 确认计划时记住的阶段模型与验收标准（按阶段 id/标题和角色），供下次计划预填；由 Host 维护 |
| `presets` | `{"economy":null,"balanced":null,"quality":null}` | 省钱 / 均衡 / 质量三档预设模型路由；每档为 `{provider,model,reasoningEffort?}` 或 `null`（未配置）；可在 Forge 设置页保存或清除单档预设 |

<details>
<summary>默认配置 JSON（高级）</summary>

<!-- config-defaults:start -->
```json
{
  "version": 2,
  "enabled": true,
  "provider": "spawn",
  "maxParallel": 4,
  "maxStages": 12,
  "maxRetries": 2,
  "autoRetry": true,
  "gateOnFailedChecks": false,
  "planIdleMinutes": 60,
  "artifacts": { "enabled": false, "dir": "docs/forge-runs" },
  "memory": { "stages": [], "roles": {} },
  "presets": { "economy": null, "balanced": null, "quality": null }
}
```
<!-- config-defaults:end -->

</details>

## 文档与开发

遇到问题请看[排障指南](TROUBLESHOOTING.md)，版本差异见[变更记录](CHANGELOG.md)。源码仓库根目录的 `DEVELOPMENT.md` 说明了架构、提交范围和打包流程。

本地开发使用 Node.js 22.8 或以上版本；离线测试不启动 DSH，也不调用模型：

```sh
npm run check
npm test
npm run package-check
```

## 许可证

[MIT](LICENSE)。
