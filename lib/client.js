/**
 * @buxiudn/dsh-forge — Client half.
 *
 * Loaded through the DSH client module loader. The Host is the source of truth:
 * state arrives through the `forge` Session projection, user actions go back
 * through the hand-written typert Remote (with a same-origin HTTP fallback).
 */
window.__ModuleLoader__.load({
  id: '@buxiudn/dsh-forge',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useEffect, useMemo, useRef, useState } = React
    // DSH's own client primitives: the menu row must use the shipped Switch,
    // Button and Tooltip instead of a hand-rolled button, and the info icon
    // matches the other model-menu rows.
    const { Button, IconInfoOutlineRegular, MarkdownText, Switch, Tooltip } = require('@deepseek-ai/dsh-client-ui-primitives')

    const NS = 'forgeMode'
    const PACKAGE = '@buxiudn/dsh-forge'
    const PREFIX = '/dsh-forge'
    const MOUNT_TIMEOUT_MS = 8000

    const zh = {
      saveTemplate: "存为模板",
      templateSaved: "模板已保存",
      templateName: "模板名称",
      fromTemplate: "来自模板：{name}",
      planNeedsReview: "计划待确认",
      summaryNeedsReview: "小结待验收",
      actionNeeded: "{n} 个阶段待处理",
      smallProgress: "Forge · {finished}/{total} 个阶段结束",
      gateChecks: "检查未通过时暂停下游",
      gateChecksHint: "启用后，阶段缺少报告或检查未通过会等待你处理，再执行下游和生成小结。",
      presetProvider: "提供方 ID",
      presetModel: "模型 ID",
      presetEffort: "推理等级（选填）",
      presetSave: "保存",
      presetClear: "清除",
      guideNext: "描述你的需求，模型会先给出阶段计划。",
      typedConnection: "应用内连接",
      localConnection: "本地备用连接",
      summaryAllPassed: "记录中的验收检查全部通过。",
      summaryReview: "{n} 项计划内检查未通过 · {stages} 个阶段需要处理",
      summaryExtraFailed: "{n} 项额外检查未通过",
      summaryLeftoverRisk: "还有 {n} 项遗留待核对。",
      summaryLeftoversOmitted: "已显示 {shown} 项，另有 {omitted} 项遗留。",
      summaryNoChecks: "没有验收检查记录。",
      summaryHost: "本小结根据阶段报告生成。主智能体可补充独立复核结论。",
      summaryExtra: "额外检查（不计入验收通过率）",
      checkSourceStage: "阶段报告",
      checkSourceLead: "主智能体补充",
      checkSourceHost: "宿主推断",
      checkStageEvidence: "阶段报告记录的证据：{evidence}",
      checkLeadReason: "主智能体说明：{reason}",
      acceptAnyway: "仍然接受（{n} 项检查未通过）",
      fixFromChecks: "按失败项请求新计划",
      redoAll: "重新规划",
      requestReplan: "提交新计划要求",
      replanSummaryHint: "需要调整目标、验收项或写入范围时，提交新计划要求，确认后才会执行。",
      reworkStages: "选择返工阶段",
      reworkAlso: "也会重跑：{stages}",
      startRework: "开始返工",
      resolvedNotes: "已解决的历史说明",
      copySummary: "复制 Markdown",
      copyPr: "复制 PR 格式",
      copied: "已复制",
      copyFailed: "无法写入剪贴板。",
      copyPath: "复制产物路径",
      loadHistory: "加载历史全文",
      noHistoryEntry: "此历史卡片已不在保留范围内。",
      retestModel: "补测模型",
      editStage: "编辑阶段",
      stageTitle: "阶段标题",
      stageDescription: "子代理指令",
      stageAcceptance: "阶段验收标准",
      readInstructions: "查看阶段详情",
      retryScope: "沿用此阶段已确认的验收项、写入范围和原任务限制。",
      retryHistory: "最近重试（{n} 次）",
      retryHistoryEntry: "第 {from} 次 → 第 {to} 次 · {reason}",
      retryHistoryPrevious: "上一次执行 · {reason}",
      retryReason_network: "连接失败后自动重试",
      retryReason_timeout: "超时后自动重试",
      retryReason_interrupted: "中断后自动重试",
      retryReason_legacy_automatic: "自动重试，旧记录未保存具体原因",
      retryReason_user_requested: "用户请求重试",
      retryReason_user_rework: "用户请求返工",
      retryReason_manual: "手动重试",
      retryReason_unknown: "重试原因未记录",
      summaryDetails: "补充说明与导出",
      deliveryUnverified: "交付未核实，阶段报告缺失。",
      summaryRisk: "{leftovers} 项遗留 · {stages} 个阶段已跳过或交付未核实",
      progressActive: "{running} 个运行中 · {queued} 个等待中",
      stageRole: "角色",
      stageScope: "写入范围",
      stageExclusive: "将独占执行",
      stageUnknown: "上游阶段",
      rememberedRoute: "沿用上次模型设置",
      rememberedChecks: "沿用上次验收项",
      presetLabel: "模型预设",
      presetEconomy: "省钱",
      presetBalanced: "均衡",
      presetQuality: "质量",
      presetCustom: "自定义",
      replanFeedback: "告诉模型要怎么改",
      replanOpen: "重新规划…",
      replanSplit: "拆细一点",
      replanMerge: "合并阶段",
      replanNoTests: "去掉测试阶段",
      replanNarrow: "缩小改动范围",
      expiresSoon: "计划将在 5 分钟内过期。",
      retryPreflight: "重新检查模型",
      preflightUnavailable: "暂时无法检查模型，请重新检查。",
      modelLabel: "模型",
      title: 'Forge 模式',
      description: '分阶段规划、按阶段选择模型、子代理执行并在最后生成任务小结。',
      modeLabel: 'Forge 模式',
      modeHint: '开启后模型会先提出阶段计划，由你勾选阶段并为每个阶段选择模型。',
      busy: '先完成或取消当前计划，再切换 Forge 模式。',
      planTitle: '阶段计划',
      planDetails: '阶段计划内容',
      planHistory: '历史阶段计划',
      historyReadonly: '历史记录 · 仅供查看',
      goal: '目标',
      acceptance: '全局验收标准',
      acceptanceHint: '每行一条；子代理会把这些标准写进提示词。',
      stages: '阶段',
      selectAll: '全选',
      selectNone: '全不选',
      inherit: '继承当前模型',
      current: '当前',
      effort: '推理强度',
      defaultEffort: '默认',
      noRouting: '当前环境不支持为阶段选择模型，所有阶段继承当前模型。',
      start: '开始执行',
      replan: '重新规划',
      cancel: '取消',
      closeForge: '关闭 Forge',
      feedback: '给模型的反馈（重新规划时使用）',
      feedbackPlaceholder: '例如：把测试阶段拆成单元测试和集成测试；不要改公共组件。',
      dependency: '依赖',
      needs: '依赖未勾选',
      selectedCount: '已选 {count} 个阶段',
      selectAtLeastOne: '至少勾选 1 个阶段。',
      preflightChecking: '正在检查模型…',
      preflightFailed: '模型不可用',
      starting: '正在提交…',
      startFailed: '开始执行失败',
      progressTitle: '阶段进度',
      statusPending: '待执行',
      statusRunning: '进行中',
      statusCompleted: '已完成',
      statusFailed: '失败',
      statusSkipped: '已跳过',
      statusInterrupted: '已中断',
      statusBlocked: '被阻塞',
      retry: '重试',
      skip: '跳过',
      stop: '停止执行',
      retryWith: '重试模型',
      attempt: '第 {n} 次',
      checks: '检查',
      leftovers: '遗留',
      delivered: '交付',
      waitingSummary: '全部阶段已结束，等待模型生成任务小结。',
      summaryReady: '任务小结已生成。',
      summaryTitle: '任务小结',
      accept: '接受',
      retest: '补测',
      rework: '返工',
      extraChecks: '额外检查项（每行一条）',
      retestPlaceholder: '例如：过期券在结算时返回明确错误码',
      reworkNote: '返工说明',
      replanNote: '新计划要求',
      reworkPlaceholder: '例如：修复优惠券叠加的计算错误，保留已确认的验收项。',
      replanPlaceholder: '例如：将目标改为支持跨店优惠券，先提出新计划。',
      accepted: '已接受',
      retested: '已补测',
      reworked: '已返工',
      decided: '该小结已处理。',
      closed: '该计划已取消。可以带着反馈重新规划，或关闭 Forge 模式。',
      turnOff: '关闭 Forge',
      planRunning: '计划执行中',
      commandOn: 'Forge 模式已开启',
      commandOff: 'Forge 模式已关闭',
      commandError: '命令执行失败',
      close: '关闭',
      settingsDesc: '并行度、重试上限、阶段上限与诊断信息。',
      sectionBehavior: '执行行为',
      enabled: '启用 Forge 模式',
      provider: '子代理上下文',
      spawn: '独立（推荐）',
      fork: '继承当前对话（消耗更多）',
      maxParallel: '并行阶段上限',
      maxStages: '阶段数量上限',
      maxRetries: '每阶段最多重试次数',
      retryBudgetHint: '自动重试至多两次且不超过上限，手动重试使用剩余次数。首次执行不计入。',
      queueConflict: '因写入范围冲突排队，等待其他阶段结束。',
      nudgeFailed: '未能唤醒 Lead 生成小结。可重试唤醒；不会重复执行已完成阶段。',
      wakeSummary: '重新唤醒 Lead',
      artifactsEnabled: '保存任务文档（默认关闭）',
      artifactsDir: '任务文档目录（相对工作区）',
      diagnosticWarnings: '自检提示',
      planIdle: '计划等待确认（分钟）',
      sectionDiagnostics: '诊断',
      rpcMode: '通信方式',
      configPath: '配置文件',
      health: 'Host 健康状态',
      refresh: '刷新',
      reset: '恢复默认',
      saveFailed: '保存失败',
      noError: '无',
      subagents: '子代理服务',
      llm: '模型服务',
      userQuestions: '提问服务',
      clients: '已连接页面',
      unavailable: '不可用',
      historyHint: '该计划不是当前卡片对应的计划。',
      rowWaiting: '阶段计划等待确认 · 卡片在本回合末尾',
      rowRunning: '阶段计划进行中 · 进度卡在本回合末尾',
      rowDone: '阶段计划已结束',
      rowModelAttention: '需要确认阶段模型 · 见进度卡',
      rowRouteAttention: '模型核验未完成 · 见进度卡',
      rowStageAttention: '阶段结果需要处理 · 见进度卡',
      rowStopped: '阶段执行已停止 · 见进度卡',
      statusNeeds_attention: '需要处理',
      queueCapacity: '执行名额已满，等有空位后自动启动。',
      queueRoute: '暂时无法核验模型，正在等待自动重新核验。',
      routeCheckPaused: '无法核验模型，阶段已暂停；可按确认模型重新核验。',
      leaseDiagnostic: '如果写入冲突长时间未解除，请联系宿主管理员检查。',
      pendingReady: '等待调度。',
      pendingStopped: '计划已停止，可重试此阶段。',
      pendingDeps: '等待「{stages}」完成。',
      blockedDeps: '「{stages}」未成功，本阶段尚未执行；请先处理上游。',
      blockedHint: '上游未成功，本阶段尚未执行。',
      attentionReport: '未收到阶段报告，无法确认交付和检查结果。',
      attentionChecks: '有检查未通过，请查看详情再决定如何处理。',
      attentionHint: '请检查阶段结果，再决定继续、重跑或跳过。',
      continueStage: '仍然继续',
      rerunStage: '重跑',
      retryLast: '沿用上次',
      retrySession: '跟随当前会话模型',
      retryFeedback: '重试反馈（可选）',
      retryFeedbackHint: '告诉子代理本次需要修正什么。',
      modelMismatchCount: '{n} 个阶段模型不一致',
      acceptAllModels: '全部接受实际模型',
      retryAllModels: '全部按确认模型重试',
      stopConfirm: '再次点击以停止 {n} 个未结束的阶段',
      closeConfirm: '再次点击以关闭 Forge',
      moreActions: '更多操作',
      actionFailed: '操作未成功，请查看当前状态后再试。',
      progressCount: '{done}/{total} 已完成',
      progressDuration: '用时 {time}',
      durationSecond: '{n}秒',
      durationMinute: '{n}分',
      durationHour: '{n}小时',
      criticalPath: '关键路径：{stages} · {time}',
      diagnostic: '原始诊断',
      reason_user_stopped: '执行已停止。可重试本阶段。',
      reason_restarted: '宿主重启打断了执行。请核对子会话和工作区已有改动，再决定是否重试。',
      reason_restarted_stopped: '宿主已重启，之前停止的计划没有自动恢复。',
      reason_lease_released: '写入租约已由宿主释放，执行中断。',
      reason_result_unknown: '执行结果未能确认。请核对工作区已有改动及可用的子会话，再决定是否重试。',
      reason_report_received_after_error: '执行未正常结束，已收到阶段报告。请核对报告和工作区已有改动，再决定是否重试。',
      reason_child_error_without_report: '宿主报告执行异常，未收到结构化阶段报告。请核对可用的子会话和工作区已有改动，再决定是否重试。',
      failure_sandbox_readonly: '子代理处于只读环境，无法写入。请检查工作区权限后重试。',
      failure_permission: '子代理没有所需权限。请检查权限设置后重试。',
      failure_network: '连接失败。请检查网络后重试。',
      failure_model: '模型请求失败。请检查模型是否可用，或选择其他模型重试。',
      failure_timeout: '执行超时。可以重试或缩小阶段范围。',
      failure_unknown: '执行未正常完成，原因尚未确认。请核对工作区已有改动及可用的子会话，再决定是否重试。',
      summaryRow: '任务小结 · 卡片在本回合末尾',
      stageCount: '{count} 个阶段',
      expand: '详情',
      collapse: '收起',
      noModels: '没有可用的模型目录。',
      stale: '计划已过期，请重新规划。',
      statusWaiting_model: '模型待确认',
      statusRetry_wait: '等待自动重试',
      openChild: '进入子智能体会话',
      modelMismatch: '实际模型与确认模型不一致，此阶段已暂停。请确认后继续。',
      expectedModel: '确认模型',
      actualModel: '实际模型',
      unknownModel: '未能确认模型',
      acceptModel: '接受实际模型继续',
      retryModel: '按原模型重试',
      autoRetry: '自动重试',
      autoRetryHint: '连接失败或超时且能确认可以安全重跑时自动重试，默认最多 2 次，依次等待 2 秒、10 秒。',
      retryWaiting: '已安排第 {n} 次自动重试 · {time}',
      retryCount: '自动重试 {n} 次',
      deliveredCount: '交付项',
      checksCount: '检查通过',
      completedCount: '已完成阶段',
      leftoversCount: '遗留项',
      emptyDetails: '暂无记录',
      acceptHint: '接受：结束本轮任务，保留 Forge 模式，继续提出需求时可规划下一轮。',
      retestHint: '追加只做检查的阶段，保留已有结果和原阶段状态。完成后生成新小结。',
      retestAfterError: '有阶段异常结束且未留下结构化报告。可先用补测核对已有结果。',
      reworkHint: '提交后立即重跑所选阶段及受影响的下游阶段，沿用已确认的验收项、写入范围和原任务限制。',
      acceptedActive: '本轮已接受，Forge 模式仍开启。可继续提出需求，或关闭 Forge。',
      artifactsPath: '任务记录保存位置',
      artifactsError: '任务记录保存失败',
      copyCode: '复制代码',
      copiedCode: '已复制',
      codeBlock: '代码块',
      wrapCode: '自动换行',
      unwrapCode: '取消换行',
      footnotes: '脚注',
    }

    const en = {
      saveTemplate: "Save as template",
      templateSaved: "Template saved",
      templateName: "Template name",
      fromTemplate: "From template: {name}",
      planNeedsReview: "Plan needs confirmation",
      summaryNeedsReview: "Summary needs review",
      actionNeeded: "{n} stages need your attention",
      smallProgress: "Forge · {finished}/{total} stages finished",
      gateChecks: "Pause downstream work when checks fail",
      gateChecksHint: "If a report is missing or a check fails, wait for your decision before running downstream stages or writing the summary.",
      presetProvider: "Provider ID",
      presetModel: "Model ID",
      presetEffort: "Reasoning effort (optional)",
      presetSave: "Save",
      presetClear: "Clear",
      guideNext: "Describe your task and the model will propose stages.",
      typedConnection: "App connection",
      localConnection: "Local fallback connection",
      summaryAllPassed: "All recorded acceptance checks passed.",
      summaryReview: "{n} planned checks did not pass · {stages} stages need attention",
      summaryExtraFailed: "{n} additional checks did not pass",
      summaryLeftoverRisk: "{n} remaining items to review.",
      summaryLeftoversOmitted: "Showing {shown} items. {omitted} additional items remain.",
      summaryNoChecks: "No acceptance checks recorded.",
      summaryHost: "Based on stage reports. The Lead can add independent findings.",
      summaryExtra: "Extra checks (not counted in the acceptance rate)",
      checkSourceStage: "Stage report",
      checkSourceLead: "Lead assessment",
      checkSourceHost: "Host assessment",
      checkStageEvidence: "Evidence cited by the stage: {evidence}",
      checkLeadReason: "Lead's reason: {reason}",
      acceptAnyway: "Accept anyway ({n} checks did not pass)",
      fixFromChecks: "Request a plan for failed checks",
      redoAll: "Replan",
      requestReplan: "Request a new plan",
      replanSummaryHint: "To change the goal, acceptance criteria, or write scope, request a new plan and review it before execution.",
      reworkStages: "Choose stages to rework",
      reworkAlso: "Also reruns: {stages}",
      startRework: "Start rework",
      resolvedNotes: "Resolved issues from this run",
      copySummary: "Copy Markdown",
      copyPr: "Copy PR checklist",
      copied: "Copied",
      copyFailed: "Could not write to the clipboard.",
      copyPath: "Copy artifact path",
      loadHistory: "Load full history",
      noHistoryEntry: "This card is no longer in retained history.",
      retestModel: "Retest model",
      editStage: "Edit stage",
      stageTitle: "Stage title",
      stageDescription: "Agent instructions",
      stageAcceptance: "Stage acceptance criteria",
      readInstructions: "View stage details",
      retryScope: "Uses the stage's confirmed criteria, write scope, and original task constraints.",
      retryHistory: "Recent retries ({n})",
      retryHistoryEntry: "Attempt {from} → {to} · {reason}",
      retryHistoryPrevious: "Previous attempt · {reason}",
      retryReason_network: "Automatic retry after a connection failure",
      retryReason_timeout: "Automatic retry after a timeout",
      retryReason_interrupted: "Automatic retry after an interruption",
      retryReason_legacy_automatic: "Automatic retry. The earlier record has no reason.",
      retryReason_user_requested: "User requested a retry",
      retryReason_user_rework: "User requested rework",
      retryReason_manual: "Manual retry",
      retryReason_unknown: "No retry reason recorded",
      summaryDetails: "Notes and export",
      deliveryUnverified: "Delivery unverified. No stage report.",
      summaryRisk: "{leftovers} remaining items · {stages} stages skipped or with unverified delivery",
      progressActive: "{running} running · {queued} waiting",
      stageRole: "Role",
      stageScope: "Write scope",
      stageExclusive: "Runs exclusively",
      stageUnknown: "Upstream stage",
      rememberedRoute: "Model settings from last plan",
      rememberedChecks: "Checks from last plan",
      presetLabel: "Model preset",
      presetEconomy: "Economy",
      presetBalanced: "Balanced",
      presetQuality: "Quality",
      presetCustom: "Custom",
      replanFeedback: "Tell the model what to change",
      replanOpen: "Replan…",
      replanSplit: "Split into smaller stages",
      replanMerge: "Combine stages",
      replanNoTests: "Remove the testing stage",
      replanNarrow: "Narrow the scope",
      expiresSoon: "This plan expires within 5 minutes.",
      retryPreflight: "Check models again",
      preflightUnavailable: "Could not verify models. Check again.",
      modelLabel: "Model",
      title: 'Forge mode',
      description: 'Plan stages, choose a model per stage, run subagents, and finish with a task summary.',
      modeLabel: 'Forge mode',
      modeHint: 'The model proposes a stage plan; you pick stages and a model per stage.',
      busy: 'Finish or cancel the current plan before switching Forge mode.',
      planTitle: 'Stage plan',
      planDetails: 'Stage plan details',
      planHistory: 'Earlier stage plan',
      historyReadonly: 'History · read only',
      goal: 'Goal',
      acceptance: 'Global acceptance criteria',
      acceptanceHint: 'One per line; subagents receive these criteria in their prompt.',
      stages: 'Stages',
      selectAll: 'Select all',
      selectNone: 'Select none',
      inherit: 'Inherit current model',
      current: 'current',
      effort: 'Reasoning effort',
      defaultEffort: 'Default',
      noRouting: 'This environment cannot choose a model per stage; all stages inherit the current model.',
      start: 'Start',
      replan: 'Replan',
      cancel: 'Cancel',
      closeForge: 'Turn Forge off',
      feedback: 'Feedback for replanning',
      feedbackPlaceholder: 'e.g. split testing into unit and integration; do not touch shared components.',
      dependency: 'depends on',
      needs: 'unchecked dependency',
      selectedCount: '{count} stages selected',
      selectAtLeastOne: 'Select at least one stage.',
      preflightChecking: 'Checking models…',
      preflightFailed: 'Model unavailable',
      starting: 'Submitting…',
      startFailed: 'Failed to start',
      progressTitle: 'Stage progress',
      statusPending: 'Pending',
      statusRunning: 'Running',
      statusCompleted: 'Completed',
      statusFailed: 'Failed',
      statusSkipped: 'Skipped',
      statusInterrupted: 'Interrupted',
      statusBlocked: 'Blocked',
      retry: 'Retry',
      skip: 'Skip',
      stop: 'Stop',
      retryWith: 'Retry model',
      attempt: 'attempt {n}',
      checks: 'checks',
      leftovers: 'Leftovers',
      delivered: 'Delivered',
      waitingSummary: 'All stages settled; waiting for the task summary.',
      summaryReady: 'Task summary ready.',
      summaryTitle: 'Task summary',
      accept: 'Accept',
      retest: 'Retest',
      rework: 'Rework',
      extraChecks: 'Extra checks (one per line)',
      retestPlaceholder: 'e.g. expired coupons return a clear error code at checkout',
      reworkNote: 'Rework note',
      replanNote: 'New plan requirements',
      reworkPlaceholder: 'e.g. fix the coupon stacking calculation under the confirmed criteria',
      replanPlaceholder: 'e.g. propose a new plan that adds support for cross-store coupons',
      accepted: 'Accepted',
      retested: 'Retest requested',
      reworked: 'Rework requested',
      decided: 'This summary has been handled.',
      closed: 'This plan was cancelled. Replan with feedback, or turn Forge mode off.',
      turnOff: 'Turn Forge off',
      planRunning: 'Plan running',
      commandOn: 'Forge mode on',
      commandOff: 'Forge mode off',
      commandError: 'Command failed',
      close: 'Close',
      settingsDesc: 'Parallelism, retry limit, stage limit, and diagnostics.',
      sectionBehavior: 'Execution',
      enabled: 'Enable Forge mode',
      provider: 'Subagent context',
      spawn: 'Independent (recommended)',
      fork: 'fork (inherits conversation prefix)',
      maxParallel: 'Max parallel stages',
      maxStages: 'Max stages',
      maxRetries: 'Total retry budget per stage (automatic + manual)',
      retryBudgetHint: 'Automatic retries use up to two attempts within the limit. Manual retries use the remaining attempts. The first run does not count.',
      queueConflict: 'Waiting for another stage with an overlapping write scope.',
      nudgeFailed: 'Lead could not be woken to produce the summary. Retry waking without repeating completed stages.',
      wakeSummary: 'Wake Lead again',
      artifactsEnabled: 'Save task records (off by default)',
      artifactsDir: 'Task records directory (relative to workspace)',
      diagnosticWarnings: 'Diagnostic warnings',
      planIdle: 'Plan confirmation wait (minutes)',
      sectionDiagnostics: 'Diagnostics',
      rpcMode: 'Transport',
      configPath: 'Config file',
      health: 'Host health',
      refresh: 'Refresh',
      reset: 'Restore defaults',
      saveFailed: 'Save failed',
      noError: 'None',
      subagents: 'Subagent service',
      llm: 'LLM service',
      userQuestions: 'Questions service',
      clients: 'Connected pages',
      unavailable: 'Unavailable',
      historyHint: 'This card belongs to an earlier plan.',
      rowWaiting: 'Stage plan awaiting confirmation · the card is at the end of this turn',
      rowRunning: 'Stage plan in progress · progress card at the end of this turn',
      rowDone: 'Stage plan finished',
      rowModelAttention: 'Confirm the stage model · see progress card',
      rowRouteAttention: 'Model verification needs attention · see progress card',
      rowStageAttention: 'Stage results need attention · see progress card',
      rowStopped: 'Stage execution stopped · see progress card',
      statusNeeds_attention: 'Needs attention',
      queueCapacity: 'All execution slots are in use. This stage will start when a slot opens.',
      queueRoute: 'Model verification is temporarily unavailable. Forge will check again automatically.',
      routeCheckPaused: 'Could not verify the model. This stage is paused; retry to check the expected model again.',
      leaseDiagnostic: 'If the write conflict persists, ask the Host administrator to investigate.',
      pendingReady: 'Waiting to be scheduled.',
      pendingStopped: 'The plan was stopped. You can retry this stage.',
      pendingDeps: 'Waiting for {stages} to finish.',
      blockedDeps: '{stages} did not succeed. Resolve the upstream stage before this stage can run.',
      blockedHint: 'An upstream stage did not succeed. This stage has not run.',
      attentionReport: 'No stage report was received, so delivery and checks could not be confirmed.',
      attentionChecks: 'Some checks failed. Review the details before deciding how to proceed.',
      attentionHint: 'Review the stage result before continuing, rerunning, or skipping.',
      continueStage: 'Continue anyway',
      rerunStage: 'Rerun',
      retryLast: 'Use last model',
      retrySession: 'Follow current session model',
      retryFeedback: 'Retry feedback (optional)',
      retryFeedbackHint: 'Tell the child agent what to fix this time.',
      modelMismatchCount: '{n} stages have a model mismatch',
      acceptAllModels: 'Accept all actual models',
      retryAllModels: 'Retry all expected models',
      stopConfirm: 'Click again to stop {n} unfinished stages',
      closeConfirm: 'Click again to close Forge',
      moreActions: 'More actions',
      actionFailed: 'The action did not succeed. Check the current state before trying again.',
      progressCount: '{done}/{total} completed',
      progressDuration: 'Elapsed {time}',
      durationSecond: '{n}s',
      durationMinute: '{n}m',
      durationHour: '{n}h',
      criticalPath: 'Critical path: {stages} · {time}',
      diagnostic: 'Raw diagnostic',
      reason_user_stopped: 'Execution stopped. You can retry this stage.',
      reason_restarted: 'A Host restart interrupted the stage. Review the child conversation and workspace for existing changes before retrying.',
      reason_restarted_stopped: 'The Host restarted. The previously stopped plan did not resume automatically.',
      reason_lease_released: 'The Host released the write lease and execution was interrupted.',
      reason_result_unknown: 'The outcome could not be confirmed. Review any available child conversation and check the workspace for changes before deciding whether to retry.',
      reason_report_received_after_error: 'Execution ended abnormally and a stage report arrived. Check the report and workspace for changes before deciding whether to retry.',
      reason_child_error_without_report: 'The Host reported an execution error and no structured stage report arrived. Review any available child conversation and check the workspace for changes before deciding whether to retry.',
      failure_sandbox_readonly: 'The child agent cannot write in this read-only environment. Check workspace permissions before retrying.',
      failure_permission: 'The child agent lacks a required permission. Check permissions before retrying.',
      failure_network: 'The connection failed. Check your network before retrying.',
      failure_model: 'The model request failed. Check model availability or retry with another model.',
      failure_timeout: 'Execution timed out. Retry or narrow the scope of the stage.',
      failure_unknown: 'Execution ended abnormally. The cause could not be confirmed. Review any available child conversation and check the workspace for changes before deciding whether to retry.',
      summaryRow: 'Task summary · the card is at the end of this turn',
      stageCount: '{count} stages',
      expand: 'Details',
      collapse: 'Collapse',
      noModels: 'No model catalog is available.',
      stale: 'This plan has expired; replan it.',
      statusWaiting_model: 'Model confirmation needed',
      statusRetry_wait: 'Waiting to retry',
      openChild: 'Open subagent chat',
      modelMismatch: 'The actual model differs from the confirmed model. This stage is paused for your decision.',
      expectedModel: 'Confirmed model',
      actualModel: 'Actual model',
      unknownModel: 'Model not confirmed',
      acceptModel: 'Continue with actual model',
      retryModel: 'Retry original model',
      autoRetry: 'Retry automatically when safe',
      autoRetryHint: 'Retry connection failures or timeouts when a new attempt is known to be safe, up to twice by default after 2 and 10 seconds.',
      retryWaiting: 'Automatic retry {n} scheduled · {time}',
      retryCount: '{n} automatic retries',
      deliveredCount: 'Delivery items',
      checksCount: 'Checks passed',
      completedCount: 'Stages completed',
      leftoversCount: 'Remaining items',
      emptyDetails: 'No records yet',
      acceptHint: 'Accept: finish this task and keep Forge on, ready to plan your next request.',
      retestHint: 'Add a verification stage, preserving existing results and stage statuses. A new summary follows.',
      retestAfterError: 'A stage ended with an error without a structured report. Use Retest to check existing results.',
      reworkHint: 'Submitting reruns the selected stages and affected downstream stages immediately under the confirmed criteria, write scopes, and original task constraints.',
      acceptedActive: 'This task is accepted. Forge is still on; send another request or turn Forge off.',
      artifactsPath: 'Task records saved at',
      artifactsError: 'Task records could not be saved',
      copyCode: 'Copy code',
      copiedCode: 'Copied',
      codeBlock: 'Code block',
      wrapCode: 'Wrap code',
      unwrapCode: 'Unwrap code',
      footnotes: 'Footnotes',
    }

    /* ------------------------------------------------------------- runtime */

    const rt = {
      ctx: null,
      t: key => key,
      rpcMode: 'http',
      remote: null,
      commands: null,
      workspace: null,
      transport: null,
      timers: new Set(),
      heartbeat: null,
      // Session ids whose Forge card is mounted, with a refcount so two
      // transcript cards cannot delete each other's presence (P1-9).
      sessionIds: new Map(),
      disposed: false,
    }

    const isObject = value => value !== null && typeof value === 'object' && !Array.isArray(value)
    const list = value => (Array.isArray(value) ? value : [])

    function fmt(template, values) {
      return String(template).replace(/\{(\w+)\}/g, (_match, key) => String(values?.[key] ?? ''))
    }

    /* ---------------------------------------------------- typert descriptors */

    // The Client only needs endpoint/parameter/namespace facts. Value
    // validation happens on the Host with the registered descriptors.
    const passthrough = () => ({
      mode: 'strict',
      typeSymbol: `${PACKAGE}#any`,
      create: () => ({ parse: value => value }),
      jsonSchema: { type: 'object' },
    })
    const agentParam = {
      name: 'agent', wire: 'agentId', source: 'lookup', lookup: 'agent',
      codec: passthrough(), strictCodec: passthrough(),
    }
    const jsonParam = name => ({ name, wire: name, source: 'json', codec: passthrough(), strictCodec: passthrough() })
    const scoped = { context: 'agent', wire: 'agentId' }
    // Parameters the Host marks `acceptsUndefined`; the Client only needs the
    // wire name, but keeping the flag makes the cross-side contract test exact.
    const OPTIONAL_PARAMS = new Set(['route', 'feedback', 'locale', 'callId', 'sessionId'])
    const method = route => {
      const [namespace, name] = route.endpoint.split('/')
      return {
        id: `${PACKAGE}#${route.endpoint}`,
        namespace,
        method: name,
        service: namespace,
        invocation: { kind: 'direct' },
        ...(route.scoped === true ? { scope: scoped } : {}),
        parameters: route.params.map(param => (param === 'agent'
          ? agentParam
          : { ...jsonParam(param), ...(OPTIONAL_PARAMS.has(param) ? { acceptsUndefined: true } : {}) })),
        result: passthrough(),
      }
    }
    // Mirror of the Host ROUTE_TABLE (lib/typert-spec.js). The cross-side
    // contract test asserts endpoints, parameter names, scopes and HTTP
    // metadata stay identical; keep the two tables in lockstep.
    const REMOTE_ROUTES = Object.freeze([
      { endpoint: 'forgeMode/decide', scoped: true, params: ['agent', 'planId', 'decision'], http: { method: 'POST', path: '/decide', args: ['agent', 'planId', 'decision'], envelope: 'value' } },
      { endpoint: 'forgeMode/summaryDecision', scoped: true, params: ['agent', 'planId', 'decision'], http: { method: 'POST', path: '/summary-decision', args: ['agent', 'planId', 'decision'], envelope: 'value' } },
      { endpoint: 'forgeMode/stageAction', scoped: true, params: ['agent', 'planId', 'stageId', 'action', 'route', 'feedback'], http: { method: 'POST', path: '/stage-action', args: ['agent', 'planId', 'stageId', 'action', 'route', 'feedback'], envelope: 'value' } },
      { endpoint: 'forgeMode/models', scoped: true, params: ['agent'], http: { method: 'GET', path: '/models', args: ['agent'], envelope: 'value' } },
      { endpoint: 'forgeMode/modelInfo', scoped: true, params: ['agent', 'provider', 'model'], http: { method: 'GET', path: '/model-info', args: ['agent', 'provider', 'model'], envelope: 'value' } },
      { endpoint: 'forgeMode/preflight', scoped: true, params: ['agent', 'routes'], http: { method: 'POST', path: '/preflight', args: ['agent', 'routes'], envelope: 'value' } },
      { endpoint: 'forgeMode/config', scoped: false, params: [], http: { method: 'GET', path: '/config', args: [], envelope: 'raw' } },
      { endpoint: 'forgeMode/updateConfig', scoped: false, params: ['patch'], http: { method: 'POST', path: '/config', args: ['patch'], envelope: 'raw', bodyPatch: true } },
      { endpoint: 'forgeMode/hello', scoped: false, params: ['locale', 'sessionId'], http: { method: 'POST', path: '/hello', args: ['locale', 'sessionId'], envelope: 'raw' } },
      { endpoint: 'forgeMode/transport', scoped: false, params: ['mode'], http: { method: 'POST', path: '/transport', args: ['mode'], envelope: 'value' } },
      { endpoint: 'forgeMode/wakeSummary', scoped: true, params: ['agent', 'planId'], http: { method: 'POST', path: '/wake-summary', args: ['agent', 'planId'], envelope: 'value', offline: 'refused' } },
      { endpoint: 'forgeMode/health', scoped: false, params: [], http: { method: 'GET', path: '/health', args: [], envelope: 'raw' } },
      { endpoint: 'forgeMode/writeLeases', scoped: false, params: [], http: { method: 'GET', path: '/write-leases', args: [], envelope: 'value' } },
      { endpoint: 'forgeMode/releaseLease', scoped: true, params: ['agent', 'planId', 'stageId', 'confirm'], http: { method: 'POST', path: '/release-lease', args: ['agent', 'planId', 'stageId', 'confirm'], envelope: 'value', offline: 'refused' } },
      { endpoint: 'forgeMode/saveTemplate', scoped: true, params: ['agent', 'planId', 'summaryCallId', 'name'], http: { method: 'POST', path: '/save-template', args: ['agent', 'planId', 'summaryCallId', 'name'], envelope: 'value', offline: 'refused' } },
      { endpoint: 'forgeMode/historyEntry', scoped: true, params: ['agent', 'planId', 'callId'], http: { method: 'GET', path: '/history', args: ['agent', 'planId', 'callId'], envelope: 'value' } },
    ])
    const FORGE_REMOTE = { package: PACKAGE, descriptors: REMOTE_ROUTES.map(method) }

    /* --------------------------------------------------------------- transport */

    async function httpJson(path, options = {}) {
      const response = await fetch(`${PREFIX}${path}`, {
        ...options,
        headers: { 'content-type': 'application/json', ...(options.headers ?? {}) },
        cache: 'no-store',
      })
      if (!response.ok) throw new Error(`HTTP ${response.status}`)
      return response.json()
    }

    // One dispatcher for every route in REMOTE_ROUTES; no per-method branches.
    async function httpCall(name, args) {
      const route = REMOTE_ROUTES.find(item => item.endpoint.endsWith(`/${name}`))
      if (route === undefined) throw new Error(`unknown forge RPC: ${name}`)
      const values = {}
      route.params.forEach((param, index) => { values[param] = args[index] })
      let path = route.http.path
      let body
      if (route.http.method === 'GET') {
        const query = new URLSearchParams()
        for (const param of route.http.args) {
          if (param === 'agent') { query.set('sessionId', values.agent ?? ''); continue }
          const value = values[param]
          if (value !== undefined && value !== null) query.set(param, String(value))
        }
        const suffix = query.toString()
        if (suffix !== '') path += `?${suffix}`
      } else if (route.http.bodyPatch === true) {
        body = { patch: values.patch ?? {} }
      } else {
        const payload = {}
        for (const param of route.http.args) {
          if (param === 'agent') { payload.sessionId = values.agent; continue }
          if (values[param] !== undefined) payload[param] = values[param]
        }
        body = payload
      }
      const result = await httpJson(path, { method: route.http.method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
      return route.http.envelope === 'raw' ? result : unwrap(result)
    }

    function unwrap(result) {
      if (result?.ok === false) throw new Error(result.error?.message ?? 'Host error')
      return result?.ok === true && 'value' in result ? result.value : result
    }

    async function rpc(name, ...args) {
      if (rt.rpcMode === 'typert' && rt.remote !== null) {
        let result
        try {
          result = await rt.remote[name](...args)
        } catch (error) {
          // A mutation may have succeeded before its response was lost. Never
          // issue it a second time through another transport.
          if (!['hello', 'config', 'health', 'models', 'modelInfo', 'preflight', 'writeLeases', 'historyEntry'].includes(name)) throw error
          console.warn('[forge-mode] typert call failed; falling back to HTTP', name, error)
          rt.rpcMode = 'http'
          rt.transport = 'http'
          return httpCall(name, args)
        }
        if (result?.ok === true) return result.value
        throw new Error(result?.error?.message ?? 'Remote error')
      }
      return httpCall(name, args)
    }

    // Preferred: the injected `remote.commands` service (captured in apply).
    // Cordis throws when a non-injected service property is read, so this
    // never touches `rt.ctx.remote` directly; any failure falls through to the
    // same-origin HTTP endpoint.
    async function runCommand(sessionId, line) {
      if (rt.commands !== null) {
        try {
          const result = await rt.commands.execute(sessionId, line, [])
          if (!result.ok) return `${result.error.message} (${result.error.code})`
          if (result.value === undefined) return `unknown command: ${line}`
          const outcome = result.value.result
          return outcome?.kind === 'error' ? (outcome.text ?? 'command failed') : null
        } catch (error) {
          console.warn('[forge-mode] remote command failed; using HTTP fallback', error)
        }
      }
      try {
        const result = await httpJson('/command', { method: 'POST', body: JSON.stringify({ sessionId, line }) })
        if (result?.ok !== true) return result?.error?.message ?? 'command failed'
        const outcome = result.value?.result
        return outcome?.kind === 'error' ? (outcome.text ?? 'command failed') : null
      } catch (error) {
        return error instanceof Error ? error.message : String(error)
      }
    }

    async function heartbeat() {
      let delay = 45000
      const locale = rt.ctx?.locale?.getLocale?.()?.active
      // A read call that failed once fell back to HTTP for this process; the
      // next heartbeat probes the mounted typert namespace and restores it
      // when the Host answers again (P1-9).
      if (rt.rpcMode === 'http' && rt.remote !== null) {
        try {
          const probe = await rt.remote.hello(locale, [...rt.sessionIds.keys()][0])
          if (probe?.ok === true) {
            rt.rpcMode = 'typert'
            rt.transport = 'typert'
            await rt.remote.transport('typert')
          }
        } catch { /* stay on HTTP; the next heartbeat retries */ }
      }
      try {
        const value = await rpc('hello', locale, undefined)
        if (Number.isFinite(value?.presenceIntervalMs)) delay = Math.max(10000, Math.min(45000, value.presenceIntervalMs))
      } catch { /* Offline clients retry at the next presence interval. */ }
      // Per-session presence keeps the no-Client text fallback honest when
      // several chats are open.
      for (const sessionId of rt.sessionIds.keys()) {
        try { await rpc('hello', locale, sessionId) } catch { /* next heartbeat */ }
      }
      if (!rt.disposed) {
        rt.heartbeat = setTimeout(heartbeat, delay)
        rt.heartbeat.unref?.()
      }
    }

    /* ---------------------------------------------------------------- helpers */

    function dependencyIds(stage) {
      return list(stage?.dependencies)
    }

    function transitiveDependents(stages, id) {
      const dependents = new Map()
      for (const stage of stages) {
        for (const dep of dependencyIds(stage)) {
          const bucket = dependents.get(dep) ?? []
          bucket.push(stage.id)
          dependents.set(dep, bucket)
        }
      }
      const seen = new Set()
      const queue = [...(dependents.get(id) ?? [])]
      while (queue.length > 0) {
        const next = queue.shift()
        if (seen.has(next)) continue
        seen.add(next)
        queue.push(...(dependents.get(next) ?? []))
      }
      return [...seen]
    }

    const TERMINAL_STATUSES = ['completed', 'failed', 'skipped', 'interrupted', 'blocked', 'needs_attention']
    const RETRY_STATUSES = ['pending', 'failed', 'interrupted', 'blocked', 'needs_attention']
    const FAILURE_CODES = ['sandbox_readonly', 'permission', 'network', 'model', 'timeout', 'unknown']

    function attentionOf(run) {
      if (run?.attention !== undefined) return run.attention
      if (run?.reportMissing === true || run?.reasonCode === 'report_missing') return 'no_report'
      return list(run?.checks).some(check => check.status === 'failed') ? 'failed_checks' : null
    }

    // Prefer the W4-C projection. Only snapshots predating that field need the
    // local status/blocked fallback; Host still validates every action.
    function effectiveStatus(confirmed, runs, stageId, memo = new Map()) {
      if (memo.has(stageId)) return memo.get(stageId)
      const stage = list(confirmed?.stages).find(candidate => candidate.id === stageId)
      if (stage === undefined || stage.selected !== true) return 'unselected'
      if (typeof stage.effectiveStatus === 'string') return stage.effectiveStatus
      const run = runs?.[stageId]
      const runStatus = run?.status
      if (runStatus === 'completed' && run?.attentionAcknowledged !== true && attentionOf(run) !== null) return 'needs_attention'
      if (['running', 'waiting_model', 'retry_wait', ...TERMINAL_STATUSES].includes(runStatus)) return runStatus
      memo.set(stageId, 'pending')
      for (const dep of dependencyIds(stage)) {
        if (['failed', 'interrupted', 'blocked'].includes(effectiveStatus(confirmed, runs, dep, memo))) {
          memo.set(stageId, 'blocked')
          return 'blocked'
        }
      }
      return 'pending'
    }

    function progressRows(plan, runs) {
      const confirmed = plan.confirmed
      const memo = new Map()
      const proposed = new Map(list(plan.stages).map(stage => [stage.id, stage]))
      // Some snapshots carry the derived status on only one stage list.
      const stages = list(confirmed?.stages).map(stage => typeof stage.effectiveStatus === 'string' ? stage
        : { ...stage, effectiveStatus: proposed.get(stage.id)?.effectiveStatus })
      const merged = { ...confirmed, stages }
      return stages.filter(stage => stage.selected === true).map(stage => ({
        stage, status: effectiveStatus(merged, runs, stage.id, memo), run: runs?.[stage.id] ?? {},
      }))
    }

    function modelWaitKind(run) {
      if (run.modelCheck === 'unavailable' || run.modelCheck === 'mismatch') return run.modelCheck
      if (run.reasonCode === 'route_unavailable') return 'unavailable'
      if (run.reasonCode === 'model_mismatch' || modelValue(run.actualRoute) !== '') return 'mismatch'
      return 'unavailable' // Legacy unverified route; never offer to accept an unknown model.
    }

    function allTerminal(forge, rows) {
      if (typeof forge.plan?.allTerminal === 'boolean') return forge.plan.allTerminal
      if (typeof forge.allTerminal === 'boolean') return forge.allTerminal
      return rows.length > 0 && rows.every(({ status }) => TERMINAL_STATUSES.includes(status))
    }

    function currentProgressSummary(forge) {
      return forge.decided?.decision !== 'retest' && forge.summary != null
        && (forge.summary.planId === undefined || forge.summary.planId === forge.plan?.planId)
    }

    function failureLine(status, run, t) {
      if (['user_stopped', 'restarted', 'restarted_stopped', 'lease_released', 'result_unknown', 'report_received_after_error', 'child_error_without_report'].includes(run.reasonCode)) return t(`reason_${run.reasonCode}`)
      if (FAILURE_CODES.includes(run.failureCode)) return t(`failure_${run.failureCode}`)
      if (run.stopReason === 'aborted') return t('reason_user_stopped')
      return status === 'failed' ? t('failure_unknown') : t('statusInterrupted')
    }

    function retryHistoryLine(item, t) {
      const reason = ['network', 'timeout', 'interrupted', 'legacy_automatic', 'user_requested', 'user_rework'].includes(item.reason)
        ? item.reason : item.trigger === 'manual' ? 'manual' : 'unknown'
      const entry = fmt(t('retryHistoryEntry'), { from: item.fromAttempt, to: item.toAttempt, reason: t(`retryReason_${reason}`) })
      if (item.trigger !== 'manual' || !['restarted', 'result_unknown', 'report_received_after_error', 'child_error_without_report'].includes(item.reasonCode)) return entry
      return `${entry}\n\n${fmt(t('retryHistoryPrevious'), { reason: t(`reason_${item.reasonCode}`) })}`
    }

    function durationLabel(ms, t) {
      if (!Number.isFinite(ms) || ms < 0) return ''
      const seconds = Math.floor(ms / 1000)
      const hours = Math.floor(seconds / 3600)
      const minutes = Math.floor(seconds / 60) % 60
      return [hours > 0 && fmt(t('durationHour'), { n: hours }),
        (hours > 0 || minutes > 0) && fmt(t('durationMinute'), { n: minutes }),
        fmt(t('durationSecond'), { n: seconds % 60 })].filter(Boolean).join(' ')
    }

    function statusColor(status) {
      if (status === 'completed') return 'var(--dsw-alias-state-success-primary)'
      if (status === 'failed') return 'var(--dsw-alias-state-error-primary)'
      if (['interrupted', 'blocked', 'waiting_model', 'retry_wait', 'needs_attention'].includes(status)) return 'var(--dsw-alias-state-warn-primary)'
      if (status === 'running') return 'var(--dsw-alias-state-business-primary)'
      return 'var(--dsw-alias-label-secondary)'
    }

    function statusLabel(status) {
      if (status === 'passed') return rt.t('statusCompleted')
      return rt.t(`status${String(status).charAt(0).toUpperCase()}${String(status).slice(1)}`)
    }

    function modelValue(route) {
      return route?.provider && route?.model ? `${route.provider}\u0000${route.model}` : ''
    }

    function parseModelValue(value) {
      if (value === '') return null
      const [provider, model] = value.split('\u0000')
      return provider && model ? { provider, model } : null
    }

    function checkCounts(run) {
      const checks = list(run?.checks)
      return { passed: checks.filter(check => check.status === 'passed').length, total: checks.length }
    }

    // Minimal inline style for the one-line pointer rows (self-contained so the
    // row looks right even when no Forge card is on the page).
    // The model-menu row, copied from DSH's Team switch row
    // (dsh-client-ui-agent-team/src/client/TeamModeToggle.module.css) so the
    // Forge switch has the same geometry, type scale and hover/focus surface.
    const MENU_CSS = [
      '.dsh-fm-menu-row{position:relative;display:flex;align-items:center;justify-content:space-between;gap:16px;min-height:34px;padding:0 8px;border-radius:var(--dsw-radius-md);color:var(--dsw-alias-label-primary);font-size:13px;line-height:20px;}',
      '.dsh-fm-menu-label{display:inline-flex;align-items:center;gap:4px;min-width:0;}',
      '.dsh-fm-menu-info{position:relative;z-index:1;flex:none;width:20px;height:20px;padding:0;color:var(--dsw-alias-label-caption);}',
      '.dsh-fm-menu-switch{position:static;}',
      ".dsh-fm-menu-switch::after{content:'';position:absolute;inset:0;border-radius:var(--dsw-radius-md);}",
      '.dsh-fm-menu-row:has(.dsh-fm-menu-switch:focus-visible){background:var(--dsw-alias-interactive-bg-hover);}',
      '@media (hover:hover){.dsh-fm-menu-row:has(.dsh-fm-menu-switch:not(:disabled)):hover{background:var(--dsw-alias-interactive-bg-hover);}}',
    ].join('')

    const POINTER_CSS = `.dsh-fm-pointer{font-size:12px;line-height:1.6;color:var(--dsw-alias-label-secondary);padding:2px 0;}`

    const CSS = `
/* DSH-owned tokens; intentionally no body/root selectors or fixed theme colours. */
.dsh-fm-card, .dsh-fm-command, .dsh-fm-page { box-sizing: border-box; min-width: 0; max-width: 100%; color: var(--dsw-alias-label-primary); font-family: var(--dsw-font-family); font-size: var(--dsh-content-font-size-secondary, 13px); line-height: calc(22px + var(--dsh-content-font-delta-secondary, 0px)); overflow-wrap: anywhere; }
.dsh-fm-card { container: dsh-forge / inline-size; width: 100%; display: flex; flex-direction: column; gap: 12px; padding: 16px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-bg-layer-1); }
.dsh-fm-card[data-tone="error"], .dsh-fm-command[data-tone="error"] { border-color: var(--dsw-alias-state-error-primary); }
.dsh-fm-card[data-tone="warning"] { border-color: var(--dsw-alias-state-warning-primary); }
.dsh-fm-head { display: flex; align-items: center; gap: 8px; min-width: 0; flex-wrap: wrap; }
.dsh-fm-head > .dsh-fm-sub { min-width: 0; flex: 0 1 auto; }
.dsh-fm-badge { flex: none; box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px; border: .5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-button-primary-fill); color: var(--dsw-alias-label-primary-inverted); font-size: 12px; line-height: 18px; font-weight: 500; }
.dsh-fm-title { font-size: var(--dsh-content-font-size, 14px); line-height: calc(22px + var(--dsh-content-font-delta, 0px)); font-weight: 500; }
.dsh-fm-sub, .dsh-fm-meta { color: var(--dsw-alias-label-secondary); font-size: calc(12px + var(--dsh-content-font-delta-secondary, 0px)); line-height: calc(20px + var(--dsh-content-font-delta-secondary, 0px)); }
.dsh-fm-spacer { flex: 1 1 auto; }
.dsh-fm-section { display: flex; flex-direction: column; gap: 10px; min-width: 0; padding-top: 12px; border-top: .5px solid var(--dsw-alias-border-l2); }
.dsh-fm-label, .dsh-fm-group-title { color: var(--dsw-alias-label-secondary); font-size: var(--dsh-content-font-size-secondary, 13px); font-weight: 500; line-height: 20px; }
.dsh-fm-stage, .dsh-fm-progress-row { display: flex; align-items: flex-start; gap: 10px; min-width: 0; padding: 12px; border: .5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-card-fill); }
.dsh-fm-stage[data-disabled="true"] { opacity: .6; }
.dsh-fm-check { flex: none; width: 15px; height: 15px; margin: 3px 0 0; accent-color: var(--dsw-alias-button-primary-fill); cursor: pointer; }
.dsh-fm-check:disabled { cursor: default; }
.dsh-fm-stage-main, .dsh-fm-progress-main { display: flex; flex: 1 1 auto; flex-direction: column; gap: 4px; min-width: 0; }
.dsh-fm-stage-title { font-weight: 500; }
/* Scroll the editor, not its footer. The transcript can still scroll the whole card. */
.dsh-fm-plan-scroll { box-sizing: border-box; display: flex; flex-direction: column; gap: 12px; min-width: 0; max-height: min(22rem, 38vh); overflow-y: auto; padding: 4px; scroll-padding-block: 4px; }
.dsh-fm-plan-scroll > * { flex-shrink: 0; }
.dsh-fm-plan-scroll:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: -2px; }
.dsh-fm-plan-actions { padding-top: 8px; border-top: .5px solid var(--dsw-alias-border-l2); }
.dsh-fm-clamp { display: -webkit-box; -webkit-box-orient: vertical; -webkit-line-clamp: 2; overflow: hidden; }
.dsh-fm-stage-desc { color: var(--dsw-alias-label-secondary); white-space: pre-wrap; }
.dsh-fm-stage-dep, .dsh-fm-warn { color: var(--dsw-alias-state-warn-label); }
.dsh-fm-error { color: var(--dsw-alias-state-error-primary); }
.dsh-fm-ok { color: var(--dsw-alias-state-success-primary); }
.dsh-fm-model, .dsh-fm-actions { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; min-width: 0; }
.dsh-fm-model { margin-top: 4px; }
.dsh-fm-select, .dsh-fm-input, .dsh-fm-textarea { box-sizing: border-box; min-width: 0; max-width: 100%; border: .5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-button-floating-fill); color: var(--dsw-alias-label-primary); font-family: inherit; font-size: inherit; line-height: inherit; padding: 5px 8px; color-scheme: inherit; }
.dsh-fm-select { min-height: 32px; text-overflow: ellipsis; }
.dsh-fm-input { width: 80px; min-height: 32px; font-variant-numeric: tabular-nums; }
.dsh-fm-row-path { flex-direction: column; align-items: stretch; gap: 8px; }
.dsh-fm-input-path { width: 100%; min-width: 0; font-family: var(--font-mono, monospace); }
.dsh-fm-textarea { width: 100%; min-height: 76px; padding: 8px 10px; resize: vertical; }
.dsh-fm-textarea::placeholder, .dsh-fm-input::placeholder { color: var(--dsw-alias-label-tertiary); opacity: 1; }
.dsh-fm-select:disabled, .dsh-fm-input:disabled, .dsh-fm-textarea:disabled { opacity: .5; cursor: not-allowed; }
.dsh-fm-btn { box-sizing: border-box; display: inline-flex; align-items: center; justify-content: center; gap: 6px; appearance: none; min-height: 30px; max-width: 100%; padding: 4px 10px; border: .5px solid var(--dsw-alias-border-l3); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-button-floating-fill); color: var(--dsw-alias-label-primary); font-family: inherit; font-size: var(--dsh-content-font-size-secondary, 13px); line-height: 20px; font-weight: 400; text-align: center; cursor: pointer; transition: background-color var(--ds-transition-duration-fast, .1s) var(--ds-ease-in-out, ease); }
.dsh-fm-btn.primary { background: var(--dsw-alias-button-primary-fill); border-color: transparent; color: var(--dsw-alias-label-primary-inverted); }
.dsh-fm-btn.danger { color: var(--dsw-alias-state-error-primary); }
.dsh-fm-btn.ghost { border-color: transparent; background: transparent; }
.dsh-fm-btn:disabled { opacity: .5; cursor: not-allowed; }
.dsh-fm-btn:active:not(:disabled) { background: var(--dsw-alias-interactive-bg-active); }
.dsh-fm-btn.primary:active:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
.dsh-fm-card summary { cursor: pointer; }
.dsh-fm-btn:focus-visible, .dsh-fm-select:focus-visible, .dsh-fm-input:focus-visible, .dsh-fm-textarea:focus-visible, .dsh-fm-check:focus-visible, .dsh-fm-child:focus-visible, .dsh-fm-card summary:focus-visible { outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary)); outline-offset: 3px; }
.dsh-fm-pill { box-sizing: border-box; display: inline-flex; align-items: center; gap: 4px; min-width: 0; max-width: 100%; padding: 2px 8px; border: .5px solid var(--dsw-alias-border-l2); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-card-tile-fill); color: var(--dsw-alias-label-secondary); font: inherit; font-size: calc(12px + var(--dsh-content-font-delta-secondary, 0px)); line-height: 18px; overflow-wrap: anywhere; white-space: normal; }
.dsh-fm-child { cursor: pointer; color: var(--dsw-alias-state-business-primary); text-align: left; }
.dsh-fm-child:disabled { cursor: default; }
.dsh-fm-progress { display: flex; flex-direction: column; gap: 8px; min-width: 0; }
.dsh-fm-details { min-width: 0; max-width: 100%; margin-top: 8px; padding: 10px 12px; border: .5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-sm); background: var(--dsw-alias-bg-layer-1); overflow-wrap: anywhere; }
.dsh-fm-details section + section { margin-top: 12px; }
.dsh-fm-details > *, .dsh-fm-details section { min-width: 0; max-width: 100%; }
.dsh-fm-summary-grid { display: grid; grid-template-columns: repeat(4, minmax(0, 1fr)); gap: 8px; min-width: 0; }
.dsh-fm-stat-card { min-width: 0; padding: 6px 8px; border: .5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-card-fill); }
.dsh-fm-stat-card > summary { min-width: 0; color: var(--dsw-alias-label-secondary); font-size: calc(12px + var(--dsh-content-font-delta-secondary, 0px)); line-height: 20px; cursor: pointer; border-radius: var(--dsw-radius-xs); }
.dsh-fm-stat-number { margin-inline-start: 6px; color: var(--dsw-alias-label-primary); font-weight: 500; font-variant-numeric: tabular-nums; }
.dsh-fm-stat-card[open] { grid-column: 1 / -1; }
.dsh-fm-list { display: flex; flex-direction: column; gap: 4px; margin: 0; padding-left: 20px; }
.dsh-fm-check-row { display: flex; align-items: flex-start; gap: 6px; }
.dsh-fm-progress-row { border-inline-start: 2px solid var(--forge-progress-color); }
.dsh-fm-progress-row[data-status="running"] { background: var(--dsw-alias-interactive-bg-hover, var(--dsw-alias-card-fill)); }
.dsh-fm-progress-row[data-status="pending"] .dsh-fm-dot { border: 1px solid currentColor; background: transparent; }
.dsh-fm-progress-row[data-status="running"] .dsh-fm-dot { animation: dsh-fm-pulse 1.3s ease-in-out infinite alternate; }
@keyframes dsh-fm-pulse { to { opacity: .4; } }
@media (prefers-reduced-motion: reduce) { .dsh-fm-progress-row[data-status="running"] .dsh-fm-dot { animation: none; } }
.dsh-fm-progress-goal { overflow: hidden; white-space: nowrap; text-overflow: ellipsis; }
.dsh-fm-progress-controls { opacity: .85; }
.dsh-fm-progress-row:hover .dsh-fm-progress-controls, .dsh-fm-progress-row:focus-within .dsh-fm-progress-controls { opacity: 1; }
.dsh-fm-dot { color: var(--forge-progress-color); background: currentColor; flex: none; width: 7px; height: 7px; margin-top: 7px; border-radius: 50%; }
.dsh-fm-command { display: flex; align-items: center; flex-wrap: wrap; gap: 8px; padding: 10px 12px; border: .5px solid var(--dsw-alias-border-l1); border-radius: var(--dsw-radius-md); background: var(--dsw-alias-card-fill); }
.dsh-fm-command > .dsh-fm-sub { flex: 1 1 140px; min-width: 0; }
.dsh-fm-page { container: dsh-forge / inline-size; display: flex; flex-direction: column; gap: 16px; padding: 4px 0 24px; }
.dsh-fm-page h2 { margin: 0; font-size: 18px; line-height: 28px; font-weight: 500; }
.dsh-fm-page p { margin: 0; }
.dsh-fm-group { min-width: 0; padding: 4px 16px 12px; border: .5px solid var(--dsw-alias-settings-card-stroke); border-radius: var(--dsw-radius-lg); background: var(--dsw-alias-settings-card-fill); }
.dsh-fm-group-title { margin: 12px 0 4px; }
.dsh-fm-row { display: flex; align-items: center; gap: 12px; min-width: 0; padding: 14px 0; }
.dsh-fm-row + .dsh-fm-row { border-top: .5px solid var(--dsw-alias-border-l2); }
.dsh-fm-row-label { flex: 1 1 auto; min-width: 0; font-size: 14px; line-height: 22px; }
.dsh-fm-value { min-width: 0; max-width: 60%; color: var(--dsw-alias-label-secondary); text-align: right; }
.dsh-fm-mono { min-width: 0; font-family: var(--ds-font-family-code); font-size: calc(12px + var(--dsh-content-font-delta-secondary, 0px)); color: var(--dsw-alias-label-secondary); overflow-wrap: anywhere; }
@media (hover: hover) {
  .dsh-fm-btn:hover:not(:disabled) { background: var(--dsw-alias-button-floating-hover); }
  .dsh-fm-btn.primary:hover:not(:disabled) { background: var(--dsw-alias-button-primary-hover); }
  .dsh-fm-btn.ghost:hover:not(:disabled), .dsh-fm-child:hover:not(:disabled), .dsh-fm-stat-card > summary:hover { background: var(--dsw-alias-interactive-bg-hover); }
  .dsh-fm-btn.danger:hover:not(:disabled) { background: var(--dsw-alias-interactive-bg-hover-danger); }
}
@container dsh-forge (max-width: 520px) {
  .dsh-fm-summary-grid { grid-template-columns: repeat(2, minmax(0, 1fr)); }
  .dsh-fm-head > .dsh-fm-sub { flex-basis: 100%; }
  .dsh-fm-row { flex-wrap: wrap; }
  .dsh-fm-row > .dsh-fm-mono, .dsh-fm-row > .dsh-fm-value { max-width: 100%; flex-basis: 100%; text-align: left; }
}
@container dsh-forge (max-width: 280px) {
  .dsh-fm-summary-grid { grid-template-columns: minmax(0, 1fr); }
  .dsh-fm-model > .dsh-fm-select { width: 100%; }
}
@media (prefers-reduced-motion: reduce) { .dsh-fm-btn { transition: none; } }

.dsh-fm-transcript { display: flex; flex-direction: column; gap: 12px; min-width: 0; }
`

    const useStyleEffect = React.useLayoutEffect ?? useEffect
    const styleOwners = new Set()
    let styleNode = null
    function Styles() {
      useStyleEffect(() => {
        if (typeof document === 'undefined') return undefined
        const owner = {}
        styleOwners.add(owner)
        if (styleNode === null || !styleNode.isConnected) {
          styleNode = document.createElement('style')
          styleNode.setAttribute('data-dsh-forge-styles', '')
          styleNode.textContent = CSS + MENU_CSS + POINTER_CSS
          document.head.appendChild(styleNode)
        }
        return () => {
          styleOwners.delete(owner)
          if (styleOwners.size === 0) { styleNode?.remove(); styleNode = null }
        }
      }, [])
      return null
    }

    // The projection is immutable between updates. Build the transcript index
    // once per wire snapshot instead of scanning all history for every turn.
    const transcriptIndexes = new WeakMap()
    function transcriptIndex(forge) {
      let index = transcriptIndexes.get(forge)
      if (index) return index
      index = { plans: new Map(), summaries: new Map(), turns: new Map() }
      for (const entry of list(forge.history)) {
        const view = { ...entry, active: false, historical: true }
        if (entry.kind !== 'summary' && entry.plan?.callId) index.plans.set(entry.plan.callId, view)
        if (entry.summary?.callId && !index.summaries.has(entry.summary.callId)) index.summaries.set(entry.summary.callId, view)
        if (entry.kind === 'summary' && entry.summary?.callId) index.summaries.set(entry.summary.callId, view)
      }
      if (forge.plan?.callId) index.plans.set(forge.plan.callId, forge)
      if (forge.summary?.callId && !index.summaries.has(forge.summary.callId)) index.summaries.set(forge.summary.callId, forge)
      // Current accepted summaries should reflect the current mode choice.
      if (forge.summary?.callId && forge.decided?.decision !== 'retest' && forge.decided?.decision !== 'rework') {
        index.summaries.set(forge.summary.callId, forge)
      }
      const add = (kind, view, turn, callId) => {
        if (!Number.isSafeInteger(turn)) return
        const entries = index.turns.get(turn) ?? []
        entries.push({ kind, view, callId })
        index.turns.set(turn, entries)
      }
      for (const [id, view] of index.plans) add('plan', view, view.plan.turn, id)
      for (const [id, view] of index.summaries) {
        // A Host summary has no tool call turn. It shares the plan's turn
        // through the same call-id index as Lead-authored summaries.
        const planTurn = view.summary.planId === view.plan?.planId ? view.plan?.turn : undefined
        const turn = Number.isSafeInteger(view.summary.turn) ? view.summary.turn : planTurn
        add('summary', view, turn, id)
      }
      transcriptIndexes.set(forge, index)
      return index
    }

    function PlanSnapshot({ plan, t, artifacts }) {
      return h('div', { className: 'dsh-fm-card', 'data-forge-history': true },
        h(Styles),
        h('div', { className: 'dsh-fm-head' }, h(Badge), h('span', { className: 'dsh-fm-title' }, t('planHistory')),
          h('span', { className: 'dsh-fm-sub' }, t('historyReadonly'))),
        h('div', null, plan.goal),
        h('details', null, h('summary', null, fmt(t('stageCount'), { count: list(plan.stages).length })),
          ...list(plan.stages).map(stage => h('div', { key: stage.id, className: 'dsh-fm-stage' },
            h('div', { className: 'dsh-fm-stage-main' },
              h('div', { className: 'dsh-fm-stage-title' }, stage.title),
              h('div', { className: 'dsh-fm-stage-desc' }, stage.description)))),
          list(plan.acceptance).length ? h('div', { className: 'dsh-fm-details' },
            h('div', { className: 'dsh-fm-label' }, t('acceptance')),
            ...plan.acceptance.map((text, key) => h(Markdown, { key, text, t }))) : null,
          h(Artifacts, { artifacts, t })))
    }

    function textOfBlocks(blocks) {
      return list(blocks)
        .filter(block => block !== null && typeof block === 'object' && block.type === 'text')
        .map(block => String(block.text ?? ''))
        .join('\n')
        .trim()
    }

    function Badge() {
      return h('span', { className: 'dsh-fm-badge', 'aria-hidden': true }, 'F')
    }

    function Markdown({ text, t }) {
      return h(MarkdownText, {
        text: String(text ?? ''), streaming: false, variant: 'compact',
        labels: {
          code: { copyLabel: t('copyCode'), copiedLabel: t('copiedCode'), toolbarLabels: {
            codeLabel: t('codeBlock'), wrapLabel: t('wrapCode'), unwrapLabel: t('unwrapCode'),
          } },
          footnotes: t('footnotes'),
        },
      })
    }

    function routeLabel(route, t) {
      return route?.provider && route?.model
        ? `${route.provider}/${route.model}${route.reasoningEffort ? ` · ${route.reasoningEffort}` : ''}`
        : t('unknownModel')
    }

    function Artifacts({ artifacts, t }) {
      if (!artifacts) return null
      return h('div', { className: 'dsh-fm-sub' },
        artifacts.directory ? h('div', null, `${t('artifactsPath')}: `, h('span', { className: 'dsh-fm-mono' }, artifacts.directory)) : null,
        artifacts.error ? h('div', { className: 'dsh-fm-warn' }, `${t('artifactsError')}: ${artifacts.error}`) : null)
    }

    function useModelInfos(sessionId) {
      const [infos, setInfos] = useState({})
      const requests = useRef(new Map())
      const keyFor = route => JSON.stringify([sessionId, route.provider, route.model])
      return {
        infoFor: route => route ? infos[keyFor(route)] : undefined,
        needInfo: (provider, model) => {
          const key = keyFor({ provider, model })
          if (requests.current.has(key)) return
          requests.current.set(key, rpc('modelInfo', sessionId, provider, model)
            .then(value => {
              if (!value || value.error) requests.current.delete(key)
              setInfos(previous => ({ ...previous, [key]: value }))
            })
            .catch(() => { requests.current.delete(key) }))
        },
      }
    }

    const inheritedEffortModes = new WeakMap()

    function ModelPicker({ stage, route, models, sessionId, infoFor, disabled, onChange, onNeedInfo, label, retry }) {
      const t = rt.t
      const current = models?.current
      const effective = route ?? (retry?.mode === 'last' ? retry.last : current)
      const providerId = effective?.provider
      const modelId = effective?.model
      const supported = models?.unsupported !== true
      const info = supported ? infoFor?.(effective) : undefined
      useEffect(() => {
        if (supported && providerId && modelId) onNeedInfo?.(providerId, modelId)
      }, [sessionId, supported, providerId, modelId])
      const modelName = value => {
        const provider = list(models?.providers).find(item => item.id === value.provider)
        const match = list(provider?.models).find(item => item.id === value.model)
        return (match?.name ?? value.model) + (value.reasoningEffort ? ' · ' + value.reasoningEffort : '')
      }
      const inheritLabel = current ? t('inherit') + ' · ' + modelName(current) : t('inherit')
      const options = [h('option', { key: '', value: '' }, inheritLabel)]
      if (retry) {
        options.splice(0, 1,
          h('option', { key: 'last', value: 'last' }, retry.last ? `${t('retryLast')} · ${modelName(retry.last)}` : t('retryLast')),
          h('option', { key: 'session', value: 'session' }, current ? `${t('retrySession')} · ${modelName(current)}` : t('retrySession')))
      }
      for (const provider of models?.unsupported === true ? [] : list(models?.providers)) {
        options.push(h('optgroup', { key: provider.id, label: provider.name ?? provider.id },
          list(provider.models).map(model => h('option', {
            key: `${provider.id}\u0000${model.id}`,
            value: `${provider.id}\u0000${model.id}`,
          }, model.name ?? model.id)),
        ))
      }
      if (supported && modelValue(route) && !list(models?.providers).some(provider =>
        provider.id === route.provider && list(provider.models).some(model => model.id === route.model))) {
        options.push(h('option', { key: modelValue(route), value: modelValue(route) }, routeLabel(route, t)))
      }
      const effortOptions = list(info?.efforts)
      const effortValue = effective?.reasoningEffort ?? ''
      const hasSavedEffort = route?.reasoningEffort && !effortOptions.some(effort => effort.id === effortValue)
      const inheritedMode = route == null ? retry?.mode ?? null
        : inheritedEffortModes.get(route)
      const effortLabel = inheritedMode !== undefined && effective?.reasoningEffort
        ? t(inheritedMode === 'last' ? 'retryLast' : inheritedMode === 'session' ? 'retrySession' : 'inherit')
        : info?.defaultEffort
        ? `${t('defaultEffort')} · ${effortOptions.find(effort => effort.id === info.defaultEffort)?.name ?? info.defaultEffort}`
        : t('defaultEffort')
      return h('div', { className: 'dsh-fm-model' },
        h('select', {
          className: 'dsh-fm-select',
          value: retry?.mode ?? modelValue(route),
          disabled: disabled === true || (!retry && models?.unsupported === true),
          title: modelId ? routeLabel(effective, t) : undefined,
          'aria-label': [stage.title, label ?? t('retryWith')].filter(Boolean).join(' '),
          onFocus: () => { if (supported && providerId && modelId) onNeedInfo?.(providerId, modelId) },
          onChange: event => {
            const value = event.target.value
            if (retry && (value === 'last' || value === 'session')) return onChange(value)
            const next = parseModelValue(value)
            onChange(next)
          },
        }, options),
        supported && (effortOptions.length > 0 || hasSavedEffort)
          ? h('select', {
              className: 'dsh-fm-select',
              value: effortValue,
              disabled: disabled === true,
              title: t('effort'),
              'aria-label': [stage.title, t('effort')].filter(Boolean).join(' '),
              onChange: event => {
                const effort = event.target.value
                if (effort === '' && inheritedMode !== undefined) return onChange(inheritedMode)
                const next = { provider: providerId, model: modelId, ...(effort ? { reasoningEffort: effort } : {}) }
                if (inheritedMode !== undefined) inheritedEffortModes.set(next, inheritedMode)
                onChange(next)
              },
            }, [
              h('option', { key: '', value: '' }, effortLabel),
              effortValue && !effortOptions.some(effort => effort.id === effortValue)
                ? h('option', { key: effortValue, value: effortValue, disabled: true }, effortValue) : null,
              ...effortOptions.map(effort => h('option', { key: effort.id, value: effort.id }, effort.name ?? effort.id)),
            ])
          : null,
      )
    }

    const MODEL_PRESETS = [['economy', 'presetEconomy'], ['balanced', 'presetBalanced'], ['quality', 'presetQuality']]
    const nonBlankLines = value => value.split('\n').map(line => line.trim()).filter(Boolean)
    const submitOnShortcut = submit => event => {
      if (event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || event.nativeEvent?.isComposing) return
      event.preventDefault()
      submit()
    }

    function PlanCard(props) {
      const t = props.t
      const sessionId = props.sessionId
      const liveForge = props.useProjection('forge')
      const forge = props.forgeView ?? liveForge
      const plan = forge?.plan ?? null
      const [selected, setSelected] = useState([])
      const [customRoutes, setCustomRoutes] = useState({})
      const [edits, setEdits] = useState({})
      const [editing, setEditing] = useState({})
      const [preset, setPreset] = useState('custom')
      const [replanning, setReplanning] = useState(false)
      const [preflightAttempt, setPreflightAttempt] = useState(0)
      const [clock, setClock] = useState(() => Date.now())
      const [fieldErrors, setFieldErrors] = useState([])
      const [acceptance, setAcceptance] = useState('')
      const [feedback, setFeedback] = useState('')
      const [models, setModels] = useState(null)
      const { infoFor, needInfo } = useModelInfos(sessionId)
      const [config, setConfig] = useState(null)
      const [preflight, setPreflight] = useState({})
      const [busy, setBusy] = useState(false)
      const submitting = useRef(false)
      const [error, setError] = useState('')
      const initialized = useRef('')
      const planId = plan?.planId ?? ''

      useEffect(() => {
        if (plan === null || plan.planId === initialized.current) return
        initialized.current = plan.planId
        const ids = plan.stages.map(stage => stage.id)
        setSelected(plan.template ? list(plan.template.selected).filter(id => ids.includes(id)) : ids)
        const memory = plan.memory?.stages ?? {}
        setCustomRoutes(Object.fromEntries(plan.stages.filter(stage => memory[stage.id]?.route)
          .map(stage => [stage.id, memory[stage.id].route])))
        setEdits(Object.fromEntries(plan.stages.filter(stage => list(memory[stage.id]?.acceptance).length > 0)
          .map(stage => [stage.id, { acceptance: memory[stage.id].acceptance.join('\n') }])))
        setEditing({})
        setFieldErrors([])
        setPreset('custom')
        setReplanning(false)
        setClock(Date.now())
        setAcceptance(list(plan.acceptance).join('\n'))
        setFeedback('')
        setError('')
        setPreflight({})
      }, [planId])

      const expiresAt = config !== null && plan?.proposedAt > 0 ? plan.proposedAt + Number(config.planIdleMinutes ?? 60) * 60_000 : 0
      useEffect(() => {
        if (expiresAt === 0 || plan?.closed || plan?.confirmed) return undefined
        const now = Date.now()
        const delays = [expiresAt - 300_000, expiresAt + 1].filter(time => time > now)
        const timers = delays.map(time => setTimeout(() => setClock(Date.now()), time - now))
        return () => timers.forEach(clearTimeout)
      }, [planId, expiresAt, plan?.closed, plan?.confirmed])

      // The model catalog is needed while the plan waits for confirmation and
      // again once a confirmed plan has stages the user may retry: after a
      // restart the card mounts straight onto the progress view, so loading
      // only for unconfirmed plans left the retry picker with "inherit" only.
      const retryable = plan?.confirmed != null && progressRows(plan, forge?.runs).some(({ status }) => RETRY_STATUSES.includes(status))
      const needModels = forge?.active === true && plan !== null && !plan.closed && (plan.confirmed === null || retryable)
      useEffect(() => {
        if (!needModels) return undefined
        let active = true
        rpc('models', sessionId)
          .then(value => { if (active) setModels(value) })
          .catch(failure => { if (active) setError(String(failure?.message ?? failure)) })
        return () => { active = false }
      }, [sessionId, planId, needModels])

      useEffect(() => {
        if (forge?.active !== true || plan?.closed) return undefined
        let active = true
        rpc('config')
          .then(value => { if (active) setConfig(value) })
          .catch(() => undefined)
        return () => { active = false }
      }, [forge?.active, plan?.closed])

      const presetRoute = preset === 'custom' ? null : plan?.memory?.presets?.[preset]
      const routes = presetRoute ? Object.fromEntries(plan.stages.map(stage => [stage.id, presetRoute])) : customRoutes
      const selectedKey = selected.join(',')
      const routesKey = JSON.stringify(routes)
      const preflightKey = JSON.stringify([sessionId, planId, selectedKey, routesKey, preflightAttempt])
      useEffect(() => {
        if (forge?.active !== true || plan === null || plan.closed || plan.confirmed !== null || models?.unsupported === true) return undefined
        const chosen = plan.stages.filter(stage => selected.includes(stage.id))
        if (chosen.length === 0) {
          setPreflight({})
          return undefined
        }
        let active = true
        const timer = setTimeout(() => {
          rpc('preflight', sessionId, chosen.map(stage => routes[stage.id] ?? null))
            .then(value => {
              if (!active) return
              const next = Object.fromEntries(chosen.map((stage, index) => [stage.id, list(value?.results)[index] ?? { ok: false }]))
              setPreflight({ key: preflightKey, results: next })
            })
            .catch(() => { if (active) setPreflight({ key: preflightKey, failed: true }) })
        }, 300)
        return () => { active = false; clearTimeout(timer) }
      }, [sessionId, planId, forge?.active, plan?.closed, plan?.confirmed === null, preflightKey, models?.unsupported])

      const argsGoal = typeof props.block?.args?.text === 'function' ? props.block.args.text('goal') : undefined
      const argsStages = typeof props.block?.args?.value === 'function' ? props.block.args.value('stages') : undefined
      const resultText = props.phase === 'result' ? textOfBlocks(props.block?.content) : ''

      if (plan === null) {
        if (props.phase === 'preparing') {
          return h('div', { className: 'dsh-fm-card' },
            h('div', { className: 'dsh-fm-head' }, h(Badge), h('span', { className: 'dsh-fm-title' }, t('planTitle')),
              h('span', { className: 'dsh-fm-spacer' }), h('span', { className: 'dsh-fm-sub' }, t('starting'))))
        }
        return h('div', { className: 'dsh-fm-card', 'data-tone': props.block?.isError ? 'error' : undefined },
          h('div', { className: 'dsh-fm-head' }, h(Badge), h('span', { className: 'dsh-fm-title' }, t('planTitle'))),
          argsGoal ? h('div', { className: 'dsh-fm-sub' }, argsGoal) : null,
          resultText ? h('div', { className: 'dsh-fm-sub' }, resultText) : null,
          Array.isArray(argsStages)
            ? h('div', { className: 'dsh-fm-sub' }, fmt(t('stageCount'), { count: argsStages.length }))
            : null)
      }

      if (plan.callId !== props.callId) {
        return h('div', { className: 'dsh-fm-card' },
          h('div', { className: 'dsh-fm-head' }, h(Badge), h('span', { className: 'dsh-fm-title' }, t('planHistory'))),
          h('div', { className: 'dsh-fm-sub' }, plan.goal),
          h('div', { className: 'dsh-fm-sub' }, t('historyHint')))
      }

      if (plan.confirmed !== null) {
        return h(ProgressView, { ...props, forge, plan, sessionId, models, needInfo, infoFor,
          readOnly: plan.closed || forge.active !== true, })
      }

      const submit = async (kind, payload = {}) => {
        if (submitting.current || (kind === 'replan' && payload.feedback.trim() === '')) return
        submitting.current = true
        setBusy(true)
        setError('')
        setFieldErrors([])
        try {
          const value = await rpc('decide', sessionId, plan.planId, { kind, ...payload })
          if (value?.status !== 'accepted') {
            setError(value?.reason ?? t('startFailed'))
            const fields = list(value?.fields)
            setFieldErrors(fields)
            setEditing(previous => ({ ...previous, ...Object.fromEntries(plan.stages
              .filter((_stage, index) => fields.some(item => String(item.field).startsWith('stages[' + index + ']')))
              .map(stage => [stage.id, true])) }))
          }
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        } finally {
          submitting.current = false
          setBusy(false)
        }
      }
      const sendReplan = () => submit('replan', { feedback: feedback.trim() })
      const replanForm = (focusFeedback = false) => replanning ? h('div', { className: 'dsh-fm-section' },
        h('label', { className: 'dsh-fm-label' }, t('replanFeedback'), h('textarea', {
          className: 'dsh-fm-textarea', value: feedback, placeholder: t('feedbackPlaceholder'),
          'aria-label': t('feedback'), autoFocus: focusFeedback, disabled: busy, onChange: event => setFeedback(event.target.value),
          onKeyDown: submitOnShortcut(sendReplan),
        })),
        h('div', { className: 'dsh-fm-actions' },
          ...['replanSplit', 'replanMerge', 'replanNoTests', 'replanNarrow'].map(key => h('button', {
            key, type: 'button', className: 'dsh-fm-btn ghost', disabled: busy,
            onClick: () => setFeedback(previous => previous.trim() ? previous.trim() + '\n' + t(key) : t(key)),
          }, t(key))),
          h('button', { type: 'button', className: 'dsh-fm-btn primary', disabled: busy || !feedback.trim(), onClick: sendReplan }, t('replan')))) : null
      const replanButton = () => h('button', { type: 'button', className: 'dsh-fm-btn', disabled: busy,
        'aria-expanded': replanning, onClick: () => setReplanning(value => !value),
      }, t('replanOpen'))

      if (plan.closed) {
        return h('div', { className: 'dsh-fm-card' },
          h('div', { className: 'dsh-fm-head' }, h(Badge), h('span', { className: 'dsh-fm-title' }, t('planTitle'))),
          h('div', { className: 'dsh-fm-sub' }, plan.goal),
          h('div', { className: 'dsh-fm-warn' }, t('closed')),
          replanForm(),
          h('div', { className: 'dsh-fm-actions' }, replanButton(),
            h('button', { type: 'button', className: 'dsh-fm-btn danger', disabled: busy,
              onClick: () => submit('off'),
            }, t('turnOff'))),
          error ? h('div', { className: 'dsh-fm-error', role: 'alert' }, error) : null)
      }

      const toggle = (id, checked) => {
        setSelected(previous => {
          const next = new Set(previous)
          if (checked) next.add(id)
          else {
            next.delete(id)
            for (const dependent of transitiveDependents(plan.stages, id)) next.delete(dependent)
          }
          return [...next]
        })
      }
      const missingDeps = stage => dependencyIds(stage).filter(dep =>
        plan.stages.some(candidate => candidate.id === dep) && !selected.includes(dep))
      const chosen = plan.stages.filter(stage => selected.includes(stage.id))
      const unsupported = models?.unsupported === true
      const verification = preflight.key === preflightKey ? preflight : {}
      const checking = !unsupported && chosen.length > 0 && !verification.results && !verification.failed
      const hasPreflightError = !unsupported && (verification.failed || chosen.some(stage => verification.results?.[stage.id]?.ok === false))
      const expired = expiresAt > 0 && Math.max(clock, Date.now()) > expiresAt
      const expiring = expiresAt > 0 && expiresAt - Math.max(clock, Date.now()) <= 300_000 && !expired
      const stageTitle = id => String(edits[id]?.title ?? '').trim() || plan.stages.find(stage => stage.id === id)?.title || t('stageUnknown')
      const setStageEdit = (id, key, value) => setEdits(previous => ({ ...previous, [id]: { ...previous[id], [key]: value } }))
      const changeRoute = (id, route) => {
        setCustomRoutes(previous => ({ ...(presetRoute ? routes : previous), [id]: route }))
        setPreset('custom')
      }

      const planBody = h('div', { key: plan.planId, className: 'dsh-fm-plan-scroll', role: 'region', tabIndex: 0, 'aria-label': t('planDetails') },
        h('details', null,
          h('summary', { className: 'dsh-fm-label' }, t('acceptance')),
          h('textarea', {
            className: 'dsh-fm-textarea',
            value: acceptance,
            disabled: busy,
            onChange: event => setAcceptance(event.target.value),
            'aria-label': t('acceptance'),
          }),
          h('div', { className: 'dsh-fm-sub' }, t('acceptanceHint'))),

        h('div', { className: 'dsh-fm-section' },
          h('div', { className: 'dsh-fm-actions' },
            h('span', { className: 'dsh-fm-label' }, t('stages')),
            h('span', { className: 'dsh-fm-spacer' }),
            !unsupported && MODEL_PRESETS.some(([name]) => plan.memory?.presets?.[name]) ? h('select', {
              className: 'dsh-fm-select', value: preset, 'aria-label': t('presetLabel'), disabled: busy,
              onChange: event => setPreset(event.target.value),
            }, h('option', { value: 'custom' }, t('presetCustom')),
            ...MODEL_PRESETS.map(([name, key]) => h('option', { key: name, value: name, disabled: !plan.memory?.presets?.[name] }, t(key)))) : null,
            h('details', null,
              h('summary', { className: 'dsh-fm-meta' }, t('moreActions')),
              h('div', { className: 'dsh-fm-actions' },
                h('button', { type: 'button', className: 'dsh-fm-btn ghost', disabled: busy, onClick: () => setSelected(plan.stages.map(stage => stage.id)) }, t('selectAll')),
                h('button', { type: 'button', className: 'dsh-fm-btn ghost', disabled: busy, onClick: () => setSelected([]) }, t('selectNone'))))),
          ...plan.stages.map(stage => {
            const missing = missingDeps(stage)
            const checked = selected.includes(stage.id) && missing.length === 0
            const route = routes[stage.id] ?? null
            const pre = verification.results?.[stage.id]
            const edit = edits[stage.id] ?? {}
            const remembered = plan.memory?.stages?.[stage.id]
            const acceptanceText = edit.acceptance ?? list(stage.acceptance).join('\n')
            const description = edit.description ?? stage.description
            const title = stageTitle(stage.id)
            const dependencyTitles = dependencyIds(stage).map(stageTitle)
            const editInput = (element, key, displayKey, value) => h('label', { className: 'dsh-fm-stage-main' }, t(displayKey), h(element, {
              className: element === 'input' ? 'dsh-fm-input dsh-fm-input-path' : 'dsh-fm-textarea',
              value, disabled: busy, onChange: event => setStageEdit(stage.id, key, event.target.value), 'aria-label': t(displayKey),
            }))
            return h('div', { key: stage.id, className: 'dsh-fm-stage', 'data-disabled': missing.length > 0 ? 'true' : 'false' },
              h('input', {
                type: 'checkbox',
                className: 'dsh-fm-check',
                checked,
                disabled: busy || missing.length > 0,
                'aria-label': title,
                onChange: event => toggle(stage.id, event.target.checked),
              }),
              h('div', { className: 'dsh-fm-stage-main' },
                h('div', { className: 'dsh-fm-actions' },
                  h('span', { className: 'dsh-fm-stage-title' }, title),
                  stage.exclusive ? h('span', { className: 'dsh-fm-pill' }, t('stageExclusive')) : null),
                h('div', { className: 'dsh-fm-stage-desc dsh-fm-clamp' }, (edit.description === undefined ? stage.summary : '') || String(description ?? '').split(/(?<=[。！？.!?])\s*|\n/)[0]),
                missing.length > 0 ? h('div', { className: 'dsh-fm-stage-dep' }, t('needs') + ': ' + missing.map(stageTitle).join(', ')) : null,
                h('details', { open: editing[stage.id] || undefined }, h('summary', null, t('readInstructions')),
                  h('div', { className: 'dsh-fm-stage-desc' }, description),
                  h('div', { className: 'dsh-fm-stage-desc' }, t('stageAcceptance') + ': ' + acceptanceText),
                  dependencyTitles.length ? h('div', null, t('dependency') + ': ' + dependencyTitles.join(', ')) : null,
                  stage.role ? h('div', null, t('stageRole') + ': ' + stage.role) : null,
                  stage.writeScope ? h('div', null, t('stageScope') + ': ' + stage.writeScope) : null,
                  remembered?.route && !presetRoute && !unsupported && modelValue(remembered.route) === modelValue(route)
                    && remembered.route.reasoningEffort === route?.reasoningEffort
                    ? h('div', { className: 'dsh-fm-sub' }, t('rememberedRoute')) : null,
                  list(remembered?.acceptance).length > 0 && remembered.acceptance.join('\n') === acceptanceText
                    ? h('div', { className: 'dsh-fm-sub' }, t('rememberedChecks')) : null,
                  h('button', { type: 'button', className: 'dsh-fm-btn ghost', 'aria-expanded': editing[stage.id] === true,
                    disabled: busy, onClick: () => setEditing(previous => ({ ...previous, [stage.id]: !previous[stage.id] })),
                  }, t('editStage')),
                  editing[stage.id] ? h('div', { className: 'dsh-fm-stage-main' },
                    editInput('input', 'title', 'stageTitle', edit.title ?? stage.title),
                    editInput('textarea', 'description', 'stageDescription', description),
                    editInput('textarea', 'acceptance', 'stageAcceptance', acceptanceText)) : null),
                unsupported ? null : h(ModelPicker, {
                      stage,
                      route,
                      models,
                      sessionId, infoFor,
                      disabled: busy || missing.length > 0,
                      label: t('modelLabel'),
                      onChange: next => changeRoute(stage.id, next),
                      onNeedInfo: needInfo,
                    }),
                pre?.ok === false
                  ? h('div', { className: 'dsh-fm-error' }, `${t('preflightFailed')}：${pre.reason ?? ''}`)
                  : null))
          })),
        replanForm(true))

      return h('div', { className: 'dsh-fm-card' },
        h(Styles),
        h('div', { className: 'dsh-fm-head' }, h(Badge),
          h('span', { className: 'dsh-fm-title' }, t('planTitle')),
          h('span', { className: 'dsh-fm-sub' }, t('planNeedsReview'))),
        h('div', null, plan.goal),
        plan.template ? h('div', { className: 'dsh-fm-meta' }, fmt(t('fromTemplate'), { name: plan.template.name })) : null,
        list(plan.warnings).length > 0 ? h('ul', { className: 'dsh-fm-warn dsh-fm-list' }, ...plan.warnings.map((warning, index) => h('li', { key: index }, warning))) : null,
        forge.failure ? h('div', { className: 'dsh-fm-warn' }, forge.failure) : null,
        planBody,
        expired || expiring ? h('div', { className: 'dsh-fm-warn', role: 'status' }, t(expired ? 'stale' : 'expiresSoon')) : null,
        unsupported ? h('div', { className: 'dsh-fm-sub' }, t('noRouting'))
          : models && list(models.providers).length === 0 ? h('div', { className: 'dsh-fm-sub' }, t('noModels')) : null,
        h('div', { className: 'dsh-fm-sub', role: 'status' }, chosen.length === 0 ? t('selectAtLeastOne')
          : checking ? t('preflightChecking') : hasPreflightError ? t(verification.failed ? 'preflightUnavailable' : 'preflightFailed') : ''),
        h('div', { className: 'dsh-fm-actions dsh-fm-plan-actions' },
          h('span', { className: 'dsh-fm-sub' }, fmt(t('selectedCount'), { count: chosen.length })),
          h('span', { className: 'dsh-fm-spacer' }),
          hasPreflightError ? h('button', { type: 'button', className: 'dsh-fm-btn ghost', disabled: busy,
            onClick: () => setPreflightAttempt(value => value + 1),
          }, t('retryPreflight')) : null,
          h('button', {
            type: 'button', className: 'dsh-fm-btn primary',
            disabled: busy || chosen.length === 0 || checking || hasPreflightError || expired,
            onClick: () => submit('start', {
              stages: plan.stages.map(stage => ({
                id: stage.id,
                selected: selected.includes(stage.id),
                route: unsupported ? null : routes[stage.id] ?? null,
                ...(edits[stage.id]?.title === undefined ? {} : { title: edits[stage.id].title }),
                ...(edits[stage.id]?.description === undefined ? {} : { description: edits[stage.id].description }),
                ...(edits[stage.id]?.acceptance === undefined ? {} : { acceptance: nonBlankLines(edits[stage.id].acceptance) }),
              })),
              acceptance: acceptance.split('\n').map(line => line.trim()).filter(Boolean),
            }),
          }, busy ? t('starting') : t('start')),
          replanButton(),
          h('details', null,
            h('summary', null, t('moreActions')),
            h('div', { className: 'dsh-fm-actions' },
              h('button', { type: 'button', className: 'dsh-fm-btn', disabled: busy, onClick: () => submit('cancel') }, t('cancel')),
              h('button', { type: 'button', className: 'dsh-fm-btn danger', disabled: busy, onClick: () => submit('off') }, t('closeForge'))))),
        error ? h('div', { className: 'dsh-fm-error', role: 'alert' }, error,
          fieldErrors.length ? h('ul', { className: 'dsh-fm-list' }, ...fieldErrors.map((item, index) => {
            const stageIndex = /^stages\[(\d+)\]/.exec(String(item.field))?.[1]
            const stage = plan.stages[stageIndex]
            return h('li', { key: index }, [stage && stageTitle(stage.id), item.message].filter(Boolean).join(' · '))
          })) : null) : null)
    }

    function ProgressView(props) {
      const { t, plan, sessionId, forge, models } = props
      const readOnly = props.readOnly === true
      const rows = progressRows(plan, forge.runs)
      const terminal = allTerminal(forge, rows)
      const hasAttention = rows.some(({ status }) => status === 'needs_attention')
      const summaryReady = terminal && currentProgressSummary(forge)
      const roundClosed = forge.decided != null && currentProgressSummary(forge)
      const actionable = !readOnly && !roundClosed
      const isLive = !readOnly && plan.stopped !== true && !terminal
      const unfinished = rows.filter(({ status }) => !TERMINAL_STATUSES.includes(status)).length
      const running = rows.filter(({ status }) => status === 'running').length
      const queued = rows.filter(({ status }) => status === 'pending' || status === 'retry_wait').length
      const decisions = rows.filter(({ status }) => ['waiting_model', 'needs_attention', 'failed', 'interrupted', 'blocked'].includes(status)).length
      const [retryRoutes, setRetryRoutes] = useState({})
      const [feedback, setFeedback] = useState({})
      const [expanded, setExpanded] = useState({})
      const [collapsedChoice, setCollapsedChoice] = useState(null)
      const [rowBusy, setRowBusy] = useState({})
      const [rowError, setRowError] = useState({})
      const [cardBusy, setCardBusy] = useState(false)
      const [cardError, setCardError] = useState('')
      const [confirm, setConfirm] = useState(null)
      const [clock, setClock] = useState(() => Date.now())
      const pendingRows = useRef(new Set())
      const pendingCard = useRef(false)
      const confirmation = useRef(null)
      const ticking = (isLive && Number.isFinite(plan.startedAt) && !Number.isFinite(plan.elapsedMs))
        || (!readOnly && rows.some(({ status, run }) => status === 'running' && Number.isFinite(run.startedAt) && !Number.isFinite(run.durationMs)))
      useEffect(() => {
        if (!ticking) return undefined
        setClock(Date.now())
        const timer = setInterval(() => setClock(Date.now()), 1000)
        return () => clearInterval(timer)
      }, [ticking])
      useEffect(() => {
        if (confirm === null) return undefined
        const timer = setTimeout(() => {
          if (confirmation.current !== confirm) return
          confirmation.current = null
          setConfirm(null)
        }, Math.max(0, confirm.until - Date.now()))
        return () => clearTimeout(timer)
      }, [confirm])

      const act = async (stageId, action, route = null, note) => {
        if (!actionable || pendingCard.current || pendingRows.current.has(stageId)) return
        pendingRows.current.add(stageId)
        setRowBusy(prev => ({ ...prev, [stageId]: true }))
        setRowError(prev => ({ ...prev, [stageId]: '' }))
        try {
          const value = await rpc('stageAction', sessionId, plan.planId, stageId, action, route, note)
          if (value?.status !== 'accepted') throw new Error(value?.reason ?? t('actionFailed'))
          if (action === 'retry') setFeedback(prev => ({ ...prev, [stageId]: '' }))
        } catch (failure) {
          setRowError(prev => ({ ...prev, [stageId]: String(failure?.message ?? failure) }))
        } finally {
          pendingRows.current.delete(stageId)
          setRowBusy(prev => ({ ...prev, [stageId]: false }))
        }
      }

      const cardAction = async (kind, request, destructive = false) => {
        if (readOnly || pendingCard.current || pendingRows.current.size > 0) return
        if (destructive && (confirmation.current?.kind !== kind || confirmation.current.until <= Date.now())) {
          const next = { kind, until: Date.now() + 3000 }
          confirmation.current = next
          setConfirm(next)
          return
        }
        confirmation.current = null
        setConfirm(null)
        pendingCard.current = true
        setCardBusy(true)
        setCardError('')
        try {
          const value = await request()
          if (value?.status !== 'accepted') throw new Error(value?.reason ?? t('actionFailed'))
        } catch (failure) {
          setCardError(String(failure?.message ?? failure))
        } finally {
          pendingCard.current = false
          setCardBusy(false)
        }
      }

      const rowsById = new Map(rows.map(row => [row.stage.id, row]))
      const depTitles = (stage, filter) => dependencyIds(stage).map(id => rowsById.get(id)).filter(row => row && filter(row.status)).map(row => row.stage.title).join(', ')
      const expectedModel = ({ stage, run }) => run.expectedRoute ?? stage.expectedRoute ?? stage.route ?? null
      const mismatches = rows.filter(({ status, run }) => status === 'waiting_model' && modelWaitKind(run) === 'mismatch')
      const modelsAction = (targets, action) => Promise.all(targets.map(row => act(row.stage.id, action,
        action === 'accept-model' ? row.run.actualRoute : expectedModel(row))))
      const anyRowBusy = Object.values(rowBusy).some(Boolean)
      const stopAvailable = actionable && isLive && unfinished > 0
      const close = h('button', { type: 'button', className: 'dsh-fm-btn danger', disabled: cardBusy || anyRowBusy,
        onClick: () => cardAction('close', () => rpc('decide', sessionId, plan.planId, { kind: 'off' }), true),
      }, t(confirm?.kind === 'close' ? 'closeConfirm' : 'closeForge'))
      const nudgeFailed = forge.nudgeFailure?.planId === plan.planId
      const canCollapse = summaryReady && !readOnly && !(actionable && decisions > 0) && !nudgeFailed && !anyRowBusy
        && !cardBusy && !cardError && !forge.failure && !confirm && !Object.values(rowError).some(Boolean)
      const collapsed = canCollapse && (collapsedChoice ?? true)
      const elapsed = durationLabel(plan.elapsedMs ?? (Number.isFinite(plan.startedAt)
        ? Number.isFinite(plan.endedAt) ? plan.endedAt - plan.startedAt : isLive ? Math.max(0, clock - plan.startedAt) : undefined
        : undefined), t)
      const path = plan.criticalPath
      const pathTime = durationLabel(path?.durationMs, t)
      const pathTitles = list(path?.stageIds).map(id => rowsById.get(id)?.stage.title).filter(Boolean).join(' → ')
      const totalText = [fmt(t('progressCount'), { done: rows.filter(({ status }) => status === 'completed').length, total: rows.length }),
        elapsed && fmt(t('progressDuration'), { time: elapsed })].filter(Boolean).join(' · ')

      return h('div', { className: 'dsh-fm-card' },
        h(Styles),
        h('div', { className: 'dsh-fm-head' }, h(Badge),
          h('span', { className: 'dsh-fm-title' }, t('progressTitle')),
          h('span', { className: 'dsh-fm-sub' }, totalText),
          h('span', { className: 'dsh-fm-spacer' }),
          canCollapse
            ? h('button', { type: 'button', className: 'dsh-fm-btn ghost', 'aria-expanded': !collapsed,
                onClick: () => setCollapsedChoice(!collapsed) }, t(collapsed ? 'expand' : 'collapse')) : null),
        collapsed ? null : h(React.Fragment, null,
          plan.goal ? h('div', { className: 'dsh-fm-sub dsh-fm-progress-goal', title: plan.goal }, plan.goal) : null,
          isLive || (actionable && decisions > 0) ? h('div', { className: 'dsh-fm-actions' },
            isLive ? h('span', { className: 'dsh-fm-meta' }, fmt(t('progressActive'), { running, queued })) : null,
            actionable && decisions > 0 ? h('span', { className: 'dsh-fm-warn' }, fmt(t('actionNeeded'), { n: decisions })) : null) : null,
          forge.failure ? h('div', { className: 'dsh-fm-warn' }, forge.failure) : null,
          nudgeFailed ? h('div', { className: 'dsh-fm-warn dsh-fm-actions', role: 'status' }, t('nudgeFailed'),
            actionable ? h('button', { type: 'button', className: 'dsh-fm-btn', disabled: cardBusy || anyRowBusy,
              onClick: () => cardAction('wake', () => rpc('wakeSummary', sessionId, plan.planId)) }, t('wakeSummary')) : null) : null,
          actionable && mismatches.length > 1 ? h('div', { className: 'dsh-fm-actions dsh-fm-warn' },
            h('span', null, fmt(t('modelMismatchCount'), { n: mismatches.length })),
            h('button', { type: 'button', className: 'dsh-fm-btn',
              disabled: cardBusy || mismatches.some(row => rowBusy[row.stage.id] || modelValue(row.run.actualRoute) === ''),
              onClick: () => modelsAction(mismatches, 'accept-model') }, t('acceptAllModels')),
            h('button', { type: 'button', className: 'dsh-fm-btn',
              disabled: cardBusy || mismatches.some(row => rowBusy[row.stage.id] || modelValue(expectedModel(row)) === ''),
              onClick: () => modelsAction(mismatches, 'retry-model') }, t('retryAllModels'))) : null,
          h('div', { className: 'dsh-fm-progress' }, ...rows.map(row => {
            const { stage, status, run } = row
            const id = stage.id
            const disabled = cardBusy || rowBusy[id] === true
            const color = statusColor(status)
            const counts = checkCounts(run)
            const previousRoute = retryRoutes[id] ?? 'last'
            const route = models?.unsupported === true && typeof previousRoute !== 'string' ? 'last' : previousRoute
            const picked = typeof route === 'string' ? null : route
            const canRetry = actionable && RETRY_STATUSES.includes(status)
            const expected = expectedModel(row)
            const modelKind = modelWaitKind(run)
            const time = durationLabel(run.durationMs ?? (Number.isFinite(run.startedAt)
              ? status === 'running' && !readOnly ? Math.max(0, clock - run.startedAt)
                : TERMINAL_STATUSES.includes(status) && Number.isFinite(run.endedAt ?? run.at) ? (run.endedAt ?? run.at) - run.startedAt : undefined
              : undefined), t)
            const model = status === 'waiting_model' || status === 'pending' ? expected : run.actualRoute ?? expected ?? run.route
            const meta = [model ? routeLabel(model, t) : '', time, counts.total > 0 && `${t('checks')} ${counts.passed}/${counts.total}`,
              run.attempt > 0 && fmt(t('attempt'), { n: run.attempt }),
              run.autoRetries > 0 && fmt(t('retryCount'), { n: run.autoRetries })].filter(Boolean).join(' · ')
            const delivery = status === 'completed' ? String(list(run.delivered)[0] ?? '').replace(/\s+/g, ' ') : ''
            const retries = list(run.retryHistory).map(item => retryHistoryLine(item, t))
            const detailSections = [
              [t('delivered'), list(run.delivered)],
              [t('checks'), list(run.checks).map(check => `${statusLabel(check.status)} · ${check.text}`)],
              [t('leftovers'), list(run.leftovers)],
              [t('diagnostic'), [...new Set([run.diagnostic, status === 'pending' && run.queueReason === 'route_unavailable' ? run.queueDiagnostic : undefined].filter(Boolean))]],
              [fmt(t('retryHistory'), { n: retries.length }), retries],
            ].filter(([, items]) => items.length > 0)
            let message = ''
            if (status === 'pending') {
              const waitingFor = depTitles(stage, dep => !['completed', 'skipped', 'needs_attention'].includes(dep))
              if (run.queueReason === 'capacity') message = t('queueCapacity')
              else if (run.queueReason === 'route_unavailable') message = t('queueRoute')
              else if (run.queueReason === 'write_scope_conflict') message = [t('queueConflict'), !readOnly && t('leaseDiagnostic')].filter(Boolean).join(' ')
              else if (plan.stopped === true) message = t('pendingStopped')
              else message = waitingFor ? fmt(t('pendingDeps'), { stages: waitingFor }) : t('pendingReady')
            } else if (status === 'blocked') {
              const blockers = depTitles(stage, dep => ['failed', 'interrupted', 'blocked'].includes(dep))
              message = blockers ? fmt(t('blockedDeps'), { stages: blockers }) : t('blockedHint')
            } else if (status === 'failed' || status === 'interrupted') message = failureLine(status, run, t)
            else if (status === 'needs_attention') {
              const attention = attentionOf(run)
              message = t(attention === 'no_report' ? 'attentionReport' : attention === 'failed_checks' ? 'attentionChecks' : 'attentionHint')
            } else if (status === 'retry_wait') {
              const retryAt = Number.isFinite(run.retryAt) ? new Date(run.retryAt).toLocaleTimeString() : ''
              message = retryAt ? fmt(t('retryWaiting'), { n: run.autoRetries ?? 0, time: retryAt }) : t('statusRetry_wait')
            }
            // retry_wait already carries the next attempt number but can retain
            // the previous attempt's child. Never resurrect a child from history.
            const child = ['pending', 'blocked', 'retry_wait'].includes(status) || (status === 'waiting_model' && modelKind !== 'mismatch')
              ? null : run.childSessionId
            return h('div', { key: id, className: 'dsh-fm-progress-row', 'data-status': status, style: { '--forge-progress-color': color } },
              h('span', { className: 'dsh-fm-dot', 'aria-hidden': true }),
              h('div', { className: 'dsh-fm-progress-main' },
                h('div', { className: 'dsh-fm-actions' },
                  h('span', { className: 'dsh-fm-stage-title' }, stage.title),
                  h('span', { className: 'dsh-fm-pill', style: { color } }, statusLabel(status)),
                  h('span', { className: 'dsh-fm-spacer' }),
                  child ? h('button', { type: 'button', className: 'dsh-fm-btn ghost dsh-fm-child',
                    'aria-label': `${t('openChild')} · ${stage.title}`, disabled: typeof rt.workspace?.openSession !== 'function',
                    onClick: async () => {
                      try { await rt.workspace?.openSession({ parentSessionId: sessionId, childSessionId: child, mode: 'unknown' }) }
                      catch (failure) { setRowError(prev => ({ ...prev, [id]: String(failure?.message ?? failure) })) }
                    } }, `${t('openChild')} ↗`) : null,
                  meta || detailSections.length > 0 ? h('button', { type: 'button', className: 'dsh-fm-btn ghost',
                    'aria-label': t(expanded[id] ? 'collapse' : 'expand'), 'aria-expanded': expanded[id] === true,
                    onClick: () => setExpanded(prev => ({ ...prev, [id]: !prev[id] })) }, expanded[id] ? '▴' : '▾') : null),
                message ? h('div', { className: ['running', 'pending'].includes(status) && !run.queueReason ? 'dsh-fm-meta' : 'dsh-fm-warn' }, message) : null,
                delivery ? h('div', { className: 'dsh-fm-meta' }, delivery.length > 180 ? `${delivery.slice(0, 180)}…` : delivery) : null,
                status === 'waiting_model' ? h('div', { className: 'dsh-fm-details' },
                  h('div', { className: 'dsh-fm-warn' }, t(modelKind === 'mismatch' ? 'modelMismatch' : 'routeCheckPaused')),
                  h('div', null, `${t('expectedModel')}: ${routeLabel(expected, t)}`),
                  modelKind === 'mismatch' ? h('div', null, `${t('actualModel')}: ${routeLabel(run.actualRoute, t)}`) : null,
                  actionable ? h('div', { className: 'dsh-fm-actions' },
                    modelKind === 'mismatch' ? h('button', { type: 'button', className: 'dsh-fm-btn primary',
                      disabled: disabled || modelValue(run.actualRoute) === '', onClick: () => modelsAction([row], 'accept-model') }, t('acceptModel')) : null,
                    h('button', { type: 'button', className: 'dsh-fm-btn', disabled: disabled || modelValue(expected) === '',
                      onClick: () => modelsAction([row], 'retry-model') }, t('retryModel'))) : null) : null,
                canRetry ? h(status === 'pending' ? 'details' : 'div', { className: 'dsh-fm-section dsh-fm-progress-controls' },
                  status === 'pending' ? h('summary', { className: 'dsh-fm-meta' }, t('moreActions')) : null,
                  h('details', null,
                    h('summary', { className: 'dsh-fm-label' }, t(status === 'needs_attention' ? 'rerunStage' : 'retry')),
                    h('div', { className: 'dsh-fm-sub' }, t('retryScope')),
                    h(ModelPicker, {
                      stage, route: picked, models, sessionId, infoFor: props.infoFor, disabled,
                      retry: { mode: typeof route === 'string' ? route : null, last: run.expectedRoute ?? run.route ?? stage.expectedRoute ?? stage.route ?? models?.current },
                      onChange: next => setRetryRoutes(prev => ({ ...prev, [id]: next })), onNeedInfo: props.needInfo,
                    }),
                    h('label', { className: 'dsh-fm-label' }, t('retryFeedback'), h('textarea', {
                      className: 'dsh-fm-textarea', rows: 1, maxLength: 2000, disabled, placeholder: t('retryFeedbackHint'),
                      'aria-label': t('retryFeedback'), value: feedback[id] ?? '', onChange: event => setFeedback(prev => ({ ...prev, [id]: event.target.value })),
                    })),
                    h('button', { type: 'button', className: 'dsh-fm-btn primary', disabled,
                      onClick: () => act(id, 'retry', route, feedback[id]?.trim() || undefined) }, t(status === 'needs_attention' ? 'rerunStage' : 'retry'))),
                  h('div', { className: 'dsh-fm-actions' },
                    status === 'needs_attention' ? h('button', { type: 'button', className: 'dsh-fm-btn', disabled,
                      onClick: () => act(id, 'continue') }, t('continueStage')) : null,
                    h('button', { type: 'button', className: 'dsh-fm-btn', disabled,
                      onClick: () => act(id, 'skip') }, t('skip')))) : null,
                expanded[id] ? h('div', { className: 'dsh-fm-details' },
                  meta ? h('div', { className: 'dsh-fm-meta' }, meta) : null,
                  ...detailSections.map(([label, items]) => h('section', { key: label },
                  h('div', { className: 'dsh-fm-label' }, label),
                  ...items.map((text, index) => h(Markdown, { key: index, text, t }))))) : null,
                rowError[id] ? h('div', { className: 'dsh-fm-error', role: 'alert' }, rowError[id]) : null))
          })),
          h('div', { className: 'dsh-fm-actions' },
            stopAvailable ? h('button', { type: 'button', className: 'dsh-fm-btn danger', disabled: cardBusy || anyRowBusy,
              onClick: () => cardAction('stop', () => rpc('stageAction', sessionId, plan.planId, '*', 'stop', null, undefined), true),
            }, confirm?.kind === 'stop' ? fmt(t('stopConfirm'), { n: unfinished }) : t('stop')) : null,
            readOnly ? h('span', { className: 'dsh-fm-sub' }, t('historyReadonly'))
              : stopAvailable ? h('details', null, h('summary', null, t('moreActions')), close) : close,
            h('span', { className: 'dsh-fm-spacer' }),
            summaryReady ? h('span', { className: 'dsh-fm-ok' }, t('summaryReady'))
              : !readOnly && terminal && !hasAttention ? h('span', { className: 'dsh-fm-sub' }, t('waitingSummary')) : null),
          forge.artifacts?.error ? h(Artifacts, { artifacts: { error: forge.artifacts.error }, t }) : null,
          (pathTime && pathTitles) || forge.artifacts?.directory
            ? h('details', null, h('summary', { className: 'dsh-fm-meta' }, t('planDetails')),
              pathTime && pathTitles ? h('div', { className: 'dsh-fm-meta' }, fmt(t('criticalPath'), { stages: pathTitles, time: pathTime })) : null,
              forge.artifacts?.directory ? h(Artifacts, { artifacts: { directory: forge.artifacts.directory }, t }) : null)
            : null,
          cardError ? h('div', { className: 'dsh-fm-error', role: 'alert' }, cardError) : null))
    }

    /**
     * One-line pointer shown inside the collapsed "tools called" group. The
     * interactive card lives at the turn tail (see ForgeTail), so this row
     * only tells the reader where to find it.
     */
    function ForgeRow(props) {
      const t = props.t
      const current = props.useProjection('forge')
      if (!current) return null
      const index = transcriptIndex(current)
      const forge = (props.toolName === 'forge_report_summary' ? index.summaries : index.plans).get(props.callId)
      const plan = forge?.plan ?? null
      if (plan === null) return null
      if (props.toolName === 'forge_report_summary') {
        const summary = forge?.summary ?? null
        if (summary === null || summary.callId !== props.callId) return null
        const handled = forge?.decided !== null && forge?.decided?.planId === summary.planId
        const text = summary.turn === undefined
          ? t('summaryTitle')
          : handled ? `${t('summaryTitle')} · ${t('decided')}` : t('summaryRow')
        return h('div', { className: 'dsh-fm-pointer' }, h(Styles), text)
      }
      if (plan.callId !== props.callId) return null
      let key = 'rowWaiting'
      if (plan.closed === true || forge.historical === true) key = 'rowDone'
      else if (plan.confirmed != null) {
        const rows = progressRows(plan, forge.runs)
        const waiting = rows.filter(({ status }) => status === 'waiting_model')
        if (plan.stopped === true) key = 'rowStopped'
        else if (waiting.some(({ run }) => modelWaitKind(run) === 'mismatch')) key = 'rowModelAttention'
        else if (waiting.length > 0) key = 'rowRouteAttention'
        else if (rows.some(({ status }) => status === 'needs_attention') && !(currentProgressSummary(forge) && forge.decided != null)) key = 'rowStageAttention'
        else key = allTerminal(forge, rows) ? 'rowDone' : 'rowRunning'
      }
      return h('div', { className: 'dsh-fm-pointer', 'data-forge-row': key }, h(Styles), t(key))
    }

    /**
     * The visible card at the tail of the turn that proposed the plan or
     * reported the summary. `conversation.chat.turnTail` is a list slot the
     * Chat view renders outside the collapsible process group, which is where
     * a reader actually sees it (a toolview stays hidden inside the collapsed
     * "tools called" group).
     */
    function ForgeTail(props) {
      const forge = props.useProjection('forge')
      // Report this session's Client presence while its card is mounted, so
      // the Host only uses a text fallback where no card is visible (P1-9).
      useEffect(() => {
        const sessionId = props.sessionId
        if (!sessionId) return undefined
        rt.sessionIds.set(sessionId, (rt.sessionIds.get(sessionId) ?? 0) + 1)
        const ping = () => {
          void rpc('hello', rt.ctx?.locale?.getLocale?.()?.active, sessionId).catch(() => undefined)
        }
        ping()
        const timer = setInterval(ping, 30000)
        timer.unref?.()
        rt.timers.add(timer)
        return () => {
          clearInterval(timer)
          rt.timers.delete(timer)
          const remaining = (rt.sessionIds.get(sessionId) ?? 1) - 1
          if (remaining <= 0) rt.sessionIds.delete(sessionId)
          else rt.sessionIds.set(sessionId, remaining)
        }
      }, [props.sessionId])
      if (!forge) return null
      const entries = transcriptIndex(forge).turns.get(props.turn?.turn) ?? []
      const cards = entries.map(({ kind, view, callId }) => {
        const plan = view.plan
        const readOnly = view.historical === true || forge.active !== true || plan?.closed === true
        if (kind === 'summary') return h(SummaryCard, {
          ...props, key: callId, callId, forgeView: view, readOnly,
        })
        if (!plan) return null
        if (plan.confirmed !== null && readOnly) return h(ProgressView, {
          ...props, key: callId, callId, forge: view, plan, readOnly: true,
        })
        if (readOnly && !(view === forge && forge.active === true && plan.confirmed === null && !view.decided)) {
          return h(PlanSnapshot, { key: callId, plan, t: props.t, artifacts: view.artifacts })
        }
        if (plan.confirmed === null && !plan.closed && props.turn?.end === undefined) return null
        return h(PlanCard, { ...props, key: callId, callId, forgeView: view })
      }).filter(Boolean)
      return cards.length ? h('div', { className: 'dsh-fm-transcript' }, h(Styles), cards) : null
    }

    function summaryMarkdown(summary, t, checklist) {
      const section = (name, lines) => ['## ' + t(name), ...(lines.length ? lines : [t('emptyDetails')])]
      const checkLines = items => list(items).map(item => checklist
        ? '- [' + (item.status === 'passed' ? 'x' : ' ') + '] ' + item.text
        : '- ' + (item.status === 'passed' ? '✓ ' : item.status === 'skipped' ? '– ' : '✗ ') + item.text)
      return [
        ...section('delivered', list(summary.delivered).map(item => '- ' + item.title + ': ' + deliveryText(item, t))), '',
        ...section('checks', checkLines(summary.checks?.items)), '',
        ...section('leftovers', list(summary.leftovers).map(item => '- ' + item)),
        ...(list(summary.resolvedNotes).length > 0 ? ['', ...section('resolvedNotes', list(summary.resolvedNotes).map(item => '- ' + item))] : []),
      ].join('\n')
    }

    const deliveryText = (item, t) => item.status === 'no_report' ? t('deliveryUnverified') : item.summary

    function SummaryCard(props) {
      const t = props.t
      const sessionId = props.sessionId
      const liveForge = props.useProjection('forge')
      const forge = props.forgeView ?? liveForge
      const current = forge?.summary ?? null
      const decided = forge?.decided ?? null
      const [mode, setMode] = useState('')
      const [expandedStats, setExpandedStats] = useState({})
      const [detailsOpen, setDetailsOpen] = useState(false)
      const [extraChecks, setExtraChecks] = useState('')
      const [reworkNote, setReworkNote] = useState('')
      const reworkNoteMax = 2000
      const [reworkIds, setReworkIds] = useState(null)
      const [retestRoute, setRetestRoute] = useState(null)
      const [models, setModels] = useState(null)
      const { infoFor, needInfo } = useModelInfos(sessionId)
      const [history, setHistory] = useState(null)
      const [copied, setCopied] = useState(false)
      const [templateOpen, setTemplateOpen] = useState(false)
      const [templateName, setTemplateName] = useState('')
      const [templateSaved, setTemplateSaved] = useState(false)
      const copyTimer = useRef(null)
      const [busy, setBusy] = useState(false)
      const submitting = useRef(false)
      const [error, setError] = useState('')
      const summary = history?.callId === props.callId ? history : current
      useEffect(() => () => clearTimeout(copyTimer.current), [])
      useEffect(() => {
        if (mode !== 'retest' || !sessionId) return undefined
        let live = true
        rpc('models', sessionId).then(value => { if (live) setModels(value) }).catch(() => undefined)
        return () => { live = false }
      }, [mode, sessionId])

      const submit = async decision => {
        if (busy || submitting.current) return
        submitting.current = true
        setBusy(true)
        setError('')
        try {
          const value = await rpc('summaryDecision', sessionId, summary.planId, decision)
          if (value?.status !== 'accepted') setError(value?.reason ?? t('startFailed'))
        } catch (failure) {
          setError(String(failure?.message ?? failure))
        } finally {
          submitting.current = false
          setBusy(false)
        }
      }
      const loadFull = async () => {
        const result = await rpc('historyEntry', sessionId, summary.planId, summary.callId)
        if (result?.entry?.summary?.callId !== summary.callId) throw new Error(t('noHistoryEntry'))
        setHistory(result.entry.summary)
        return result.entry.summary
      }
      const copy = async text => {
        setError('')
        try {
          await globalThis.navigator.clipboard.writeText(text)
          setCopied(true)
          clearTimeout(copyTimer.current)
          copyTimer.current = setTimeout(() => setCopied(false), 1500)
        } catch {
          setError(t('copyFailed'))
        }
      }

      if (summary === null) {
        const text = props.phase === 'result' ? textOfBlocks(props.block?.content) : ''
        return h('div', { className: 'dsh-fm-card' },
          h('div', { className: 'dsh-fm-head' }, h(Badge), h('span', { className: 'dsh-fm-title' }, t('summaryTitle'))),
          text ? h('div', { className: 'dsh-fm-sub' }, text) : null)
      }
      if (summary.callId !== props.callId) return null

      const handled = decided !== null && decided.planId === summary.planId
      const readOnly = props.readOnly === true
      const canSaveTemplate = handled && !forge.historical && decided.decision === 'accepted' && Boolean(forge.plan?.confirmed)
      const validTemplateName = Boolean(templateName.trim()) && !/["\r\n]/.test(templateName)
      const saveTemplate = async () => {
        if (busy || !canSaveTemplate || !validTemplateName) return
        setBusy(true); setError('')
        try {
          const value = await rpc('saveTemplate', sessionId, summary.planId, summary.callId, templateName.trim())
          if (value?.status === 'accepted') { setTemplateSaved(true); setTemplateOpen(false) }
          else setError(value?.reason ?? t('saveFailed'))
        } catch (failure) { setError(String(failure?.message ?? failure)) }
        finally { setBusy(false) }
      }
      const decisionText = handled ? t(decided.decision === 'accepted' ? 'accepted' : decided.decision === 'retest' ? 'retested' : 'reworked') : ''
      const selected = list(forge.plan?.confirmed?.stages).filter(stage => stage.selected === true)
      const stageStatus = stage => stage.effectiveStatus ?? effectiveStatus(forge.plan.confirmed, forge.runs ?? {}, stage.id)
      const attention = selected.filter(stage => ['failed', 'interrupted', 'blocked', 'needs_attention'].includes(stageStatus(stage)))
      const unreportedError = attention.some(stage => forge.runs?.[stage.id]?.reasonCode === 'child_error_without_report')
      const deliveries = list(summary.delivered)
      const leftovers = list(summary.leftovers)
      const leftoversOmitted = summary.leftoversOmitted ?? 0
      const leftoversTotal = summary.stats?.leftovers ?? (leftovers.length + leftoversOmitted)
      const deliveryGaps = new Set(deliveries.filter(item => ['no_report', 'skipped', 'not_delivered'].includes(item.status)).map(item => item.stageId))
      for (const stage of selected) if (stageStatus(stage) === 'skipped') deliveryGaps.add(stage.id)
      const primaryDelivery = deliveries.find(item => !item.status && item.summary?.trim())
      const preview = String(summary.commentary || primaryDelivery?.summary || primaryDelivery?.title || '')
        .trim().split('\n')[0].replace(/^\s*#{1,6}\s+/, '')
      const hasRisk = deliveryGaps.size > 0 || leftoversTotal > 0
      const checks = list(summary.checks?.items)
      const extra = list(summary.extraChecks?.items)
      const plannedNotPassed = Math.max(0, (summary.checks?.total ?? 0) - (summary.checks?.passed ?? 0))
      const extraFailed = extra.filter(item => item.status === 'failed').length
      const notPassed = plannedNotPassed + extraFailed
      const unhealthy = notPassed > 0 || attention.length > 0
      const failedChecks = [...checks, ...extra].filter(item => item.status === 'failed')
      const canFix = failedChecks.some(item => selected.some(stage => stage.id === item.stageId))
      const canAcceptClean = !unhealthy && !hasRisk && (summary.checks?.total ?? 0) > 0
      const requested = selected.filter(stage => reworkIds?.includes(stage.id)).map(stage => stage.id)
      const missingSelection = requested.length === 0 && mode === 'rework'
      const dependents = new Set(requested.flatMap(id => transitiveDependents(list(forge.plan?.confirmed?.stages), id)))
      const affected = selected.filter(stage => !requested.includes(stage.id) && dependents.has(stage.id))
      const compact = forge.compact === true && history?.callId !== summary.callId
      const chooseMode = next => {
        if (mode === next) { setMode(''); return }
        if (next === 'retest' && !extraChecks.trim()) setExtraChecks([...new Set(checks.filter(item => item.status !== 'passed').concat(failedChecks).map(item => item.text))].join('\n'))
        if (next === 'rework' && reworkIds === null) setReworkIds(selected.filter(stage => attention.includes(stage) || failedChecks.some(item => item.stageId === stage.id)).map(stage => stage.id))
        setMode(next)
      }
      const stats = summary.stats ?? {
        delivered: new Set(deliveries.filter(item => !item.status && item.summary?.trim())
          .map(item => item.stageId ?? item.title)).size,
        completed: selected.filter(stage => stageStatus(stage) === 'completed').length,
        totalStages: selected.length,
        leftovers: leftoversTotal,
      }
      const markdownItems = items => items.length > 0
        ? items.map((text, index) => h(Markdown, { key: index, text, t }))
        : h('div', { className: 'dsh-fm-sub' }, t('emptyDetails'))
      const checkText = item => {
        const status = item.status === 'passed' ? '✓ ' : item.status === 'skipped' ? '– ' : '✗ '
        const source = { stage: 'checkSourceStage', host: 'checkSourceHost', lead: 'checkSourceLead', model: 'checkSourceLead' }[item.source]
        const parts = [status + item.text, source ? t(source) : '',
          item.evidence ? fmt(t('checkStageEvidence'), { evidence: item.evidence }) : '',
          item.reason ? fmt(t('checkLeadReason'), { reason: item.reason }) : '']
        return parts.filter(Boolean).join('\n\n')
      }
      const ordered = items => [...items].sort((a, b) => Number(b.status === 'failed') - Number(a.status === 'failed'))
      const statCard = (key, value, content) => {
        const open = expandedStats[key] ?? false
        return h('details', {
          className: 'dsh-fm-stat-card', 'data-stat': key, open,
          onToggle: event => {
            const next = event.currentTarget.open
            if (next !== open) setExpandedStats(previous => ({ ...previous, [key]: next }))
          },
        }, h('summary', null, t(key), h('span', { className: 'dsh-fm-stat-number' }, String(value))),
        open ? h('div', { className: 'dsh-fm-details' }, content()) : null)
      }
      const sendRetest = () => {
        if (extraChecks.trim()) return submit({ kind: 'retest', route: models?.unsupported ? null : retestRoute, extraChecks: nonBlankLines(extraChecks) })
      }
      const sendRework = () => {
        const feedback = reworkNote.trim()
        if (feedback && feedback.length <= reworkNoteMax && !missingSelection) return submit(mode === 'replan'
          ? { kind: 'rework', note: feedback } : { kind: 'rework', feedback, stageIds: requested })
      }
      const action = (label, fn, { primary, disabled, title } = {}) => h(Button, {
        variant: primary ? 'primary' : 'secondary', size: 'sm',
        type: 'button', className: 'dsh-fm-btn' + (primary ? ' primary' : ''), disabled: busy || disabled, onClick: fn, title,
      }, label)

      return h('div', { className: 'dsh-fm-card', 'data-tone': unhealthy || hasRisk ? 'warning' : undefined },
        h(Styles),
        h('div', { className: 'dsh-fm-head' },
          h(Badge), h('span', { className: 'dsh-fm-title' }, t('summaryTitle')),
          !handled && !readOnly ? h('span', { className: 'dsh-fm-sub' }, t('summaryNeedsReview')) : null),
        preview ? h('div', { className: 'dsh-fm-clamp' }, preview.length > 180 ? preview.slice(0, 180) + '…' : preview) : null,
        plannedNotPassed > 0 || attention.length > 0
          ? h('div', { className: 'dsh-fm-warn' }, fmt(t('summaryReview'), { n: plannedNotPassed, stages: attention.length })) : null,
        extraFailed > 0 ? h('div', { className: 'dsh-fm-warn' }, fmt(t('summaryExtraFailed'), { n: extraFailed })) : null,
        unreportedError && !handled && !readOnly ? h('div', { className: 'dsh-fm-sub' }, t('retestAfterError')) : null,
        hasRisk ? h('div', { className: 'dsh-fm-warn' }, deliveryGaps.size > 0
          ? fmt(t('summaryRisk'), { leftovers: stats.leftovers, stages: deliveryGaps.size })
          : fmt(t('summaryLeftoverRisk'), { n: stats.leftovers })) : null,
        !unhealthy && !hasRisk ? h('div', { className: 'dsh-fm-meta' },
          t((summary.checks?.total ?? 0) > 0 ? 'summaryAllPassed' : 'summaryNoChecks')) : null,
        forge.failure ? h('div', { className: 'dsh-fm-warn' }, forge.failure) : null,
        h('div', { className: 'dsh-fm-summary-grid' },
          statCard('deliveredCount', stats.delivered, () => markdownItems(deliveries.map(item => '### ' + item.title + '\n\n' + deliveryText(item, t)))),
          statCard('checksCount', (summary.checks?.passed ?? 0) + '/' + (summary.checks?.total ?? 0), () => [
            markdownItems(ordered(checks).map(checkText)),
            extra.length ? h('section', { key: 'extra' }, h('div', { className: 'dsh-fm-label' }, t('summaryExtra')), markdownItems(ordered(extra).map(checkText))) : null,
          ]),
          statCard('completedCount', stats.completed + '/' + stats.totalStages, () => markdownItems(selected.map(stage => stage.title + ' · ' + statusLabel(stageStatus(stage))))),
          statCard('leftoversCount', stats.leftovers, () => [
            markdownItems(leftovers), leftoversOmitted > 0 ? h('div', { className: 'dsh-fm-sub', key: 'omitted' },
              fmt(t('summaryLeftoversOmitted'), { shown: leftovers.length, omitted: leftoversOmitted })) : null,
          ])),
        handled || readOnly ? h('div', { className: handled ? 'dsh-fm-ok' : 'dsh-fm-sub' }, handled
          ? decisionText + ' · ' + t(decided.decision === 'accepted' && forge.active ? 'acceptedActive' : 'decided') : t('historyReadonly'))
          : h('div', { className: 'dsh-fm-actions' },
            action(notPassed ? fmt(t('acceptAnyway'), { n: notPassed }) : t('accept'), () => submit({ kind: 'accepted' }), { primary: canAcceptClean, title: t('acceptHint') }),
            action(t('retest'), () => chooseMode('retest'), { primary: unhealthy && !canFix, title: t('retestHint') }),
            action(t('rework'), () => chooseMode('rework'), { title: t('reworkHint') }),
            action(t('redoAll'), () => chooseMode('replan'), { title: t('replanSummaryHint') }),
            canFix ? action(t('fixFromChecks'), () => submit({ kind: 'fix' }), { primary: true, title: t('replanSummaryHint') }) : null),
        !handled && !readOnly && mode === 'retest' ? h('div', { className: 'dsh-fm-section' },
          h('div', { className: 'dsh-fm-sub' }, t('retestHint')),
          h('label', { className: 'dsh-fm-label' }, t('extraChecks'), h('textarea', {
            className: 'dsh-fm-textarea', value: extraChecks, 'aria-label': t('extraChecks'), placeholder: t('retestPlaceholder'), autoFocus: true, disabled: busy,
            onChange: event => setExtraChecks(event.target.value), onKeyDown: submitOnShortcut(sendRetest),
          })), models?.unsupported ? h('div', { className: 'dsh-fm-sub' }, t('noRouting')) : h(ModelPicker, {
            stage: { title: '' }, label: t('retestModel'), route: retestRoute, models, sessionId, infoFor,
            disabled: busy, onChange: setRetestRoute, onNeedInfo: needInfo,
          }), action(t('retest'), sendRetest, { primary: true, disabled: !extraChecks.trim() })) : null,
        !handled && !readOnly && (mode === 'rework' || mode === 'replan') ? h('div', { className: 'dsh-fm-section' },
          h('div', { className: 'dsh-fm-sub' }, t(mode === 'replan' ? 'replanSummaryHint' : 'reworkHint')),
          mode === 'rework' ? h('fieldset', null, h('legend', null, t('reworkStages')),
            ...selected.map(stage => h('label', { key: stage.id, className: 'dsh-fm-actions' }, h('input', {
              type: 'checkbox', checked: requested.includes(stage.id), disabled: busy, onChange: event => {
                const checked = event.target.checked
                setReworkIds(ids => checked ? [...ids, stage.id] : ids.filter(id => id !== stage.id))
              },
            }), stage.title))) : null,
          affected.length > 0 && mode === 'rework' ? h('div', { className: 'dsh-fm-sub' }, fmt(t('reworkAlso'), { stages: affected.map(stage => stage.title).join(', ') })) : null,
          h('label', { className: 'dsh-fm-label' }, t(mode === 'replan' ? 'replanNote' : 'reworkNote'), h('textarea', {
            className: 'dsh-fm-textarea', value: reworkNote, maxLength: reworkNoteMax, disabled: busy,
            'aria-label': t(mode === 'replan' ? 'replanNote' : 'reworkNote'),
            placeholder: t(mode === 'replan' ? 'replanPlaceholder' : 'reworkPlaceholder'), autoFocus: true,
            onChange: event => setReworkNote(event.target.value), onKeyDown: submitOnShortcut(sendRework),
          })), action(t(mode === 'replan' ? 'requestReplan' : 'startRework'), sendRework, { primary: true, disabled: !reworkNote.trim() || missingSelection })) : null,
        forge.artifacts?.error ? h(Artifacts, { artifacts: { error: forge.artifacts.error }, t }) : null,
        compact ? h('div', { className: 'dsh-fm-actions' }, action(t('loadHistory'), async () => {
          setBusy(true); setError('')
          try { await loadFull() } catch (failure) { setError(String(failure?.message ?? failure)) } finally { setBusy(false) }
        })) : null,
        h('details', { open: detailsOpen, onToggle: event => setDetailsOpen(event.currentTarget.open) },
          h('summary', { className: 'dsh-fm-meta' }, t('summaryDetails')),
          summary.source === 'host' ? h('div', { className: 'dsh-fm-sub' }, t('summaryHost')) : null,
          detailsOpen && summary.commentary ? h(Markdown, { text: summary.commentary, t }) : null,
          detailsOpen && list(summary.resolvedNotes).length > 0 ? h('section', null,
            h('div', { className: 'dsh-fm-label' }, t('resolvedNotes')), markdownItems(summary.resolvedNotes)) : null,
          forge.artifacts?.directory ? h(Artifacts, { artifacts: { directory: forge.artifacts.directory }, t }) : null,
          h('div', { className: 'dsh-fm-actions' },
            action(t('copySummary'), () => copy(summaryMarkdown(summary, t, false)), { disabled: compact }),
            action(t('copyPr'), () => copy(summaryMarkdown(summary, t, true)), { disabled: compact }),
            forge.artifacts?.directory ? action(t('copyPath'), () => copy(forge.artifacts.directory)) : null,
            copied ? h('span', { role: 'status' }, t('copied')) : null,
            canSaveTemplate && !templateSaved ? action(t('saveTemplate'), () => setTemplateOpen(open => !open)) : null),
          templateSaved ? h('div', { className: 'dsh-fm-ok', role: 'status' }, t('templateSaved')) : null,
          canSaveTemplate && templateOpen ? h('div', { className: 'dsh-fm-actions' },
            h('label', { className: 'dsh-fm-label' }, t('templateName'), h('input', {
              type: 'text', value: templateName, maxLength: 80, autoFocus: true, className: 'dsh-fm-input dsh-fm-input-path',
              'aria-label': t('templateName'), onChange: event => setTemplateName(event.target.value), onKeyDown: submitOnShortcut(saveTemplate),
            })), action(t('presetSave'), saveTemplate, { disabled: !validTemplateName })) : null),
        error ? h('div', { className: 'dsh-fm-error', role: 'alert' }, error) : null)
    }

    function CommandRow(props) {
      const t = props.t
      const node = props.node ?? {}
      const args = String(node.args ?? '').trim()
      const informational = ['help', 'status', 'doctor', 'wake', 'export', 'queue', 'replan', 'accept', 'retest', 'rework', 'retry', 'skip', 'continue', 'stop', 'accept-model', 'retry-model'].includes(args.split(/\s+/)[0])
      const isOff = args === 'off'
      const outcome = node.outcome ?? null
      const failed = outcome?.kind === 'error'
      // One-shot close: the button disappears on the first click (the local
      // session only exists once), and a failed /forge off brings it back.
      const [closed, setClosed] = useState(false)
      const inFlight = useRef(false)
      // A historical "opened" row (the mode has since been switched off) must
      // not offer to close it again. Guard the hook so older/embedded hosts
      // without the projection hook keep the previous behaviour.
      const forge = typeof props.useProjection === 'function' ? props.useProjection('forge') : undefined
      if (/^use(?:\s|$)/.test(args)) {
        const commandId = node.commandId ?? node.id
        const plan = forge?.plan
        if (!failed && commandId && plan?.template && plan.callId === commandId) {
          const summary = forge.summary
          const readOnly = forge.active !== true
          return h('div', { className: 'dsh-fm-transcript' }, h(Styles),
            readOnly ? h(PlanSnapshot, { plan, t, artifacts: forge.artifacts }) : h(PlanCard, { ...props, callId: commandId, forgeView: forge }),
            summary?.callId && !Number.isSafeInteger(summary.turn) && summary.planId === plan.planId
              ? h(SummaryCard, { ...props, callId: summary.callId, forgeView: forge, readOnly }) : null)
        }
        return h('div', { className: failed ? 'dsh-fm-command dsh-fm-error' : 'dsh-fm-command' }, h(Styles), h(Badge), outcome?.text ?? t('planHistory'))
      }
      if (informational) return h('div', { className: 'dsh-fm-card', 'data-tone': failed ? 'error' : undefined },
        h(Styles),
        h('div', { className: 'dsh-fm-head' }, h(Badge), h('span', { className: 'dsh-fm-title' }, `Forge · ${args}`)),
        h('pre', { className: failed ? 'dsh-fm-error dsh-fm-mono' : 'dsh-fm-sub dsh-fm-mono',
          style: { whiteSpace: 'pre-wrap', overflowWrap: 'anywhere', margin: 0 } }, outcome?.text ?? t('unavailable')))
      const showClose = !isOff && !closed && (forge === undefined ? true : forge?.active === true)
      return h('div', { className: 'dsh-fm-command', 'data-tone': failed ? 'error' : undefined },
        h(Styles), h(Badge),
        h('span', { className: 'dsh-fm-title' }, failed ? t('commandError') : isOff ? t('commandOff') : t('commandOn')),
        h('span', { className: 'dsh-fm-sub' },
          failed ? (outcome.text ?? t('commandError')) : isOff ? '' : args ? outcome?.text || args : t('guideNext')),
        h('span', { className: 'dsh-fm-spacer' }),
        showClose
          ? h('button', {
              type: 'button', className: 'dsh-fm-btn ghost',
              onClick: async () => {
                if (inFlight.current) return
                inFlight.current = true
                setClosed(true)
                const failure = await runCommand(props.sessionId, '/forge off')
                if (failure !== null) {
                  inFlight.current = false
                  setClosed(false)
                  console.warn('[forge-mode] close command failed', failure)
                }
              },
            }, t('close'))
          : null)
    }

    function ModeToggle(props) {
      const addressedChild = props.useSession(snapshot => snapshot.subagent !== null)
      const listedChild = props.useSessions(state => state.byId?.[props.sessionId]?.origin === 'subagent')
      if (addressedChild || listedChild) return null
      return h(RootModeToggle, props)
    }

    function RootModeToggle(props) {
      const t = props.t
      const forge = props.useProjection('forge')
      const plan = forge?.plan ?? null
      const stageRows = list(plan?.confirmed?.stages).filter(stage => stage.selected === true)
      const statuses = stageRows.map(stage => effectiveStatus(plan.confirmed, forge.runs ?? {}, stage.id))
      const attention = statuses.filter(status => ['failed', 'blocked', 'interrupted', 'waiting_model', 'needs_attention'].includes(status)).length
      const finished = statuses.filter(status => ['completed', 'skipped'].includes(status)).length
      const hint = !forge?.active ? '' : forge.summary && !forge.decided ? t('summaryNeedsReview')
        : plan && !plan.closed && plan.confirmed === null ? t('planNeedsReview')
          : attention ? fmt(t('actionNeeded'), { n: attention }) : ''
      const progress = forge?.active && plan && !plan.closed && statuses.length ? fmt(t('smallProgress'), { finished, total: statuses.length }) : ''
      const [pending, setPending] = useState(false)
      if (!forge) return null
      // The switch is locked while a plan is in play: waiting for confirmation
      // (proposed, not confirmed), executing, or waiting for the summary
      // decision. A closed plan (cancelled / off / rework / decided) unlocks it.
      const confirmed = plan?.confirmed ?? null
      const awaitingDecision = confirmed !== null && forge.summary !== null && forge.decided === null
      const open = plan !== null && plan.closed !== true
        && (confirmed === null || forge.summary === null || awaitingDecision)
      // A retest round runs after the summary exists, so `open` is false — but
      // subagents are running again and the mode must not be switched under
      // them. Only locks while the mode is on: after /forge off the switch
      // has to become usable again.
      const retestRunning = confirmed !== null && forge.active === true
        && confirmed.stages.some(stage => stage.selected === true
          && (forge.runs?.[stage.id]?.status === 'running'
            || (forge.decided?.decision === 'retest' && forge.runs?.[stage.id]?.status !== 'completed'
              && forge.runs?.[stage.id]?.status !== 'skipped')))
      // With the mode off nothing may keep the switch locked: the user has to
      // be able to turn Forge back on from the menu.
      const busy = forge.active === true && (open || retestRunning)
      const select = async enabled => {
        if (busy) {
          props.reportFailure(t('busy'))
          return
        }
        props.dismiss()
        setPending(true)
        const failure = await props.toggle(enabled)
        if (failure !== null) props.reportFailure(failure)
        setPending(false)
      }
      const menuRow = h('div', { className: 'dsh-fm-menu-row' },
        // The <style> is global, so it works even inside the menu's portal.
        h(Styles),
        h('span', { className: 'dsh-fm-menu-label' },
          h('span', null, t('modeLabel')),
          h(Tooltip, {
            label: busy ? t('busy') : t('modeHint'),
            side: 'top',
            delayMs: 300,
            maxWidth: 300,
            portal: true,
            openOnClick: true,
          }, h(Button, {
            variant: 'ghost',
            size: 'sm',
            className: 'dsh-fm-menu-info',
            'aria-label': t('modeLabel'),
          }, h(IconInfoOutlineRegular, { size: 11, 'aria-hidden': true })))),
        h(Switch, {
          className: 'dsh-fm-menu-switch',
          checked: forge.active === true,
          disabled: pending || busy || props.locked === true,
          label: t('modeLabel'),
          onChange: select,
        }))
      return hint || progress ? h('div', null, menuRow, h('div', { className: 'dsh-fm-sub', role: 'status' }, [progress, hint].filter(Boolean).join(' · '))) : menuRow
    }

    function PresetSetting({ t, label, route, disabled, onSave }) {
      const [provider, setProvider] = useState(route?.provider ?? '')
      const [model, setModel] = useState(route?.model ?? '')
      const [effort, setEffort] = useState(route?.reasoningEffort ?? '')
      const submit = () => {
        if (disabled || !provider.trim() || !model.trim()) return
        onSave({ provider: provider.trim(), model: model.trim(), ...(effort.trim() ? { reasoningEffort: effort.trim() } : {}) })
      }
      const field = (key, value, change) => h('label', { className: 'dsh-fm-stage-main' }, t(key), h('input', {
        className: 'dsh-fm-input dsh-fm-input-path', type: 'text', value, disabled, maxLength: 200,
        'aria-label': label + ' · ' + t(key), onChange: event => change(event.target.value), onKeyDown: submitOnShortcut(submit),
      }))
      return h('fieldset', { className: 'dsh-fm-section' }, h('legend', null, label),
        h('div', { className: 'dsh-fm-actions' }, field('presetProvider', provider, setProvider), field('presetModel', model, setModel), field('presetEffort', effort, setEffort)),
        h('div', { className: 'dsh-fm-actions' },
          h(Button, { type: 'button', variant: 'primary', size: 'sm', disabled: disabled || !provider.trim() || !model.trim(), onClick: submit }, t('presetSave')),
          h(Button, { type: 'button', variant: 'ghost', size: 'sm', disabled: disabled || !route, onClick: () => onSave(null) }, t('presetClear'))))
    }

    function SettingsPage() {
      const t = rt.t
      const [config, setConfig] = useState(null)
      const [health, setHealth] = useState(null)
      const [error, setError] = useState('')
      const [busy, setBusy] = useState(false)
      const request = useRef(0)
      const mounted = useRef(true)

      const load = () => {
        const version = ++request.current
        const current = () => mounted.current && request.current === version
        rpc('config')
          .then(value => { if (current()) { setConfig(value); setError(''); setBusy(false) } })
          .catch(failure => { if (current()) { setError(String(failure?.message ?? failure)); setBusy(false) } })
        rpc('health').then(value => { if (current()) setHealth(value) }).catch(() => undefined)
      }
      useEffect(() => {
        mounted.current = true
        load()
        return () => { mounted.current = false; request.current++ }
      }, [])

      const update = (patch, optimistic = true) => {
        const version = ++request.current
        const current = () => mounted.current && request.current === version
        if (optimistic) setConfig(previous => ({ ...(previous ?? {}), ...patch }))
        setBusy(true)
        rpc('updateConfig', patch)
          .then(value => { if (current()) { setConfig(value); setError('') } })
          .catch(failure => { if (current()) setError(String(failure?.message ?? failure)) })
          .finally(() => { if (current()) setBusy(false) })
      }

      if (config === null) {
        return h('div', { className: 'dsh-fm-page' },
          h(Styles),
          h('h2', null, t('title')),
          h('p', { className: 'dsh-fm-sub' }, t('description')),
          error !== '' ? h('div', { className: 'dsh-fm-error' }, error) : null)
      }

      const numberRow = (label, key, min, max) => h('div', { className: 'dsh-fm-row' },
        h('span', { className: 'dsh-fm-row-label' }, label),
        h('input', {
          className: 'dsh-fm-input',
          type: 'number',
          min,
          max,
          value: config[key],
          disabled: busy,
          'aria-label': label,
          onChange: event => update({ [key]: Number(event.target.value) }),
        }))

      return h('div', { className: 'dsh-fm-page' },
        h(Styles),
        h('h2', null, t('title')),
        h('p', { className: 'dsh-fm-sub' }, t('description')),
        h('div', { className: 'dsh-fm-group' },
          h('div', { className: 'dsh-fm-group-title' }, t('sectionBehavior')),
          h('div', { className: 'dsh-fm-row' },
            h('span', { className: 'dsh-fm-row-label' }, t('enabled')),
            h(Switch, { checked: config.enabled === true, label: t('enabled'), disabled: busy,
              onChange: checked => update({ enabled: checked }) })),
          h('div', { className: 'dsh-fm-row' },
            h('span', { className: 'dsh-fm-row-label' }, t('provider')),
            h('select', {
              className: 'dsh-fm-select',
              value: config.provider,
              disabled: busy, 'aria-label': t('provider'),
              onChange: event => update({ provider: event.target.value }),
            },
              h('option', { value: 'spawn' }, t('spawn')),
              h('option', { value: 'fork' }, t('fork')))),
          numberRow(t('maxParallel'), 'maxParallel', 1, 8),
          numberRow(t('maxStages'), 'maxStages', 2, 12),
          h('div', { className: 'dsh-fm-row' },
            h('span', { className: 'dsh-fm-row-label' }, t('autoRetry')),
            h(Switch, { checked: config.autoRetry !== false, label: t('autoRetry'),
              disabled: busy, onChange: checked => update({ autoRetry: checked }) })),
          h('div', { className: 'dsh-fm-sub' }, t('autoRetryHint')),
          h('div', { className: 'dsh-fm-row' },
            h('span', { className: 'dsh-fm-row-label' }, t('gateChecks')),
            h(Switch, { checked: config.gateOnFailedChecks === true, label: t('gateChecks'), disabled: busy,
              onChange: checked => update({ gateOnFailedChecks: checked }, false) })),
          h('div', { className: 'dsh-fm-sub' }, t('gateChecksHint')),
          numberRow(t('maxRetries'), 'maxRetries', 0, 5),
          h('div', { className: 'dsh-fm-sub' }, t('retryBudgetHint')),
          numberRow(t('planIdle'), 'planIdleMinutes', 5, 1440)),
        h('div', { className: 'dsh-fm-group' },
          h('div', { className: 'dsh-fm-group-title' }, t('presetLabel')),
          ...MODEL_PRESETS.map(([name, label]) => h(PresetSetting, {
            key: name + ':' + JSON.stringify(config.presets?.[name] ?? null), t, label: t(label), route: config.presets?.[name], disabled: busy,
            onSave: route => update({ presets: { [name]: route } }, false),
          }))),
        h('div', { className: 'dsh-fm-group' },
          h('div', { className: 'dsh-fm-row' },
            h('span', { className: 'dsh-fm-row-label' }, t('artifactsEnabled')),
            h(Switch, { checked: config.artifacts?.enabled === true, label: t('artifactsEnabled'), disabled: busy,
              onChange: checked => update({ artifacts: { ...config.artifacts, enabled: checked } }) })),
          h('div', { className: 'dsh-fm-row dsh-fm-row-path' },
            h('span', { className: 'dsh-fm-row-label' }, t('artifactsDir')),
            h('input', { key: config.artifacts?.dir ?? 'docs/forge-runs', className: 'dsh-fm-input dsh-fm-input-path', type: 'text',
              defaultValue: config.artifacts?.dir ?? 'docs/forge-runs', disabled: busy, 'aria-label': t('artifactsDir'),
              onBlur: event => { if (event.target.value !== (config.artifacts?.dir ?? 'docs/forge-runs')) update({ artifacts: { ...config.artifacts, dir: event.target.value } }, false) },
            }))),
        h('div', { className: 'dsh-fm-group' },
          h('div', { className: 'dsh-fm-group-title' }, t('sectionDiagnostics')),
          h('div', { className: 'dsh-fm-row' },
            h('span', { className: 'dsh-fm-row-label' }, t('rpcMode')),
            h('span', { className: 'dsh-fm-value' }, t(rt.rpcMode === 'typert' ? 'typedConnection' : 'localConnection'))),
          h('div', { className: 'dsh-fm-row' },
            h('span', { className: 'dsh-fm-row-label' }, t('health')),
            h('span', { className: 'dsh-fm-value' },
              health === null
                ? t('unavailable')
                : `${t('subagents')}: ${health.subagents ? '✓' : '×'} · ${t('llm')}: ${health.llm ? '✓' : '×'} · ${t('userQuestions')}: ${health.userQuestions ? '✓' : '×'} · ${t('clients')}: ${health.clients}`)),
          h('div', { className: 'dsh-fm-row' },
            h('span', { className: 'dsh-fm-row-label' }, t('configPath')),
            h('span', { className: 'dsh-fm-mono' }, String(config.configPath ?? ''))),
          config.configError ? h('div', { className: 'dsh-fm-warn' }, String(config.configError)) : null,
          list(health?.warnings).length ? h('div', { className: 'dsh-fm-warn' }, `${t('diagnosticWarnings')}: `, list(health.warnings).map(String).join('\n')) : null,
          h('div', { className: 'dsh-fm-actions' },
            h('button', { type: 'button', className: 'dsh-fm-btn', onClick: load, disabled: busy }, t('refresh')),
            h('button', {
              type: 'button', className: 'dsh-fm-btn',
              disabled: busy,
              onClick: () => {
                update({ provider: 'spawn', maxParallel: 4, maxStages: 12, maxRetries: 2, autoRetry: true, gateOnFailedChecks: false, planIdleMinutes: 60, artifacts: { enabled: false, dir: 'docs/forge-runs' }, presets: { economy: null, balanced: null, quality: null } }, false)
              },
            }, t('reset'))),
          error !== '' ? h('div', { className: 'dsh-fm-error' }, `${t('saveFailed')}: ${error}`) : null))
    }

    function apply(ctx) {
      rt.ctx = ctx
      rt.disposed = false
      rt.t = ctx.locale.bind(NS)

      ctx.effect(() => ctx.locale.register(NS, { zh, en }), 'forge-mode: locale')

      ctx.inject(['uiWorkspace'], scope => {
        scope.effect(() => {
          const workspace = scope.uiWorkspace
          rt.workspace = workspace
          return () => { if (rt.workspace === workspace) rt.workspace = null }
        }, 'forge-mode: child navigation')
      })

      // Presence heartbeat: the Host uses it to decide whether the text
      // fallback (userQuestions) is needed.
      ctx.effect(() => {
        void heartbeat()
        return () => {
        rt.disposed = true
        if (rt.heartbeat !== null) clearTimeout(rt.heartbeat)
        for (const timer of rt.timers) clearTimeout(timer)
        rt.timers.clear()
        }
      }, 'forge-mode: heartbeat')

      // Slash-command executor for the menu toggle and the command row. The
      // service is captured inside an injected scope; when it is unavailable
      // `runCommand` uses POST /dsh-forge/command instead.
      ctx.inject(['remote.commands'], scope => {
        scope.effect(() => {
          rt.commands = scope.remote.commands
          return () => { if (rt.commands === scope.remote.commands) rt.commands = null }
        }, 'forge-mode: commands')
      })

      // Preferred Client -> Host transport. `$mount` installs a traced
      // `remote.forgeMode` namespace service; reading that property without an
      // injected scope throws in cordis, so the namespace is captured with
      // `ctx.inject(['remote.forgeMode'])` (the dsh-client-ui-action-cards
      // pattern). Any failure keeps the HTTP path.
      ctx.inject(['remote'], scope => {
        scope.effect(async () => {
          const disposers = []
          try {
            const unmount = await scope.remote.$mount(FORGE_REMOTE)
            disposers.push(() => unmount())
            // The namespace is a traced service registered by `$mount`. Capture
            // it in an injected scope: `await fiber` settles once the service
            // is live (immediately after a successful mount) and rejects when
            // the namespace never appears.
            const namespace = await new Promise((resolve, reject) => {
              let settled = false
              const fail = error => {
                if (settled) return
                settled = true
                reject(error instanceof Error ? error : new Error(String(error)))
              }
              const timeout = setTimeout(() => {
                rt.timers.delete(timeout)
                fail(new Error('remote.forgeMode was not mounted in time'))
              }, MOUNT_TIMEOUT_MS)
              rt.timers.add(timeout)
              scope.inject(['remote.forgeMode'], innerCtx => {
                innerCtx.effect(() => {
                  if (settled) return undefined
                  settled = true
                  clearTimeout(timeout)
                  rt.timers.delete(timeout)
                  resolve(innerCtx.remote.forgeMode)
                  return () => { if (rt.remote === innerCtx.remote.forgeMode) rt.remote = null }
                }, 'forge-mode: forgeMode namespace')
              }).then(() => undefined, fail)
            })
            rt.remote = namespace
            // Typert expects every declared position, including an omitted session id.
            const probe = await rt.remote.hello(ctx.locale.getLocale?.()?.active, undefined)
            if (probe?.ok !== true) throw new Error(probe?.error?.message ?? 'hello failed')
            rt.rpcMode = 'typert'
            rt.transport = 'typert'
            // Tell the Host which transport is live so health().rpc is truthful.
            // This method only exists on the typert surface.
            await rt.remote.transport('typert')
            console.info('[forge-mode] typert remote mounted')
          } catch (error) {
            rt.remote = null
            rt.rpcMode = 'http'
            rt.transport = 'http'
            console.warn('[forge-mode] typert mount failed; using HTTP fallback', error)
            for (const dispose of disposers.reverse()) {
              try { dispose() } catch { /* already disposed */ }
            }
            return undefined
          }
          return async () => { for (const dispose of disposers.reverse()) dispose() }
        }, 'forge-mode: remote')
      })

      const register = (label, fn) => {
        try {
          fn()
        } catch (error) {
          console.warn(`[forge-mode] slot ${label} registration failed`, error)
        }
      }

      // Inside the collapsed tool group: a one-line pointer per Forge call.
      register('tool.call.toolview', () => {
        ctx.slots.inject('tool.call.toolview', () => {
          const planRow = ctx.slots.register({
            name: 'tool.call.toolview',
            key: 'forge_propose_stages',
            locale: NS,
          }, ForgeRow)
          const summaryRow = ctx.slots.register({
            name: 'tool.call.toolview',
            key: 'forge_report_summary',
            locale: NS,
          }, ForgeRow)
          return () => {
            planRow()
            summaryRow()
          }
        })
      })

      // The interactive card, rendered outside the collapsed group.
      register('conversation.chat.turnTail/forge-mode', () => {
        ctx.slots.inject('conversation.chat.turnTail', () => ctx.slots.register({
          name: 'conversation.chat.turnTail',
          id: 'forge-mode',
          locale: NS,
        }, ForgeTail))
      })

      register('conversation.chat.commandview/forge', () => {
        ctx.slots.inject('conversation.chat.commandview', () => ctx.slots.register({
          name: 'conversation.chat.commandview',
          key: 'forge',
          locale: NS,
        }, CommandRow))
      })

      register('conversation.input.model.options/forge-mode', () => {
        ctx.slots.inject('conversation.input.model.options', () => ctx.slots.register({
          name: 'conversation.input.model.options',
          id: 'forge-mode',
          order: 110,
          locale: NS,
          inject: sessionId => ({
            toggle: async enabled => runCommand(sessionId, enabled ? '/forge' : '/forge off'),
          }),
        }, ModeToggle))
      })

      register('settings.section/forge-mode', () => {
        ctx.slots.inject('settings.section', () => ctx.slots.register({
          name: 'settings.section',
          id: 'forge-mode',
          order: 45,
          label: () => rt.t('title'),
        }, SettingsPage))
      })

      console.info('[forge-mode] client ready')
    }

    // `remote` and `remote.commands` are declared like dsh-client-ui-plan does
    // (`inject = [..., 'remote', 'remote.commands']`), so the slash-command
    // executor is reachable directly. The typert namespace itself is still
    // optional and only probed inside an injected scope.
    return {
      inject: ['slots', 'locale', 'remote', 'remote.commands'],
      apply,
      // Test hooks only (no runtime behaviour): dictionary parity and the
      // Client half of the RPC contract are verified against the Host.
      __dictionary: { zh, en },
      __remote: { package: PACKAGE, routes: REMOTE_ROUTES },
    }
  },
})
