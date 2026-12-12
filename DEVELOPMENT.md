# 开发与贡献

安装和首次使用见 [README](README.md)。开发需要 Node.js 22.8+、npm 和 Git。离线测试使用仓库内的宿主替身，不需要安装 DSH、配置模型或执行 `npm install`。

## 代码入口

| 位置 | 职责 |
|---|---|
| `lib/index.js`、`lib/service.js`、`lib/host/` | 插件注册与生命周期、命令、模型预检、用户决策和通信 |
| `lib/plan.js`、`lib/scheduler.js`、`lib/checks.js` | 校验计划，按依赖、容量和写入范围调度，处理重试与检查结果 |
| `lib/projection.js`、`lib/client.js`、`locale/` | 把会话状态投影到确认、进度、小结、命令卡和设置界面 |
| `lib/store.js`、`lib/artifacts.js`、`lib/redaction.js` | 本机配置、可选的任务文档与敏感信息处理 |
| `test/`、`scripts/` | 回归测试、合成宿主、基准和发布检查 |

改配置时同步 README 的默认值表和 JSON；改界面文案时同步中英文语言包；改版本时同步 `package.json` 和 `lib/typert-spec.js`。行为变更应附回归测试。

## 提交边界（贡献者与 Agent）

把每个提交都视为公开内容。只提交以下文件：

- 文档与许可：`README.md`、`README.en.md`、`LICENSE`、`CHANGELOG.md`、`TROUBLESHOOTING.md`、`DEVELOPMENT.md`。安装、使用边界或兼容性变更时同步两种语言的 README，不另建快速入门。
- 插件：`lib/`、`locale/`、`package.json`、`cordis.patch.yml`、`icon.svg`。
- 工程：`scripts/`、`test/`（仅合成数据）、`.gitignore`、`.cnb.yml`、`.github/workflows/ci.yml`。

设计、评审、计划、验收记录放本地 `docs/`，临时文件放 `.local/`。不要提交 Agent 私有指令、截图、日志、真实会话、凭据、本机路径、宿主解包文件或构建产物。不要用 `git add -f` 绕过忽略规则。确需新增文件类别，先说明公开理由，再同步调整 `scripts/public-files.mjs` 和测试。

按路径暂存，检查 `git diff --cached`。推送前逐个审阅待推送提交，例如 `git log -p origin/main..HEAD`。后续删除文件不会清除它在早期提交中的内容。不要批量推送本地分支或标签。

## 验证和打包

在仓库根目录运行：

```sh
npm run check          # Git 索引中的公开文件范围、语法、lint、默认值和版本
npm run scan-secrets   # 扫描源码和文档，只显示可疑位置
npm run coverage       # 运行测试并检查行覆盖率不低于 89%
npm run package-check  # 离线预览安装包并核对文件清单
```

日常回归可用 `npm test`。`npm run bench`、`npm run bench:burst` 测试合成事件写入；`npm run bench:client` 统计合成界面构建工作量，不代表真实帧率或模型耗时。

用干净检出的源码运行 `npm run pack`，在 `dist/` 生成 `.tgz` 和 `package-check.json`，不会自动发布。安装包只含插件运行文件、用户文档和许可证。用桌面插件面板安装时选择 `.tgz` 的绝对路径。

自动化测试不能替代桌面验证。改动卡片、通信或安装流程时，在独立示例项目中检查计划确认、执行、小结和关闭；记录宿主版本、平台、安装来源及未覆盖的场景，不上传原始会话或截图。
