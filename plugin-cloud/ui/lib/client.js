window.__ModuleLoader__.load({
	id: "@astronexus/dsh-plugin-ui",
	factory: (require) => {
		const module = { exports: {} };
		const exports = module.exports;
		const { jsx } = require("react/jsx-runtime");
		const { useCallback, useEffect, useRef, useState } = require("react");

		const NS = "astronexusUi";
		const WORKSPACE_PANEL_ID = "astronexus-workspace";
		const dictionaries = {
			zh: {
				"common.unknown": "未知",
				"common.unknownDevice": "未知设备",
				"common.unknownCapability": "未知能力",
				"common.unknownStatus": "未知状态",
				"common.notSpecified": "未说明",
				"common.unnamedDevice": "未命名设备",
				"common.listSeparator": "、",
				"common.cancel": "取消",
				"common.retry": "重试",
				"common.refresh": "刷新",
				"common.refreshing": "刷新中…",
				"common.loading": "加载中…",
				"common.operationFailed": "操作失败，请稍后重试。",
				"common.pleaseRetry": "请稍后重试。",
				"common.sessionExpired": "登录已失效，请重新登录后再试。",
				"common.cannotConnect": "无法连接服务器，请稍后重试。",
				"common.serverResponseInvalid": "服务器响应格式异常",
				"common.requestFailed": "请求失败（HTTP {status}）",
				"permission.kind.permanent": "永久",
				"permission.kind.single": "单次",
				"permission.kind.paragraph": "段落",
				"permission.kind.task": "本任务",
				"permission.state.active": "生效",
				"permission.state.consumed": "已使用",
				"permission.state.revoked": "已撤销",
				"permission.state.expired": "已过期",
				"permission.status.pending": "待审批",
				"permission.status.answered": "已答复",
				"permission.status.delivered": "已送达",
				"permission.status.granted": "已批准",
				"permission.status.denied": "已拒绝",
				"permission.status.expired": "已过期",
				"permission.status.cancelled": "已取消",
				"permission.status.canceled": "已取消",
				"permission.decision.grant": "批准",
				"permission.decision.deny": "拒绝",
				"permission.intent.what": "要做什么",
				"permission.intent.why": "为什么",
				"permission.intent.how": "怎么做",
				"permission.intent.risk": "风险",
				"permission.intent.fallback": "失败回退",
				"permission.intent.title": "申请目的",
				"permission.serialization.undefined": "[未定义]",
				"permission.serialization.function": "[函数]",
				"permission.serialization.unshowable": "[无法显示]",
				"permission.serialization.tooDeep": "[嵌套过深]",
				"permission.serialization.circular": "[循环引用]",
				"permission.serialization.unreadable": "[无法读取]",
				"permission.serialization.unshowableObject": "[无法显示对象]",
				"permission.serialization.truncated": "…（已截断）",
				"permission.serialization.contentTruncated": "…（内容已截断）",
				"permission.notification.title": "AstroNexus 审批",
				"permission.notification.titleWithName": "{name} 审批",
				"permission.notification.body": "设备 {device} 申请 {capability}",
				"permission.notification.bodyWithIntent": "设备 {device} 申请 {capability}：{what}",
				"permission.panel.aria": "设备权限申请",
				"permission.panel.empty": "暂无授权请求",
				"permission.notify.hint": "开启浏览器通知，有新审批时提醒。",
				"permission.notify.enable": "开启通知",
				"permission.section.pending": "设备权限申请",
				"permission.section.grants": "已授予权限",
				"permission.section.history": "请求历史",
				"permission.count.pending": "待审批 {count} 条",
				"permission.count.grants": "{count} 条",
				"permission.count.grantsWithActive": "{count} 条，生效 {active} 条",
				"permission.count.history": "{count} 条",
				"permission.pending.title": "待审批权限申请",
				"permission.history.decision": "决定：{decision}",
				"permission.meta.device": "设备",
				"permission.meta.task": "任务",
				"permission.meta.requested": "申请",
				"permission.meta.scope": "范围",
				"permission.meta.stopWhen": "停止条件",
				"permission.meta.created": "创建",
				"permission.meta.answered": "答复",
				"permission.meta.delivered": "送达",
				"permission.meta.expires": "到期",
				"permission.meta.answeredBy": "答复人",
				"permission.meta.capability": "能力",
				"permission.meta.kind": "类型",
				"permission.meta.used": "使用",
				"permission.meta.revoked": "撤销",
				"permission.meta.reason": "原因",
				"permission.action.permanent": "永久",
				"permission.action.single": "单次",
				"permission.action.paragraph": "段落",
				"permission.action.task": "本任务",
				"permission.action.deny": "不予",
				"permission.action.workspace": "加入工作区",
				"permission.action.cancelRequest": "取消请求",
				"permission.workspace.title": "加入工作区",
				"permission.workspace.workspaceLabel": "目标工作区",
				"permission.workspace.pathLabel": "目录路径",
				"permission.workspace.pathHint": "文件申请默认取其上级目录，目录搜索默认取该目录；请填写设备上的绝对路径。",
				"permission.workspace.modeLabel": "访问权限",
				"permission.workspace.mode.ro": "只读",
				"permission.workspace.mode.rw": "读写",
				"permission.workspace.nameLabel": "根目录别名（可选）",
				"permission.workspace.namePlaceholder": "例如：reports",
				"permission.workspace.hint": "加入后当前申请按本任务授权；后续任务可通过该工作区根目录访问。",
				"permission.workspace.submit": "加入并授权",
				"permission.workspace.createSubmit": "创建并加入",
				"permission.workspace.newWorkspaceLabel": "新工作区名称",
				"permission.workspace.createHint": "将新建一个空工作区并把该目录加入。",
				"permission.workspace.newOption": "＋ 新建工作区",
				"permission.paragraph.stopWhenLabel": "段落权限的停止条件（必填）",
				"permission.paragraph.placeholder": "例如：完成本次迁移后",
				"permission.paragraph.requiredHint": "为空不能提交段落授予；请填写停止条件。",
				"permission.paragraph.confirm": "确认段落",
				"permission.revoke.reasonLabel": "撤销原因",
				"permission.revoke.reasonPlaceholder": "user revoked",
				"permission.revoke.submit": "撤销授予",
				"permission.error.load": "暂时无法读取设备权限状态，正在重试。",
				"permission.error.history": "暂时无法刷新权限请求历史，正在重试。",
				"permission.error.submit": "提交失败：{message}",
				"permission.error.cancel": "取消失败：{message}",
				"permission.error.revoke": "撤销失败：{message}",
				"device.title": "设备管理",
				"device.aria": "设备管理",
				"device.subtitle": "C1 设备身份、配对码与凭据。仅 owner 可操作。",
				"device.kind.dsh": "DSH（当前 runner）",
				"device.kind.device": "旧 device 身份（兼容）",
				"device.status.active": "生效",
				"device.status.revoked": "已吊销",
				"device.source.paired": "配对",
				"device.source.static": "静态导入",
				"device.health.idle": "空闲",
				"device.health.busy": "忙碌",
				"device.enablement.enabled": "已启用",
				"device.enablement.disabled": "已禁用",
				"device.enablement.unconfigured": "未配置",
				"device.online": "在线",
				"device.offline": "离线",
				"device.health.none": "无健康上报",
				"device.health.task": "任务 {taskId}",
				"device.tokenSummary": "生效 {active} / 待轮换 {pending} / 已吊销 {revoked}",
				"device.rotation.inProgress": "轮换进行中",
				"device.rotation.requested": "已请求轮换",
				"device.rotation.notRequested": "未请求",
				"device.route.primary": "主设备",
				"device.route.advertised": "已通告",
				"device.route.notAdvertised": "未通告",
				"device.name.required": "设备名称不能为空。",
				"device.name.tooLong": "设备名称不能超过 {max} 个字符。",
				"device.id.required": "缺少设备 ID。",
				"device.route.error.400": "路由参数无效（400），请检查输入。",
				"device.route.error.403": "无权修改设备路由（仅 owner 可操作）。",
				"device.route.error.404": "设备不存在或已被移除。",
				"device.route.error.409": "路由配置冲突（409）：{message}",
				"device.route.error.409Fallback": "请检查主设备或名称设置。",
				"device.route.error.operation": "路由操作失败，请稍后重试。",
				"device.operation.unknown": "未知设备操作。",
				"device.load.error": "暂时无法读取设备列表，请稍后重试。",
				"device.load.refreshing": "正在刷新设备列表…",
				"device.load.loading": "正在加载设备列表…",
				"device.forbidden": "当前账号无权访问设备管理（仅 owner 可用）。",
				"device.empty.title": "还没有设备。",
				"device.empty.hint": "生成一次性配对码，在设备端 runner 完成配对后会出现在这里。",
				"device.meta.id": "设备 ID",
				"device.meta.source": "来源",
				"device.meta.lastSeen": "最近在线",
				"device.meta.version": "版本",
				"device.meta.health": "健康",
				"device.meta.capabilities": "已授权能力",
				"device.meta.declared": "声明能力",
				"device.meta.routeProvider": "路由 Provider",
				"device.meta.routeTool": "路由工具",
				"device.meta.routeRequires": "路由依赖能力",
				"device.meta.routeOnline": "路由在线",
				"device.meta.tokens": "凭据",
				"device.meta.rotation": "轮换",
				"device.meta.created": "创建",
				"device.meta.revokedAt": "吊销时间",
				"device.meta.revokeReason": "吊销原因",
				"device.rotation.withTime": "{state}（{time}）",
				"device.name.placeholder": "设备名称",
				"device.name.aria": "新设备名称",
				"device.action.save": "保存名称",
				"device.action.saving": "保存中…",
				"device.action.rename": "重命名",
				"device.action.setPrimary": "设为主设备",
				"device.action.enableRoute": "启用路由",
				"device.action.disableRoute": "禁用路由",
				"device.action.clearOverride": "清除覆盖",
				"device.action.rotate": "轮换凭据",
				"device.action.revoke": "吊销",
				"device.action.delete": "删除",
				"device.action.submitting": "提交中…",
				"device.confirm.revoke.label": "确认吊销设备",
				"device.confirm.revoke.title": "确认吊销该设备？",
				"device.confirm.revoke.hint": "吊销后，该设备的现有凭据会被拒绝，该设备待处理的权限审批也会受到影响。此操作不可撤销，只能重新配对或重新导入。",
				"device.confirm.revoke.button": "确认吊销",
				"device.confirm.delete.label": "确认删除设备",
				"device.confirm.delete.title": "确认删除该设备？",
				"device.confirm.delete.hint": "删除后设备会从设备列表、路由和管理范围中消失，token、配对码和路由一并删除；UUID 会保留，但不会再分配给其他设备。",
				"device.confirm.delete.button": "确认删除",
				"device.confirm.rotate.label": "确认轮换凭据",
				"device.confirm.rotate.title": "确认请求轮换凭据？",
				"device.confirm.rotate.hint": "请求后，设备将在下次认证时领取新 token；新 token 生效后旧 token 失效。该请求本身不会立即吊销旧凭据。",
				"device.confirm.rotate.button": "确认轮换",
				"device.confirm.routeDisable.label": "确认禁用设备路由",
				"device.confirm.routeDisable.title": "确认禁用该设备的路由？",
				"device.confirm.routeDisable.hint": "禁用后该设备的路由不再通告，依赖它的 agent 将无法通过该路由调用。之后可以再次启用。",
				"device.confirm.routeDisable.button": "确认禁用",
				"device.confirm.routeClear.label": "确认清除设备路由覆盖",
				"device.confirm.routeClear.title": "确认清除该设备的路由覆盖？",
				"device.confirm.routeClear.hint": "清除后，启用状态、主设备标记、provider/tool 名称与 requires 都会恢复为系统推导的默认值，包括手动设置的启用或主设备状态。",
				"device.confirm.routeClear.button": "确认清除",
				"device.pair.title": "配对设备",
				"device.pair.hint": "生成一次性配对码，在设备端 runner 完成配对。配对码只显示一次，请勿转发或写入日志。",
				"device.pair.label": "设备名称",
				"device.pair.placeholder": "例如：书房的 Mini",
				"device.pair.advanced": "高级选项（旧身份兼容）",
				"device.pair.legacy": "使用旧 device 身份（非默认；当前 DSH runner 只公告 kind=dsh，选择后当前 runner 将无法完成配对）",
				"device.pair.generate": "生成配对码",
				"device.pair.generating": "生成中…",
				"device.pair.codeChip": "一次性配对码",
				"device.pair.meta.label": "设备名称",
				"device.pair.meta.expires": "过期时间",
				"device.pair.onceHint": "该配对码仅显示这一次；配对成功或过期后即失效，刷新或关闭页面后也无法再次查看。配对完成后请点击“移除显示的配对码”清除它。",
				"device.pair.remove": "移除显示的配对码",
				"device.pair.error.checkName": "请检查设备名称。",
				"device.pair.error.generate": "生成配对码失败：{message}",
				"section.devices": "设备管理",
				"section.clientGateway": "Gateway 配对",
				"section.goal": "目标",
				"goal.phase.active": "进行中",
				"goal.phase.disarmed": "待继续",
				"goal.phase.paused": "已暂停",
				"goal.phase.blocked": "受阻",
				"goal.blocked": "受阻原因：{message}",
				"goal.noObjective": "未设置目标",
				"goal.objective.aria": "目标内容",
				"goal.action.edit": "编辑",
				"goal.action.pause": "暂停",
				"goal.action.resume": "恢复",
				"goal.action.clear": "清除",
				"goal.action.save": "保存",
				"goal.action.cancel": "取消",
				"goal.error.action": "目标操作失败",
				"goal.error.unavailable": "目标服务不可用",
				"workspace.title": "AstroNexus 工作区",
				"workspace.aria": "AstroNexus 工作区",
				"workspace.subtitle": "集中查看权限使用、记忆片段、大工作区和身份域。仅 owner 可访问。",
				"workspace.nav.aria": "工作区导航",
				"workspace.detail.back": "返回列表",
				"workspace.detail.usage": "权限使用详情",
				"workspace.detail.episode": "记忆片段详情",
				"workspace.detail.workspace": "大工作区详情",
				"workspace.detail.domain": "身份域详情",
				"workspace.tab.usage": "权限使用",
				"workspace.tab.episodes": "记忆片段",
				"workspace.tab.domains": "身份域",
				"workspace.tab.devices": "设备管理",
				"workspace.tab.gateway": "Gateway 配对",
				"workspace.error.403": "当前账号无权执行此操作（仅 owner 可用）。",
				"workspace.error.404": "目标不存在或已被清理。",
				"workspace.usage.source.authorize": "授权校验",
				"workspace.usage.source.wait": "等待领取",
				"workspace.usage.source.backfill": "补录",
				"workspace.usage.error.load": "暂时无法读取权限使用记录，请稍后重试。",
				"workspace.usage.error.refreshing": "正在刷新权限使用记录…",
				"workspace.usage.forbidden": "当前账号无权访问权限账本（仅 owner 可用）。",
				"workspace.usage.noSession.title": "尚未选择会话。",
				"workspace.usage.noSession.hint": "从上方选择会话，或输入会话 ID 后查看权限使用记录。",
				"workspace.usage.loading": "正在加载权限使用记录…",
				"workspace.usage.empty.title": "该会话还没有权限使用记录。",
				"workspace.usage.empty.hint": "设备通过授权执行操作后，记录会出现在这里，并通过 SSE 实时更新。",
				"workspace.usage.session.label": "会话",
				"workspace.usage.noSessions": "当前没有可选择的会话，可在下方手动输入会话 ID。",
				"workspace.usage.manualLabel": "手动输入会话 ID",
				"workspace.usage.manualPlaceholder": "输入后按回车或点击查看",
				"workspace.usage.view": "查看",
				"workspace.usage.meta.usedAt": "使用时间",
				"workspace.usage.meta.device": "设备",
				"workspace.usage.meta.grant": "授权",
				"workspace.usage.meta.request": "申请",
				"workspace.usage.meta.task": "任务",
				"workspace.usage.meta.call": "调用",
				"workspace.usage.meta.clientRequest": "客户端请求",
				"workspace.usage.meta.scope": "范围",
				"workspace.usage.meta.stopWhen": "停止条件",
				"workspace.usage.meta.grantedBy": "批准人",
				"workspace.usage.meta.approval": "审批",
				"workspace.usage.meta.usageId": "记录",
				"workspace.episode.error.load": "暂时无法读取记忆片段，请稍后重试。",
				"workspace.episode.error.refreshing": "正在刷新记忆片段…",
				"workspace.episode.error.loading": "正在加载记忆片段…",
				"workspace.episode.forbidden": "当前账号无权访问记忆片段（仅 owner 可用）。",
				"workspace.episode.empty.title": "还没有记忆片段。",
				"workspace.episode.empty.hint": "会话轮次结束后，片段会出现在这里；已遗忘的片段以墓碑形式保留。",
				"workspace.episode.hint": "最新的记忆片段排在最前；已遗忘的片段只保留墓碑元数据。",
				"workspace.episode.loadMore": "加载更多",
				"workspace.episode.loadingMore": "正在加载更早的记忆片段…",
				"workspace.episode.loadMoreError": "加载更多记忆片段失败，请稍后重试。",
				"workspace.episode.forgetReasonTooLong": "遗忘原因不能超过 {max} 个字符。",
				"workspace.episode.alreadyForgotten": "该记忆片段已经被遗忘，列表已刷新。",
				"workspace.episode.forgetError": "遗忘记忆片段失败，请稍后重试。",
				"workspace.episode.title.session": "会话 {sessionId}",
				"workspace.episode.title.sessionTurn": "会话 {sessionId} · 第 {turn} 轮",
				"workspace.episode.title.fallback": "记忆片段",
				"workspace.episode.meta.source": "来源",
				"workspace.episode.meta.project": "项目",
				"workspace.episode.meta.visibility": "可见性",
				"workspace.episode.meta.started": "开始",
				"workspace.episode.meta.ended": "结束",
				"workspace.episode.meta.reflection": "反思",
				"workspace.episode.meta.reflectedAt": "反思时间",
				"workspace.episode.meta.attempts": "尝试",
				"workspace.episode.meta.endReason": "结束原因",
				"workspace.episode.meta.tools": "工具结果",
				"workspace.episode.meta.messages": "对话消息",
				"workspace.episode.meta.forgottenAt": "遗忘时间",
				"workspace.episode.meta.forgottenReason": "遗忘原因",
				"workspace.episode.projectUnspecified": "未指定",
				"workspace.episode.tombstone": "该记忆片段已遗忘，对话内容已清除，仅保留墓碑元数据。",
				"workspace.episode.noTranscript": "没有可展示的对话内容。",
				"workspace.episode.confirm.text": "遗忘后该片段的对话内容会被清除，只保留墓碑元数据，且无法恢复。",
				"workspace.episode.reasonLabel": "原因（可选）",
				"workspace.episode.reasonPlaceholder": "例如：不再需要这段记忆",
				"workspace.episode.forgetBusy": "遗忘中…",
				"workspace.episode.confirmForget": "确认遗忘",
				"workspace.episode.forget": "遗忘",
				"workspace.episode.role.assistant": "助手",
				"workspace.episode.role.user": "用户",
				"workspace.episode.transcriptLine": "{role}：{text}",
				"workspace.episode.reflected": "已反思",
				"workspace.episode.notReflected": "未反思",
				"workspace.episode.lifecycle.active": "生效",
				"workspace.episode.lifecycle.soft_deleted": "已遗忘",
				"workspace.episode.source.human": "人工",
				"workspace.episode.source.goal": "目标",
				"workspace.episode.source.schedule": "计划",
				"workspace.episode.source.system": "系统",
				"workspace.episode.source.tool-result": "工具结果",
				"workspace.episode.source.unknown": "未知",
				"workspace.episode.visibility.private": "私有",
				"workspace.episode.visibility.project": "项目",
				"workspace.episode.visibility.global": "全局",
				"workspace.filter.domain.label": "身份域",
				"workspace.filter.allDomains": "全部身份域",
				"workspace.domains.hint": "身份域由 owner 管理；点击一行查看或编辑。",
				"workspace.domains.count": "共 {count} 个身份域",
				"workspace.domains.loading": "正在加载身份域…",
				"workspace.domains.error.refreshing": "正在刷新身份域…",
				"workspace.domains.error.load": "暂时无法读取身份域配置，请稍后重试。",
				"workspace.domains.forbidden": "当前账号无权访问身份域配置（仅 owner 可用）。",
				"workspace.domains.empty.title": "尚未配置身份域。",
				"workspace.domains.empty.hint": "内置 default 域会始终存在；点击“新建身份域”添加。",
				"workspace.domains.defaultChip": "默认域",
				"workspace.domains.archivedChip": "已归档",
				"workspace.domains.archivedHint": "已归档的域不能新建会话。",
				"workspace.domains.newSession": "在该域新建会话",
				"workspace.domains.newSessionBusy": "正在新建会话…",
				"workspace.domains.createdSession": "已创建会话：{sessionId}",
				"workspace.domains.newSessionError": "新建会话失败，请稍后重试。",
				"workspace.domains.error.archived": "该身份域已归档，不能新建会话。",
				"workspace.domains.error.unknown": "身份域不存在，请刷新后重试。",
				"workspace.domains.error.unavailable": "会话创建服务暂不可用，请稍后重试。",
				"workspace.domains.error.missingId": "缺少身份域 ID。",
				"workspace.domains.error.invalidResponse": "服务器未返回会话 ID。",
				"workspace.domains.cwdLabel": "工作目录（可选）",
				"workspace.domains.cwdPlaceholder": "例如 /home/polaris/project",
				"workspace.domains.meta.id": "ID",
				"workspace.domains.meta.description": "描述",
				"workspace.domains.meta.tools": "工具限制",
				"workspace.domains.meta.autoMemory": "自动记忆",
				"workspace.domains.meta.archived": "归档",
				"workspace.domains.value.unset": "未设置",
				"workspace.domains.value.enabled": "开启",
				"workspace.domains.value.disabled": "关闭",
				"workspace.domains.tools.allow": "允许",
				"workspace.domains.tools.deny": "禁止",
				"workspace.domains.action.create": "新建身份域",
				"workspace.domains.action.edit": "编辑",
				"workspace.domains.action.archive": "归档",
				"workspace.domains.action.unarchive": "取消归档",
				"workspace.domains.action.archiving": "处理中…",
				"workspace.domains.defaultReadonly": "内置默认域不可编辑或归档。",
				"workspace.domains.editor.create": "新建身份域",
				"workspace.domains.editor.edit": "编辑身份域",
				"workspace.domains.form.id": "ID",
				"workspace.domains.form.idHint": "小写字母、数字、点、下划线或连字符；创建后不可修改。",
				"workspace.domains.form.label": "名称",
				"workspace.domains.form.description": "描述",
				"workspace.domains.form.allow": "允许工具（逗号分隔）",
				"workspace.domains.form.deny": "禁止工具（逗号分隔）",
				"workspace.domains.form.autoMemory": "自动记忆",
				"workspace.domains.form.toolsHint": "只填身份域工具；工作区工具和共享工具由大工作区或会话模式管理。",
				"workspace.domains.form.required": "ID 和名称是必填项。",
				"workspace.domains.form.save": "保存",
				"workspace.domains.form.saving": "保存中…",
				"workspace.domains.form.cancel": "取消",
				"workspace.domains.form.error.create": "新建身份域失败。",
				"workspace.domains.form.error.update": "保存身份域失败。",
				"workspace.domains.error.archive": "归档操作失败。",
				"workspace.big.tab": "大工作区",
				"workspace.big.hint": "大工作区决定目录、设备、本地工具和权限上限；会话创建后绑定不可更改。",
				"workspace.big.count": "共 {count} 个大工作区",
				"workspace.big.rootCount": "{count} 个目录",
				"workspace.big.summary.preset": "权限 {value}",
				"workspace.big.summary.approval": "审批 {value}",
				"workspace.big.loading": "正在加载大工作区…",
				"workspace.big.error.load": "暂时无法读取大工作区配置，请稍后重试。",
				"workspace.big.forbidden": "当前账号无权访问大工作区配置（仅 owner 可用）。",
				"workspace.big.defaultError": "默认工作区不可用：{message}",
				"workspace.big.empty.title": "尚未配置大工作区。",
				"workspace.big.empty.hint": "请创建至少一个大工作区，或让部署以 bootstrapDefaultWorkspace 启动。",
				"workspace.big.create.title": "新建大工作区",
				"workspace.big.create.collapse": "收起",
				"workspace.big.create.name": "名称",
				"workspace.big.create.cloudRoots": "云端目录",
				"workspace.big.create.chooseCloudRoot": "选择目录",
				"workspace.big.create.cloudRootEmpty": "未选择云端目录",
				"workspace.big.create.cloudRootHint": "必须位于默认会话目录基目录内：{path}",
				"workspace.big.create.cloudRootHintGeneric": "必须位于默认会话目录基目录内。",
				"workspace.big.create.directoryUnavailable": "目录选择器不可用。",
				"workspace.big.create.submit": "创建",
				"workspace.big.create.busy": "正在创建…",
				"workspace.big.error.required": "名称和至少一个云端目录是必填项。",
				"workspace.big.error.cloudRootOutside": "云端目录必须位于默认会话目录基目录内：{path}",
				"workspace.big.error.create": "创建大工作区失败。",
				"workspace.big.error.save": "保存大工作区策略失败。",
				"workspace.big.error.archive": "归档操作失败。",
				"workspace.big.error.root": "目录操作失败。",
				"workspace.big.defaultChip": "默认工作区",
				"workspace.big.archivedChip": "已归档",
				"workspace.big.meta.id": "ID",
				"workspace.big.meta.cloudRoots": "云端目录",
				"workspace.big.meta.roots": "设备目录",
				"workspace.big.meta.tools": "工具限制",
				"workspace.big.meta.permissionPreset": "权限上限",
				"workspace.big.meta.approvalPolicy": "审批策略",
				"workspace.big.meta.network": "网络",
				"workspace.big.meta.keyIssue": "临时密钥",
				"workspace.big.meta.bindings": "绑定（会话/调度）",
				"workspace.big.action.archive": "归档",
				"workspace.big.action.unarchive": "取消归档",
				"workspace.big.action.edit": "编辑策略",
				"workspace.big.action.addRoot": "添加设备目录",
				"workspace.big.action.remove": "移除",
				"workspace.big.action.save": "保存",
				"workspace.big.action.cancel": "取消",
				"workspace.big.root.device": "设备",
				"workspace.big.root.deviceEmpty": "暂无可用设备，请先在“设置 → 设备管理”中配对设备。",
				"workspace.big.root.path": "目录路径",
				"workspace.big.root.name": "别名（可选）",
				"workspace.big.root.role": "角色",
				"workspace.big.root.mode": "访问",
				"workspace.big.policy.permissionPreset": "权限上限（留空为不设）",
				"workspace.big.policy.approvalPolicy": "审批策略",
				"workspace.big.policy.network": "网络",
				"workspace.big.policy.keyIssue": "临时密钥",
				"workspace.big.policy.allow": "允许工具（逗号分隔）",
				"workspace.big.policy.deny": "禁止工具（逗号分隔）",
				"workspace.big.value.unset": "未设置",
				"workspace.usage.meta.domain": "身份域",
				"workspace.episode.meta.domain": "身份域",
				"sessionDelete.label": "删除",
				"sessionDelete.failure": "删除会话失败",
				"sessionDelete.confirm": "确定要删除会话「{title}」吗？删除后无法恢复。",
				"sessionDelete.missingId": "缺少会话标识，无法删除会话。",
				"sessionDelete.active": "会话仍在运行，请先停止会话中的任务后再删除。",
				"sessionDelete.notConfirmed": "服务器未确认会话删除。",
				"section.permissions": "权限",
				"gateway.title": "Gateway 客户端与配对",
				"gateway.subtitle": "生成一次性配对码，管理已配对的独立客户端。设备与权限在“设置 → 设备管理”中管理。",
				"gateway.loading": "加载 Gateway 配对信息…",
				"gateway.load.error": "无法读取 Gateway 配对信息，请稍后重试。",
				"gateway.forbidden": "只有 owner 可以管理 Gateway 配对。",
				"gateway.unavailable": "Client Gateway 未启用或不可用。需要部署方配置 CLIENT_GATEWAY_* 后重启。",
				"gateway.gatewayUrl": "Gateway 地址",
				"gateway.ttl": "配对码有效期",
				"gateway.ttl.seconds": "{seconds} 秒",
				"gateway.createdBy": "创建方式",
				"gateway.auth.owner-secret": "owner secret",
				"gateway.auth.launch-token": "launch token",
				"gateway.auth.pairing-code": "配对码",
				"gateway.auth.dsh-owner-session": "Web UI 登录",
				"gateway.auth.owner": "owner",
				"gateway.refresh": "刷新",
				"gateway.refreshing": "刷新中…",
				"gateway.note": "设备与权限请在“设置 → 设备管理”中管理；本页不另建权限模型。",
				"gateway.pair.title": "生成配对码",
				"gateway.pair.hint": "配对码默认 300 秒内有效、仅可使用一次。请通过可信渠道交给客户端，不要写入日志。",
				"gateway.pair.label": "客户端名称（可选）",
				"gateway.pair.placeholder": "例如：我的 Android 手机",
				"gateway.pair.generate": "生成配对码",
				"gateway.pair.generating": "生成中…",
				"gateway.pair.code": "配对码",
				"gateway.pair.qr": "QR 内容",
				"gateway.pair.copy": "复制",
				"gateway.pair.copied": "已复制",
				"gateway.pair.copyFailed": "复制失败，请手动选择文本复制。",
				"gateway.pair.expires": "有效期至",
				"gateway.pair.expiresIn": "{seconds} 秒内有效",
				"gateway.pair.onceHint": "配对码和 QR 内容只在创建时显示一次；刷新或离开页面后无法再次查看。",
				"gateway.pair.remove": "移除显示的配对码",
				"gateway.pair.error.label": "客户端名称最多 {max} 个字符。",
				"gateway.pair.error.missingId": "缺少配对码标识。",
				"gateway.pair.error.generate": "生成配对码失败：{message}",
				"gateway.pairCodes.title": "配对码",
				"gateway.pairCodes.empty": "没有配对码。",
				"gateway.pairCodes.label": "名称",
				"gateway.pairCodes.created": "创建时间",
				"gateway.pairCodes.expires": "过期时间",
				"gateway.pairCodes.revoke": "撤销",
				"gateway.pairCodes.revoking": "撤销中…",
				"gateway.pairCodes.status.active": "有效",
				"gateway.pairCodes.status.used": "已使用",
				"gateway.pairCodes.status.expired": "已过期",
				"gateway.pairCodes.status.revoked": "已撤销",
				"gateway.pairCodes.status.unknown": "未知",
				"gateway.pairCodes.error.revoke": "撤销配对码失败：{message}",
				"gateway.sessions.title": "已配对客户端",
				"gateway.sessions.empty": "没有已配对的客户端。",
				"gateway.sessions.label": "名称",
				"gateway.sessions.created": "创建时间",
				"gateway.sessions.lastUsed": "最近使用",
				"gateway.sessions.expires": "过期时间",
				"gateway.sessions.revoke": "删除",
				"gateway.sessions.revokeAll": "删除全部会话",
				"gateway.sessions.confirmAll": "删除全部已配对客户端的会话？",
				"gateway.sessions.error.missingId": "缺少客户端会话标识。",
				"gateway.sessions.error.revoke": "删除客户端会话失败：{message}",
				"gateway.sessions.status.active": "有效",
				"gateway.sessions.status.expired": "已过期",
				"gateway.sessions.status.revoked": "已撤销",
				"gateway.sessions.status.unknown": "未知",
			},
			en: {
				"common.unknown": "Unknown",
				"common.unknownDevice": "Unknown device",
				"common.unknownCapability": "Unknown capability",
				"common.unknownStatus": "Unknown status",
				"common.notSpecified": "Not specified",
				"common.unnamedDevice": "Unnamed device",
				"common.listSeparator": ", ",
				"common.cancel": "Cancel",
				"common.retry": "Retry",
				"common.refresh": "Refresh",
				"common.refreshing": "Refreshing…",
				"common.loading": "Loading…",
				"common.operationFailed": "Operation failed. Try again later.",
				"common.pleaseRetry": "Try again later.",
				"common.sessionExpired": "Your session has expired. Sign in again and retry.",
				"common.cannotConnect": "Cannot reach the server. Try again later.",
				"common.serverResponseInvalid": "Unexpected server response",
				"common.requestFailed": "Request failed (HTTP {status})",
				"permission.kind.permanent": "Permanent",
				"permission.kind.single": "Once",
				"permission.kind.paragraph": "Paragraph",
				"permission.kind.task": "This task",
				"permission.state.active": "Active",
				"permission.state.consumed": "Used",
				"permission.state.revoked": "Revoked",
				"permission.state.expired": "Expired",
				"permission.status.pending": "Pending",
				"permission.status.answered": "Answered",
				"permission.status.delivered": "Delivered",
				"permission.status.granted": "Granted",
				"permission.status.denied": "Denied",
				"permission.status.expired": "Expired",
				"permission.status.cancelled": "Cancelled",
				"permission.status.canceled": "Cancelled",
				"permission.decision.grant": "Grant",
				"permission.decision.deny": "Deny",
				"permission.intent.what": "What",
				"permission.intent.why": "Why",
				"permission.intent.how": "How",
				"permission.intent.risk": "Risk",
				"permission.intent.fallback": "Fallback",
				"permission.intent.title": "Purpose",
				"permission.serialization.undefined": "[undefined]",
				"permission.serialization.function": "[function]",
				"permission.serialization.unshowable": "[not displayable]",
				"permission.serialization.tooDeep": "[nested too deeply]",
				"permission.serialization.circular": "[circular reference]",
				"permission.serialization.unreadable": "[unreadable]",
				"permission.serialization.unshowableObject": "[unable to display object]",
				"permission.serialization.truncated": "… (truncated)",
				"permission.serialization.contentTruncated": "… (content truncated)",
				"permission.notification.title": "AstroNexus approval",
				"permission.notification.titleWithName": "{name} approval",
				"permission.notification.body": "Device {device} requests {capability}",
				"permission.notification.bodyWithIntent": "Device {device} requests {capability}: {what}",
				"permission.panel.aria": "Device permission requests",
				"permission.panel.empty": "No authorization requests",
				"permission.notify.hint": "Turn on browser notifications to be alerted about new approvals.",
				"permission.notify.enable": "Enable notifications",
				"permission.section.pending": "Device permission requests",
				"permission.section.grants": "Granted permissions",
				"permission.section.history": "Request history",
				"permission.count.pending": "{count} pending",
				"permission.count.grants": "{count}",
				"permission.count.grantsWithActive": "{count} total, {active} active",
				"permission.count.history": "{count}",
				"permission.pending.title": "Pending permission request",
				"permission.history.decision": "Decision: {decision}",
				"permission.meta.device": "Device",
				"permission.meta.task": "Task",
				"permission.meta.requested": "Requested",
				"permission.meta.scope": "Scope",
				"permission.meta.stopWhen": "Stop condition",
				"permission.meta.created": "Created",
				"permission.meta.answered": "Answered",
				"permission.meta.delivered": "Delivered",
				"permission.meta.expires": "Expires",
				"permission.meta.answeredBy": "Answered by",
				"permission.meta.capability": "Capability",
				"permission.meta.kind": "Type",
				"permission.meta.used": "Used",
				"permission.meta.revoked": "Revoked",
				"permission.meta.reason": "Reason",
				"permission.action.permanent": "Permanent",
				"permission.action.single": "Once",
				"permission.action.paragraph": "Paragraph",
				"permission.action.task": "This task",
				"permission.action.deny": "Deny",
				"permission.action.workspace": "Add to workspace",
				"permission.action.cancelRequest": "Cancel request",
				"permission.workspace.title": "Add to workspace",
				"permission.workspace.workspaceLabel": "Target workspace",
				"permission.workspace.pathLabel": "Directory path",
				"permission.workspace.pathHint": "Defaults to the parent for a file request or the directory for a directory search; enter an absolute directory path on the device.",
				"permission.workspace.modeLabel": "Access",
				"permission.workspace.mode.ro": "Read-only",
				"permission.workspace.mode.rw": "Read/write",
				"permission.workspace.nameLabel": "Root alias (optional)",
				"permission.workspace.namePlaceholder": "e.g. reports",
				"permission.workspace.hint": "The current request is granted for this task; later tasks can use this workspace root.",
				"permission.workspace.submit": "Add and grant",
				"permission.workspace.createSubmit": "Create and add",
				"permission.workspace.newWorkspaceLabel": "New workspace name",
				"permission.workspace.createHint": "Creates a new empty workspace and adds this directory to it.",
				"permission.workspace.newOption": "＋ New workspace",
				"permission.paragraph.stopWhenLabel": "Stop condition for paragraph permission (required)",
				"permission.paragraph.placeholder": "For example: after this migration finishes",
				"permission.paragraph.requiredHint": "A paragraph grant needs a stop condition.",
				"permission.paragraph.confirm": "Confirm paragraph",
				"permission.revoke.reasonLabel": "Revocation reason",
				"permission.revoke.reasonPlaceholder": "user revoked",
				"permission.revoke.submit": "Revoke grant",
				"permission.error.load": "Cannot read device permission status. Retrying.",
				"permission.error.history": "Cannot refresh permission request history. Retrying.",
				"permission.error.submit": "Submission failed: {message}",
				"permission.error.cancel": "Cancellation failed: {message}",
				"permission.error.revoke": "Revocation failed: {message}",
				"device.title": "Devices",
				"device.aria": "Device management",
				"device.subtitle": "Device identities, pairing codes and credentials. Owner only.",
				"device.kind.dsh": "DSH (current runner)",
				"device.kind.device": "Legacy device identity (compatible)",
				"device.status.active": "Active",
				"device.status.revoked": "Revoked",
				"device.source.paired": "Paired",
				"device.source.static": "Static import",
				"device.health.idle": "Idle",
				"device.health.busy": "Busy",
				"device.enablement.enabled": "Enabled",
				"device.enablement.disabled": "Disabled",
				"device.enablement.unconfigured": "Not configured",
				"device.online": "Online",
				"device.offline": "Offline",
				"device.health.none": "No health report",
				"device.health.task": "Task {taskId}",
				"device.tokenSummary": "Active {active} / Pending rotation {pending} / Revoked {revoked}",
				"device.rotation.inProgress": "Rotation in progress",
				"device.rotation.requested": "Rotation requested",
				"device.rotation.notRequested": "Not requested",
				"device.route.primary": "Primary device",
				"device.route.advertised": "Advertised",
				"device.route.notAdvertised": "Not advertised",
				"device.name.required": "Device name is required.",
				"device.name.tooLong": "Device name must be {max} characters or fewer.",
				"device.id.required": "Device ID is missing.",
				"device.route.error.400": "Invalid route parameters (400). Check the input.",
				"device.route.error.403": "You cannot change device routes (owner only).",
				"device.route.error.404": "The device does not exist or was removed.",
				"device.route.error.409": "Route configuration conflict (409): {message}",
				"device.route.error.409Fallback": "Check the primary-device or name settings.",
				"device.route.error.operation": "Route operation failed. Try again later.",
				"device.operation.unknown": "Unknown device operation.",
				"device.load.error": "Cannot read the device list. Try again later.",
				"device.load.refreshing": "Refreshing the device list…",
				"device.load.loading": "Loading the device list…",
				"device.forbidden": "This account cannot access device management (owner only).",
				"device.empty.title": "No devices yet.",
				"device.empty.hint": "Generate a one-time pairing code; devices appear here after a runner pairs.",
				"device.meta.id": "Device ID",
				"device.meta.source": "Source",
				"device.meta.lastSeen": "Last seen",
				"device.meta.version": "Version",
				"device.meta.health": "Health",
				"device.meta.capabilities": "Allowed capabilities",
				"device.meta.declared": "Declared capabilities",
				"device.meta.routeProvider": "Route provider",
				"device.meta.routeTool": "Route tool",
				"device.meta.routeRequires": "Route requirements",
				"device.meta.routeOnline": "Route online",
				"device.meta.tokens": "Credentials",
				"device.meta.rotation": "Rotation",
				"device.meta.created": "Created",
				"device.meta.revokedAt": "Revoked at",
				"device.meta.revokeReason": "Revocation reason",
				"device.rotation.withTime": "{state} ({time})",
				"device.name.placeholder": "Device name",
				"device.name.aria": "New device name",
				"device.action.save": "Save name",
				"device.action.saving": "Saving…",
				"device.action.rename": "Rename",
				"device.action.setPrimary": "Set as primary",
				"device.action.enableRoute": "Enable route",
				"device.action.disableRoute": "Disable route",
				"device.action.clearOverride": "Clear override",
				"device.action.rotate": "Rotate credentials",
				"device.action.revoke": "Revoke",
				"device.action.delete": "Delete",
				"device.action.submitting": "Submitting…",
				"device.confirm.revoke.label": "Confirm device revocation",
				"device.confirm.revoke.title": "Revoke this device?",
				"device.confirm.revoke.hint": "After revocation, the device's existing credentials are rejected and its pending permission requests are affected. This cannot be undone; pair or import the device again.",
				"device.confirm.revoke.button": "Revoke device",
				"device.confirm.delete.label": "Confirm device deletion",
				"device.confirm.delete.title": "Delete this device?",
				"device.confirm.delete.hint": "Deleting removes the device from the device list, routing, and management. Its tokens, pairing codes, and route are deleted; the UUID is reserved and will not be assigned to another device.",
				"device.confirm.delete.button": "Delete device",
				"device.confirm.rotate.label": "Confirm credential rotation",
				"device.confirm.rotate.title": "Request credential rotation?",
				"device.confirm.rotate.hint": "After the request, the device receives a new token at its next authentication; the old token stops working when the new one takes effect. This request does not revoke old credentials immediately.",
				"device.confirm.rotate.button": "Request rotation",
				"device.confirm.routeDisable.label": "Confirm route disablement",
				"device.confirm.routeDisable.title": "Disable this device's route?",
				"device.confirm.routeDisable.hint": "After disablement, the device's route is no longer advertised and agents that depend on it cannot call through it. You can enable it again later.",
				"device.confirm.routeDisable.button": "Disable route",
				"device.confirm.routeClear.label": "Confirm route override removal",
				"device.confirm.routeClear.title": "Clear this device's route override?",
				"device.confirm.routeClear.hint": "After clearing, enablement, the primary flag, provider/tool names and requires return to system-derived defaults, including manual enablement or primary settings.",
				"device.confirm.routeClear.button": "Clear override",
				"device.pair.title": "Pair a device",
				"device.pair.hint": "Generate a one-time pairing code and pair it on the device runner. The code is shown only once; do not forward it or write it to logs.",
				"device.pair.label": "Device name",
				"device.pair.placeholder": "For example: Study Mini",
				"device.pair.advanced": "Advanced (legacy identity compatibility)",
				"device.pair.legacy": "Use the legacy device identity (not the default; the current DSH runner advertises kind=dsh only, so the current runner cannot pair when this is selected)",
				"device.pair.generate": "Generate pairing code",
				"device.pair.generating": "Generating…",
				"device.pair.codeChip": "One-time pairing code",
				"device.pair.meta.label": "Device name",
				"device.pair.meta.expires": "Expires",
				"device.pair.onceHint": "This pairing code is shown only once. It expires after pairing or when it times out, and you cannot view it again after refreshing or closing the page. After pairing, click “Remove displayed pairing code” to clear it.",
				"device.pair.remove": "Remove displayed pairing code",
				"device.pair.error.checkName": "Check the device name.",
				"device.pair.error.generate": "Failed to generate the pairing code: {message}",
				"section.devices": "Devices",
				"section.clientGateway": "Gateway pairing",
				"section.goal": "Goal",
				"goal.phase.active": "Active",
				"goal.phase.disarmed": "Waiting",
				"goal.phase.paused": "Paused",
				"goal.phase.blocked": "Blocked",
				"goal.blocked": "Blocked: {message}",
				"goal.noObjective": "No objective",
				"goal.objective.aria": "Goal objective",
				"goal.action.edit": "Edit",
				"goal.action.pause": "Pause",
				"goal.action.resume": "Resume",
				"goal.action.clear": "Clear",
				"goal.action.save": "Save",
				"goal.action.cancel": "Cancel",
				"goal.error.action": "Goal action failed",
				"goal.error.unavailable": "Goal service is unavailable",
				"workspace.title": "AstroNexus workspace",
				"workspace.aria": "AstroNexus workspace",
				"workspace.subtitle": "View permission usage, memory episodes, big workspaces and domains in one place. Owner only.",
				"workspace.nav.aria": "Workspace navigation",
				"workspace.detail.back": "Back to list",
				"workspace.detail.usage": "Permission usage details",
				"workspace.detail.episode": "Memory episode details",
				"workspace.detail.workspace": "Big workspace details",
				"workspace.detail.domain": "Identity domain details",
				"workspace.tab.usage": "Permission usage",
				"workspace.tab.episodes": "Memory episodes",
				"workspace.tab.domains": "Domains",
				"workspace.tab.devices": "Devices",
				"workspace.tab.gateway": "Gateway pairing",
				"workspace.error.403": "This account cannot perform this action (owner only).",
				"workspace.error.404": "The target does not exist or was removed.",
				"workspace.usage.source.authorize": "Authorization check",
				"workspace.usage.source.wait": "Awaiting claim",
				"workspace.usage.source.backfill": "Backfill",
				"workspace.usage.error.load": "Cannot read permission usage records. Try again later.",
				"workspace.usage.error.refreshing": "Refreshing permission usage records…",
				"workspace.usage.forbidden": "This account cannot access the permission ledger (owner only).",
				"workspace.usage.noSession.title": "No session selected.",
				"workspace.usage.noSession.hint": "Select a session above or enter a session ID to view permission usage.",
				"workspace.usage.loading": "Loading permission usage records…",
				"workspace.usage.empty.title": "This session has no permission usage records yet.",
				"workspace.usage.empty.hint": "Records appear here after a device performs an authorized action and update in real time over SSE.",
				"workspace.usage.session.label": "Session",
				"workspace.usage.noSessions": "No sessions are available. Enter a session ID below.",
				"workspace.usage.manualLabel": "Enter session ID",
				"workspace.usage.manualPlaceholder": "Press Enter or click View",
				"workspace.usage.view": "View",
				"workspace.usage.meta.usedAt": "Used at",
				"workspace.usage.meta.device": "Device",
				"workspace.usage.meta.grant": "Grant",
				"workspace.usage.meta.request": "Request",
				"workspace.usage.meta.task": "Task",
				"workspace.usage.meta.call": "Call",
				"workspace.usage.meta.clientRequest": "Client request",
				"workspace.usage.meta.scope": "Scope",
				"workspace.usage.meta.stopWhen": "Stop condition",
				"workspace.usage.meta.grantedBy": "Granted by",
				"workspace.usage.meta.approval": "Approval",
				"workspace.usage.meta.usageId": "Record",
				"workspace.episode.error.load": "Cannot read memory episodes. Try again later.",
				"workspace.episode.error.refreshing": "Refreshing memory episodes…",
				"workspace.episode.error.loading": "Loading memory episodes…",
				"workspace.episode.forbidden": "This account cannot access memory episodes (owner only).",
				"workspace.episode.empty.title": "No memory episodes yet.",
				"workspace.episode.empty.hint": "Episodes appear here after a session turn ends; forgotten episodes remain as tombstones.",
				"workspace.episode.hint": "Newest memory episodes appear first; forgotten episodes keep only tombstone metadata.",
				"workspace.episode.loadMore": "Load more",
				"workspace.episode.loadingMore": "Loading older memory episodes…",
				"workspace.episode.loadMoreError": "Failed to load more memory episodes. Try again later.",
				"workspace.episode.forgetReasonTooLong": "The forget reason must be {max} characters or fewer.",
				"workspace.episode.alreadyForgotten": "This memory episode was already forgotten; the list was refreshed.",
				"workspace.episode.forgetError": "Failed to forget the memory episode. Try again later.",
				"workspace.episode.title.session": "Session {sessionId}",
				"workspace.episode.title.sessionTurn": "Session {sessionId} · Turn {turn}",
				"workspace.episode.title.fallback": "Memory episode",
				"workspace.episode.meta.source": "Source",
				"workspace.episode.meta.project": "Project",
				"workspace.episode.meta.visibility": "Visibility",
				"workspace.episode.meta.started": "Started",
				"workspace.episode.meta.ended": "Ended",
				"workspace.episode.meta.reflection": "Reflection",
				"workspace.episode.meta.reflectedAt": "Reflected at",
				"workspace.episode.meta.attempts": "Attempts",
				"workspace.episode.meta.endReason": "End reason",
				"workspace.episode.meta.tools": "Tool results",
				"workspace.episode.meta.messages": "Messages",
				"workspace.episode.meta.forgottenAt": "Forgotten at",
				"workspace.episode.meta.forgottenReason": "Forgotten reason",
				"workspace.episode.projectUnspecified": "Unspecified",
				"workspace.episode.tombstone": "This memory episode was forgotten; its transcript was cleared and only tombstone metadata remains.",
				"workspace.episode.noTranscript": "No transcript to display.",
				"workspace.episode.confirm.text": "Forgetting clears this episode's transcript, keeps only tombstone metadata, and cannot be undone.",
				"workspace.episode.reasonLabel": "Reason (optional)",
				"workspace.episode.reasonPlaceholder": "For example: no longer needed",
				"workspace.episode.forgetBusy": "Forgetting…",
				"workspace.episode.confirmForget": "Confirm forget",
				"workspace.episode.forget": "Forget",
				"workspace.episode.role.assistant": "Assistant",
				"workspace.episode.role.user": "User",
				"workspace.episode.transcriptLine": "{role}: {text}",
				"workspace.episode.reflected": "Reflected",
				"workspace.episode.notReflected": "Not reflected",
				"workspace.episode.lifecycle.active": "Active",
				"workspace.episode.lifecycle.soft_deleted": "Forgotten",
				"workspace.episode.source.human": "Human",
				"workspace.episode.source.goal": "Goal",
				"workspace.episode.source.schedule": "Schedule",
				"workspace.episode.source.system": "System",
				"workspace.episode.source.tool-result": "Tool result",
				"workspace.episode.source.unknown": "Unknown",
				"workspace.episode.visibility.private": "Private",
				"workspace.episode.visibility.project": "Project",
				"workspace.episode.visibility.global": "Global",
				"workspace.filter.domain.label": "Domain",
				"workspace.filter.allDomains": "All domains",
				"workspace.domains.hint": "Domains are managed by the owner; open a row to view or edit.",
				"workspace.domains.count": "{count} domains",
				"workspace.domains.loading": "Loading domains…",
				"workspace.domains.error.refreshing": "Refreshing domains…",
				"workspace.domains.error.load": "Cannot read domain configuration. Try again later.",
				"workspace.domains.forbidden": "This account cannot access domain configuration (owner only).",
				"workspace.domains.empty.title": "No domains configured yet.",
				"workspace.domains.empty.hint": "The built-in default domain always exists; use New domain to add more.",
				"workspace.domains.defaultChip": "Default",
				"workspace.domains.archivedChip": "Archived",
				"workspace.domains.archivedHint": "Archived domains cannot create sessions.",
				"workspace.domains.newSession": "New session in domain",
				"workspace.domains.newSessionBusy": "Creating session…",
				"workspace.domains.createdSession": "Created session: {sessionId}",
				"workspace.domains.newSessionError": "Failed to create the session. Try again later.",
				"workspace.domains.error.archived": "This domain is archived and cannot create sessions.",
				"workspace.domains.error.unknown": "The domain does not exist. Refresh and try again.",
				"workspace.domains.error.unavailable": "The session creation service is unavailable. Try again later.",
				"workspace.domains.error.missingId": "The domain ID is missing.",
				"workspace.domains.error.invalidResponse": "The server did not return a session ID.",
				"workspace.domains.cwdLabel": "Working directory (optional)",
				"workspace.domains.cwdPlaceholder": "For example /home/polaris/project",
				"workspace.domains.meta.id": "ID",
				"workspace.domains.meta.description": "Description",
				"workspace.domains.meta.tools": "Tool restrictions",
				"workspace.domains.meta.autoMemory": "Auto memory",
				"workspace.domains.meta.archived": "Archived",
				"workspace.domains.value.unset": "Not set",
				"workspace.domains.value.enabled": "Enabled",
				"workspace.domains.value.disabled": "Disabled",
				"workspace.domains.tools.allow": "Allow",
				"workspace.domains.tools.deny": "Deny",
				"workspace.domains.action.create": "New domain",
				"workspace.domains.action.edit": "Edit",
				"workspace.domains.action.archive": "Archive",
				"workspace.domains.action.unarchive": "Unarchive",
				"workspace.domains.action.archiving": "Working…",
				"workspace.domains.defaultReadonly": "The built-in default domain is read-only.",
				"workspace.domains.editor.create": "New identity domain",
				"workspace.domains.editor.edit": "Edit identity domain",
				"workspace.domains.form.id": "ID",
				"workspace.domains.form.idHint": "Lowercase letters, digits, dots, underscores or hyphens; the ID cannot change after creation.",
				"workspace.domains.form.label": "Name",
				"workspace.domains.form.description": "Description",
				"workspace.domains.form.allow": "Allowed tools (comma-separated)",
				"workspace.domains.form.deny": "Denied tools (comma-separated)",
				"workspace.domains.form.autoMemory": "Automatic memory",
				"workspace.domains.form.toolsHint": "Identity tools only; workspace and shared tools are managed by big workspaces or session modes.",
				"workspace.domains.form.required": "ID and name are required.",
				"workspace.domains.form.save": "Save",
				"workspace.domains.form.saving": "Saving…",
				"workspace.domains.form.cancel": "Cancel",
				"workspace.domains.form.error.create": "Failed to create the identity domain.",
				"workspace.domains.form.error.update": "Failed to save the identity domain.",
				"workspace.domains.error.archive": "Failed to archive the identity domain.",
				"workspace.big.tab": "Big workspaces",
				"workspace.big.hint": "A big workspace decides directories, devices, local tools and the permission ceiling; a session's binding cannot change after creation.",
				"workspace.big.count": "{count} big workspaces",
				"workspace.big.rootCount": "{count} directories",
				"workspace.big.summary.preset": "Permission {value}",
				"workspace.big.summary.approval": "Approval {value}",
				"workspace.big.loading": "Loading big workspaces…",
				"workspace.big.error.load": "Cannot read big workspace configuration. Try again later.",
				"workspace.big.forbidden": "Only the owner can access big workspace configuration.",
				"workspace.big.defaultError": "Default workspace unavailable: {message}",
				"workspace.big.empty.title": "No big workspace configured.",
				"workspace.big.empty.hint": "Create at least one big workspace, or start the deployment with bootstrapDefaultWorkspace.",
				"workspace.big.create.title": "New big workspace",
				"workspace.big.create.collapse": "Close",
				"workspace.big.create.name": "Name",
				"workspace.big.create.cloudRoots": "Cloud directory",
				"workspace.big.create.chooseCloudRoot": "Choose directory",
				"workspace.big.create.cloudRootEmpty": "No cloud directory selected",
				"workspace.big.create.cloudRootHint": "Must be inside the default session directory base: {path}",
				"workspace.big.create.cloudRootHintGeneric": "Must be inside the default session directory base.",
				"workspace.big.create.directoryUnavailable": "Directory picker is unavailable.",
				"workspace.big.create.submit": "Create",
				"workspace.big.create.busy": "Creating…",
				"workspace.big.error.required": "A name and at least one cloud directory are required.",
				"workspace.big.error.cloudRootOutside": "The cloud directory must be inside the default session directory base: {path}",
				"workspace.big.error.create": "Failed to create the big workspace.",
				"workspace.big.error.save": "Failed to save the big workspace policy.",
				"workspace.big.error.archive": "Archive operation failed.",
				"workspace.big.error.root": "Directory operation failed.",
				"workspace.big.defaultChip": "Default",
				"workspace.big.archivedChip": "Archived",
				"workspace.big.meta.id": "ID",
				"workspace.big.meta.cloudRoots": "Cloud directories",
				"workspace.big.meta.roots": "Device directories",
				"workspace.big.meta.tools": "Tool policy",
				"workspace.big.meta.permissionPreset": "Permission ceiling",
				"workspace.big.meta.approvalPolicy": "Approval policy",
				"workspace.big.meta.network": "Network",
				"workspace.big.meta.keyIssue": "Temporary keys",
				"workspace.big.meta.bindings": "Bindings (sessions/schedules)",
				"workspace.big.action.archive": "Archive",
				"workspace.big.action.unarchive": "Unarchive",
				"workspace.big.action.edit": "Edit policy",
				"workspace.big.action.addRoot": "Add device directory",
				"workspace.big.action.remove": "Remove",
				"workspace.big.action.save": "Save",
				"workspace.big.action.cancel": "Cancel",
				"workspace.big.root.device": "Device",
				"workspace.big.root.deviceEmpty": "No devices available. Pair a device in Settings → Devices first.",
				"workspace.big.root.path": "Directory path",
				"workspace.big.root.name": "Alias (optional)",
				"workspace.big.root.role": "Role",
				"workspace.big.root.mode": "Access",
				"workspace.big.policy.permissionPreset": "Permission ceiling (empty = none)",
				"workspace.big.policy.approvalPolicy": "Approval policy",
				"workspace.big.policy.network": "Network",
				"workspace.big.policy.keyIssue": "Temporary keys",
				"workspace.big.policy.allow": "Allowed tools (comma separated)",
				"workspace.big.policy.deny": "Denied tools (comma separated)",
				"workspace.big.value.unset": "Not set",
				"workspace.usage.meta.domain": "Domain",
				"workspace.episode.meta.domain": "Domain",
				"sessionDelete.label": "Delete",
				"sessionDelete.failure": "Failed to delete session",
				"sessionDelete.confirm": "Delete session “{title}”? This cannot be undone.",
				"sessionDelete.missingId": "Session ID is missing; the session cannot be deleted.",
				"sessionDelete.active": "The session is still running. Stop its work before deleting.",
				"sessionDelete.notConfirmed": "The server did not confirm the deletion.",
				"section.permissions": "Permissions",
				"gateway.title": "Gateway clients and pairing",
				"gateway.subtitle": "Create one-time pairing codes and manage paired independent clients. Devices and permissions live in Settings → Devices.",
				"gateway.loading": "Loading Gateway pairing…",
				"gateway.load.error": "Cannot read Gateway pairing data. Try again later.",
				"gateway.forbidden": "Only the owner can manage Gateway pairing.",
				"gateway.unavailable": "Client Gateway is disabled or unavailable. The deployment must set CLIENT_GATEWAY_* and restart.",
				"gateway.gatewayUrl": "Gateway address",
				"gateway.ttl": "Pairing code lifetime",
				"gateway.ttl.seconds": "{seconds} seconds",
				"gateway.createdBy": "Created by",
				"gateway.auth.owner-secret": "owner secret",
				"gateway.auth.launch-token": "launch token",
				"gateway.auth.pairing-code": "pairing code",
				"gateway.auth.dsh-owner-session": "Web UI login",
				"gateway.auth.owner": "owner",
				"gateway.refresh": "Refresh",
				"gateway.refreshing": "Refreshing…",
				"gateway.note": "Manage devices and permissions in Settings → Devices; this page does not add a second permission model.",
				"gateway.pair.title": "Create a pairing code",
				"gateway.pair.hint": "Pairing codes expire in 300 seconds by default and work once. Hand them to the client over a trusted channel; do not write them to logs.",
				"gateway.pair.label": "Client name (optional)",
				"gateway.pair.placeholder": "For example: my Android phone",
				"gateway.pair.generate": "Create pairing code",
				"gateway.pair.generating": "Creating…",
				"gateway.pair.code": "Pairing code",
				"gateway.pair.qr": "QR payload",
				"gateway.pair.copy": "Copy",
				"gateway.pair.copied": "Copied",
				"gateway.pair.copyFailed": "Copy failed. Select the text and copy it manually.",
				"gateway.pair.expires": "Expires",
				"gateway.pair.expiresIn": "Valid for {seconds} seconds",
				"gateway.pair.onceHint": "The pairing code and QR payload are shown only once; they cannot be viewed again after a refresh or after leaving this page.",
				"gateway.pair.remove": "Remove displayed pairing code",
				"gateway.pair.error.label": "Client name may contain at most {max} characters.",
				"gateway.pair.error.missingId": "Pairing code ID is missing.",
				"gateway.pair.error.generate": "Failed to create the pairing code: {message}",
				"gateway.pairCodes.title": "Pairing codes",
				"gateway.pairCodes.empty": "No pairing codes.",
				"gateway.pairCodes.label": "Name",
				"gateway.pairCodes.created": "Created",
				"gateway.pairCodes.expires": "Expires",
				"gateway.pairCodes.revoke": "Revoke",
				"gateway.pairCodes.revoking": "Revoking…",
				"gateway.pairCodes.status.active": "Active",
				"gateway.pairCodes.status.used": "Used",
				"gateway.pairCodes.status.expired": "Expired",
				"gateway.pairCodes.status.revoked": "Revoked",
				"gateway.pairCodes.status.unknown": "Unknown",
				"gateway.pairCodes.error.revoke": "Failed to revoke the pairing code: {message}",
				"gateway.sessions.title": "Paired clients",
				"gateway.sessions.empty": "No paired clients.",
				"gateway.sessions.label": "Name",
				"gateway.sessions.created": "Created",
				"gateway.sessions.lastUsed": "Last used",
				"gateway.sessions.expires": "Expires",
				"gateway.sessions.revoke": "Delete",
				"gateway.sessions.revokeAll": "Delete all sessions",
				"gateway.sessions.confirmAll": "Delete all paired client sessions?",
				"gateway.sessions.error.missingId": "Client session ID is missing.",
				"gateway.sessions.error.revoke": "Failed to delete the client session: {message}",
				"gateway.sessions.status.active": "Active",
				"gateway.sessions.status.expired": "Expired",
				"gateway.sessions.status.revoked": "Revoked",
				"gateway.sessions.status.unknown": "Unknown",
			},
		};
		for (const locale of Object.keys(dictionaries)) Object.freeze(dictionaries[locale]);
		Object.freeze(dictionaries);
		const LOCALE_FALLBACKS = { zh: ["zh", "en"], en: ["en", "zh"] };
		const MISSING_TEXT = "—";
		let localeRuntime = null;
		let permissionNotificationBrand = null;
		let workspaceSessionService = null;
		let workspaceGoalRemote = null;
		let workspaceRemoteService = null;
		let workspaceConnectionResetSubscribe = null;

		function interpolateText(template, params) {
			if (!params) return template;
			return template.replace(/\{(\w+)\}/g, (match, name) =>
				Object.prototype.hasOwnProperty.call(params, name) ? String(params[name]) : match);
		}

		function dictionaryText(locale, key) {
			const chain = LOCALE_FALLBACKS[locale] || LOCALE_FALLBACKS.en;
			for (const candidate of chain) {
				const dictionary = dictionaries[candidate];
				if (dictionary && Object.prototype.hasOwnProperty.call(dictionary, key)) {
					return dictionary[key];
				}
			}
			return undefined;
		}

		function localTranslate(locale, key, params) {
			const template = dictionaryText(locale, key);
			if (typeof template !== "string") return MISSING_TEXT;
			return interpolateText(template, params);
		}

		function currentLocaleId() {
			if (localeRuntime && typeof localeRuntime.getLocale === "function") {
				try {
					const snapshot = localeRuntime.getLocale();
					if (snapshot && typeof snapshot.active === "string" && snapshot.active !== "") {
						return snapshot.active;
					}
				} catch {
					// 读取 locale 快照失败时退回到文档语言或默认中文。
				}
			}
			if (typeof document !== "undefined" && document.documentElement
				&& typeof document.documentElement.lang === "string") {
				const lang = document.documentElement.lang.toLowerCase();
				if (lang.startsWith("en")) return "en";
				if (lang.startsWith("zh")) return "zh";
			}
			return "zh";
		}

		function translatorLocale(translator) {
			if (translator && typeof translator.locale === "string" && translator.locale !== "") {
				return translator.locale;
			}
			return currentLocaleId();
		}

		function makeTranslator(raw, locale) {
			const resolved = locale || translatorLocale(raw);
			const translate = (key, params) => {
				let text;
				if (typeof raw === "function") {
					try {
						text = raw(key, params);
					} catch {
						text = undefined;
					}
				}
				if (typeof text !== "string" || text === "" || text === key) {
					text = localTranslate(resolved, key, params);
				}
				return text;
			};
			translate.locale = resolved;
			return translate;
		}

		function componentTranslator(provided) {
			if (typeof provided === "function") return makeTranslator(provided, translatorLocale(provided));
			return makeTranslator(null, currentLocaleId());
		}

		function runtimeTranslator() {
			let raw = null;
			if (localeRuntime && typeof localeRuntime.bind === "function") {
				try {
					raw = localeRuntime.bind(NS);
				} catch {
					raw = null;
				}
			}
			return makeTranslator(raw, currentLocaleId());
		}

		const defaultTranslate = makeTranslator(null, "zh");

		function asTranslator(provided) {
			return typeof provided === "function" ? provided : defaultTranslate;
		}

		function loadPermissionNotificationTitle() {
			if (typeof fetch !== "function") return;
			fetch("/_astronexus/brand", { cache: "no-store", credentials: "same-origin" })
				.then((response) => (response.ok ? response.json() : null))
				.then((value) => {
					if (!value || typeof value !== "object" || Array.isArray(value)) return;
					const title = typeof value.notificationTitle === "string" && value.notificationTitle.trim() !== ""
						? value.notificationTitle.trim()
						: "";
					if (title !== "") {
						permissionNotificationBrand = { title };
						return;
					}
					if (typeof value.name === "string" && value.name.trim() !== "") {
						permissionNotificationBrand = { name: value.name.trim() };
					}
				})
				.catch(() => {});
		}

		function permissionNotificationTitle(t) {
			if (permissionNotificationBrand && permissionNotificationBrand.title) {
				return permissionNotificationBrand.title;
			}
			if (permissionNotificationBrand && permissionNotificationBrand.name) {
				return t("permission.notification.titleWithName", { name: permissionNotificationBrand.name });
			}
			return t("permission.notification.title");
		}

		const permissionsCss = `
.astronexus-perm-root {
  box-sizing: border-box;
  flex: 0 1 auto;
  min-width: 0;
  width: calc(100vw - 2 * var(--dsh-composer-side-clearance, 16px) - 4 * var(--dsh-composer-dock-inset, 8px));
  max-width: min(calc(var(--dsh-composer-card-max-width, 912px) - 4 * var(--dsh-composer-dock-inset, 8px)), 100%);
  margin: 0 auto;
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-perm-root--panel {
  width: 100%;
  max-width: none;
  margin: 0;
  padding: 0;
  border: 0;
  background: transparent;
}

.astronexus-perm-root--panel .astronexus-perm-card {
  background: var(--dsw-alias-bg-base);
  border-color: var(--dsw-alias-border-l1);
}

.astronexus-perm-root--panel .astronexus-perm-heading {
  font-size: 12px;
  color: var(--dsw-alias-label-secondary);
}

.astronexus-perm-root--panel .astronexus-perm-list {
  gap: 6px;
}

.astronexus-session-title-button {
  background: transparent;
  border: 0;
  padding: 1px 4px;
  margin: -1px -4px;
  font: inherit;
  color: inherit;
  cursor: text;
  text-align: left;
  max-width: 100%;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
  border-radius: 4px;
  transition: background-color 120ms ease;
}

.astronexus-session-title-button:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.astronexus-session-title-button:focus-visible {
  outline: 2px solid var(--dsw-alias-brand-primary);
  outline-offset: 1px;
}

.astronexus-session-title-input {
  font: inherit;
  color: inherit;
  background: var(--dsw-alias-bg-layer-1);
  border: 1px solid var(--dsw-alias-state-business-primary);
  border-radius: 6px;
  padding: 2px 6px;
  min-width: 140px;
  max-width: 360px;
  outline: none;
  box-shadow: 0 0 0 2px color-mix(in srgb, var(--dsw-alias-state-business-primary) 18%, transparent);
}

.astronexus-session-title-error {
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
}

.astronexus-perm-section {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.astronexus-perm-notify {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.astronexus-perm-heading {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 8px;
  min-width: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.astronexus-perm-count {
  font-size: 12px;
  font-weight: 400;
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0 2px 0 0;
  list-style: none;
  overscroll-behavior: contain;
}

.astronexus-perm-list--pending {
  max-height: min(42vh, 320px);
  overflow-y: auto;
}

.astronexus-perm-list--grants {
  max-height: min(30vh, 220px);
  overflow-y: auto;
}

.astronexus-perm-list--history {
  max-height: min(36vh, 280px);
  overflow-y: auto;
}

.astronexus-perm-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-perm-card-head,
.astronexus-perm-grant-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-card-title {
  min-width: 0;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.astronexus-perm-chip,
.astronexus-perm-state {
  display: inline-flex;
  align-items: center;
  flex: none;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

.astronexus-perm-state--active {
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-perm-state--consumed {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-state--revoked {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-perm-state--expired {
  color: var(--dsw-alias-label-caption);
}

.astronexus-perm-state--answered,
.astronexus-perm-state--delivered,
.astronexus-perm-state--granted {
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-perm-state--denied {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-perm-state--cancelled,
.astronexus-perm-state--canceled {
  color: var(--dsw-alias-label-caption);
}

.astronexus-perm-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 12px;
  min-width: 0;
  margin: 0;
}

.astronexus-perm-meta-item {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.astronexus-perm-meta-key {
  flex: none;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}

.astronexus-perm-meta-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-perm-intent {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-perm-intent-row {
  display: flex;
  align-items: flex-start;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-intent-key {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-perm-intent-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.astronexus-perm-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-perm-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.astronexus-perm-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.astronexus-perm-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.astronexus-perm-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.astronexus-perm-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}

.astronexus-perm-btn--primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.astronexus-perm-btn--primary:active:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.astronexus-perm-btn:focus-visible,
.astronexus-perm-toggle:focus-visible,
.astronexus-perm-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}

.astronexus-perm-editor {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-perm-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-perm-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-perm-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-perm-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-perm-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-perm-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-perm-toggle {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 4px 6px;
  min-width: 0;
  padding: 0;
  border: none;
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 12px;
  line-height: 20px;
  text-align: left;
  cursor: pointer;
}

.astronexus-perm-toggle:hover {
  color: var(--dsw-alias-label-primary);
}

.astronexus-perm-chevron {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-perm-grant {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
}
`;

		const devicesCss = `
.astronexus-device-root {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  min-width: 0;
  padding: 8px 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-device-header {
  display: flex;
  align-items: flex-start;
  justify-content: space-between;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.astronexus-device-heading {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-device-title {
  margin: 0;
  font-size: 18px;
  line-height: 28px;
  font-weight: 500;
}

.astronexus-device-subtitle {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-device-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-device-panel-title {
  margin: 0;
  font-size: 13px;
  line-height: 22px;
  font-weight: 500;
  color: var(--dsw-alias-label-primary);
}

.astronexus-device-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.astronexus-device-card {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 12px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-device-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-device-name {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  line-height: 22px;
  font-weight: 500;
  overflow-wrap: anywhere;
}

.astronexus-device-chip {
  display: inline-flex;
  align-items: center;
  flex: none;
  height: 18px;
  padding: 0 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-3);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 18px;
  white-space: nowrap;
}

.astronexus-device-chip--active,
.astronexus-device-chip--online {
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-device-chip--revoked {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-device-chip--offline {
  color: var(--dsw-alias-label-caption);
}

.astronexus-device-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 14px;
  min-width: 0;
  margin: 0;
}

.astronexus-device-meta-item {
  display: flex;
  align-items: flex-start;
  gap: 4px;
  min-width: 0;
  max-width: 100%;
}

.astronexus-device-meta-key {
  flex: none;
  color: var(--dsw-alias-label-caption);
  font-size: 12px;
}

.astronexus-device-meta-value {
  min-width: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-device-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-device-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  height: 28px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.astronexus-device-btn:hover:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-hover);
}

.astronexus-device-btn:active:not(:disabled) {
  background: var(--dsw-alias-interactive-bg-active);
}

.astronexus-device-btn:disabled {
  cursor: not-allowed;
  opacity: 0.4;
}

.astronexus-device-btn--primary {
  border-color: transparent;
  background: var(--dsw-alias-button-primary-fill);
  color: var(--dsw-alias-label-primary-foreground);
}

.astronexus-device-btn--primary:hover:not(:disabled) {
  background: var(--dsw-alias-button-primary-hover);
}

.astronexus-device-btn--danger {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-device-btn:focus-visible,
.astronexus-device-input:focus-visible {
  outline: 2px solid var(--dsw-alias-state-business-primary);
  outline-offset: 1px;
}

.astronexus-device-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 32px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l4);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-device-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-device-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-device-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-device-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-device-row {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.astronexus-device-row > .astronexus-device-input {
  flex: 1 1 180px;
  width: auto;
}

.astronexus-toggle {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
  user-select: none;
}

.astronexus-toggle--secondary {
  color: var(--dsw-alias-label-secondary);
}

.astronexus-toggle-input {
  position: absolute;
  width: 1px;
  height: 1px;
  margin: -1px;
  padding: 0;
  border: 0;
  overflow: hidden;
  clip: rect(0 0 0 0);
  clip-path: inset(50%);
  white-space: nowrap;
}

.astronexus-toggle-track {
  box-sizing: border-box;
  position: relative;
  flex: 0 0 auto;
  width: 36px;
  height: 20px;
  padding: 2px;
  border-radius: 999px;
  corner-shape: round;
  background: var(--dsw-alias-border-l3);
  transition: background-color 120ms ease;
}

.astronexus-toggle-thumb {
  display: block;
  width: 16px;
  height: 16px;
  border-radius: 50%;
  corner-shape: round;
  background: var(--dsw-alias-switch-thumb, var(--dsw-alias-label-primary-foreground));
  transition: transform 120ms ease, background-color 120ms ease;
}

.astronexus-toggle-input:checked + .astronexus-toggle-track {
  background: var(--dsw-alias-brand-primary);
}

.astronexus-toggle-input:checked + .astronexus-toggle-track .astronexus-toggle-thumb {
  background: var(--dsw-alias-label-primary-foreground);
  transform: translateX(16px);
}

.astronexus-toggle-input:focus-visible + .astronexus-toggle-track {
  outline: var(--dsw-focus-ring-width, 2px) solid var(--dsw-focus-ring-color, var(--dsw-alias-state-business-primary));
  outline-offset: 2px;
}

.astronexus-toggle-input:disabled + .astronexus-toggle-track {
  opacity: 0.5;
}

.astronexus-toggle:has(.astronexus-toggle-input:disabled) {
  cursor: default;
}

.astronexus-device-advanced {
  min-width: 0;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-device-advanced summary {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  cursor: pointer;
}

.astronexus-device-advanced-body {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding-top: 8px;
}

.astronexus-device-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
}

.astronexus-device-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  overflow-wrap: anywhere;
}

.astronexus-device-code-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-device-code {
  display: block;
  min-width: 0;
  padding: 8px 10px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 13px;
  line-height: 20px;
  letter-spacing: 0.02em;
  overflow-wrap: anywhere;
  user-select: all;
}

.astronexus-device-empty {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding: 14px;
  border: 0.5px dashed var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
}

.astronexus-device-empty p {
  margin: 0;
}

.astronexus-device-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-device-confirm-title {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  font-weight: 500;
}
`;

		const workspaceCss = `
.astronexus-ws-root {
  box-sizing: border-box;
  display: flex;
  flex: 1 1 auto;
  flex-direction: column;
  width: 100%;
  height: 100%;
  min-width: 0;
  min-height: 0;
  overflow: hidden;
  color: var(--dsw-alias-label-primary);
  background: var(--dsw-alias-bg-base);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-ws-scroll {
  flex: 1;
  min-height: 0;
  overflow: auto;
  scrollbar-gutter: stable;
  --dsh-scrollbar-width: 9px;
  --dsh-scrollbar-thumb-border: 2px;
}

.astronexus-ws-page {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  max-width: calc(960px + 2 * clamp(24px, 4vw, 48px));
  min-height: 100%;
  margin: 0 auto;
  padding: 0 clamp(24px, 4vw, 48px) 48px;
}

.astronexus-ws-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
  padding-top: 28px;
}

html[data-platform="darwin"] .astronexus-ws-header {
  padding-top: calc(28px + var(--dsh-frame-top-clearance, 0px));
}

.astronexus-ws-title {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 500;
}

.astronexus-ws-subtitle {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-nav {
  display: flex;
  align-items: center;
  gap: 4px;
  min-width: 0;
  padding: 4px;
  overflow-x: auto;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
  scrollbar-width: none;
}

.astronexus-ws-nav::-webkit-scrollbar {
  display: none;
}

.astronexus-ws-nav-item {
  appearance: none;
  flex: none;
  padding: 7px 12px;
  border: 0;
  border-radius: var(--dsw-radius-md);
  background: transparent;
  color: var(--dsw-alias-label-secondary);
  font: inherit;
  font-size: 13px;
  line-height: 20px;
  text-align: left;
  white-space: nowrap;
  cursor: pointer;
}

.astronexus-ws-nav-item:hover {
  background: var(--dsw-alias-interactive-bg-hover);
  color: var(--dsw-alias-label-primary);
}

.astronexus-ws-nav-item[aria-current="page"] {
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font-weight: 500;
  box-shadow: 0 0 0 0.5px var(--dsw-alias-border-l2);
}

.astronexus-ws-content > .astronexus-device-root,
.astronexus-ws-content > .astronexus-gw-root {
  padding: 0;
}

.astronexus-ws-content > .astronexus-device-root .astronexus-device-title,
.astronexus-ws-content > .astronexus-gw-root .astronexus-gw-title {
  font-size: 16px;
  line-height: 24px;
  font-weight: 500;
}
.astronexus-ws-content,
.astronexus-ws-panel {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
}

.astronexus-ws-toolbar {
  display: flex;
  align-items: flex-end;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.astronexus-ws-field {
  display: flex;
  flex: 1 1 180px;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-ws-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-select,
.astronexus-ws-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-ws-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-ws-textarea {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  min-height: 64px;
  padding: 6px 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  resize: vertical;
  outline: none;
}

.astronexus-ws-textarea:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-ws-textarea::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-ws-select:focus,
.astronexus-ws-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-ws-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}

.astronexus-ws-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-ws-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.astronexus-ws-btn--primary {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}

.astronexus-ws-btn--danger {
  border-color: var(--dsw-alias-label-danger);
  color: var(--dsw-alias-label-danger);
}

.astronexus-ws-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

.astronexus-ws-success {
  margin: 0;
  color: var(--dsw-alias-state-success-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

.astronexus-ws-empty {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 16px;
  border: 0.5px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-lg);
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-empty p {
  margin: 0;
}

.astronexus-ws-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.astronexus-ws-card {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-base);
}

.astronexus-ws-card-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-ws-card-title {
  min-width: 0;
  font-size: 13px;
  font-weight: 600;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.astronexus-ws-chip {
  flex: none;
  padding: 1px 6px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}

.astronexus-ws-chip--danger {
  color: var(--dsw-alias-label-danger);
}

.astronexus-ws-meta {
  display: grid;
  grid-template-columns: repeat(auto-fit, minmax(150px, 1fr));
  gap: 4px 12px;
  min-width: 0;
  margin: 0;
}

.astronexus-ws-meta-item {
  display: flex;
  align-items: baseline;
  gap: 4px;
  min-width: 0;
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-meta-key {
  flex: none;
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-ws-meta-value {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  overflow-wrap: anywhere;
}

.astronexus-ws-transcript {
  max-height: 160px;
  margin: 0;
  padding: 8px;
  overflow: auto;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
  font-size: 11px;
  line-height: 16px;
  white-space: pre-wrap;
  overflow-wrap: anywhere;
}

.astronexus-ws-tombstone {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-confirm {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 10px;
  border: 0.5px solid var(--dsw-alias-label-danger);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-ws-confirm-text {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-ws-actions,
.astronexus-ws-footer {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px;
}

.astronexus-ws-rows {
  display: flex;
  flex-direction: column;
  min-width: 0;
  margin: 0;
  padding: 0;
  list-style: none;
}

.astronexus-ws-row-item {
  list-style: none;
}

.astronexus-ws-row {
  box-sizing: border-box;
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  width: 100%;
  min-width: 0;
  padding: 10px 4px;
  border: 0;
  border-bottom: 0.5px solid var(--dsw-alias-border-l1);
  background: transparent;
  color: inherit;
  font: inherit;
  text-align: left;
  cursor: pointer;
}

.astronexus-ws-row:hover {
  background: var(--dsw-alias-interactive-bg-hover);
}

.astronexus-ws-row-main {
  display: flex;
  flex-direction: column;
  gap: 2px;
  min-width: 0;
}

.astronexus-ws-row-title {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 14px;
  font-weight: 500;
  line-height: 20px;
  overflow-wrap: anywhere;
}

.astronexus-ws-row-sub {
  min-width: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

.astronexus-ws-row-side {
  display: flex;
  flex: none;
  align-items: center;
  flex-wrap: wrap;
  justify-content: flex-end;
  gap: 4px;
}

.astronexus-ws-detail {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
}

.astronexus-ws-detail-head {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.astronexus-ws-detail-title {
  margin: 0;
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 15px;
  font-weight: 600;
  line-height: 22px;
}

.astronexus-ws-create {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
}

.astronexus-ws-create-toggle {
  display: flex;
  min-width: 0;
}

.astronexus-ws-domain-editor,
.astronexus-ws-create-card {
  display: flex;
  flex-direction: column;
  gap: 12px;
  min-width: 0;
  padding: 14px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-base);
}

.astronexus-ws-form-grid {
  display: flex;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.astronexus-ws-root-picker {
  display: flex;
  align-items: center;
  gap: 8px;
  min-width: 0;
}

.astronexus-ws-selected-path {
  flex: 1 1 auto;
  min-width: 0;
  padding: 7px 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

.astronexus-ws-selected-path--empty {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-ws-pills {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-ws-pill {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 12px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  cursor: pointer;
}

.astronexus-ws-pill--active {
  border-color: var(--dsw-alias-state-business-primary);
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-ws-pill-status {
  color: var(--dsw-alias-label-tertiary);
  font-size: 11px;
}

.astronexus-ws-domain-editor .astronexus-ws-input,
.astronexus-ws-domain-editor .astronexus-ws-textarea,
.astronexus-ws-domain-editor .astronexus-ws-btn,
.astronexus-ws-create-card .astronexus-ws-input,
.astronexus-ws-create-card .astronexus-ws-textarea,
.astronexus-ws-create-card .astronexus-ws-btn {
  border-radius: var(--dsw-radius-md);
}

@media (max-width: 767px) {
  .astronexus-ws-page {
    padding-inline: 20px;
    padding-bottom: 32px;
  }

  .astronexus-ws-header {
    padding-top: 20px;
  }
}
`;

		const polishCss = `
[data-goal-bar] {
  display: none !important;
}

header nav button.astronexus-session-title-button {
  max-width: min(720px, 55vw);
  border-radius: 999px !important;
  padding: 4px 12px;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

[role="dialog"] input[class*="renameInput"] {
  border-radius: 999px;
  padding: 10px 16px;
}

.astronexus-goal-panel {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
}

.astronexus-goal-head {
  display: flex;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.astronexus-goal-chip {
  display: inline-flex;
  align-items: center;
  padding: 1px 8px;
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-2);
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}

.astronexus-goal-objective {
  margin: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

.astronexus-goal-blocked {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

.astronexus-goal-editor {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 6px;
  min-width: 0;
}

.astronexus-goal-input {
  flex: 1 1 140px;
  min-width: 0;
  box-sizing: border-box;
  padding: 4px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-goal-actions {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
  min-width: 0;
}

.astronexus-goal-btn {
  padding: 2px 10px;
  border: 1px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  background: transparent;
  color: var(--dsw-alias-label-primary);
  font-size: 11px;
  line-height: 16px;
  cursor: pointer;
}

.astronexus-goal-btn--danger {
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-goal-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 11px;
  line-height: 16px;
}
`;

		const gatewayCss = `
.astronexus-gw-root {
  box-sizing: border-box;
  display: flex;
  flex-direction: column;
  gap: 18px;
  width: 100%;
  min-width: 0;
  padding: 8px 0;
  color: var(--dsw-alias-label-primary);
  font-size: 13px;
  line-height: 20px;
  text-align: left;
}

.astronexus-gw-header {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-gw-title {
  margin: 0;
  font-size: 20px;
  line-height: 28px;
  font-weight: 600;
}

.astronexus-gw-subtitle {
  margin: 0;
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-gw-toolbar {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.astronexus-gw-panel {
  display: flex;
  flex-direction: column;
  gap: 10px;
  min-width: 0;
  padding: 12px 14px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-lg);
  background: var(--dsw-alias-bg-layer-1);
}

.astronexus-gw-panel-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px 12px;
  min-width: 0;
}

.astronexus-gw-panel-title {
  margin: 0;
  font-size: 14px;
  line-height: 22px;
  font-weight: 600;
}

.astronexus-gw-hint {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-gw-field {
  display: flex;
  flex-direction: column;
  gap: 4px;
  min-width: 0;
}

.astronexus-gw-label {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-gw-input {
  box-sizing: border-box;
  width: 100%;
  min-width: 0;
  height: 30px;
  padding: 0 8px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-base);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  outline: none;
}

.astronexus-gw-input::placeholder {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-gw-input:focus {
  border-color: var(--dsw-alias-state-business-primary);
}

.astronexus-gw-actions {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

.astronexus-gw-btn {
  box-sizing: border-box;
  display: inline-flex;
  align-items: center;
  justify-content: center;
  gap: 4px;
  height: 30px;
  padding: 0 10px;
  border: 0.5px solid var(--dsw-alias-border-l3);
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-bg-layer-1);
  color: var(--dsw-alias-label-primary);
  font: inherit;
  font-size: 12px;
  line-height: 18px;
  white-space: nowrap;
  cursor: pointer;
}

.astronexus-gw-btn:hover:not(:disabled) {
  background: var(--dsw-alias-bg-layer-2);
}

.astronexus-gw-btn:disabled {
  opacity: 0.5;
  cursor: default;
}

.astronexus-gw-btn--primary {
  border-color: var(--dsw-alias-state-business-primary);
  color: var(--dsw-alias-state-business-primary);
}

.astronexus-gw-btn--danger {
  border-color: var(--dsw-alias-state-error-primary);
  color: var(--dsw-alias-state-error-primary);
}

.astronexus-gw-code-box {
  display: flex;
  flex-direction: column;
  gap: 8px;
  min-width: 0;
  padding: 12px;
  border: 0.5px dashed var(--dsw-alias-border-l2);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-base);
}

.astronexus-gw-code-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 8px;
  min-width: 0;
}

.astronexus-gw-chip {
  display: inline-flex;
  align-items: center;
  height: 20px;
  padding: 0 6px;
  border: 0.5px solid var(--dsw-alias-border-l2);
  border-radius: 999px;
  color: var(--dsw-alias-label-secondary);
  font-size: 11px;
  line-height: 16px;
}

.astronexus-gw-chip--active {
  border-color: var(--dsw-alias-state-success-primary);
  color: var(--dsw-alias-state-success-primary);
}

.astronexus-gw-chip--revoked,
.astronexus-gw-chip--expired,
.astronexus-gw-chip--used {
  color: var(--dsw-alias-label-tertiary);
}

.astronexus-gw-code {
  display: block;
  overflow-wrap: anywhere;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-primary);
  font-family: var(--ds-font-family-code);
  font-size: 13px;
  line-height: 20px;
}

.astronexus-gw-qr {
  display: block;
  overflow-wrap: anywhere;
  padding: 8px 10px;
  border-radius: var(--dsw-radius-sm);
  background: var(--dsw-alias-markdown-code-block);
  color: var(--dsw-alias-label-secondary);
  font-family: var(--ds-font-family-code);
  font-size: 11px;
  line-height: 17px;
}

.astronexus-gw-meta {
  display: flex;
  flex-wrap: wrap;
  gap: 4px 16px;
  min-width: 0;
}

.astronexus-gw-meta-item {
  display: flex;
  gap: 6px;
  min-width: 0;
}

.astronexus-gw-meta-label {
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-gw-meta-value {
  color: var(--dsw-alias-label-secondary);
  font-size: 12px;
  line-height: 18px;
  overflow-wrap: anywhere;
}

.astronexus-gw-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.astronexus-gw-item {
  display: flex;
  flex-direction: column;
  gap: 6px;
  min-width: 0;
  padding: 10px 12px;
  border: 0.5px solid var(--dsw-alias-border-l1);
  border-radius: var(--dsw-radius-md);
  background: var(--dsw-alias-bg-base);
}

.astronexus-gw-item-head {
  display: flex;
  align-items: center;
  flex-wrap: wrap;
  gap: 6px 8px;
  min-width: 0;
}

.astronexus-gw-item-title {
  min-width: 0;
  color: var(--dsw-alias-label-primary);
  font-size: 12px;
  line-height: 18px;
  font-weight: 600;
  overflow-wrap: anywhere;
}

.astronexus-gw-error {
  margin: 0;
  color: var(--dsw-alias-state-error-primary);
  font-size: 12px;
  line-height: 18px;
}

.astronexus-gw-empty,
.astronexus-gw-note {
  margin: 0;
  color: var(--dsw-alias-label-tertiary);
  font-size: 12px;
  line-height: 18px;
}

@media (max-width: 640px) {
  .astronexus-gw-root {
    gap: 14px;
  }

  .astronexus-gw-panel {
    padding: 10px;
  }
}
`;

		const PERMISSION_KIND_LABELS = {
			permanent: "permission.kind.permanent",
			single: "permission.kind.single",
			paragraph: "permission.kind.paragraph",
			task: "permission.kind.task",
		};
		const PERMISSION_STATE_LABELS = {
			active: "permission.state.active",
			consumed: "permission.state.consumed",
			revoked: "permission.state.revoked",
			expired: "permission.state.expired",
		};
		const PERMISSION_REQUEST_STATUS_LABELS = {
			pending: "permission.status.pending",
			answered: "permission.status.answered",
			delivered: "permission.status.delivered",
			granted: "permission.status.granted",
			denied: "permission.status.denied",
			expired: "permission.status.expired",
			cancelled: "permission.status.cancelled",
			canceled: "permission.status.canceled",
		};
		const PERMISSION_DECISION_LABELS = {
			grant: "permission.decision.grant",
			deny: "permission.decision.deny",
		};
		const PERMISSION_INTENT_FIELDS = [
			["what", "permission.intent.what"],
			["why", "permission.intent.why"],
			["how", "permission.intent.how"],
			["risk", "permission.intent.risk"],
			["fallback", "permission.intent.fallback"],
		];
		const PERMISSION_POLL_MS = 2000;
		const PERMISSION_API = "/_astronexus/permissions";
		const PERMISSION_HISTORY_LIMIT = 20;
		const PERMISSION_HISTORY_FETCH_LIMIT = 50;
		const PERMISSION_NOTIFICATION_INTENT_MAX = 80;
		const PERMISSION_MAX_SERIALIZED_LENGTH = 4000;
		const PERMISSION_MAX_SERIALIZED_ITEMS = 200;
		const PERMISSION_MAX_SERIALIZED_DEPTH = 8;
		const DEVICE_API = "/_astronexus/devices";
		const DEVICE_LABEL_MAX = 120;
		const DEVICE_KIND_LABELS = {
			dsh: "device.kind.dsh",
			device: "device.kind.device",
		};
		const DEVICE_STATUS_LABELS = {
			active: "device.status.active",
			revoked: "device.status.revoked",
		};
		const DEVICE_SOURCE_LABELS = {
			paired: "device.source.paired",
			static: "device.source.static",
		};
		const DEVICE_HEALTH_LABELS = {
			idle: "device.health.idle",
			busy: "device.health.busy",
		};
		const DEVICE_ENABLEMENT_LABELS = {
			enabled: "device.enablement.enabled",
			disabled: "device.enablement.disabled",
			unconfigured: "device.enablement.unconfigured",
		};
		const WORKSPACE_MEMORY_API = "/_astronexus/memory";
		const WORKSPACE_PERMISSIONS_API = "/_astronexus/permissions";
		const WORKSPACE_DOMAINS_API = "/_astronexus/domains";
		const WORKSPACE_EPISODE_PAGE = 50;
		const WORKSPACE_USAGE_LIMIT = 100;
		const WORKSPACE_USAGE_POLL_MS = 5000;
		const WORKSPACE_FORGET_REASON_MAX = 500;
		const WORKSPACE_USAGE_SOURCE_LABELS = {
			authorize: "workspace.usage.source.authorize",
			wait: "workspace.usage.source.wait",
			backfill: "workspace.usage.source.backfill",
		};
		const WORKSPACE_EPISODE_SOURCE_LABELS = {
			human: "workspace.episode.source.human",
			goal: "workspace.episode.source.goal",
			schedule: "workspace.episode.source.schedule",
			system: "workspace.episode.source.system",
			"tool-result": "workspace.episode.source.tool-result",
			unknown: "workspace.episode.source.unknown",
		};
		const WORKSPACE_EPISODE_VISIBILITY_LABELS = {
			private: "workspace.episode.visibility.private",
			project: "workspace.episode.visibility.project",
			global: "workspace.episode.visibility.global",
		};
		const WORKSPACE_EPISODE_LIFECYCLE_LABELS = {
			active: "workspace.episode.lifecycle.active",
			soft_deleted: "workspace.episode.lifecycle.soft_deleted",
		};
		function permissionTruncate(text, t = defaultTranslate) {
			if (text.length <= PERMISSION_MAX_SERIALIZED_LENGTH) return text;
			let end = PERMISSION_MAX_SERIALIZED_LENGTH;
			const last = text.charCodeAt(end - 1);
			if (last >= 0xd800 && last <= 0xdbff) end -= 1;
			return text.slice(0, end) + t("permission.serialization.truncated");
		}

		// scope/intent 可以是对象或数组；只在内存中做可读序列化，结果始终作为 React 文本显示。
		function permissionSerializeObject(value, t = defaultTranslate) {
			const ancestors = new WeakSet();
			let remaining = PERMISSION_MAX_SERIALIZED_ITEMS;
			let truncated = false;

			function walk(item, depth) {
				if (item === null) return "null";
				const type = typeof item;
				if (type === "string") return JSON.stringify(item);
				if (type === "number") return Number.isFinite(item) ? String(item) : JSON.stringify(String(item));
				if (type === "boolean") return item ? "true" : "false";
				if (type === "bigint") return JSON.stringify(String(item));
				if (type === "undefined") return t("permission.serialization.undefined");
				if (type === "function") return t("permission.serialization.function");
				if (type === "symbol") return JSON.stringify(String(item));
				if (type !== "object") return JSON.stringify(t("permission.serialization.unshowable"));
				if (depth >= PERMISSION_MAX_SERIALIZED_DEPTH) {
					truncated = true;
					return t("permission.serialization.tooDeep");
				}
				if (ancestors.has(item)) return t("permission.serialization.circular");
				ancestors.add(item);
				try {
					if (Array.isArray(item)) {
						const output = [];
						for (let index = 0; index < item.length; index += 1) {
							if (remaining <= 0) {
								truncated = true;
								output.push("…");
								break;
							}
							remaining -= 1;
							output.push(walk(item[index], depth + 1));
						}
						return "[" + output.join(", ") + "]";
					}
					const output = [];
					const keys = Object.keys(item);
					for (let index = 0; index < keys.length; index += 1) {
						if (remaining <= 0) {
							truncated = true;
							output.push("…");
							break;
						}
						remaining -= 1;
						const key = keys[index];
						let child;
						try {
							child = item[key];
						} catch (error) {
							child = t("permission.serialization.unreadable");
						}
						output.push(JSON.stringify(key) + ": " + walk(child, depth + 1));
					}
					return "{" + output.join(", ") + "}";
				} finally {
					ancestors.delete(item);
				}
			}

			let text;
			try {
				text = walk(value, 0);
			} catch (error) {
				return t("permission.serialization.unshowableObject");
			}
			if (truncated) text += t("permission.serialization.contentTruncated");
			return text;
		}

		function permissionText(value, t = defaultTranslate) {
			t = asTranslator(t);
			if (typeof value === "string") return value;
			if (typeof value === "number") return String(value);
			if (typeof value === "boolean") return value ? "true" : "false";
			if (value === null || value === undefined) return "";
			if (typeof value === "bigint") return String(value);
			if (typeof value === "symbol") return String(value);
			if (typeof value === "function") return t("permission.serialization.function");
			if (typeof value === "object") return permissionTruncate(permissionSerializeObject(value, t), t);
			return t("permission.serialization.unshowable");
		}

		function permissionObject(value) {
			return value !== null && typeof value === "object" && !Array.isArray(value) ? value : {};
		}

		function permissionObjects(value) {
			return Array.isArray(value) ? value.filter((item) => item !== null && typeof item === "object") : [];
		}

		// SSE 推送快照的纯解析：字段缺失或整体非对象时返回 null，组件保留上一次状态。
		function permissionStreamSnapshot(value) {
			if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
			return {
				pending: permissionObjects(value.pending),
				grants: permissionObjects(value.grants),
				requests: permissionObjects(value.requests),
			};
		}

		// 浏览器通知的纯逻辑：不直接触碰 window，方便单测覆盖去重、权限与内容生成。
		function permissionNotificationPermission(notification) {
			if (notification === null || notification === undefined) return "unsupported";
			if (typeof notification !== "function" && typeof notification !== "object") return "unsupported";
			const permission = notification.permission;
			if (permission === "granted" || permission === "denied" || permission === "default") return permission;
			return "unsupported";
		}

		function permissionNotificationDecision(notification) {
			const permission = permissionNotificationPermission(notification);
			if (permission === "granted") return "notify";
			if (permission === "default") return "request";
			return "skip";
		}

		// 按 requestId 记录已经处理过的 pending；返回的新集合不修改传入的集合。
		function permissionNewPending(seenIds, pendingRequests) {
			const seen = new Set();
			if (seenIds instanceof Set || Array.isArray(seenIds)) {
				for (const id of seenIds) {
					if (typeof id === "string" && id !== "") seen.add(id);
				}
			}
			const fresh = [];
			for (const request of permissionObjects(pendingRequests)) {
				const requestId = permissionText(request.requestId).trim();
				if (requestId === "" || seen.has(requestId)) continue;
				seen.add(requestId);
				fresh.push(request);
			}
			return { fresh, seen };
		}

		function permissionNotificationSnippet(value, max, t = defaultTranslate) {
			const text = permissionText(value, t).trim().replace(/\s+/g, " ");
			const chars = Array.from(text);
			if (chars.length <= max) return text;
			return chars.slice(0, max).join("") + "…";
		}

		function permissionNotificationContent(request, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(request);
			const device = permissionNotificationSnippet(value.deviceId, 40, t) || t("common.unknownDevice");
			const capability = permissionNotificationSnippet(value.capability, 60, t) || t("common.unknownCapability");
			const intent = permissionObject(value.intent);
			const what = permissionNotificationSnippet(intent.what, PERMISSION_NOTIFICATION_INTENT_MAX, t);
			const body = what === ""
				? t("permission.notification.body", { device, capability })
				: t("permission.notification.bodyWithIntent", { device, capability, what });
			return {
				title: permissionNotificationTitle(t),
				body,
			};
		}

		function permissionNotificationPlan(input, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(input);
			const tracked = permissionNewPending(value.seen, value.pending);
			const decision = permissionNotificationDecision(value.notification);
			const notifications = decision === "notify"
				? tracked.fresh.map((request) => ({
					requestId: permissionText(request.requestId),
					...permissionNotificationContent(request, t),
				}))
				: [];
			return { seen: tracked.seen, notifications, decision };
		}

		function permissionBrowserNotification() {
			return typeof window !== "undefined" ? window.Notification : undefined;
		}

		function showPermissionNotification(item) {
			const NotificationCtor = permissionBrowserNotification();
			if (typeof NotificationCtor !== "function") return;
			let shown = null;
			try {
				shown = new NotificationCtor(item.title, { body: item.body });
			} catch (error) {
				// 某些移动端浏览器要求经 ServiceWorker 创建通知，静默跳过。
				return;
			}
			if (shown && typeof shown === "object") {
				shown.onclick = () => {
					try {
						if (typeof window.focus === "function") window.focus();
					} catch (error) {
						// 某些环境不允许脚本聚焦窗口，保留通知本身作为提示。
					}
					try {
						if (typeof shown.close === "function") shown.close();
					} catch (error) {
						// 关闭失败不影响审批面板。
					}
				};
			}
		}

		function permissionLabel(value, labels, t = defaultTranslate) {
			t = asTranslator(t);
			const key = permissionText(value, t);
			if (Object.prototype.hasOwnProperty.call(labels, key)) return t(labels[key]);
			return key || t("common.unknown");
		}

		function formatPermissionTime(value, t = defaultTranslate) {
			t = asTranslator(t);
			const raw = permissionText(value, t).trim();
			if (raw === "") return "—";
			let date;
			if (typeof value === "number" || /^[0-9]+(?:\.[0-9]+)?$/.test(raw)) {
				const numeric = Number(raw);
				if (!Number.isFinite(numeric)) return raw;
				date = new Date(numeric < 1e11 ? numeric * 1000 : numeric);
			} else {
				date = new Date(raw);
			}
			if (Number.isNaN(date.getTime())) return raw;
			try {
				const locale = translatorLocale(t) === "zh" ? "zh-CN" : "en-US";
				return date.toLocaleString(locale, {
					year: "numeric",
					month: "2-digit",
					day: "2-digit",
					hour: "2-digit",
					minute: "2-digit",
					second: "2-digit",
					hour12: false,
				});
			} catch (error) {
				return raw;
			}
		}

		function permissionErrorMessage(error, fallback) {
			if (error && typeof error.message === "string" && error.message.trim() !== "") return error.message;
			return fallback;
		}

		function permissionHistoryStatusClass(status) {
			switch (status) {
				case "answered":
				case "delivered":
				case "granted":
				case "denied":
				case "expired":
				case "cancelled":
				case "canceled":
					return "astronexus-perm-state--" + status;
				default:
					return "";
			}
		}

		// 历史只展示终态；pending 仍由 /pending 的待审批卡片负责，避免同一请求出现两次。
		function permissionHistoryRequests(requests, pendingRequests) {
			const pendingIds = new Set();
			for (const pendingRequest of permissionObjects(pendingRequests)) {
				const pendingId = permissionText(pendingRequest.requestId).trim();
				if (pendingId !== "") pendingIds.add(pendingId);
			}
			const seenIds = new Set();
			const history = [];
			for (const request of permissionObjects(requests)) {
				if (history.length >= PERMISSION_HISTORY_LIMIT) break;
				const status = permissionText(request.status).trim().toLowerCase();
				if (status === "" || status === "pending") continue;
				const requestId = permissionText(request.requestId).trim();
				if (requestId !== "") {
					if (pendingIds.has(requestId) || seenIds.has(requestId)) continue;
					seenIds.add(requestId);
				}
				history.push(request);
			}
			return history;
		}

		// 面板可见性：pending/grants/终态历史任一有内容，或已有加载/操作错误时显示。
		// 历史是异步加载的独立状态；到达后由组件重新渲染自然变为可见，不需要额外的“已隐藏”标志。
		function permissionPanelState(input) {
			const value = permissionObject(input);
			const pending = permissionObjects(value.pending);
			const grants = permissionObjects(value.grants);
			const historyRows = permissionHistoryRequests(value.history, pending);
			const historyError = permissionText(value.historyError);
			const showHistoryHint = historyError !== ""
				&& (historyRows.length > 0 || pending.length > 0 || grants.length > 0);
			const actionError = permissionText(value.actionError);
			const showLoadHint = value.showLoadHint === true;
			const visible = pending.length > 0
				|| grants.length > 0
				|| historyRows.length > 0
				|| showHistoryHint
				|| showLoadHint
				|| actionError !== "";
			return { visible, historyRows, showHistoryHint };
		}

		// 终态请求的展示模型；所有字段都在这里转为安全的可读字符串，组件只按文本渲染。
		function permissionHistoryView(request, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(request);
			const intent = permissionObject(value.intent);
			const status = permissionText(value.status, t).trim();
			const statusKey = status.toLowerCase();
			const decision = permissionText(value.decision, t).trim();
			const decisionKey = decision.toLowerCase();
			return {
				requestId: permissionText(value.requestId, t),
				capability: permissionText(value.capability, t) || t("common.unknownCapability"),
				deviceId: permissionText(value.deviceId, t) || t("common.unknownDevice"),
				taskId: permissionText(value.taskId, t) || "—",
				status: statusKey,
				statusLabel: statusKey === ""
					? t("common.unknownStatus")
					: permissionLabel(statusKey, PERMISSION_REQUEST_STATUS_LABELS, t),
				stateClass: permissionHistoryStatusClass(statusKey),
				decisionLabel: decisionKey === ""
					? "—"
					: permissionLabel(decisionKey, PERMISSION_DECISION_LABELS, t),
				requestedLabel: permissionLabel(value.requested, PERMISSION_KIND_LABELS, t),
				scope: permissionText(value.scope, t) || "—",
				stopWhen: permissionText(value.stopWhen, t) || "—",
				answeredBy: permissionText(value.answeredBy, t) || "—",
				createdAt: formatPermissionTime(value.createdAt, t),
				answeredAt: formatPermissionTime(value.answeredAt, t),
				deliveredAt: formatPermissionTime(value.deliveredAt, t),
				expiresAt: formatPermissionTime(value.expiresAt, t),
				intentWhat: permissionText(intent.what, t) || t("common.notSpecified"),
			};
		}

		// 终态历史行的纯渲染函数（不包含任何回答/撤销交互）；导出供 Node 展示测试直接检查元素树。
		function permissionHistoryRow(request, t = defaultTranslate) {
			t = asTranslator(t);
			const view = permissionHistoryView(request, t);
			const stateClass = view.stateClass === ""
				? "astronexus-perm-state"
				: "astronexus-perm-state " + view.stateClass;
			return jsx("li", {
				className: "astronexus-perm-card astronexus-perm-history-item",
				"data-permission-status": view.status,
				children: [
					jsx("div", {
						className: "astronexus-perm-card-head",
						children: [
							jsx("span", { className: "astronexus-perm-card-title", children: view.capability }),
							jsx("span", { className: stateClass, children: view.statusLabel }),
							view.decisionLabel !== "—"
								? jsx("span", {
									className: "astronexus-perm-chip",
									children: t("permission.history.decision", { decision: view.decisionLabel }),
								})
								: null,
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: t("permission.meta.device"), value: view.deviceId }),
							jsx(PermissionMeta, { key: "task", label: t("permission.meta.task"), value: view.taskId }),
							jsx(PermissionMeta, { key: "requested", label: t("permission.meta.requested"), value: view.requestedLabel }),
							jsx(PermissionMeta, { key: "scope", label: t("permission.meta.scope"), value: view.scope }),
							jsx(PermissionMeta, { key: "stopWhen", label: t("permission.meta.stopWhen"), value: view.stopWhen }),
							jsx(PermissionMeta, { key: "created", label: t("permission.meta.created"), value: view.createdAt }),
							jsx(PermissionMeta, { key: "answered", label: t("permission.meta.answered"), value: view.answeredAt }),
							jsx(PermissionMeta, { key: "delivered", label: t("permission.meta.delivered"), value: view.deliveredAt }),
							jsx(PermissionMeta, { key: "expires", label: t("permission.meta.expires"), value: view.expiresAt }),
							jsx(PermissionMeta, { key: "answeredBy", label: t("permission.meta.answeredBy"), value: view.answeredBy }),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-intent",
						children: jsx("div", {
							className: "astronexus-perm-intent-row",
							children: [
								jsx("span", { className: "astronexus-perm-intent-key", children: t("permission.intent.title") }),
								jsx("span", { className: "astronexus-perm-intent-value", children: view.intentWhat }),
							],
						}),
					}),
				],
			});
		}

		function PermissionHistoryRow({ request, t: providedT }) {
			const t = componentTranslator(providedT);
			return permissionHistoryRow(request, t);
		}

		async function permissionRequestJson(url, options, t = defaultTranslate) {
			const { headers, ...rest } = options || {};
			let response;
			try {
				response = await fetch(url, {
					credentials: "same-origin",
					cache: "no-store",
					...rest,
					headers: { Accept: "application/json", ...(headers || {}) },
				});
			} catch (failure) {
				if (failure && failure.name === "AbortError") throw failure;
				throw new Error(t("common.cannotConnect"));
			}
			let payload = null;
			try {
				payload = await response.json();
			} catch (error) {
				payload = null;
			}
			if (!response.ok || payload === null || payload.ok === false) {
				let message = "";
				if (payload && payload.error && typeof payload.error.message === "string") message = payload.error.message;
				if (message === "") {
					message = response.ok
						? t("common.serverResponseInvalid")
						: t("common.requestFailed", { status: response.status });
				}
				const error = new Error(message);
				error.status = response.status;
				if (payload && payload.error && typeof payload.error.code === "string") {
					error.code = payload.error.code;
				}
				throw error;
			}
			return payload;
		}

		const SESSION_DELETE_PATH = "/_astronexus/sessions/delete";

		async function deleteSessionRequest(sessionId, t = defaultTranslate) {
			if (typeof sessionId !== "string" || sessionId === "") {
				throw new Error(t("sessionDelete.missingId"));
			}
			let payload;
			try {
				payload = await permissionRequestJson(SESSION_DELETE_PATH, {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ sessionId, confirm: sessionId }),
				}, t);
			} catch (failure) {
				if (failure && failure.status === 409) {
					const error = new Error(t("sessionDelete.active"));
					error.status = 409;
					error.cause = failure;
					throw error;
				}
				throw failure;
			}
			if (!payload || payload.ok !== true || payload.deleted !== true) {
				throw new Error(t("sessionDelete.notConfirmed"));
			}
			return payload;
		}

		function createSessionDeleteContribution(options) {
			const settings = options || {};
			const t = componentTranslator(settings.t);
			const confirm = typeof settings.confirm === "function"
				? settings.confirm
				: (text) => window.confirm(text);
			const refresh = typeof settings.refresh === "function"
				? settings.refresh
				: async () => {};
			return {
				id: "astronexus.delete-session",
				target: "session",
				order: 700,
				resolve(target) {
					const sessionId = target && target.sessionId;
					if (typeof sessionId !== "string" || sessionId === "") return [];
					const displayTitle = target.displayTitle ? String(target.displayTitle) : sessionId;
					return [{
						id: "delete",
						label: t("sessionDelete.label"),
						danger: true,
						separatorBefore: true,
						failureLabel: t("sessionDelete.failure"),
						run: async () => {
							if (!confirm(t("sessionDelete.confirm", { title: displayTitle }))) return;
							await deleteSessionRequest(sessionId, t);
							await refresh(sessionId);
						},
					}];
				},
			};
		}

		function deviceListState(input) {
			const value = permissionObject(input);
			const devices = permissionObjects(value.devices);
			const loaded = value.loaded === true;
			const loading = value.loading === true;
			const forbidden = value.forbidden === true;
			const error = permissionText(value.error);
			if (forbidden) return { mode: "forbidden", devices: [] };
			if (!loaded && (loading || error === "")) return { mode: "loading", devices: [] };
			if (!loaded && error !== "") return { mode: "error", devices: [] };
			if (devices.length === 0) return { mode: "empty", devices: [] };
			return { mode: "list", devices };
		}

		// SSE 推送的设备列表快照：只接受成功且带数组的载荷，其余一律忽略，保留当前状态。
		function deviceStreamUpdate(payload) {
			const value = permissionObject(payload);
			if (value.ok === false) return null;
			if (!Array.isArray(value.devices)) return null;
			return { devices: permissionObjects(value.devices) };
		}

		function deviceCapabilitiesText(value, t = defaultTranslate) {
			t = asTranslator(t);
			const items = Array.isArray(value) ? value : [];
			const parts = [];
			for (const item of items) {
				const text = permissionText(item, t).trim();
				if (text !== "") parts.push(text);
			}
			return parts.length > 0 ? parts.join(t("common.listSeparator")) : "—";
		}

		// 设备摘要只挑选可展示的元数据字段；不读取、不拼接任何 raw token / hash / 凭据字段。
		function deviceView(device, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(device);
			const agentId = permissionText(value.agentId, t).trim();
			const label = permissionText(value.label, t).trim() || agentId || t("common.unnamedDevice");
			const kind = permissionText(value.kind, t).trim() || "unknown";
			const status = permissionText(value.status, t).trim().toLowerCase() || "unknown";
			const source = permissionText(value.source, t).trim();
			const online = value.online === true;
			const health = status === "active" ? permissionObject(value.health) : {};
			const healthStatus = permissionText(health.status, t).trim();
			const healthTask = permissionText(health.taskId, t).trim();
			const tokens = permissionObjects(value.tokens);
			const tokenCounts = { active: 0, pending: 0, revoked: 0 };
			for (const token of tokens) {
				const state = permissionText(token.state, t).trim();
				if (Object.prototype.hasOwnProperty.call(tokenCounts, state)) tokenCounts[state] += 1;
			}
			const rotationRequested = value.rotationRequestedAt !== null && value.rotationRequestedAt !== undefined;
			const rawRoute = permissionObject(value.route);
			const hasRoute = value.route !== null && typeof value.route === "object" && !Array.isArray(value.route);
			const routeEnablement = permissionText(rawRoute.enablement, t).trim();
			const routeOnline = rawRoute.online === true;
			const routeAdvertised = rawRoute.advertised === true;
			const routePrimary = rawRoute.primary === true;
			return {
				agentId,
				label,
				kind,
				kindLabel: permissionLabel(kind, DEVICE_KIND_LABELS, t),
				kindLegacy: kind === "device",
				status,
				statusLabel: permissionLabel(status, DEVICE_STATUS_LABELS, t),
				statusClass: status === "revoked" ? "astronexus-device-chip--revoked" : "astronexus-device-chip--active",
				online,
				onlineLabel: online ? t("device.online") : t("device.offline"),
				onlineClass: online ? "astronexus-device-chip--online" : "astronexus-device-chip--offline",
				source,
				sourceLabel: source === "" ? "—" : permissionLabel(source, DEVICE_SOURCE_LABELS, t),
				healthStatus,
				healthLabel: healthStatus === ""
					? t("device.health.none")
					: permissionLabel(healthStatus, DEVICE_HEALTH_LABELS, t),
				healthDetail: healthStatus === "busy" && healthTask !== ""
					? t("device.health.task", { taskId: healthTask })
					: "—",
				version: permissionText(value.version, t).trim() || "—",
				capabilities: deviceCapabilitiesText(value.allow, t),
				declared: deviceCapabilitiesText(value.declared, t),
				tokenSummary: t("device.tokenSummary", {
					active: tokenCounts.active,
					pending: tokenCounts.pending,
					revoked: tokenCounts.revoked,
				}),
				rotationPending: value.rotationPending === true,
				rotationRequested,
				rotationState: value.rotationPending === true
					? t("device.rotation.inProgress")
					: rotationRequested ? t("device.rotation.requested") : t("device.rotation.notRequested"),
				rotationRequestedAt: rotationRequested ? formatPermissionTime(value.rotationRequestedAt, t) : "—",
				lastSeenAt: formatPermissionTime(value.lastSeenAt, t),
				createdAt: formatPermissionTime(value.createdAt, t),
				revokedAt: formatPermissionTime(value.revokedAt, t),
				revokeReason: permissionText(value.revokeReason, t).trim() || "—",
				canRotate: status === "active" && value.rotationPending !== true && !rotationRequested,
				canRevoke: status === "active",
				route: {
					present: hasRoute,
					primary: routePrimary,
					primaryLabel: routePrimary ? t("device.route.primary") : "",
					enabled: rawRoute.enabled === true,
					enablement: routeEnablement,
					enablementLabel: routeEnablement === ""
						? t("device.enablement.unconfigured")
						: permissionLabel(routeEnablement, DEVICE_ENABLEMENT_LABELS, t),
					providerName: permissionText(rawRoute.providerName, t).trim() || "—",
					toolName: permissionText(rawRoute.toolName, t).trim() || "—",
					requires: deviceCapabilitiesText(rawRoute.requires, t),
					online: routeOnline,
					onlineLabel: routeOnline ? t("device.online") : t("device.offline"),
					advertised: routeAdvertised,
					advertisedLabel: routeAdvertised ? t("device.route.advertised") : t("device.route.notAdvertised"),
				},
			};
		}

		function deviceTrimmedLabel(value, t = defaultTranslate) {
			const label = permissionText(value, t).trim();
			if (label === "") throw new Error(t("device.name.required"));
			if (label.length > DEVICE_LABEL_MAX) {
				throw new Error(t("device.name.tooLong", { max: DEVICE_LABEL_MAX }));
			}
			return label;
		}

		function deviceAgentId(value, t = defaultTranslate) {
			const agentId = permissionText(value, t).trim();
			if (agentId === "") throw new Error(t("device.id.required"));
			return agentId;
		}

		// 默认省略 kind，让 store 按当前部署的默认值（dsh）落库；旧身份只在显式选择时发送。
		function devicePairRequest(input, t = defaultTranslate) {
			const value = permissionObject(input);
			const body = { label: deviceTrimmedLabel(value.label, t) };
			if (value.legacyKind === true) body.kind = "device";
			return body;
		}

		function deviceRenameRequest(agentId, label, t = defaultTranslate) {
			return { agentId: deviceAgentId(agentId, t), label: deviceTrimmedLabel(label, t) };
		}

		function deviceRevokeRequest(agentId, t = defaultTranslate) {
			return { agentId: deviceAgentId(agentId, t) };
		}

		function deviceDeleteRequest(agentId, t = defaultTranslate) {
			return { agentId: deviceAgentId(agentId, t) };
		}

		function deviceRotateRequest(agentId, t = defaultTranslate) {
			return { agentId: deviceAgentId(agentId, t) };
		}

		function deviceRouteEnableRequest(agentId, enabled, t = defaultTranslate) {
			return { agentId: deviceAgentId(agentId, t), enabled: enabled === true };
		}

		function deviceRoutePrimaryRequest(agentId, t = defaultTranslate) {
			return { agentId: deviceAgentId(agentId, t), primary: true };
		}

		function deviceRouteClearRequest(agentId, t = defaultTranslate) {
			return { agentId: deviceAgentId(agentId, t), clear: true };
		}

		// 禁用与清除覆盖需要二次确认；启用与设为主设备直接执行。
		function deviceRouteConfirmation(action) {
			return action === "route-disable" || action === "route-clear" ? action : "";
		}

		// 路由操作失败按 HTTP 状态给出可操作提示；409 的冲突说明来自服务端，保留原文。
		function deviceRouteErrorMessage(error, fallback, t = defaultTranslate) {
			const status = error && typeof error.status === "number" ? error.status : 0;
			if (status === 400) return t("device.route.error.400");
			if (status === 401) return t("common.sessionExpired");
			if (status === 403) return t("device.route.error.403");
			if (status === 404) return t("device.route.error.404");
			if (status === 409) {
				return t("device.route.error.409", {
					message: permissionErrorMessage(error, t("device.route.error.409Fallback")),
				});
			}
			return permissionErrorMessage(error, fallback);
		}

		function devicePairingView(pairing, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(pairing);
			const kind = permissionText(value.kind, t).trim() || "dsh";
			return {
				code: permissionText(value.code, t),
				expiresAt: formatPermissionTime(value.expiresAt, t),
				label: permissionText(value.label, t).trim() || t("common.unnamedDevice"),
				kind,
				kindLabel: permissionLabel(kind, DEVICE_KIND_LABELS, t),
				agentId: permissionText(value.agentId, t).trim(),
			};
		}

		function PermissionMeta({ label, value }) {
			return jsx("div", {
				className: "astronexus-perm-meta-item",
				children: [
					jsx("span", { className: "astronexus-perm-meta-key", children: label }),
					jsx("span", { className: "astronexus-perm-meta-value", children: value }),
				],
			});
		}

		function permissionWorkspaceTarget(request, t = defaultTranslate) {
			const capability = permissionText(request?.capability, t).trim();
			if (capability !== "fs.read" && capability !== "fs.write") return null;
			const scope = permissionObject(request?.scope);
			const raw = Array.isArray(scope.paths) ? scope.paths : [];
			const paths = raw
				.filter((value) => typeof value === "string" && value.trim() !== "")
				.map((value) => value.trim())
				.filter((value) => /^([A-Za-z]:[\\/]|\\\\|\/)/.test(value));
			if (paths.length === 0) return null;
			const first = paths[0];
			const searchKinds = permissionObject(scope.pathKinds);
			const slash = Math.max(first.lastIndexOf("/"), first.lastIndexOf("\\"));
			let defaultRoot = first;
			if (searchKinds[first] !== "directory") {
				if (/^[A-Za-z]:[\\/]/.test(first)) {
					defaultRoot = slash <= 2 ? first.slice(0, 3) : first.slice(0, slash);
				} else if (slash === 0) {
					defaultRoot = "/";
				} else if (slash > 0) {
					defaultRoot = first.slice(0, slash);
				}
			}
			return {
				paths,
				defaultRoot,
				defaultMode: capability === "fs.write" ? "rw" : "ro",
			};
		}

		const NEW_WORKSPACE_CHOICE = "__new_workspace__";

		function permissionWorkspaceOptions(workspaces, canCreate, t = defaultTranslate) {
			const options = permissionObjects(workspaces).map((workspace) => {
				const id = permissionText(workspace.workspaceId, t).trim();
				return {
					id,
					label: permissionText(workspace.name, t).trim() || id,
				};
			}).filter((option) => option.id !== "");
			if (canCreate) {
				options.push({
					id: NEW_WORKSPACE_CHOICE,
					label: t("permission.workspace.newOption"),
				});
			}
			return options;
		}

		function PendingRequestCard({ request, onAnswer, onCancel, t: providedT, workspaces = [], onCreateWorkspace }) {
			const t = componentTranslator(providedT);
			const [busy, setBusy] = useState(false);
			const [paragraphOpen, setParagraphOpen] = useState(false);
			const [stopWhen, setStopWhen] = useState("");
			const [workspaceOpen, setWorkspaceOpen] = useState(false);
			const [workspaceId, setWorkspaceId] = useState("");
			const [workspacePath, setWorkspacePath] = useState("");
			const [workspaceMode, setWorkspaceMode] = useState("rw");
			const [workspaceName, setWorkspaceName] = useState("");
			const [workspaceNewName, setWorkspaceNewName] = useState("");
			const requestId = permissionText(request.requestId, t);
			const intent = permissionObject(request.intent);
			const canSubmit = requestId !== "";
			const trimmedStopWhen = stopWhen.trim();
			const workspaceTarget = permissionWorkspaceTarget(request, t);
			const workspaceChoices = Array.isArray(workspaces) ? workspaces : [];
			const workspaceAvailable = workspaceTarget !== null
				&& (workspaceChoices.length > 0 || typeof onCreateWorkspace === "function");
			const workspaceCreating = workspaceId === NEW_WORKSPACE_CHOICE;
			const workspaceReady = workspaceChoices.length > 0 && !workspaceCreating
				? workspaceId.trim() !== ""
				: workspaceNewName.trim() !== "" && typeof onCreateWorkspace === "function";

			const submit = async (decision, kind, nextStopWhen, extra) => {
				if (busy) return;
				if (!canSubmit) return;
				setBusy(true);
				try {
					await onAnswer(requestId, decision, kind, nextStopWhen, extra);
					setParagraphOpen(false);
					setWorkspaceOpen(false);
				} catch {
					// 提交失败原因由外层权限面板统一显示，避免请求被并发处理后提示随卡片消失。
				} finally {
					setBusy(false);
				}
			};

			const openParagraph = () => {
				if (busy || paragraphOpen) return;
				setWorkspaceOpen(false);
				setStopWhen(permissionText(request.stopWhen, t));
				setParagraphOpen(true);
			};

			const submitParagraph = () => {
				if (trimmedStopWhen === "" || busy) return;
				void submit("grant", "paragraph", trimmedStopWhen);
			};

			const openWorkspace = () => {
				if (busy || workspaceOpen || !workspaceAvailable) return;
				const first = workspaceChoices[0];
				setParagraphOpen(false);
				setWorkspaceId(permissionText(first?.workspaceId, t).trim());
				setWorkspaceNewName("");
				setWorkspacePath(workspaceTarget.defaultRoot);
				setWorkspaceMode(workspaceTarget.defaultMode);
				setWorkspaceName("");
				setWorkspaceOpen(true);
			};

			const buildWorkspaceRoot = (workspace) => {
				const path = workspacePath.trim();
				const name = workspaceName.trim();
				return {
					workspace,
					path,
					mode: workspaceMode === "ro" ? "ro" : "rw",
					...(name === "" ? {} : { name }),
				};
			};

			const submitWorkspace = async () => {
				if (busy || !workspaceReady) return;
				const path = workspacePath.trim();
				if (path === "") return;
				if (workspaceChoices.length > 0 && !workspaceCreating) {
					const workspace = workspaceId.trim();
					if (workspace === "") return;
					await submit("grant", "task", undefined, { workspaceRoot: buildWorkspaceRoot(workspace) });
					return;
				}
				const newName = workspaceNewName.trim();
				if (newName === "" || typeof onCreateWorkspace !== "function") return;
				setBusy(true);
				try {
					const created = await onCreateWorkspace(newName);
					const workspace = permissionText(created?.workspaceId, t).trim();
					if (workspace === "") throw new Error(t("common.pleaseRetry"));
					await onAnswer(requestId, "grant", "task", undefined, {
						workspaceRoot: buildWorkspaceRoot(workspace),
					});
					setParagraphOpen(false);
					setWorkspaceOpen(false);
				} catch {
					// 失败原因由外层权限面板显示；保留表单，便于重试（同名工作区创建是幂等的）。
				} finally {
					setBusy(false);
				}
			};

			const cancelRequest = async () => {
				if (busy || !canSubmit || typeof onCancel !== "function") return;
				setBusy(true);
				try {
					await onCancel(requestId);
					setParagraphOpen(false);
					setWorkspaceOpen(false);
				} catch {
					// 取消失败原因由外层权限面板统一显示。
				} finally {
					setBusy(false);
				}
			};

			const onStopWhenKeyDown = (event) => {
				if (event.key !== "Enter" || (event.nativeEvent && event.nativeEvent.isComposing)) return;
				event.preventDefault();
				submitParagraph();
			};

			return jsx("li", {
				className: "astronexus-perm-card",
				children: [
					jsx("div", {
						className: "astronexus-perm-card-head",
						children: [
							jsx("span", { className: "astronexus-perm-card-title", children: t("permission.pending.title") }),
							jsx("span", {
								className: "astronexus-perm-chip",
								children: permissionLabel(request.requested, PERMISSION_KIND_LABELS, t),
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: t("permission.meta.device"), value: permissionText(request.deviceId, t) || t("common.unknown") }),
							jsx(PermissionMeta, { key: "task", label: t("permission.meta.task"), value: permissionText(request.taskId, t) || "—" }),
							jsx(PermissionMeta, { key: "capability", label: t("permission.meta.capability"), value: permissionText(request.capability, t) || "—" }),
							jsx(PermissionMeta, { key: "scope", label: t("permission.meta.scope"), value: permissionText(request.scope, t) || "—" }),
							jsx(PermissionMeta, { key: "requested", label: t("permission.meta.requested"), value: permissionLabel(request.requested, PERMISSION_KIND_LABELS, t) }),
							jsx(PermissionMeta, { key: "created", label: t("permission.meta.created"), value: formatPermissionTime(request.createdAt, t) }),
							jsx(PermissionMeta, { key: "expires", label: t("permission.meta.expires"), value: formatPermissionTime(request.expiresAt, t) }),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-intent",
						children: PERMISSION_INTENT_FIELDS.map(([field, labelKey]) =>
							jsx("div", {
								key: field,
								className: "astronexus-perm-intent-row",
								children: [
									jsx("span", { className: "astronexus-perm-intent-key", children: t(labelKey) }),
									jsx("span", {
										className: "astronexus-perm-intent-value",
										children: permissionText(intent[field], t) || t("common.notSpecified"),
									}),
								],
							}),
						),
					}),
					jsx("div", {
						className: "astronexus-perm-actions",
						children: [
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("grant", "permanent"); },
								children: t("permission.action.permanent"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("grant", "single"); },
								children: t("permission.action.single"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("grant", "task"); },
								children: t("permission.action.task"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: openParagraph,
								"aria-expanded": paragraphOpen,
								children: t("permission.action.paragraph"),
							}),
							workspaceAvailable
								? jsx("button", {
									type: "button",
									className: "astronexus-perm-btn",
									disabled: busy || !canSubmit,
									onClick: openWorkspace,
									"aria-expanded": workspaceOpen,
									children: t("permission.action.workspace"),
								})
								: null,
							jsx("button", {
								type: "button",
								className: "astronexus-perm-btn",
								disabled: busy || !canSubmit,
								onClick: () => { void submit("deny"); },
								children: t("permission.action.deny"),
							}),
							typeof onCancel === "function"
								? jsx("button", {
									type: "button",
									className: "astronexus-perm-btn",
									disabled: busy || !canSubmit,
									onClick: () => { void cancelRequest(); },
									children: t("permission.action.cancelRequest"),
								})
								: null,
						],
					}),
					paragraphOpen
						? jsx("div", {
							className: "astronexus-perm-editor",
							children: [
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: t("permission.paragraph.stopWhenLabel") }),
										jsx("input", {
											type: "text",
											className: "astronexus-perm-input",
											value: stopWhen,
											placeholder: t("permission.paragraph.placeholder"),
											autoFocus: true,
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (event) => setStopWhen(event.target.value),
											onKeyDown: onStopWhenKeyDown,
										}),
									],
								}),
								trimmedStopWhen === ""
									? jsx("span", { className: "astronexus-perm-hint", children: t("permission.paragraph.requiredHint") })
									: null,
								jsx("div", {
									className: "astronexus-perm-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn astronexus-perm-btn--primary",
											disabled: busy || !canSubmit || trimmedStopWhen === "",
											onClick: submitParagraph,
											children: t("permission.paragraph.confirm"),
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn",
											disabled: busy,
											onClick: () => setParagraphOpen(false),
											children: t("common.cancel"),
										}),
									],
								}),
							],
						})
						: null,
					workspaceOpen && workspaceAvailable
						? jsx("div", {
							className: "astronexus-perm-editor",
							children: [
								workspaceChoices.length > 0 && !workspaceCreating
									? jsx("label", {
										className: "astronexus-perm-field",
										children: [
											jsx("span", { className: "astronexus-perm-label", children: t("permission.workspace.workspaceLabel") }),
											jsx("select", {
												className: "astronexus-perm-input",
												value: workspaceId,
												disabled: busy,
												onChange: (event) => {
													setWorkspaceId(event.target.value);
													if (event.target.value !== NEW_WORKSPACE_CHOICE) setWorkspaceNewName("");
												},
												children: permissionWorkspaceOptions(
													workspaceChoices,
													typeof onCreateWorkspace === "function",
													t,
												).map((option) => jsx("option", {
													key: option.id,
													value: option.id,
													children: option.label,
												})),
											}),
										],
									})
									: jsx("label", {
										className: "astronexus-perm-field",
										children: [
											jsx("span", { className: "astronexus-perm-label", children: t("permission.workspace.newWorkspaceLabel") }),
											jsx("input", {
												type: "text",
												className: "astronexus-perm-input",
												value: workspaceNewName,
												autoComplete: "off",
												spellCheck: false,
												disabled: busy,
												onChange: (event) => setWorkspaceNewName(event.target.value),
											}),
										],
									}),
								workspaceChoices.length === 0 || workspaceCreating
									? jsx("span", { className: "astronexus-perm-hint", children: t("permission.workspace.createHint") })
									: null,
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: t("permission.workspace.pathLabel") }),
										jsx("input", {
											type: "text",
											className: "astronexus-perm-input",
											value: workspacePath,
											placeholder: workspaceTarget.defaultRoot,
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (event) => setWorkspacePath(event.target.value),
										}),
									],
								}),
								jsx("span", { className: "astronexus-perm-hint", children: t("permission.workspace.pathHint") }),
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: t("permission.workspace.modeLabel") }),
										jsx("select", {
											className: "astronexus-perm-input",
											value: workspaceMode,
											disabled: busy,
											onChange: (event) => setWorkspaceMode(event.target.value),
											children: [
												jsx("option", { value: "rw", children: t("permission.workspace.mode.rw") }),
												jsx("option", { value: "ro", children: t("permission.workspace.mode.ro") }),
											],
										}),
									],
								}),
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: t("permission.workspace.nameLabel") }),
										jsx("input", {
											type: "text",
											className: "astronexus-perm-input",
											value: workspaceName,
											placeholder: t("permission.workspace.namePlaceholder"),
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (event) => setWorkspaceName(event.target.value),
										}),
									],
								}),
								jsx("span", { className: "astronexus-perm-hint", children: t("permission.workspace.hint") }),
								jsx("div", {
									className: "astronexus-perm-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn astronexus-perm-btn--primary",
											disabled: busy || !canSubmit || !workspaceReady || workspacePath.trim() === "",
											onClick: submitWorkspace,
											children: workspaceChoices.length > 0 && !workspaceCreating
												? t("permission.workspace.submit")
												: t("permission.workspace.createSubmit"),
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn",
											disabled: busy,
											onClick: () => setWorkspaceOpen(false),
											children: t("common.cancel"),
										}),
									],
								}),
							],
						})
						: null,
				],
			});
		}

		function GrantRow({ grant, onRevoke, t: providedT }) {
			const t = componentTranslator(providedT);
			const [reason, setReason] = useState("user revoked");
			const [busy, setBusy] = useState(false);
			const grantId = permissionText(grant.grantId, t);
			const state = permissionText(grant.state, t);
			const canRevoke = state === "active" && grantId !== "";
			const stateClass = state === "active" || state === "consumed" || state === "revoked" || state === "expired"
				? "astronexus-perm-state--" + state
				: "";

			const revoke = async () => {
				if (busy || !canRevoke) return;
				setBusy(true);
				try {
					await onRevoke(grantId, reason);
				} catch {
					// 撤销失败原因由外层权限面板统一显示。
				} finally {
					setBusy(false);
				}
			};

			const onReasonKeyDown = (event) => {
				if (event.key !== "Enter" || (event.nativeEvent && event.nativeEvent.isComposing)) return;
				event.preventDefault();
				void revoke();
			};

			return jsx("li", {
				className: "astronexus-perm-grant",
				children: [
					jsx("div", {
						className: "astronexus-perm-grant-head",
						children: [
							jsx("span", {
								className: "astronexus-perm-card-title",
								children: permissionText(grant.capability, t) || t("common.unknownCapability"),
							}),
							jsx("span", {
								className: "astronexus-perm-state" + (stateClass === "" ? "" : " " + stateClass),
								children: permissionLabel(state, PERMISSION_STATE_LABELS, t),
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-perm-meta",
						children: [
							jsx(PermissionMeta, { key: "device", label: t("permission.meta.device"), value: permissionText(grant.deviceId, t) || t("common.unknown") }),
							jsx(PermissionMeta, { key: "kind", label: t("permission.meta.kind"), value: permissionLabel(grant.kind, PERMISSION_KIND_LABELS, t) }),
							jsx(PermissionMeta, { key: "scope", label: t("permission.meta.scope"), value: permissionText(grant.scope, t) || "—" }),
							jsx(PermissionMeta, { key: "stopWhen", label: t("permission.meta.stopWhen"), value: permissionText(grant.stopWhen, t) || "—" }),
							jsx(PermissionMeta, { key: "created", label: t("permission.meta.created"), value: formatPermissionTime(grant.createdAt, t) }),
							jsx(PermissionMeta, { key: "used", label: t("permission.meta.used"), value: formatPermissionTime(grant.usedAt, t) }),
							jsx(PermissionMeta, { key: "revoked", label: t("permission.meta.revoked"), value: formatPermissionTime(grant.revokedAt, t) }),
							jsx(PermissionMeta, { key: "reason", label: t("permission.meta.reason"), value: permissionText(grant.revokeReason, t) || "—" }),
							jsx(PermissionMeta, { key: "expires", label: t("permission.meta.expires"), value: formatPermissionTime(grant.expiresAt, t) }),
						],
					}),
					canRevoke
						? jsx("div", {
							className: "astronexus-perm-editor",
							children: [
								jsx("label", {
									className: "astronexus-perm-field",
									children: [
										jsx("span", { className: "astronexus-perm-label", children: t("permission.revoke.reasonLabel") }),
										jsx("input", {
											type: "text",
											className: "astronexus-perm-input",
											value: reason,
											placeholder: t("permission.revoke.reasonPlaceholder"),
											autoComplete: "off",
											spellCheck: false,
											disabled: busy,
											onChange: (event) => setReason(event.target.value),
											onKeyDown: onReasonKeyDown,
										}),
									],
								}),
								jsx("div", {
									className: "astronexus-perm-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-perm-btn astronexus-perm-btn--primary",
											disabled: busy,
											onClick: () => { void revoke(); },
											children: t("permission.revoke.submit"),
										}),
									],
								}),
							],
						})
						: null,
				],
			});
		}

		function PermissionsPanel({ sessionId, inPanel = false, t: providedT }) {
			const t = componentTranslator(providedT);
			const [pending, setPending] = useState([]);
			const [grants, setGrants] = useState([]);
			const [workspaces, setWorkspaces] = useState([]);
			const [history, setHistory] = useState([]);
			const [historyError, setHistoryError] = useState("");
			const [loadError, setLoadError] = useState("");
			const [actionError, setActionError] = useState("");
			const [hasLoaded, setHasLoaded] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);
			const [grantsOpen, setGrantsOpen] = useState(false);
			const [historyOpen, setHistoryOpen] = useState(false);
			const liveStream = useRef(false);
			const notifiedPending = useRef(new Set());
			const [notificationPermission, setNotificationPermission] = useState(() =>
				permissionNotificationPermission(permissionBrowserNotification()));

			const reload = useCallback(() => setReloadToken((value) => value + 1), []);

			// 必须由用户手势触发；按钮只在权限为 default 时显示，浏览器拒绝后静默退化。
			const requestNotifications = useCallback(() => {
				const NotificationCtor = permissionBrowserNotification();
				if (typeof NotificationCtor !== "function" || typeof NotificationCtor.requestPermission !== "function") {
					setNotificationPermission("unsupported");
					return;
				}
				const sync = () => setNotificationPermission(permissionNotificationPermission(NotificationCtor));
				try {
					const result = NotificationCtor.requestPermission(sync);
					if (result && typeof result.then === "function") void result.then(sync, sync);
				} catch (error) {
					sync();
				}
			}, []);

			useEffect(() => {
				let alive = true;
				let timer = null;
				let controller = null;
				let inFlight = false;
				let source = null;

				const load = async () => {
					if (!sessionId) return;
					if (controller) controller.abort();
					controller = new AbortController();
					const signal = controller.signal;
					inFlight = true;
					try {
						const encodedSession = encodeURIComponent(sessionId);
						const [pendingPayload, grantsPayload, workspacePayload] = await Promise.all([
							permissionRequestJson(PERMISSION_API + "/pending?sessionId=" + encodedSession, { signal }, t),
							permissionRequestJson(PERMISSION_API + "/grants?sessionId=" + encodedSession, { signal }, t),
							permissionRequestJson(PERMISSION_API + "/workspaces", { signal }, t).catch(() => ({ workspaces: [] })),
						]);
						if (!alive) return;
						setPending(permissionObjects(pendingPayload.requests));
						setGrants(permissionObjects(grantsPayload.grants));
						setWorkspaces(permissionObjects(workspacePayload.workspaces));
						notifiedPending.current = permissionNewPending(
							notifiedPending.current,
							pendingPayload.requests,
						).seen;
						setLoadError("");
						setHasLoaded(true);
					} catch (failure) {
						if (!alive) return;
						if (failure && failure.name === "AbortError") return;
						setLoadError(t("permission.error.load"));
					} finally {
						if (controller && controller.signal === signal) inFlight = false;
					}
				};

				const startPolling = () => {
					if (timer !== null) return;
					timer = setInterval(() => {
						if (document.hidden || inFlight) return;
						void load();
					}, PERMISSION_POLL_MS);
				};

				const stopPolling = () => {
					if (timer !== null) {
						clearInterval(timer);
						timer = null;
					}
				};

				const stopSource = () => {
					liveStream.current = false;
					if (source === null) return;
					source.removeEventListener("permissions", onStream);
					source.onopen = null;
					source.onerror = null;
					source.close();
					source = null;
				};

				const onStream = (event) => {
					if (!alive || source === null) return;
					let payload;
					try {
						payload = JSON.parse(event.data);
					} catch {
						return;
					}
					const snapshot = permissionStreamSnapshot(payload);
					if (snapshot === null) return;
					liveStream.current = true;
					stopPolling();
					const notificationPlan = permissionNotificationPlan({
						notification: permissionBrowserNotification(),
						seen: notifiedPending.current,
						pending: snapshot.pending,
					}, t);
					notifiedPending.current = notificationPlan.seen;
					for (const item of notificationPlan.notifications) showPermissionNotification(item);
					setPending(snapshot.pending);
					setGrants(snapshot.grants);
					setHistory(snapshot.requests);
					setLoadError("");
					setHistoryError("");
					setHasLoaded(true);
				};

				// 优先 SSE；不可用或断开时回退到 2 秒轮询（EventSource 自身会重连）。
				const connect = () => {
					if (!sessionId || typeof EventSource !== "function") {
						startPolling();
						return;
					}
					stopSource();
					let created;
					try {
						created = new EventSource(
							PERMISSION_API + "/stream?sessionId=" + encodeURIComponent(sessionId),
						);
					} catch {
						startPolling();
						return;
					}
					source = created;
					created.addEventListener("permissions", onStream);
					created.onopen = () => {
						if (source !== created) return;
						liveStream.current = true;
						stopPolling();
					};
					created.onerror = () => {
						if (source !== created) return;
						liveStream.current = false;
						if (!document.hidden) startPolling();
					};
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stopPolling();
						stopSource();
						if (controller) controller.abort();
						return;
					}
					stopPolling();
					void load();
					connect();
				};

				if (!document.hidden) {
					void load();
					connect();
				}
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stopPolling();
					stopSource();
					document.removeEventListener("visibilitychange", onVisibilityChange);
					if (controller) controller.abort();
				};
			}, [sessionId, reloadToken]);

			// 历史请求独立轮询：即使该路由失败、变慢或不存在，也不影响待审批/授予的加载与操作。
			useEffect(() => {
				let alive = true;
				let timer = null;
				let controller = null;
				let inFlight = false;

				const loadHistory = async () => {
					if (!sessionId) return;
					if (controller) controller.abort();
					controller = new AbortController();
					const signal = controller.signal;
					inFlight = true;
					try {
						const encodedSession = encodeURIComponent(sessionId);
						const payload = await permissionRequestJson(
							PERMISSION_API + "/requests?sessionId=" + encodedSession
								+ "&limit=" + String(PERMISSION_HISTORY_FETCH_LIMIT),
							{ signal },
							t,
						);
						if (!alive || signal.aborted) return;
						setHistory(permissionObjects(payload.requests));
						setHistoryError("");
					} catch (failure) {
						if (!alive || signal.aborted) return;
						if (failure && failure.name === "AbortError") return;
						// 保留上一次成功加载的历史；失败只在历史区提示，不清空列表、不覆盖待审批错误。
						setHistoryError(t("permission.error.history"));
					} finally {
						if (controller && controller.signal === signal) inFlight = false;
					}
				};

				const start = () => {
					if (timer !== null) return;
					timer = setInterval(() => {
						if (document.hidden || inFlight || liveStream.current) return;
						void loadHistory();
					}, PERMISSION_POLL_MS);
				};

				const stop = () => {
					if (timer !== null) {
						clearInterval(timer);
						timer = null;
					}
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stop();
						if (controller) controller.abort();
						return;
					}
					stop();
					void loadHistory();
					start();
				};

				if (!document.hidden) {
					void loadHistory();
					start();
				}
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stop();
					document.removeEventListener("visibilitychange", onVisibilityChange);
					if (controller) controller.abort();
				};
			}, [sessionId, reloadToken]);

			const answer = useCallback(async (requestId, decision, kind, stopWhen, extra) => {
				const body = { requestId, decision };
				if (kind !== undefined) body.kind = kind;
				if (stopWhen !== undefined) body.stopWhen = stopWhen;
				if (extra !== null && typeof extra === "object" && !Array.isArray(extra)) {
					for (const [key, value] of Object.entries(extra)) {
						if (key === "requestId" || key === "decision" || key === "kind" || key === "stopWhen") continue;
						body[key] = value;
					}
				}
				setActionError("");
				try {
					await permissionRequestJson(PERMISSION_API + "/answer", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}, t);
				} catch (failure) {
					setActionError(t("permission.error.submit", {
						message: permissionErrorMessage(failure, t("common.pleaseRetry")),
					}));
					throw failure;
				} finally {
					reload();
				}
			}, [reload]);

			const createWorkspace = useCallback(async (name) => {
				setActionError("");
				try {
					const payload = await permissionRequestJson(PERMISSION_API + "/workspaces", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ name }),
					}, t);
					const workspace = permissionObject(payload?.workspace);
					if (permissionText(workspace.workspaceId, t).trim() === "") {
						throw new Error(t("common.pleaseRetry"));
					}
					return workspace;
				} catch (failure) {
					setActionError(t("permission.error.submit", {
						message: permissionErrorMessage(failure, t("common.pleaseRetry")),
					}));
					throw failure;
				}
			}, [t]);

			const cancelRequest = useCallback(async (requestId) => {
				setActionError("");
				try {
					await permissionRequestJson(PERMISSION_API + "/cancel", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({ requestId, reason: "owner cancelled request" }),
					}, t);
				} catch (failure) {
					setActionError(t("permission.error.cancel", {
						message: permissionErrorMessage(failure, t("common.pleaseRetry")),
					}));
					throw failure;
				} finally {
					reload();
				}
			}, [reload]);

			const revoke = useCallback(async (grantId, reason) => {
				const trimmed = permissionText(reason).trim();
				const body = {
					grantId,
					reason: trimmed === "" ? "user revoked" : trimmed,
				};
				setActionError("");
				try {
					await permissionRequestJson(PERMISSION_API + "/revoke", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}, t);
				} catch (failure) {
					setActionError(t("permission.error.revoke", {
						message: permissionErrorMessage(failure, t("common.pleaseRetry")),
					}));
					throw failure;
				} finally {
					reload();
				}
			}, [reload]);

			const activeGrantCount = grants.reduce((count, grant) =>
				count + (permissionText(grant.state) === "active" ? 1 : 0), 0);
			const showLoadHint = hasLoaded && loadError !== "";
			const panel = permissionPanelState({
				pending,
				grants,
				history,
				historyError,
				showLoadHint,
				actionError,
			});
			const historyRows = panel.historyRows;
			const showHistoryHint = panel.showHistoryHint;
			if (!panel.visible && !inPanel) return null;

			return jsx("section", {
				className: "astronexus-perm-root" + (inPanel ? " astronexus-perm-root--panel" : ""),
				"aria-label": t("permission.panel.aria"),
				children: [
					!panel.visible
						? jsx("p", {
							className: "astronexus-perm-hint",
							role: "status",
							children: t("permission.panel.empty"),
						})
						: null,
					actionError
						? jsx("p", { className: "astronexus-perm-error", role: "alert", children: actionError })
						: null,
					pending.length > 0 && notificationPermission === "default"
						? jsx("div", {
							className: "astronexus-perm-notify",
							children: [
								jsx("span", {
									className: "astronexus-perm-hint",
									children: t("permission.notify.hint"),
								}),
								jsx("button", {
									type: "button",
									className: "astronexus-perm-btn",
									onClick: requestNotifications,
									children: t("permission.notify.enable"),
								}),
							],
						})
						: null,
					pending.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("div", {
									className: "astronexus-perm-heading",
									children: [
										jsx("span", { children: t("permission.section.pending") }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: t("permission.count.pending", { count: pending.length }),
										}),
									],
								}),
								jsx("ul", {
									className: "astronexus-perm-list astronexus-perm-list--pending",
									children: pending.map((request, index) => jsx(PendingRequestCard, {
										key: permissionText(request.requestId, t) || "pending-" + String(index),
										request,
										onAnswer: answer,
										onCancel: cancelRequest,
										onCreateWorkspace: createWorkspace,
										workspaces,
										t,
									})),
								}),
							],
						})
						: null,
					grants.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-perm-toggle",
									"aria-expanded": grantsOpen,
									onClick: () => setGrantsOpen((open) => !open),
									children: [
										jsx("span", { className: "astronexus-perm-chevron", "aria-hidden": true, children: grantsOpen ? "▾" : "▸" }),
										jsx("span", { children: t("permission.section.grants") }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: activeGrantCount > 0
												? t("permission.count.grantsWithActive", {
													count: grants.length,
													active: activeGrantCount,
												})
												: t("permission.count.grants", { count: grants.length }),
										}),
									],
								}),
								grantsOpen
									? jsx("ul", {
										className: "astronexus-perm-list astronexus-perm-list--grants",
										children: grants.map((grant, index) => jsx(GrantRow, {
											key: permissionText(grant.grantId, t) || "grant-" + String(index),
											grant,
											onRevoke: revoke,
											t,
										})),
									})
									: null,
							],
						})
						: null,
					historyRows.length > 0
						? jsx("div", {
							className: "astronexus-perm-section",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-perm-toggle",
									"aria-expanded": historyOpen,
									onClick: () => setHistoryOpen((open) => !open),
									children: [
										jsx("span", { className: "astronexus-perm-chevron", "aria-hidden": true, children: historyOpen ? "▾" : "▸" }),
										jsx("span", { children: t("permission.section.history") }),
										jsx("span", {
											className: "astronexus-perm-count",
											children: t("permission.count.history", { count: historyRows.length }),
										}),
									],
								}),
								historyOpen
									? jsx("ul", {
										className: "astronexus-perm-list astronexus-perm-list--history",
										children: historyRows.map((request, index) => jsx(PermissionHistoryRow, {
											key: permissionText(request.requestId, t) || "history-" + String(index),
											request,
											t,
										})),
									})
									: null,
								historyError !== ""
									? jsx("p", { className: "astronexus-perm-hint", role: "status", children: historyError })
									: null,
							],
						})
						: null,
					showHistoryHint && historyRows.length === 0
						? jsx("p", { className: "astronexus-perm-hint", role: "status", children: historyError })
						: null,
					showLoadHint
						? jsx("p", { className: "astronexus-perm-hint", role: "status", children: loadError })
						: null,
				],
			});
		}

		function DevicePermissionsSection(props) {
			const t = componentTranslator(props && props.t);
			const sessionId = permissionText(props && props.sessionId, t);
			if (sessionId === "") return null;
			return jsx(PermissionsPanel, { key: sessionId, sessionId, inPanel: true, t });
		}

		function goalPanelStatus(goal, activation, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(goal);
			const phase = permissionText(value.phase, t).trim() || "active";
			const state = permissionText(activation, t).trim();
			const disarmed = phase === "active" && state === "disarmed";
			return {
				phase,
				disarmed,
				phaseLabel: phase === "paused"
					? t("goal.phase.paused")
					: phase === "blocked"
						? t("goal.phase.blocked")
						: disarmed ? t("goal.phase.disarmed") : t("goal.phase.active"),
				resume: phase !== "active" || disarmed,
				toggleDisabled: phase === "active" && state === "",
			};
		}

		function GoalPanelSection(props) {
			const t = componentTranslator(props && props.t);
			const sessionId = permissionText(props && props.sessionId, t);
			const [goal, setGoal] = useState(null);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [editing, setEditing] = useState(false);
			const [draft, setDraft] = useState("");
			const [activationSnapshot, setActivationSnapshot] = useState(undefined);
			const [sessionOpen, setSessionOpen] = useState(false);
			const [sessionRunning, setSessionRunning] = useState(false);
			const [resetEpoch, setResetEpoch] = useState(0);
			useEffect(() => {
				if (sessionId === "") {
					setGoal(null);
					return undefined;
				}
				const binding = workspaceSessionService && typeof workspaceSessionService.binding === "function"
					? workspaceSessionService.binding(sessionId)
					: undefined;
				const face = binding
					&& binding.session
					&& binding.session.projections
					&& typeof binding.session.projections.faceOf === "function"
					? binding.session.projections.faceOf("goal")
					: undefined;
				if (!face) {
					setGoal(null);
					return undefined;
				}
				const read = () => {
					try {
						const snapshot = typeof face.getSnapshot === "function" ? face.getSnapshot() : undefined;
						setGoal(snapshot && snapshot.goal ? snapshot.goal : null);
					} catch {
						setGoal(null);
					}
				};
				read();
				const unsubscribe = typeof face.subscribe === "function" ? face.subscribe(read) : undefined;
				return () => {
					if (typeof unsubscribe === "function") unsubscribe();
				};
			}, [sessionId]);
			useEffect(() => {
				if (sessionId === "") {
					setSessionOpen(false);
					setSessionRunning(false);
					return undefined;
				}
				const binding = workspaceSessionService && typeof workspaceSessionService.binding === "function"
					? workspaceSessionService.binding(sessionId)
					: undefined;
				const session = binding && binding.session ? binding.session : undefined;
				if (!session || typeof session.getSnapshot !== "function" || typeof session.subscribe !== "function") {
					setSessionOpen(false);
					setSessionRunning(false);
					return undefined;
				}
				const read = () => {
					try {
						const snapshot = session.getSnapshot();
						const openState = snapshot && typeof snapshot.openState === "string"
							? snapshot.openState
							: "open";
						setSessionOpen(openState === "open");
						setSessionRunning(Boolean(snapshot && snapshot.running));
					} catch {
						setSessionOpen(false);
						setSessionRunning(false);
					}
				};
				read();
				const unsubscribe = session.subscribe(read);
				return () => {
					if (typeof unsubscribe === "function") unsubscribe();
				};
			}, [sessionId]);
			useEffect(() => {
				if (typeof workspaceConnectionResetSubscribe !== "function") return undefined;
				const unsubscribe = workspaceConnectionResetSubscribe(() => setResetEpoch((value) => value + 1));
				return () => {
					if (typeof unsubscribe === "function") unsubscribe();
				};
			}, []);
			useEffect(() => {
				if (sessionId === "") return undefined;
				if (!workspaceRemoteService || typeof workspaceRemoteService.$on !== "function") return undefined;
				const unsubscribe = workspaceRemoteService.$on("goal/activation-changed", (event) => {
					if (!event || event.sessionId !== sessionId) return;
					const next = event.goal;
					if (
						!next
						|| typeof next !== "object"
						|| (next.activation !== "armed" && next.activation !== "disarmed")
					) {
						setActivationSnapshot(undefined);
						return;
					}
					setActivationSnapshot({
						id: next.id,
						revision: next.revision,
						activation: next.activation,
					});
				});
				return () => {
					if (typeof unsubscribe === "function") unsubscribe();
				};
			}, [sessionId]);
			const goalPhase = goal === null || goal === undefined ? "" : permissionText(goal.phase, t).trim();
			const goalId = goal === null || goal === undefined ? "" : String(goal.id ?? "");
			const goalRevision = goal === null || goal === undefined ? "" : String(goal.revision ?? "");
			useEffect(() => {
				if (sessionId === "" || !sessionOpen) {
					setActivationSnapshot(undefined);
					return undefined;
				}
				if (goalPhase !== "active") {
					setActivationSnapshot(undefined);
					return undefined;
				}
				if (!workspaceGoalRemote || typeof workspaceGoalRemote.get !== "function") {
					return undefined;
				}
				let alive = true;
				void (async () => {
					try {
						const result = await workspaceGoalRemote.get(sessionId);
						if (!alive || !result) return;
						if (result.ok === false) return;
						const view = result.ok === true ? result.value : result;
						if (!view || typeof view !== "object") return;
						if (String(view.id) !== goalId) return;
						if (String(view.revision) !== goalRevision) return;
						if (view.activation !== "armed" && view.activation !== "disarmed") return;
						setActivationSnapshot({
							id: view.id,
							revision: view.revision,
							activation: view.activation,
						});
					} catch {
						// Activation is optional; keep any live event snapshot.
					}
				})();
				return () => { alive = false; };
			}, [sessionId, sessionOpen, sessionRunning, resetEpoch, goalPhase, goalId, goalRevision]);
			const activation = activationSnapshot !== undefined
				&& activationSnapshot !== null
				&& goal !== null && goal !== undefined
				&& String(activationSnapshot.id) === String(goal.id)
				&& String(activationSnapshot.revision) === String(goal.revision)
				? activationSnapshot.activation
				: undefined;
			if (goal === null || goal === undefined) return null;
			const status = goalPanelStatus(goal, activation, t);
			const phase = status.phase;
			if (phase === "complete") return null;
			const phaseLabel = status.phaseLabel;
			const objective = permissionText(goal.objective).trim() || t("goal.noObjective");
			const blocked = goal.blockedReason && typeof goal.blockedReason === "object"
				&& typeof goal.blockedReason.message === "string"
				? goal.blockedReason.message.trim()
				: typeof goal.blockedReason === "string"
					? goal.blockedReason.trim()
					: "";
			const ref = { id: goal.id, revision: goal.revision };
			const run = async (action) => {
				if (busy) return false;
				if (!workspaceGoalRemote) {
					setError(t("goal.error.unavailable"));
					return false;
				}
				setBusy(true);
				setError("");
				try {
					const result = await action(workspaceGoalRemote, ref);
					if (result && result.ok === false) {
						const message = result.error && typeof result.error.message === "string"
							? result.error.message
							: "";
						setError(message === "" ? t("goal.error.action") : message);
						return false;
					}
					return true;
				} catch (failure) {
					setError(permissionErrorMessage(failure, t("goal.error.action")));
					return false;
				} finally {
					setBusy(false);
				}
			};
			const saveEdit = async () => {
				const next = draft.trim();
				if (next === "") return;
				const ok = await run((remote, current) => remote.edit(sessionId, current, { objective: next }));
				if (ok) setEditing(false);
			};
			const toggle = status.resume
				? () => run((remote, current) => remote.resume(sessionId, current))
				: () => run((remote, current) => remote.pause(sessionId, current));
			const actions = [
				jsx("button", {
					key: "edit",
					type: "button",
					className: "astronexus-goal-btn",
					disabled: busy,
					onClick: () => { setDraft(objective); setEditing(true); setError(""); },
					children: t("goal.action.edit"),
				}),
				jsx("button", {
					key: "toggle",
					type: "button",
					className: "astronexus-goal-btn",
					disabled: busy || status.toggleDisabled,
					onClick: () => { void toggle(); },
					children: status.resume ? t("goal.action.resume") : t("goal.action.pause"),
				}),
				jsx("button", {
					key: "clear",
					type: "button",
					className: "astronexus-goal-btn astronexus-goal-btn--danger",
					disabled: busy,
					onClick: () => { void run((remote, current) => remote.clear(sessionId, current)); },
					children: t("goal.action.clear"),
				}),
			];
			return jsx("div", {
				className: "astronexus-goal-panel",
				children: [
					jsx("div", {
						key: "head",
						className: "astronexus-goal-head",
						children: jsx("span", { className: "astronexus-goal-chip", children: phaseLabel }),
					}),
					editing
						? jsx("div", {
							key: "editor",
							className: "astronexus-goal-editor",
							children: [
								jsx("input", {
									key: "input",
									type: "text",
									className: "astronexus-goal-input",
									value: draft,
									disabled: busy,
									"aria-label": t("goal.objective.aria"),
									onChange: (event) => setDraft(event.target.value),
									onKeyDown: (event) => {
										if (event.key === "Enter") {
											event.preventDefault();
											void saveEdit();
										} else if (event.key === "Escape") {
											event.preventDefault();
											setEditing(false);
											setError("");
										}
									},
								}),
								jsx("button", {
									key: "save",
									type: "button",
									className: "astronexus-goal-btn",
									disabled: busy,
									onClick: () => { void saveEdit(); },
									children: t("goal.action.save"),
								}),
								jsx("button", {
									key: "cancel",
									type: "button",
									className: "astronexus-goal-btn",
									disabled: busy,
									onClick: () => { setEditing(false); setError(""); },
									children: t("goal.action.cancel"),
								}),
							],
						})
						: jsx("p", { key: "objective", className: "astronexus-goal-objective", children: objective }),
					blocked !== ""
						? jsx("p", {
							key: "blocked",
							className: "astronexus-goal-blocked",
							children: t("goal.blocked", { message: blocked }),
						})
						: null,
					jsx("div", { key: "actions", className: "astronexus-goal-actions", children: actions }),
					error !== ""
						? jsx("p", { key: "error", className: "astronexus-goal-error", role: "alert", children: error })
						: null,
				],
			});
		}

		function DeviceMeta({ label, value }) {
			return jsx("div", {
				className: "astronexus-device-meta-item",
				children: [
					jsx("span", { className: "astronexus-device-meta-key", children: label }),
					jsx("span", { className: "astronexus-device-meta-value", children: value }),
				],
			});
		}

		function DeviceCard({ device, onAction, t: providedT }) {
			const t = componentTranslator(providedT);
			const [editing, setEditing] = useState(false);
			const [draft, setDraft] = useState(device.label);
			const [confirm, setConfirm] = useState("");
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");

			useEffect(() => {
				if (!editing) setDraft(device.label);
			}, [device.label, editing]);

			const run = async (action, payload) => {
				if (busy) return;
				setBusy(true);
				setError("");
				try {
					await onAction(action, payload);
					setConfirm("");
					setEditing(false);
				} catch (failure) {
					setError(permissionErrorMessage(failure, t("common.operationFailed")));
				} finally {
					setBusy(false);
				}
			};

			const healthText = device.healthStatus === "" || device.healthDetail === "—"
				? device.healthLabel
				: device.healthLabel + " · " + device.healthDetail;
			const route = device.route;
			const showRoute = route.present === true;
			const confirmInfo = confirm === "revoke"
				? {
					label: t("device.confirm.revoke.label"),
					title: t("device.confirm.revoke.title"),
					hint: t("device.confirm.revoke.hint"),
					buttonClass: "astronexus-device-btn--danger",
					buttonLabel: t("device.confirm.revoke.button"),
				}
				: confirm === "delete"
					? {
						label: t("device.confirm.delete.label"),
						title: t("device.confirm.delete.title"),
						hint: t("device.confirm.delete.hint"),
						buttonClass: "astronexus-device-btn--danger",
						buttonLabel: t("device.confirm.delete.button"),
					}
				: confirm === "rotate"
					? {
						label: t("device.confirm.rotate.label"),
						title: t("device.confirm.rotate.title"),
						hint: t("device.confirm.rotate.hint"),
						buttonClass: "astronexus-device-btn--primary",
						buttonLabel: t("device.confirm.rotate.button"),
					}
					: confirm === "route-disable"
						? {
							label: t("device.confirm.routeDisable.label"),
							title: t("device.confirm.routeDisable.title"),
							hint: t("device.confirm.routeDisable.hint"),
							buttonClass: "astronexus-device-btn--danger",
							buttonLabel: t("device.confirm.routeDisable.button"),
						}
						: confirm === "route-clear"
							? {
								label: t("device.confirm.routeClear.label"),
								title: t("device.confirm.routeClear.title"),
								hint: t("device.confirm.routeClear.hint"),
								buttonClass: "astronexus-device-btn--danger",
								buttonLabel: t("device.confirm.routeClear.button"),
							}
							: null;

			return jsx("li", {
				className: "astronexus-device-card",
				"data-device-status": device.status,
				children: [
					jsx("div", {
						className: "astronexus-device-card-head",
						children: [
							jsx("span", { className: "astronexus-device-name", children: device.label }),
							jsx("span", { className: "astronexus-device-chip " + device.statusClass, children: device.statusLabel }),
							jsx("span", { className: "astronexus-device-chip " + device.onlineClass, children: device.onlineLabel }),
							jsx("span", { className: "astronexus-device-chip", children: device.kindLabel }),
							showRoute && route.primary
								? jsx("span", { className: "astronexus-device-chip", children: route.primaryLabel })
								: null,
							showRoute
								? jsx("span", { className: "astronexus-device-chip", children: route.enablementLabel })
								: null,
							showRoute
								? jsx("span", { className: "astronexus-device-chip", children: route.advertisedLabel })
								: null,
						],
					}),
					jsx("div", {
						className: "astronexus-device-meta",
						children: [
							jsx(DeviceMeta, { key: "id", label: t("device.meta.id"), value: device.agentId || "—" }),
							jsx(DeviceMeta, { key: "source", label: t("device.meta.source"), value: device.sourceLabel }),
							jsx(DeviceMeta, { key: "lastSeen", label: t("device.meta.lastSeen"), value: device.lastSeenAt }),
							jsx(DeviceMeta, { key: "version", label: t("device.meta.version"), value: device.version }),
							jsx(DeviceMeta, { key: "health", label: t("device.meta.health"), value: healthText }),
							jsx(DeviceMeta, { key: "capabilities", label: t("device.meta.capabilities"), value: device.capabilities }),
							jsx(DeviceMeta, { key: "declared", label: t("device.meta.declared"), value: device.declared }),
							showRoute
								? jsx(DeviceMeta, { key: "route-provider", label: t("device.meta.routeProvider"), value: route.providerName })
								: null,
							showRoute
								? jsx(DeviceMeta, { key: "route-tool", label: t("device.meta.routeTool"), value: route.toolName })
								: null,
							showRoute
								? jsx(DeviceMeta, { key: "route-requires", label: t("device.meta.routeRequires"), value: route.requires })
								: null,
							showRoute
								? jsx(DeviceMeta, { key: "route-online", label: t("device.meta.routeOnline"), value: route.onlineLabel })
								: null,
							jsx(DeviceMeta, { key: "tokens", label: t("device.meta.tokens"), value: device.tokenSummary }),
							jsx(DeviceMeta, {
								key: "rotation",
								label: t("device.meta.rotation"),
								value: device.rotationRequested
									? t("device.rotation.withTime", {
										state: device.rotationState,
										time: device.rotationRequestedAt,
									})
									: device.rotationState,
							}),
							jsx(DeviceMeta, { key: "created", label: t("device.meta.created"), value: device.createdAt }),
							device.status === "revoked"
								? jsx(DeviceMeta, { key: "revokedAt", label: t("device.meta.revokedAt"), value: device.revokedAt })
								: null,
							device.status === "revoked"
								? jsx(DeviceMeta, { key: "revokeReason", label: t("device.meta.revokeReason"), value: device.revokeReason })
								: null,
						],
					}),
					editing
						? jsx("div", {
							className: "astronexus-device-row",
							children: [
								jsx("input", {
									type: "text",
									className: "astronexus-device-input",
									value: draft,
									maxLength: DEVICE_LABEL_MAX,
									placeholder: t("device.name.placeholder"),
									"aria-label": t("device.name.aria"),
									disabled: busy,
									onChange: (event) => setDraft(event.target.value),
								}),
								jsx("button", {
									type: "button",
									className: "astronexus-device-btn astronexus-device-btn--primary",
									disabled: busy,
									onClick: () => { void run("rename", { agentId: device.agentId, label: draft }); },
									children: busy ? t("device.action.saving") : t("device.action.save"),
								}),
								jsx("button", {
									type: "button",
									className: "astronexus-device-btn",
									disabled: busy,
									onClick: () => {
										setEditing(false);
										setError("");
										setDraft(device.label);
									},
									children: t("common.cancel"),
								}),
							],
						})
						: jsx("div", {
							className: "astronexus-device-actions",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-device-btn",
									disabled: busy,
									onClick: () => {
										setDraft(device.label);
										setConfirm("");
										setError("");
										setEditing(true);
									},
									children: t("device.action.rename"),
								}),
								showRoute && !route.primary
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => { void run("route-primary", { agentId: device.agentId }); },
										children: t("device.action.setPrimary"),
									})
									: null,
								showRoute && route.enablement !== "enabled"
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => { void run("route-enable", { agentId: device.agentId }); },
										children: t("device.action.enableRoute"),
									})
									: null,
								showRoute && route.enablement !== "disabled"
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => {
											setConfirm(deviceRouteConfirmation("route-disable"));
											setError("");
										},
										children: t("device.action.disableRoute"),
									})
									: null,
								showRoute
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => {
											setConfirm(deviceRouteConfirmation("route-clear"));
											setError("");
										},
										children: t("device.action.clearOverride"),
									})
									: null,
								device.canRotate
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										disabled: busy,
										onClick: () => {
											setConfirm("rotate");
											setError("");
										},
										children: t("device.action.rotate"),
									})
									: null,
								device.canRevoke
									? jsx("button", {
										type: "button",
										className: "astronexus-device-btn astronexus-device-btn--danger",
										disabled: busy,
										onClick: () => {
											setConfirm("revoke");
											setError("");
										},
										children: t("device.action.revoke"),
									})
									: null,
								jsx("button", {
									type: "button",
									className: "astronexus-device-btn astronexus-device-btn--danger",
									disabled: busy,
									onClick: () => {
										setConfirm("delete");
										setError("");
									},
									children: t("device.action.delete"),
								}),
							],
						}),
					confirmInfo !== null
						? jsx("div", {
							className: "astronexus-device-confirm",
							role: "group",
							"aria-label": confirmInfo.label,
							children: [
								jsx("p", {
									className: "astronexus-device-confirm-title",
									children: confirmInfo.title,
								}),
								jsx("p", {
									className: "astronexus-device-hint",
									children: confirmInfo.hint,
								}),
								jsx("div", {
									className: "astronexus-device-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-device-btn " + confirmInfo.buttonClass,
											disabled: busy,
											onClick: () => { void run(confirm, { agentId: device.agentId }); },
											children: busy ? t("device.action.submitting") : confirmInfo.buttonLabel,
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-device-btn",
											disabled: busy,
											onClick: () => {
												setConfirm("");
												setError("");
											},
											children: t("common.cancel"),
										}),
									],
								}),
							],
						})
						: null,
					error !== ""
						? jsx("p", { className: "astronexus-device-error", role: "alert", children: error })
						: null,
				],
			});
		}

		function DevicePairingCard(props) {
			const t = componentTranslator(props && props.t);
			const [label, setLabel] = useState("");
			const [legacyKind, setLegacyKind] = useState(false);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [pairing, setPairing] = useState(null);
			const [knownAgents, setKnownAgents] = useState([]);
			const view = pairing === null ? null : devicePairingView(pairing, t);

			useEffect(() => {
				if (pairing === null) return;
				const known = new Set(knownAgents);
				const devices = Array.isArray(props && props.devices) ? props.devices : [];
				if (devices.some((device) => (
					device !== null
					&& typeof device === "object"
					&& typeof device.agentId === "string"
					&& device.agentId !== ""
					&& !known.has(device.agentId)
				))) {
					setPairing(null);
				}
			}, [pairing, knownAgents, props && props.devices]);

			useEffect(() => {
				if (pairing === null) return undefined;
				const expiresAt = Number(pairing.expiresAt);
				if (!Number.isFinite(expiresAt)) return undefined;
				const delay = expiresAt - Date.now();
				if (delay <= 0) {
					setPairing(null);
					return undefined;
				}
				const timer = setTimeout(() => setPairing(null), Math.min(delay, 2_147_483_647));
				return () => clearTimeout(timer);
			}, [pairing]);

			const generate = async () => {
				if (busy) return;
				setError("");
				let body;
				try {
					body = devicePairRequest({ label, legacyKind }, t);
				} catch (failure) {
					setError(permissionErrorMessage(failure, t("device.pair.error.checkName")));
					return;
				}
				setBusy(true);
				try {
					const payload = await permissionRequestJson(DEVICE_API + "/pair", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}, t);
					setPairing(permissionObject(payload.pairing));
					setKnownAgents((Array.isArray(props && props.devices) ? props.devices : [])
						.map((device) => (device && typeof device.agentId === "string" ? device.agentId : ""))
						.filter((agentId) => agentId !== ""));
					setLabel("");
					setLegacyKind(false);
				} catch (failure) {
					setError(t("device.pair.error.generate", {
						message: permissionErrorMessage(failure, t("common.pleaseRetry")),
					}));
				} finally {
					setBusy(false);
				}
			};

			return jsx("div", {
				className: "astronexus-device-panel",
				children: [
					jsx("h3", { className: "astronexus-device-panel-title", children: t("device.pair.title") }),
					jsx("p", {
						className: "astronexus-device-hint",
						children: t("device.pair.hint"),
					}),
					jsx("div", {
						className: "astronexus-device-field",
						children: [
							jsx("label", { className: "astronexus-device-label", children: t("device.pair.label") }),
							jsx("input", {
								type: "text",
								className: "astronexus-device-input",
								value: label,
								maxLength: DEVICE_LABEL_MAX,
								placeholder: t("device.pair.placeholder"),
								"aria-label": t("device.name.aria"),
								disabled: busy,
								onChange: (event) => setLabel(event.target.value),
							}),
						],
					}),
					jsx("details", {
						className: "astronexus-device-advanced",
						children: [
							jsx("summary", { children: t("device.pair.advanced") }),
							jsx("div", {
								className: "astronexus-device-advanced-body",
								children: jsx("label", {
									className: "astronexus-toggle astronexus-toggle--secondary",
									children: [
										jsx("input", {
											type: "checkbox",
											className: "astronexus-toggle-input",
											checked: legacyKind,
											disabled: busy,
											onChange: (event) => setLegacyKind(event.target.checked),
										}),
										jsx("span", {
											className: "astronexus-toggle-track",
											"aria-hidden": true,
											children: jsx("span", { className: "astronexus-toggle-thumb" }),
										}),
										jsx("span", {
											className: "astronexus-toggle-label",
											children: t("device.pair.legacy"),
										}),
									],
								}),
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-device-actions",
						children: jsx("button", {
							type: "button",
							className: "astronexus-device-btn astronexus-device-btn--primary",
							disabled: busy,
							onClick: () => { void generate(); },
							children: busy ? t("device.pair.generating") : t("device.pair.generate"),
						}),
					}),
					error !== ""
						? jsx("p", { className: "astronexus-device-error", role: "alert", children: error })
						: null,
					view !== null
						? jsx("div", {
							className: "astronexus-device-code-box",
							"aria-live": "polite",
							children: [
								jsx("div", {
									className: "astronexus-device-actions",
									children: [
										jsx("span", { className: "astronexus-device-chip", children: view.kindLabel }),
										jsx("span", { className: "astronexus-device-chip", children: t("device.pair.codeChip") }),
									],
								}),
								jsx("code", { className: "astronexus-device-code", children: view.code }),
								jsx("div", {
									className: "astronexus-device-meta",
									children: [
										jsx(DeviceMeta, { key: "label", label: t("device.pair.meta.label"), value: view.label }),
										jsx(DeviceMeta, { key: "expires", label: t("device.pair.meta.expires"), value: view.expiresAt }),
									],
								}),
								jsx("p", {
									className: "astronexus-device-hint",
									children: t("device.pair.onceHint"),
								}),
								jsx("div", {
									className: "astronexus-device-actions",
									children: jsx("button", {
										type: "button",
										className: "astronexus-device-btn",
										onClick: () => setPairing(null),
										children: t("device.pair.remove"),
									}),
								}),
							],
						})
						: null,
				],
			});
		}

		function DeviceManagementSection(props) {
			const t = componentTranslator(props && props.t);
			const [devices, setDevices] = useState([]);
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);

			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setLoading(true);
				(async () => {
					try {
						const payload = await permissionRequestJson(DEVICE_API + "/list", { signal: controller.signal }, t);
						if (!alive) return;
						setDevices(permissionObjects(payload.devices));
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError(t("common.sessionExpired"));
						} else {
							setError(t("device.load.error"));
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [reloadToken]);

			const refresh = useCallback(() => setReloadToken((value) => value + 1), []);
			const mutate = useCallback(async (action, payload) => {
				const input = permissionObject(payload);
				let route;
				let body;
				if (action === "rename") {
					route = "rename";
					body = deviceRenameRequest(input.agentId, input.label, t);
				} else if (action === "revoke") {
					route = "revoke";
					body = deviceRevokeRequest(input.agentId, t);
				} else if (action === "delete") {
					route = "delete";
					body = deviceDeleteRequest(input.agentId, t);
				} else if (action === "rotate") {
					route = "rotate";
					body = deviceRotateRequest(input.agentId, t);
				} else if (action === "route-enable") {
					route = "route";
					body = deviceRouteEnableRequest(input.agentId, true, t);
				} else if (action === "route-disable") {
					route = "route";
					body = deviceRouteEnableRequest(input.agentId, false, t);
				} else if (action === "route-primary") {
					route = "route";
					body = deviceRoutePrimaryRequest(input.agentId, t);
				} else if (action === "route-clear") {
					route = "route";
					body = deviceRouteClearRequest(input.agentId, t);
				} else {
					throw new Error(t("device.operation.unknown"));
				}
				try {
					await permissionRequestJson(DEVICE_API + "/" + route, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}, t);
				} catch (failure) {
					if (route === "route") {
						throw new Error(deviceRouteErrorMessage(
							failure,
							t("device.route.error.operation"),
							t,
						));
					}
					throw failure;
				}
				setReloadToken((value) => value + 1);
			}, []);

			useEffect(() => {
				if (forbidden) return;
				let alive = true;
				let source = null;
				let pollTimer = null;
				let pollController = null;
				let pollBusy = false;

				const apply = (payload) => {
					const update = deviceStreamUpdate(payload);
					if (!alive || update === null) return false;
					setDevices(update.devices);
					setLoaded(true);
					setForbidden(false);
					setError("");
					return true;
				};

				const pollOnce = async () => {
					if (!alive || pollBusy || document.hidden) return;
					pollBusy = true;
					const controller = new AbortController();
					pollController = controller;
					try {
						const payload = await permissionRequestJson(DEVICE_API + "/list", {
							signal: controller.signal,
						}, t);
						apply(payload);
					} catch (failure) {
						if (failure && failure.name === "AbortError") return;
						// 轮询失败不改写已加载列表；手动刷新仍可用。
					} finally {
						if (pollController === controller) pollController = null;
						pollBusy = false;
					}
				};
				const stopPolling = () => {
					if (pollTimer !== null) {
						clearInterval(pollTimer);
						pollTimer = null;
					}
					if (pollController) {
						pollController.abort();
						pollController = null;
					}
				};
				const startPolling = () => {
					if (!alive || document.hidden || pollTimer !== null) return;
					pollTimer = setInterval(() => { void pollOnce(); }, 5000);
					pollTimer.unref?.();
				};

				const onMessage = (event) => {
					if (!alive || source === null) return;
					let payload;
					try {
						payload = JSON.parse(event.data);
					} catch {
						return;
					}
					apply(payload);
				};
				const stopSource = () => {
					if (source === null) return;
					source.removeEventListener("devices", onMessage);
					source.onopen = null;
					source.onerror = null;
					source.close();
					source = null;
				};
				// 优先 SSE；不可用或断开时回退到 5 秒轮询，手动刷新始终保留。
				const connect = () => {
					if (!alive || typeof EventSource !== "function") {
						startPolling();
						return;
					}
					stopSource();
					let created;
					try {
						created = new EventSource(DEVICE_API + "/stream");
					} catch {
						startPolling();
						return;
					}
					source = created;
					created.addEventListener("devices", onMessage);
					created.onopen = () => {
						if (source !== created) return;
						stopPolling();
					};
					created.onerror = () => {
						if (source !== created) return;
						if (!document.hidden) startPolling();
					};
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stopPolling();
						stopSource();
						return;
					}
					stopPolling();
					connect();
					void pollOnce();
				};

				if (!document.hidden) connect();
				document.addEventListener("visibilitychange", onVisibilityChange);
				return () => {
					alive = false;
					stopPolling();
					stopSource();
					document.removeEventListener("visibilitychange", onVisibilityChange);
				};
			}, [forbidden, reloadToken]);

			const state = deviceListState({
				devices,
				loaded,
				loading: loading && !loaded,
				error,
				forbidden,
			});
			const views = state.mode === "list" ? state.devices.map((device) => deviceView(device, t)) : [];
			const canPair = state.mode === "empty" || state.mode === "list";

			return jsx("section", {
				className: "astronexus-device-root",
				"aria-label": t("device.aria"),
				children: [
					jsx("div", {
						className: "astronexus-device-header",
						children: [
							jsx("div", {
								className: "astronexus-device-heading",
								children: [
									jsx("h2", { className: "astronexus-device-title", children: t("device.title") }),
									jsx("p", {
										className: "astronexus-device-subtitle",
										children: t("device.subtitle"),
									}),
								],
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-device-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? t("common.refreshing") : t("common.refresh"),
							}),
						],
					}),
					error !== "" && state.mode === "list"
						? jsx("p", { className: "astronexus-device-error", role: "status", children: error })
						: null,
					loading && loaded
						? jsx("p", { className: "astronexus-device-hint", role: "status", children: t("device.load.refreshing") })
						: null,
					state.mode === "forbidden"
						? jsx("p", {
							className: "astronexus-device-error",
							role: "alert",
							children: t("device.forbidden"),
						})
						: state.mode === "loading"
							? jsx("p", { className: "astronexus-device-hint", role: "status", children: t("device.load.loading") })
							: state.mode === "error"
								? jsx("div", {
									className: "astronexus-device-empty",
									children: [
										jsx("p", { children: error || t("device.load.error") }),
										jsx("div", {
											className: "astronexus-device-actions",
											children: jsx("button", {
												type: "button",
												className: "astronexus-device-btn",
												onClick: refresh,
												children: t("common.retry"),
											}),
										}),
									],
								})
								: state.mode === "empty"
									? jsx("div", {
										className: "astronexus-device-empty",
										children: [
											jsx("p", { children: t("device.empty.title") }),
											jsx("p", {
												children: t("device.empty.hint"),
											}),
										],
									})
									: jsx("ul", {
										className: "astronexus-device-list",
										children: views.map((view, index) => jsx(DeviceCard, {
											key: view.agentId || "device-" + String(index),
											device: view,
											onAction: mutate,
											t,
										})),
									}),
					canPair ? jsx(DevicePairingCard, { t, devices: views }) : null,
				],
			});
		}

		function workspaceErrorMessage(error, fallback, t = defaultTranslate) {
			const status = error && typeof error.status === "number" ? error.status : 0;
			if (status === 401) return t("common.sessionExpired");
			if (status === 403) return t("workspace.error.403");
			if (status === 404) return t("workspace.error.404");
			return permissionErrorMessage(error, fallback);
		}

		// DSH 0.3 的 sessions.list 是快照对象；旧宿主或测试替身可能仍是函数或数组。
		function workspaceSessionOptions(service = workspaceSessionService) {
			if (!service) return [];
			let list;
			try {
				list = service.list;
			} catch {
				return [];
			}
			let state;
			try {
				if (typeof list === "function") state = list();
				else if (list && typeof list.getSnapshot === "function") state = list.getSnapshot();
				else return [];
			} catch {
				return [];
			}
			const rows = [];
			const push = (id, title) => {
				const text = permissionText(id).trim();
				if (text === "") return;
				rows.push({ id: text, title: permissionText(title).trim() || text });
			};
			if (Array.isArray(state)) {
				for (const item of state) {
					const value = permissionObject(item);
					push(value.id || value.sessionId, value.displayTitle || value.title);
				}
			} else {
				const value = permissionObject(state);
				const ids = Array.isArray(value.ids) ? value.ids : [];
				const byId = permissionObject(value.byId);
				for (const rawId of ids) {
					const id = permissionText(rawId).trim();
					if (id === "") continue;
					const row = permissionObject(byId[id]);
					push(id, row.displayTitle || row.title);
				}
			}
			const seen = new Set();
			return rows.filter((row) => {
				if (seen.has(row.id)) return false;
				seen.add(row.id);
				return true;
			});
		}

		function workspaceRefreshSessions() {
			const service = workspaceSessionService;
			if (!service || typeof service.refresh !== "function") return Promise.resolve();
			try {
				return Promise.resolve(service.refresh()).catch(() => {});
			} catch {
				return Promise.resolve();
			}
		}

		function workspaceUsageStreamSnapshot(value) {
			if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
			if (value.ok === false) return null;
			if (!Array.isArray(value.usage)) return null;
			return permissionObjects(value.usage);
		}

		function workspaceUsageView(usage, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(usage);
			return {
				usageId: permissionText(value.usageId, t).trim(),
				domainId: permissionText(value.domainId, t).trim(),
				capability: permissionText(value.capability, t).trim() || t("common.unknownCapability"),
				kindLabel: permissionLabel(value.kind, PERMISSION_KIND_LABELS, t),
				sourceLabel: permissionLabel(value.source, WORKSPACE_USAGE_SOURCE_LABELS, t),
				deviceId: permissionText(value.deviceId, t).trim(),
				usedAt: formatPermissionTime(value.usedAt, t),
				grantId: permissionText(value.grantId, t).trim(),
				requestId: permissionText(value.requestId, t).trim(),
				taskId: permissionText(value.taskId, t).trim(),
				callId: permissionText(value.callId, t).trim(),
				clientRequestId: permissionText(value.clientRequestId, t).trim(),
				scope: permissionText(value.scope, t).trim(),
				stopWhen: permissionText(value.stopWhen, t).trim(),
				grantedBy: permissionText(value.grantedBy, t).trim(),
				approvalId: permissionText(value.approvalId, t).trim(),
			};
		}

		function workspaceUsageListState(input) {
			const value = permissionObject(input);
			const usage = permissionObjects(value.usage);
			const loaded = value.loaded === true;
			const loading = value.loading === true;
			const forbidden = value.forbidden === true;
			const error = permissionText(value.error);
			const sessionId = permissionText(value.sessionId).trim();
			if (forbidden) return { mode: "forbidden", usage: [] };
			if (sessionId === "") return { mode: "no-session", usage: [] };
			if (!loaded && (loading || error === "")) return { mode: "loading", usage: [] };
			if (!loaded && error !== "") return { mode: "error", usage: [] };
			if (usage.length === 0) return { mode: "empty", usage: [] };
			return { mode: "list", usage };
		}

		function workspaceEpisodeView(episode, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(episode);
			const episodeId = Number(value.episodeId);
			const transcript = permissionObjects(value.transcript);
			const rawLifecycle = permissionText(value.lifecycle, t).trim();
			const forgottenAt = value.forgottenAt;
			const forgotten = rawLifecycle === "soft_deleted"
				|| (forgottenAt !== null && forgottenAt !== undefined);
			const lifecycle = rawLifecycle || (forgotten ? "soft_deleted" : "active");
			const reflected = value.reflectedAt !== null && value.reflectedAt !== undefined;
			const messages = transcript.map((message) => {
				const role = permissionText(message.role, t).trim() === "assistant"
					? t("workspace.episode.role.assistant")
					: t("workspace.episode.role.user");
				return t("workspace.episode.transcriptLine", {
					role,
					text: permissionText(message.text, t),
				});
			}).join("\n");
			return {
				episodeId: Number.isSafeInteger(episodeId) ? episodeId : null,
				domainId: permissionText(value.domainId, t).trim(),
				sessionId: permissionText(value.sessionId, t).trim(),
				turn: permissionText(value.turn, t).trim(),
				lifecycle,
				lifecycleLabel: permissionLabel(lifecycle, WORKSPACE_EPISODE_LIFECYCLE_LABELS, t),
				forgotten,
				forgottenAt: forgotten ? formatPermissionTime(forgottenAt, t) : "",
				forgottenReason: permissionText(value.forgottenReason, t).trim(),
				sourceLabel: permissionLabel(value.source, WORKSPACE_EPISODE_SOURCE_LABELS, t),
				visibilityLabel: permissionLabel(value.visibility, WORKSPACE_EPISODE_VISIBILITY_LABELS, t),
				projectId: permissionText(value.projectId, t).trim(),
				startedAt: formatPermissionTime(value.startedAt, t),
				endedAt: formatPermissionTime(value.endedAt, t),
				reflectionLabel: reflected ? t("workspace.episode.reflected") : t("workspace.episode.notReflected"),
				reflectedAt: reflected ? formatPermissionTime(value.reflectedAt, t) : "",
				attempts: permissionText(value.attempts, t).trim(),
				endReason: permissionText(value.endReason, t).trim(),
				toolOutcomeCount: Array.isArray(value.toolOutcomes) ? value.toolOutcomes.length : 0,
				transcriptCount: transcript.length,
				transcriptPreview: permissionTruncate(messages, t),
			};
		}

		function workspaceEpisodeListState(input) {
			const value = permissionObject(input);
			const episodes = permissionObjects(value.episodes);
			const loaded = value.loaded === true;
			const loading = value.loading === true;
			const forbidden = value.forbidden === true;
			const error = permissionText(value.error);
			if (forbidden) return { mode: "forbidden", episodes: [] };
			if (!loaded && (loading || error === "")) return { mode: "loading", episodes: [] };
			if (!loaded && error !== "") return { mode: "error", episodes: [] };
			if (episodes.length === 0) return { mode: "empty", episodes: [] };
			return { mode: "list", episodes };
		}

		function workspaceDomainListState(input) {
			const value = permissionObject(input);
			const domains = permissionObjects(value.domains);
			const loaded = value.loaded === true;
			const loading = value.loading === true;
			const forbidden = value.forbidden === true;
			const error = permissionText(value.error);
			if (forbidden) return { mode: "forbidden", domains: [], defaultDomainId: "" };
			if (!loaded && (loading || error === "")) {
				return { mode: "loading", domains: [], defaultDomainId: "" };
			}
			if (!loaded && error !== "") return { mode: "error", domains: [], defaultDomainId: "" };
			if (domains.length === 0) return { mode: "empty", domains: [], defaultDomainId: "" };
			return {
				mode: "list",
				domains,
				defaultDomainId: permissionText(value.defaultDomainId).trim(),
			};
		}

		// 域配置是 owner 数据；这里只挑出只读展示字段，不把原始对象整块渲染到界面。
		function workspaceDomainView(domain, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(domain);
			const id = permissionText(value.id, t).trim();
			const label = permissionText(value.label, t).trim();
			const description = permissionText(value.description, t).trim();
			const tools = permissionObject(value.tools);
			const allowTools = Array.isArray(tools.allow)
				? tools.allow
					.map((tool) => permissionText(tool, t).trim())
					.filter((tool) => tool !== "")
				: [];
			const denyTools = Array.isArray(tools.deny)
				? tools.deny
					.map((tool) => permissionText(tool, t).trim())
					.filter((tool) => tool !== "")
				: [];
			const separator = t("common.listSeparator");
			const toolParts = [];
			if (allowTools.length > 0) {
				toolParts.push(t("workspace.domains.tools.allow") + " " + allowTools.join(separator));
			}
			if (denyTools.length > 0) {
				toolParts.push(t("workspace.domains.tools.deny") + " " + denyTools.join(separator));
			}
			return {
				id,
				label: label || id,
				description,
				autoMemory: value.autoMemory !== false,
				allowTools,
				denyTools,
				autoMemoryLabel: value.autoMemory === false
					? t("workspace.domains.value.disabled")
					: t("workspace.domains.value.enabled"),
				archived: value.archived === true,
				archivedLabel: value.archived === true ? t("workspace.domains.archivedChip") : "",
				toolsLabel: toolParts.length === 0
					? t("workspace.domains.value.unset")
					: toolParts.join(" · "),
				canCreateSession: id !== "" && value.archived !== true,
			};
		}

		function workspaceDomainOptions(domains, t = defaultTranslate) {
			t = asTranslator(t);
			const options = [{ id: "", label: t("workspace.filter.allDomains") }];
			const seen = new Set([""]);
			for (const domain of permissionObjects(domains)) {
				const value = permissionObject(domain);
				const id = permissionText(value.id, t).trim();
				if (id === "" || seen.has(id)) continue;
				seen.add(id);
				const label = permissionText(value.label, t).trim();
				options.push({
					id,
					label: label === "" || label === id ? id : label + " · " + id,
				});
			}
			return options;
		}

		// owner 列表默认跨域；只有选中具体域时才带 domainId。
		function workspaceDomainFilterQuery(domainId) {
			const id = permissionText(domainId).trim();
			return id === "" ? "allDomains=1" : "domainId=" + encodeURIComponent(id);
		}

		function workspaceDomainScopeBody(domainId) {
			const id = permissionText(domainId).trim();
			return id === "" ? { allDomains: true } : { domainId: id };
		}

		function workspaceUsageUrl(sessionId, domainId) {
			return WORKSPACE_PERMISSIONS_API + "/usage?sessionId="
				+ encodeURIComponent(permissionText(sessionId).trim())
				+ "&limit=" + String(WORKSPACE_USAGE_LIMIT)
				+ "&" + workspaceDomainFilterQuery(domainId);
		}

		function workspaceUsageStreamUrl(sessionId, domainId) {
			return WORKSPACE_PERMISSIONS_API + "/stream?sessionId="
				+ encodeURIComponent(permissionText(sessionId).trim())
				+ "&limit=" + String(WORKSPACE_USAGE_LIMIT)
				+ "&" + workspaceDomainFilterQuery(domainId);
		}

		function workspaceEpisodeListUrl(domainId, beforeId) {
			let url = WORKSPACE_MEMORY_API + "/episode/list?limit=" + String(WORKSPACE_EPISODE_PAGE)
				+ "&includeForgotten=1&" + workspaceDomainFilterQuery(domainId);
			if (beforeId !== null && beforeId !== undefined && String(beforeId) !== "") {
				url += "&beforeId=" + encodeURIComponent(String(beforeId));
			}
			return url;
		}

		function workspaceDomainSessionBody(domainId, cwd, t = defaultTranslate) {
			t = asTranslator(t);
			const id = permissionText(domainId).trim();
			if (id === "") throw new Error(t("workspace.domains.error.missingId"));
			const body = { domainId: id };
			const directory = permissionText(cwd).trim();
			if (directory !== "") body.cwd = directory;
			return body;
		}

		function workspaceDomainEditorBody(input, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(input);
			const id = permissionText(value.id, t).trim();
			const label = permissionText(value.label, t).trim();
			if (id === "" || label === "") {
				throw new Error(t("workspace.domains.form.required"));
			}
			return {
				id,
				label,
				description: permissionText(value.description, t).trim(),
				tools: {
					allow: bigWorkspaceToolList(value.allowTools),
					deny: bigWorkspaceToolList(value.denyTools),
				},
				autoMemory: value.autoMemory !== false,
				...(value.archived === undefined ? {} : { archived: value.archived === true }),
			};
		}

		async function workspaceCreateDomainSession(domainId, cwd, t = defaultTranslate) {
			t = asTranslator(t);
			const body = workspaceDomainSessionBody(domainId, cwd, t);
			const payload = await permissionRequestJson(WORKSPACE_DOMAINS_API + "/sessions", {
				method: "POST",
				headers: { "Content-Type": "application/json" },
				body: JSON.stringify(body),
			}, t);
			const sessionId = permissionText(payload && payload.sessionId, t).trim();
			if (sessionId === "") throw new Error(t("workspace.domains.error.invalidResponse"));
			const returnedDomain = permissionText(payload && payload.domainId, t).trim();
			return {
				sessionId,
				domainId: returnedDomain === "" ? body.domainId : returnedDomain,
			};
		}

		function workspaceDomainCreateErrorMessage(error, t = defaultTranslate) {
			t = asTranslator(t);
			const status = error && typeof error.status === "number" ? error.status : 0;
			const code = error && typeof error.code === "string" ? error.code : "";
			if (status === 401) return t("common.sessionExpired");
			if (status === 403) return t("workspace.domains.forbidden");
			if (code === "DOMAIN_ARCHIVED") return t("workspace.domains.error.archived");
			if (code === "DOMAIN_UNKNOWN") return t("workspace.domains.error.unknown");
			if (code === "DOMAIN_OPS_UNAVAILABLE" || code === "DOMAIN_DEFAULTS_UNAVAILABLE") {
				return t("workspace.domains.error.unavailable");
			}
			if (error && typeof error.message === "string" && error.message !== "") return error.message;
			return t("workspace.domains.newSessionError");
		}

		function useWorkspaceDomains(t) {
			const [domains, setDomains] = useState([]);
			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				(async () => {
					try {
						const payload = await permissionRequestJson(
							WORKSPACE_DOMAINS_API,
							{ signal: controller.signal },
							t,
						);
						if (!alive) return;
						setDomains(permissionObjects(payload && payload.domains));
					} catch {
						// 过滤是可选的：读不到域列表时保留“全部身份域”。
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, []);
			return domains;
		}

		function WorkspaceMeta({ label, value }) {
			if (value === "" || value === null || value === undefined || value === "—") return null;
			return jsx("div", {
				className: "astronexus-ws-meta-item",
				children: [
					jsx("span", { className: "astronexus-ws-meta-key", children: label }),
					jsx("span", { className: "astronexus-ws-meta-value", children: value }),
				],
			});
		}

		function WorkspaceDomainFilter({ domains, value, onChange, t: providedT }) {
			const t = componentTranslator(providedT);
			const options = workspaceDomainOptions(domains, t);
			const selected = permissionText(value, t).trim();
			const missing = selected !== "" && !options.some((option) => option.id === selected);
			return jsx("label", {
				className: "astronexus-ws-field",
				children: [
					jsx("span", {
						className: "astronexus-ws-label",
						children: t("workspace.filter.domain.label"),
					}),
					jsx("select", {
						className: "astronexus-ws-select",
						value: selected,
						onChange: (event) => onChange(permissionText(event.target.value, t).trim()),
						children: [
							...(missing
								? [jsx("option", { key: "selected", value: selected, children: selected })]
								: []),
							...options.map((option) => jsx("option", {
								key: option.id === "" ? "all" : option.id,
								value: option.id,
								children: option.label,
							})),
						],
					}),
				],
			});
		}

		function WorkspaceDomainCard({ domain, isDefault, t: providedT }) {
			const t = componentTranslator(providedT);
			const [cwd, setCwd] = useState("");
			const [busy, setBusy] = useState(false);
			const [actionError, setActionError] = useState("");
			const [createdSessionId, setCreatedSessionId] = useState("");
			const createSession = useCallback(async () => {
				if (busy || !domain.canCreateSession) return;
				setBusy(true);
				setActionError("");
				setCreatedSessionId("");
				try {
					const created = await workspaceCreateDomainSession(domain.id, cwd, t);
					setCreatedSessionId(created.sessionId);
					void workspaceRefreshSessions();
				} catch (failure) {
					setActionError(workspaceDomainCreateErrorMessage(failure, t));
				} finally {
					setBusy(false);
				}
			}, [busy, cwd, domain.canCreateSession, domain.id, t]);
			return jsx("li", {
				className: "astronexus-ws-card",
				children: [
					jsx("div", {
						className: "astronexus-ws-card-head",
						children: [
							jsx("span", { className: "astronexus-ws-card-title", children: domain.label }),
							jsx("span", { className: "astronexus-ws-chip", children: domain.id }),
							isDefault
								? jsx("span", {
									className: "astronexus-ws-chip",
									children: t("workspace.domains.defaultChip"),
								})
								: null,
							domain.archived
								? jsx("span", {
									className: "astronexus-ws-chip astronexus-ws-chip--danger",
									children: domain.archivedLabel || t("workspace.domains.archivedChip"),
								})
								: null,
						],
					}),
					domain.description !== ""
						? jsx("p", { className: "astronexus-ws-hint", children: domain.description })
						: null,
					jsx("div", {
						className: "astronexus-ws-meta",
						children: [
							jsx(WorkspaceMeta, {
								key: "id",
								label: t("workspace.domains.meta.id"),
								value: domain.id,
							}),
							jsx(WorkspaceMeta, {
								key: "autoMemory",
								label: t("workspace.domains.meta.autoMemory"),
								value: domain.autoMemoryLabel,
							}),
							jsx(WorkspaceMeta, {
								key: "tools",
								label: t("workspace.domains.meta.tools"),
								value: domain.toolsLabel,
							}),
							jsx(WorkspaceMeta, {
								key: "archived",
								label: t("workspace.domains.meta.archived"),
								value: domain.archived
									? t("workspace.domains.value.enabled")
									: t("workspace.domains.value.disabled"),
							}),
						],
					}),
					domain.archived
						? jsx("p", { className: "astronexus-ws-hint", children: t("workspace.domains.archivedHint") })
						: null,
					jsx("div", {
						className: "astronexus-ws-toolbar",
						children: [
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", {
										className: "astronexus-ws-label",
										children: t("workspace.domains.cwdLabel"),
									}),
									jsx("input", {
										type: "text",
										className: "astronexus-ws-input",
										value: cwd,
										placeholder: t("workspace.domains.cwdPlaceholder"),
										autoComplete: "off",
										spellCheck: false,
										disabled: busy || !domain.canCreateSession,
										onChange: (event) => setCwd(event.target.value),
									}),
								],
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn astronexus-ws-btn--primary",
								disabled: busy || !domain.canCreateSession,
								onClick: () => { void createSession(); },
								children: busy
									? t("workspace.domains.newSessionBusy")
									: t("workspace.domains.newSession"),
							}),
						],
					}),
					createdSessionId !== ""
						? jsx("p", {
							className: "astronexus-ws-success",
							role: "status",
							children: t("workspace.domains.createdSession", { sessionId: createdSessionId }),
						})
						: null,
					actionError !== ""
						? jsx("p", {
							className: "astronexus-ws-error",
							role: "alert",
							children: actionError,
						})
						: null,
				],
			});
		}

		function WorkspaceDomainRow({ domain, isDefault, onOpen, t: providedT }) {
			const t = componentTranslator(providedT);
			const title = [...new Set([domain.label, domain.id].filter((value) => (
				typeof value === "string" && value !== ""
			)))].join(" · ");
			return jsx("li", {
				className: "astronexus-ws-row-item",
				children: jsx("button", {
					type: "button",
					className: "astronexus-ws-row",
					onClick: onOpen,
					children: [
						jsx("span", {
							key: "main",
							className: "astronexus-ws-row-main",
							children: [
								jsx("span", { key: "title", className: "astronexus-ws-row-title", children: title }),
								jsx("span", {
									key: "sub",
									className: "astronexus-ws-row-sub",
									children: domain.autoMemoryLabel,
								}),
							],
						}),
						jsx("span", {
							key: "side",
							className: "astronexus-ws-row-side",
							children: [
								isDefault
									? jsx("span", { key: "default", className: "astronexus-ws-chip", children: t("workspace.domains.defaultChip") })
									: null,
								domain.archived
									? jsx("span", {
										key: "archived",
										className: "astronexus-ws-chip astronexus-ws-chip--danger",
										children: domain.archivedLabel || t("workspace.domains.archivedChip"),
									})
									: null,
							],
						}),
					],
				}),
			});
		}

		function WorkspaceDomainEditor({ mode, domain, onCancel, onSaved, t: providedT }) {
			const t = componentTranslator(providedT);
			const editing = mode === "edit";
			const current = permissionObject(domain);
			const [id, setId] = useState(editing ? permissionText(current.id).trim() : "");
			const [label, setLabel] = useState(editing ? permissionText(current.label).trim() : "");
			const [description, setDescription] = useState(
				editing ? permissionText(current.description).trim() : "",
			);
			const [allowTools, setAllowTools] = useState(
				editing && Array.isArray(current.allowTools) ? current.allowTools.join(", ") : "",
			);
			const [denyTools, setDenyTools] = useState(
				editing && Array.isArray(current.denyTools) ? current.denyTools.join(", ") : "",
			);
			const [autoMemory, setAutoMemory] = useState(
				editing ? current.autoMemory !== false : true,
			);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");

			const save = async () => {
				if (busy) return;
				setBusy(true);
				setError("");
				try {
					const body = workspaceDomainEditorBody({
						id,
						label,
						description,
						allowTools,
						denyTools,
						autoMemory,
						...(editing ? { archived: current.archived === true } : {}),
					}, t);
					const payload = await permissionRequestJson(
						WORKSPACE_DOMAINS_API + (editing ? "/update" : "/create"),
						{
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify(body),
						},
						t,
					);
					const saved = permissionObject(payload && payload.domain);
					if (typeof onSaved === "function") onSaved(saved);
				} catch (failure) {
					setError(permissionErrorMessage(
						failure,
						t(editing ? "workspace.domains.form.error.update" : "workspace.domains.form.error.create"),
					));
				} finally {
					setBusy(false);
				}
			};

			return jsx("div", {
				className: "astronexus-ws-domain-editor",
				children: [
					jsx("div", {
						key: "identity",
						className: "astronexus-ws-form-grid",
						children: [
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", { className: "astronexus-ws-label", children: t("workspace.domains.form.id") }),
									jsx("input", {
										type: "text",
										className: "astronexus-ws-input",
										value: id,
										disabled: editing || busy,
										autoComplete: "off",
										spellCheck: false,
										onChange: (event) => setId(event.target.value),
									}),
									jsx("span", {
										className: "astronexus-ws-hint",
										children: t("workspace.domains.form.idHint"),
									}),
								],
							}),
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", { className: "astronexus-ws-label", children: t("workspace.domains.form.label") }),
									jsx("input", {
										type: "text",
										className: "astronexus-ws-input",
										value: label,
										disabled: busy,
										autoComplete: "off",
										spellCheck: false,
										onChange: (event) => setLabel(event.target.value),
									}),
								],
							}),
						],
					}),
					jsx("label", {
						key: "description",
						className: "astronexus-ws-field",
						children: [
							jsx("span", { className: "astronexus-ws-label", children: t("workspace.domains.form.description") }),
							jsx("textarea", {
								className: "astronexus-ws-textarea",
								value: description,
								disabled: busy,
								onChange: (event) => setDescription(event.target.value),
							}),
						],
					}),
					jsx("div", {
						key: "tools",
						className: "astronexus-ws-form-grid",
						children: [
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", { className: "astronexus-ws-label", children: t("workspace.domains.form.allow") }),
									jsx("input", {
										type: "text",
										className: "astronexus-ws-input",
										value: allowTools,
										disabled: busy,
										autoComplete: "off",
										spellCheck: false,
										onChange: (event) => setAllowTools(event.target.value),
									}),
								],
							}),
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", { className: "astronexus-ws-label", children: t("workspace.domains.form.deny") }),
									jsx("input", {
										type: "text",
										className: "astronexus-ws-input",
										value: denyTools,
										disabled: busy,
										autoComplete: "off",
										spellCheck: false,
										onChange: (event) => setDenyTools(event.target.value),
									}),
								],
							}),
						],
					}),
					jsx("p", { key: "tools-hint", className: "astronexus-ws-hint", children: t("workspace.domains.form.toolsHint") }),
					jsx("label", {
						key: "auto-memory",
						className: "astronexus-toggle",
						children: [
							jsx("input", {
								type: "checkbox",
								className: "astronexus-toggle-input",
								checked: autoMemory,
								disabled: busy,
								onChange: (event) => setAutoMemory(event.target.checked),
							}),
							jsx("span", {
								className: "astronexus-toggle-track",
								"aria-hidden": true,
								children: jsx("span", { className: "astronexus-toggle-thumb" }),
							}),
							jsx("span", {
								className: "astronexus-toggle-label",
								children: t("workspace.domains.form.autoMemory"),
							}),
						],
					}),
					error !== ""
						? jsx("p", { key: "error", className: "astronexus-ws-error", role: "alert", children: error })
						: null,
					jsx("div", {
						key: "actions",
						className: "astronexus-ws-actions",
						children: [
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: busy,
								onClick: onCancel,
								children: t("workspace.domains.form.cancel"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn astronexus-ws-btn--primary",
								disabled: busy,
								onClick: () => { void save(); },
								children: busy ? t("workspace.domains.form.saving") : t("workspace.domains.form.save"),
							}),
						],
					}),
				],
			});
		}

		function WorkspaceDomainList({ domains, defaultDomainId, t: providedT }) {
			const t = componentTranslator(providedT);
			return jsx("ul", {
				className: "astronexus-ws-list",
				children: domains.map((domain) => jsx(WorkspaceDomainCard, {
					key: domain.id,
					domain,
					isDefault: domain.id === defaultDomainId,
					t,
				})),
			});
		}

		function WorkspaceDomainsPanel(props) {
			const t = componentTranslator(props && props.t);
			const [domains, setDomains] = useState([]);
			const [defaultDomainId, setDefaultDomainId] = useState("");
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);
			const [selectedDomainId, setSelectedDomainId] = useState("");
			const [domainEditor, setDomainEditor] = useState(null);
			const [archivingId, setArchivingId] = useState("");
			const [actionError, setActionError] = useState("");

			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setLoading(true);
				(async () => {
					try {
						const payload = await permissionRequestJson(
							WORKSPACE_DOMAINS_API,
							{ signal: controller.signal },
							t,
						);
						if (!alive) return;
						setDomains(permissionObjects(payload && payload.domains));
						setDefaultDomainId(permissionText(payload && payload.defaultDomainId, t).trim());
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError(t("common.sessionExpired"));
						} else {
							setError(t("workspace.domains.error.load"));
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [reloadToken]);

			const refresh = useCallback(() => setReloadToken((value) => value + 1), []);
			const state = workspaceDomainListState({
				domains,
				loaded,
				loading: loading && !loaded,
				error,
				forbidden,
				defaultDomainId,
			});
			const views = state.mode === "list"
				? state.domains.map((domain) => workspaceDomainView(domain, t))
				: [];
			const selectedDomain = views.find((domain) => domain.id === selectedDomainId) ?? null;
			const editingDomain = domainEditor !== null && domainEditor.mode === "edit"
				? views.find((domain) => domain.id === domainEditor.id) ?? null
				: null;
			const archiveDomain = async (id, archived) => {
				if (archivingId !== "") return;
				setArchivingId(id);
				setActionError("");
				try {
					await permissionRequestJson(
						WORKSPACE_DOMAINS_API + "/archive",
						{
							method: "POST",
							headers: { "Content-Type": "application/json" },
							body: JSON.stringify({ id, archived }),
						},
						t,
					);
					refresh();
				} catch (failure) {
					setActionError(permissionErrorMessage(failure, t("workspace.domains.error.archive")));
				} finally {
					setArchivingId("");
				}
			};

			if (domainEditor !== null) {
				const editing = domainEditor.mode === "edit";
				return jsx("div", {
					className: "astronexus-ws-panel",
					children: [
						jsx(WorkspaceDetailHeader, {
							key: "editor-head",
							title: t(editing ? "workspace.domains.editor.edit" : "workspace.domains.editor.create"),
							onBack: () => setDomainEditor(null),
							t,
						}),
						jsx(WorkspaceDomainEditor, {
							key: editing ? "edit-" + String(domainEditor.id ?? "") : "create",
							mode: editing ? "edit" : "create",
							domain: editingDomain,
							onCancel: () => setDomainEditor(null),
							onSaved: (saved) => {
								const id = permissionText(saved && saved.id).trim();
								setDomainEditor(null);
								if (id !== "") setSelectedDomainId(id);
								refresh();
							},
							t,
						}),
					],
				});
			}

			if (selectedDomain !== null) {
				return jsx("div", {
					className: "astronexus-ws-panel",
					children: [
						jsx(WorkspaceDetailHeader, {
							key: "detail-head",
							title: t("workspace.detail.domain"),
							onBack: () => setSelectedDomainId(""),
							t,
						}),
						jsx("ul", {
							key: "detail-card",
							className: "astronexus-ws-list",
							children: jsx(WorkspaceDomainCard, {
								domain: selectedDomain,
								isDefault: selectedDomain.id === defaultDomainId,
								t,
							}),
						}),
						jsx("div", {
							key: "detail-actions",
							className: "astronexus-ws-actions",
							children: [
								selectedDomain.id === "default"
									? jsx("p", {
										key: "default-readonly",
										className: "astronexus-ws-hint",
										children: t("workspace.domains.defaultReadonly"),
									})
									: null,
								selectedDomain.id !== "default"
									? jsx("button", {
										key: "edit",
										type: "button",
										className: "astronexus-ws-btn",
										disabled: archivingId !== "",
										onClick: () => {
											setActionError("");
											setDomainEditor({ mode: "edit", id: selectedDomain.id });
										},
										children: t("workspace.domains.action.edit"),
									})
									: null,
								selectedDomain.id !== "default" && selectedDomain.id !== defaultDomainId
									? jsx("button", {
										key: "archive",
										type: "button",
										className: "astronexus-ws-btn",
										disabled: archivingId !== "",
										onClick: () => { void archiveDomain(selectedDomain.id, !selectedDomain.archived); },
										children: archivingId === selectedDomain.id
											? t("workspace.domains.action.archiving")
											: selectedDomain.archived
												? t("workspace.domains.action.unarchive")
												: t("workspace.domains.action.archive"),
									})
									: null,
							],
						}),
						actionError !== ""
							? jsx("p", {
								key: "action-error",
								className: "astronexus-ws-error",
								role: "alert",
								children: actionError,
							})
							: null,
					],
				});
			}

			return jsx("div", {
				className: "astronexus-ws-panel",
				children: [
					jsx("div", {
						className: "astronexus-ws-toolbar",
						children: [
							jsx("p", {
								className: "astronexus-ws-hint",
								children: t("workspace.domains.hint"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn astronexus-ws-btn--primary",
								disabled: loading,
								onClick: () => {
									setActionError("");
									setDomainEditor({ mode: "create" });
								},
								children: t("workspace.domains.action.create"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? t("common.refreshing") : t("common.refresh"),
							}),
						],
					}),
					state.mode === "list"
						? jsx("p", {
							className: "astronexus-ws-hint",
							children: t("workspace.domains.count", { count: views.length }),
						})
						: null,
					error !== "" && state.mode === "list"
						? jsx("p", { className: "astronexus-ws-error", role: "status", children: error })
						: null,
					loading && loaded
						? jsx("p", {
							className: "astronexus-ws-hint",
							role: "status",
							children: t("workspace.domains.error.refreshing"),
						})
						: null,
					state.mode === "forbidden"
						? jsx("p", {
							className: "astronexus-ws-error",
							role: "alert",
							children: t("workspace.domains.forbidden"),
						})
						: state.mode === "loading"
							? jsx("p", {
								className: "astronexus-ws-hint",
								role: "status",
								children: t("workspace.domains.loading"),
							})
							: state.mode === "error"
								? jsx("div", {
									className: "astronexus-ws-empty",
									children: [
										jsx("p", { children: error || t("workspace.domains.error.load") }),
										jsx("div", {
											children: jsx("button", {
												type: "button",
												className: "astronexus-ws-btn",
												onClick: refresh,
												children: t("common.retry"),
											}),
										}),
									],
								})
								: state.mode === "empty"
									? jsx("div", {
										className: "astronexus-ws-empty",
										children: [
											jsx("p", { children: t("workspace.domains.empty.title") }),
											jsx("p", { children: t("workspace.domains.empty.hint") }),
										],
									})
									: jsx("ul", {
										className: "astronexus-ws-rows",
										children: views.map((domain) => jsx(WorkspaceDomainRow, {
											key: domain.id,
											domain,
											isDefault: domain.id === state.defaultDomainId,
											onOpen: () => setSelectedDomainId(domain.id),
											t,
										})),
									}),
				],
			});
		}

		function WorkspaceDetailHeader({ title, onBack, t: providedT }) {
			const t = componentTranslator(providedT);
			return jsx("div", {
				className: "astronexus-ws-detail-head",
				children: [
					jsx("button", {
						type: "button",
						className: "astronexus-ws-btn",
						onClick: onBack,
						children: t("workspace.detail.back"),
					}),
					jsx("h2", { className: "astronexus-ws-detail-title", children: title }),
				],
			});
		}

		function WorkspaceUsageRow({ usage, onOpen, t: providedT }) {
			const t = componentTranslator(providedT);
			const sub = [usage.usedAt, usage.deviceId, usage.domainId]
				.filter((value) => typeof value === "string" && value !== "")
				.join(" · ");
			return jsx("li", {
				className: "astronexus-ws-row-item",
				children: jsx("button", {
					type: "button",
					className: "astronexus-ws-row",
					onClick: onOpen,
					children: [
						jsx("span", {
							key: "main",
							className: "astronexus-ws-row-main",
							children: [
								jsx("span", { key: "title", className: "astronexus-ws-row-title", children: usage.capability }),
								sub !== "" ? jsx("span", { key: "sub", className: "astronexus-ws-row-sub", children: sub }) : null,
							],
						}),
						jsx("span", {
							key: "side",
							className: "astronexus-ws-row-side",
							children: [
								jsx("span", { key: "kind", className: "astronexus-ws-chip", children: usage.kindLabel }),
								jsx("span", { key: "source", className: "astronexus-ws-chip", children: usage.sourceLabel }),
							],
						}),
					],
				}),
			});
		}

		function WorkspaceUsageCard({ usage, t: providedT }) {
			const t = componentTranslator(providedT);
			return jsx("li", {
				className: "astronexus-ws-card",
				children: [
					jsx("div", {
						className: "astronexus-ws-card-head",
						children: [
							jsx("span", { className: "astronexus-ws-card-title", children: usage.capability }),
							jsx("span", { className: "astronexus-ws-chip", children: usage.kindLabel }),
							jsx("span", { className: "astronexus-ws-chip", children: usage.sourceLabel }),
						],
					}),
					jsx("div", {
						className: "astronexus-ws-meta",
						children: [
							jsx(WorkspaceMeta, { key: "domain", label: t("workspace.usage.meta.domain"), value: usage.domainId }),
							jsx(WorkspaceMeta, { key: "usedAt", label: t("workspace.usage.meta.usedAt"), value: usage.usedAt }),
							jsx(WorkspaceMeta, { key: "device", label: t("workspace.usage.meta.device"), value: usage.deviceId }),
							jsx(WorkspaceMeta, { key: "grant", label: t("workspace.usage.meta.grant"), value: usage.grantId }),
							jsx(WorkspaceMeta, { key: "request", label: t("workspace.usage.meta.request"), value: usage.requestId }),
							jsx(WorkspaceMeta, { key: "task", label: t("workspace.usage.meta.task"), value: usage.taskId }),
							jsx(WorkspaceMeta, { key: "call", label: t("workspace.usage.meta.call"), value: usage.callId }),
							jsx(WorkspaceMeta, { key: "clientRequest", label: t("workspace.usage.meta.clientRequest"), value: usage.clientRequestId }),
							jsx(WorkspaceMeta, { key: "scope", label: t("workspace.usage.meta.scope"), value: usage.scope }),
							jsx(WorkspaceMeta, { key: "stopWhen", label: t("workspace.usage.meta.stopWhen"), value: usage.stopWhen }),
							jsx(WorkspaceMeta, { key: "grantedBy", label: t("workspace.usage.meta.grantedBy"), value: usage.grantedBy }),
							jsx(WorkspaceMeta, { key: "approval", label: t("workspace.usage.meta.approval"), value: usage.approvalId }),
							jsx(WorkspaceMeta, { key: "usageId", label: t("workspace.usage.meta.usageId"), value: usage.usageId }),
						],
					}),
				],
			});
		}

		function WorkspaceUsagePanel(props) {
			const t = componentTranslator(props && props.t);
			const domains = useWorkspaceDomains(t);
			const [sessions, setSessions] = useState(() => workspaceSessionOptions());
			const [selectedId, setSelectedId] = useState("");
			const [domainId, setDomainId] = useState("");
			const [manualId, setManualId] = useState("");
			const [usage, setUsage] = useState([]);
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(false);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);
			const [selectedUsageKey, setSelectedUsageKey] = useState("");

			useEffect(() => {
				let unsubscribe = null;
				const list = workspaceSessionService && workspaceSessionService.list;
				const sync = () => setSessions(workspaceSessionOptions());
				if (list && typeof list.subscribe === "function") {
					try {
						unsubscribe = list.subscribe(sync);
					} catch {
						unsubscribe = null;
					}
				}
				void workspaceRefreshSessions().then(sync);
				sync();
				return () => {
					if (typeof unsubscribe === "function") unsubscribe();
				};
			}, []);

			useEffect(() => {
				if (selectedId !== "") return;
				if (sessions.length > 0) setSelectedId(sessions[0].id);
			}, [sessions, selectedId]);

			useEffect(() => {
				if (forbidden) return;
				if (selectedId === "") {
					setUsage([]);
					setLoaded(false);
					setLoading(false);
					setError("");
					return;
				}
				let alive = true;
				const controller = new AbortController();
				setUsage([]);
				setLoaded(false);
				setLoading(true);
				setError("");
				(async () => {
					try {
						const payload = await permissionRequestJson(
							workspaceUsageUrl(selectedId, domainId),
							{ signal: controller.signal },
							t,
						);
						if (!alive) return;
						setUsage(permissionObjects(payload.usage));
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError(t("common.sessionExpired"));
						} else {
							setError(t("workspace.usage.error.load"));
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [selectedId, domainId, forbidden, reloadToken]);

			useEffect(() => {
				if (forbidden || selectedId === "") return;
				let alive = true;
				let source = null;
				let pollTimer = null;
				let pollController = null;
				let pollBusy = false;

				const apply = (payload) => {
					const next = workspaceUsageStreamSnapshot(payload);
					if (!alive || next === null) return false;
					setUsage(next);
					setLoaded(true);
					setForbidden(false);
					setError("");
					return true;
				};

				const pollOnce = async () => {
					if (!alive || pollBusy || (typeof document !== "undefined" && document.hidden)) return;
					pollBusy = true;
					const controller = new AbortController();
					pollController = controller;
					try {
						const payload = await permissionRequestJson(
							workspaceUsageUrl(selectedId, domainId),
							{ signal: controller.signal },
							t,
						);
						apply(payload);
					} catch (failure) {
						if (failure && failure.name === "AbortError") return;
					} finally {
						if (pollController === controller) pollController = null;
						pollBusy = false;
					}
				};

				const stopPolling = () => {
					if (pollTimer !== null) {
						clearInterval(pollTimer);
						pollTimer = null;
					}
					if (pollController) {
						pollController.abort();
						pollController = null;
					}
				};

				const startPolling = () => {
					if (!alive || pollTimer !== null || (typeof document !== "undefined" && document.hidden)) return;
					pollTimer = setInterval(() => { void pollOnce(); }, WORKSPACE_USAGE_POLL_MS);
					pollTimer.unref?.();
				};

				const onMessage = (event) => {
					if (!alive || source === null) return;
					let payload;
					try {
						payload = JSON.parse(event.data);
					} catch {
						return;
					}
					apply(payload);
				};

				const stopSource = () => {
					if (source === null) return;
					source.removeEventListener("permissions", onMessage);
					source.onopen = null;
					source.onerror = null;
					source.close();
					source = null;
				};

				const connect = () => {
					if (!alive || typeof EventSource !== "function") {
						startPolling();
						return;
					}
					stopSource();
					let created;
					try {
						created = new EventSource(
							workspaceUsageStreamUrl(selectedId, domainId),
						);
					} catch {
						startPolling();
						return;
					}
					source = created;
					created.addEventListener("permissions", onMessage);
					created.onopen = () => {
						if (source !== created) return;
						stopPolling();
					};
					created.onerror = () => {
						if (source !== created) return;
						if (typeof document === "undefined" || !document.hidden) startPolling();
					};
				};

				const onVisibilityChange = () => {
					if (document.hidden) {
						stopPolling();
						stopSource();
						return;
					}
					stopPolling();
					connect();
					void pollOnce();
				};

				if (typeof document === "undefined" || !document.hidden) connect();
				if (typeof document !== "undefined") {
					document.addEventListener("visibilitychange", onVisibilityChange);
				}
				return () => {
					alive = false;
					stopPolling();
					stopSource();
					if (typeof document !== "undefined") {
						document.removeEventListener("visibilitychange", onVisibilityChange);
					}
				};
			}, [selectedId, domainId, forbidden, reloadToken]);

			const refresh = useCallback(() => {
				void workspaceRefreshSessions().then(() => setSessions(workspaceSessionOptions()));
				setReloadToken((value) => value + 1);
			}, []);
			const applyManualSession = useCallback(() => {
				const value = manualId.trim();
				if (value === "") return;
				setSelectedId(value);
			}, [manualId]);

			const state = workspaceUsageListState({
				usage,
				loaded,
				loading: loading && !loaded,
				error,
				forbidden,
				sessionId: selectedId,
			});
			const views = state.mode === "list" ? state.usage.map((item) => workspaceUsageView(item, t)) : [];
			const selectedMissing = selectedId !== "" && !sessions.some((session) => session.id === selectedId);
			const usageKey = (view, index) => view.usageId || "usage-" + String(index);
			const selectedIndex = views.findIndex((view, index) => usageKey(view, index) === selectedUsageKey);
			const selectedUsage = selectedIndex >= 0 ? views[selectedIndex] : null;

			if (selectedUsage !== null) {
				return jsx("div", {
					className: "astronexus-ws-panel",
					children: [
						jsx(WorkspaceDetailHeader, {
							key: "detail-head",
							title: t("workspace.detail.usage"),
							onBack: () => setSelectedUsageKey(""),
							t,
						}),
						jsx("ul", {
							key: "detail-card",
							className: "astronexus-ws-list",
							children: jsx(WorkspaceUsageCard, { usage: selectedUsage, t }),
						}),
					],
				});
			}

			return jsx("div", {
				className: "astronexus-ws-panel",
				children: [
					jsx("div", {
						className: "astronexus-ws-toolbar",
						children: [
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", { className: "astronexus-ws-label", children: t("workspace.usage.session.label") }),
									sessions.length > 0
										? jsx("select", {
											className: "astronexus-ws-select",
											value: selectedId,
											onChange: (event) => {
												const value = permissionText(event.target.value, t).trim();
												if (value !== "") setSelectedId(value);
											},
											children: [
												selectedMissing
													? jsx("option", { value: selectedId, children: selectedId })
													: null,
												...sessions.map((session) => jsx("option", {
													key: session.id,
													value: session.id,
													children: session.title === session.id
														? session.id
														: session.title + " · " + session.id,
												})),
											],
										})
										: jsx("span", {
											className: "astronexus-ws-hint",
											children: t("workspace.usage.noSessions"),
										}),
								],
							}),
							jsx(WorkspaceDomainFilter, {
								domains,
								value: domainId,
								onChange: setDomainId,
								t,
							}),
							jsx("label", {
								className: "astronexus-ws-field",
								children: [
									jsx("span", { className: "astronexus-ws-label", children: t("workspace.usage.manualLabel") }),
									jsx("input", {
										type: "text",
										className: "astronexus-ws-input",
										value: manualId,
										placeholder: t("workspace.usage.manualPlaceholder"),
										autoComplete: "off",
										spellCheck: false,
										onChange: (event) => setManualId(event.target.value),
										onKeyDown: (event) => {
											if (event.key === "Enter") {
												event.preventDefault();
												applyManualSession();
											}
										},
									}),
								],
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn astronexus-ws-btn--primary",
								disabled: manualId.trim() === "",
								onClick: applyManualSession,
								children: t("workspace.usage.view"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? t("common.refreshing") : t("common.refresh"),
							}),
						],
					}),
					error !== "" && state.mode === "list"
						? jsx("p", { className: "astronexus-ws-error", role: "status", children: error })
						: null,
					loading && loaded
						? jsx("p", { className: "astronexus-ws-hint", role: "status", children: t("workspace.usage.error.refreshing") })
						: null,
					state.mode === "forbidden"
						? jsx("p", {
							className: "astronexus-ws-error",
							role: "alert",
							children: t("workspace.usage.forbidden"),
						})
						: state.mode === "no-session"
							? jsx("div", {
								className: "astronexus-ws-empty",
								children: [
									jsx("p", { children: t("workspace.usage.noSession.title") }),
									jsx("p", { children: t("workspace.usage.noSession.hint") }),
								],
							})
							: state.mode === "loading"
								? jsx("p", { className: "astronexus-ws-hint", role: "status", children: t("workspace.usage.loading") })
								: state.mode === "error"
									? jsx("div", {
										className: "astronexus-ws-empty",
										children: [
											jsx("p", { children: error || t("workspace.usage.error.load") }),
											jsx("div", {
												children: jsx("button", {
													type: "button",
													className: "astronexus-ws-btn",
													onClick: refresh,
													children: t("common.retry"),
												}),
											}),
										],
									})
									: state.mode === "empty"
										? jsx("div", {
											className: "astronexus-ws-empty",
											children: [
												jsx("p", { children: t("workspace.usage.empty.title") }),
												jsx("p", { children: t("workspace.usage.empty.hint") }),
											],
										})
										: jsx("ul", {
											className: "astronexus-ws-rows",
											children: views.map((usageView, index) => jsx(WorkspaceUsageRow, {
												key: usageKey(usageView, index),
												usage: usageView,
												onOpen: () => setSelectedUsageKey(usageKey(usageView, index)),
												t,
											})),
										}),
				],
			});
		}

		function workspaceEpisodeTitle(episode, t) {
			return episode.sessionId !== ""
				? episode.turn !== ""
					? t("workspace.episode.title.sessionTurn", {
						sessionId: episode.sessionId,
						turn: episode.turn,
					})
					: t("workspace.episode.title.session", { sessionId: episode.sessionId })
				: t("workspace.episode.title.fallback");
		}

		function WorkspaceEpisodeRow({ episode, onOpen, t: providedT }) {
			const t = componentTranslator(providedT);
			const sub = [episode.startedAt, episode.sourceLabel, episode.domainId]
				.filter((value) => typeof value === "string" && value !== "")
				.join(" · ");
			return jsx("li", {
				className: "astronexus-ws-row-item",
				children: jsx("button", {
					type: "button",
					className: "astronexus-ws-row",
					onClick: onOpen,
					children: [
						jsx("span", {
							key: "main",
							className: "astronexus-ws-row-main",
							children: [
								jsx("span", {
									key: "title",
									className: "astronexus-ws-row-title",
									children: workspaceEpisodeTitle(episode, t),
								}),
								sub !== "" ? jsx("span", { key: "sub", className: "astronexus-ws-row-sub", children: sub }) : null,
							],
						}),
						jsx("span", {
							key: "side",
							className: "astronexus-ws-row-side",
							children: jsx("span", {
								className: "astronexus-ws-chip" + (episode.forgotten ? " astronexus-ws-chip--danger" : ""),
								children: episode.lifecycleLabel,
							}),
						}),
					],
				}),
			});
		}

		function WorkspaceEpisodeCard({
			episode,
			confirming,
			busy,
			reason,
			onReasonChange,
			onAskForget,
			onCancelForget,
			onConfirmForget,
			t: providedT,
		}) {
			const t = componentTranslator(providedT);
			const title = episode.sessionId !== ""
				? episode.turn !== ""
					? t("workspace.episode.title.sessionTurn", {
						sessionId: episode.sessionId,
						turn: episode.turn,
					})
					: t("workspace.episode.title.session", { sessionId: episode.sessionId })
				: t("workspace.episode.title.fallback");
			const canForget = !episode.forgotten && episode.episodeId !== null;
			return jsx("li", {
				className: "astronexus-ws-card",
				children: [
					jsx("div", {
						className: "astronexus-ws-card-head",
						children: [
							jsx("span", { className: "astronexus-ws-card-title", children: title }),
							episode.episodeId !== null
								? jsx("span", { className: "astronexus-ws-chip", children: "#" + String(episode.episodeId) })
								: null,
							jsx("span", {
								className: "astronexus-ws-chip" + (episode.forgotten ? " astronexus-ws-chip--danger" : ""),
								children: episode.lifecycleLabel,
							}),
						],
					}),
					jsx("div", {
						className: "astronexus-ws-meta",
						children: [
							jsx(WorkspaceMeta, { key: "domain", label: t("workspace.episode.meta.domain"), value: episode.domainId }),
							jsx(WorkspaceMeta, { key: "source", label: t("workspace.episode.meta.source"), value: episode.sourceLabel }),
							jsx(WorkspaceMeta, { key: "project", label: t("workspace.episode.meta.project"), value: episode.projectId || t("workspace.episode.projectUnspecified") }),
							jsx(WorkspaceMeta, { key: "visibility", label: t("workspace.episode.meta.visibility"), value: episode.visibilityLabel }),
							jsx(WorkspaceMeta, { key: "started", label: t("workspace.episode.meta.started"), value: episode.startedAt }),
							jsx(WorkspaceMeta, { key: "ended", label: t("workspace.episode.meta.ended"), value: episode.endedAt }),
							jsx(WorkspaceMeta, { key: "reflection", label: t("workspace.episode.meta.reflection"), value: episode.reflectionLabel }),
							jsx(WorkspaceMeta, { key: "reflectedAt", label: t("workspace.episode.meta.reflectedAt"), value: episode.reflectedAt }),
							jsx(WorkspaceMeta, { key: "attempts", label: t("workspace.episode.meta.attempts"), value: episode.attempts }),
							jsx(WorkspaceMeta, { key: "endReason", label: t("workspace.episode.meta.endReason"), value: episode.endReason }),
							jsx(WorkspaceMeta, { key: "tools", label: t("workspace.episode.meta.tools"), value: String(episode.toolOutcomeCount) }),
							jsx(WorkspaceMeta, { key: "messages", label: t("workspace.episode.meta.messages"), value: String(episode.transcriptCount) }),
							jsx(WorkspaceMeta, { key: "forgottenAt", label: t("workspace.episode.meta.forgottenAt"), value: episode.forgottenAt }),
							jsx(WorkspaceMeta, { key: "forgottenReason", label: t("workspace.episode.meta.forgottenReason"), value: episode.forgottenReason }),
						],
					}),
					episode.forgotten
						? jsx("p", {
							className: "astronexus-ws-tombstone",
							children: t("workspace.episode.tombstone"),
						})
						: episode.transcriptPreview !== ""
							? jsx("pre", { className: "astronexus-ws-transcript", children: episode.transcriptPreview })
							: jsx("p", { className: "astronexus-ws-hint", children: t("workspace.episode.noTranscript") }),
					canForget
						? confirming
							? jsx("div", {
								className: "astronexus-ws-confirm",
								children: [
									jsx("p", {
										className: "astronexus-ws-confirm-text",
										children: t("workspace.episode.confirm.text"),
									}),
									jsx("label", {
										className: "astronexus-ws-field",
										children: [
											jsx("span", { className: "astronexus-ws-label", children: t("workspace.episode.reasonLabel") }),
											jsx("input", {
												type: "text",
												className: "astronexus-ws-input",
												value: reason,
												maxLength: WORKSPACE_FORGET_REASON_MAX,
												placeholder: t("workspace.episode.reasonPlaceholder"),
												autoComplete: "off",
												spellCheck: false,
												disabled: busy,
												onChange: (event) => onReasonChange(event.target.value),
											}),
										],
									}),
									jsx("div", {
										className: "astronexus-ws-actions",
										children: [
											jsx("button", {
												type: "button",
												className: "astronexus-ws-btn astronexus-ws-btn--danger",
												disabled: busy,
												onClick: onConfirmForget,
												children: busy ? t("workspace.episode.forgetBusy") : t("workspace.episode.confirmForget"),
											}),
											jsx("button", {
												type: "button",
												className: "astronexus-ws-btn",
												disabled: busy,
												onClick: onCancelForget,
												children: t("common.cancel"),
											}),
										],
									}),
								],
							})
							: jsx("div", {
								className: "astronexus-ws-actions",
								children: jsx("button", {
									type: "button",
									className: "astronexus-ws-btn astronexus-ws-btn--danger",
									onClick: onAskForget,
									children: t("workspace.episode.forget"),
								}),
							})
						: null,
				],
			});
		}

		function WorkspaceEpisodePanel(props) {
			const t = componentTranslator(props && props.t);
			const domains = useWorkspaceDomains(t);
			const [episodes, setEpisodes] = useState([]);
			const [domainId, setDomainId] = useState("");
			const domainRef = useRef(domainId);
			domainRef.current = domainId;
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [actionError, setActionError] = useState("");
			const [reloadToken, setReloadToken] = useState(0);
			const [nextBeforeId, setNextBeforeId] = useState(null);
			const [loadingMore, setLoadingMore] = useState(false);
			const [confirmingId, setConfirmingId] = useState(null);
			const [reason, setReason] = useState("");
			const [busyId, setBusyId] = useState(null);
			const [selectedEpisodeKey, setSelectedEpisodeKey] = useState("");

			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setLoading(true);
				setActionError("");
				setConfirmingId(null);
				setReason("");
				(async () => {
					try {
						const payload = await permissionRequestJson(
							workspaceEpisodeListUrl(domainId),
							{ signal: controller.signal },
							t,
						);
						if (!alive) return;
						setEpisodes(permissionObjects(payload.episodes));
						setNextBeforeId(typeof payload.nextBeforeId === "number" ? payload.nextBeforeId : null);
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError(t("common.sessionExpired"));
						} else {
							setError(t("workspace.episode.error.load"));
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [reloadToken, domainId]);

			const refresh = useCallback(() => setReloadToken((value) => value + 1), []);

			const loadMore = useCallback(async () => {
				if (loadingMore || nextBeforeId === null) return;
				const requestDomainId = domainId;
				setLoadingMore(true);
				setActionError("");
				try {
					const payload = await permissionRequestJson(
						workspaceEpisodeListUrl(domainId, nextBeforeId),
						undefined,
						t,
					);
					if (domainRef.current !== requestDomainId) return;
					const extra = permissionObjects(payload.episodes);
					setEpisodes((current) => {
						const seen = new Set(current.map((item) => permissionText(permissionObject(item).episodeId)));
						return current.concat(extra.filter((item) => {
							const id = permissionText(permissionObject(item).episodeId);
							if (seen.has(id)) return false;
							seen.add(id);
							return true;
						}));
					});
					setNextBeforeId(typeof payload.nextBeforeId === "number" ? payload.nextBeforeId : null);
				} catch (failure) {
					setActionError(workspaceErrorMessage(
						failure,
						t("workspace.episode.loadMoreError"),
						t,
					));
				} finally {
					setLoadingMore(false);
				}
			}, [loadingMore, nextBeforeId, domainId]);

			const forgetEpisode = useCallback(async (episodeId) => {
				if (busyId !== null) return false;
				const trimmed = reason.trim();
				if (trimmed.length > WORKSPACE_FORGET_REASON_MAX) {
					setActionError(t("workspace.episode.forgetReasonTooLong", {
						max: WORKSPACE_FORGET_REASON_MAX,
					}));
					return false;
				}
				setBusyId(episodeId);
				setActionError("");
				try {
					await permissionRequestJson(WORKSPACE_MEMORY_API + "/episode/forget", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify({
							episodeId,
							...(trimmed === "" ? {} : { reason: trimmed }),
							...workspaceDomainScopeBody(domainId),
						}),
					}, t);
					setConfirmingId(null);
					setReason("");
					setReloadToken((value) => value + 1);
					return true;
				} catch (failure) {
					if (failure && failure.status === 409) {
						setActionError(t("workspace.episode.alreadyForgotten"));
						setConfirmingId(null);
						setReloadToken((value) => value + 1);
						return false;
					}
					setActionError(workspaceErrorMessage(
						failure,
						t("workspace.episode.forgetError"),
						t,
					));
					return false;
				} finally {
					setBusyId(null);
				}
			}, [busyId, reason, domainId]);

			const state = workspaceEpisodeListState({
				episodes,
				loaded,
				loading: loading && !loaded,
				error,
				forbidden,
			});
			const views = state.mode === "list" ? state.episodes.map((episode) => workspaceEpisodeView(episode, t)) : [];
			const episodeKey = (episodeView, index) => episodeView.episodeId === null
				? "episode-" + String(index)
				: "episode-" + String(episodeView.episodeId);
			const selectedIndex = views.findIndex((episodeView, index) => episodeKey(episodeView, index) === selectedEpisodeKey);
			const selectedEpisode = selectedIndex >= 0 ? views[selectedIndex] : null;
			const renderEpisodeCard = (episodeView, index) => jsx(WorkspaceEpisodeCard, {
				key: episodeKey(episodeView, index),
				episode: episodeView,
				confirming: confirmingId !== null && confirmingId === episodeView.episodeId,
				busy: busyId !== null && busyId === episodeView.episodeId,
				reason,
				onReasonChange: setReason,
				onAskForget: () => {
					setConfirmingId(episodeView.episodeId);
					setReason("");
					setActionError("");
				},
				onCancelForget: () => {
					setConfirmingId(null);
					setReason("");
				},
				onConfirmForget: () => {
					void forgetEpisode(episodeView.episodeId);
				},
				t,
			});

			if (selectedEpisode !== null) {
				return jsx("div", {
					className: "astronexus-ws-panel",
					children: [
						jsx(WorkspaceDetailHeader, {
							key: "detail-head",
							title: t("workspace.detail.episode"),
							onBack: () => setSelectedEpisodeKey(""),
							t,
						}),
						jsx("ul", {
							key: "detail-card",
							className: "astronexus-ws-list",
							children: renderEpisodeCard(selectedEpisode, selectedIndex),
						}),
					],
				});
			}

			return jsx("div", {
				className: "astronexus-ws-panel",
				children: [
					jsx("div", {
						className: "astronexus-ws-toolbar",
						children: [
							jsx(WorkspaceDomainFilter, {
								domains,
								value: domainId,
								onChange: (value) => {
									setDomainId(value);
									setEpisodes([]);
									setLoaded(false);
									setNextBeforeId(null);
									setError("");
									setActionError("");
								},
								t,
							}),
							jsx("p", {
								className: "astronexus-ws-hint",
								children: t("workspace.episode.hint"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? t("common.refreshing") : t("common.refresh"),
							}),
						],
					}),
					error !== "" && state.mode === "list"
						? jsx("p", { className: "astronexus-ws-error", role: "status", children: error })
						: null,
					actionError !== ""
						? jsx("p", { className: "astronexus-ws-error", role: "alert", children: actionError })
						: null,
					loading && loaded
						? jsx("p", { className: "astronexus-ws-hint", role: "status", children: t("workspace.episode.error.refreshing") })
						: null,
					state.mode === "forbidden"
						? jsx("p", {
							className: "astronexus-ws-error",
							role: "alert",
							children: t("workspace.episode.forbidden"),
						})
						: state.mode === "loading"
							? jsx("p", { className: "astronexus-ws-hint", role: "status", children: t("workspace.episode.error.loading") })
							: state.mode === "error"
								? jsx("div", {
									className: "astronexus-ws-empty",
									children: [
										jsx("p", { children: error || t("workspace.episode.error.load") }),
										jsx("div", {
											children: jsx("button", {
												type: "button",
												className: "astronexus-ws-btn",
												onClick: refresh,
												children: t("common.retry"),
											}),
										}),
									],
								})
								: state.mode === "empty"
									? jsx("div", {
										className: "astronexus-ws-empty",
										children: [
											jsx("p", { children: t("workspace.episode.empty.title") }),
											jsx("p", { children: t("workspace.episode.empty.hint") }),
										],
									})
									: jsx("ul", {
										className: "astronexus-ws-rows",
										children: views.map((episodeView, index) => jsx(WorkspaceEpisodeRow, {
											key: episodeKey(episodeView, index),
											episode: episodeView,
											onOpen: () => setSelectedEpisodeKey(episodeKey(episodeView, index)),
											t,
										})),
									}),
					state.mode === "list" && nextBeforeId !== null
						? jsx("div", {
							className: "astronexus-ws-footer",
							children: [
								jsx("button", {
									type: "button",
									className: "astronexus-ws-btn",
									disabled: loadingMore,
									onClick: () => { void loadMore(); },
									children: loadingMore ? t("common.loading") : t("workspace.episode.loadMore"),
								}),
								loadingMore
									? jsx("span", { className: "astronexus-ws-hint", children: t("workspace.episode.loadingMore") })
									: null,
							],
						})
						: null,
				],
			});
		}


		function WorkspacePanelIcon(props) {
			const size = props && typeof props.size === "number" && props.size > 0 ? props.size : 16;
			return jsx("svg", {
				width: size,
				height: size,
				viewBox: "0 0 24 24",
				fill: "none",
				stroke: "currentColor",
				strokeWidth: 1.5,
				strokeLinecap: "round",
				strokeLinejoin: "round",
				"aria-hidden": "true",
				focusable: "false",
				children: [
					jsx("rect", { key: "a", x: 3.5, y: 3.5, width: 7, height: 7, rx: 1.5 }),
					jsx("rect", { key: "b", x: 13.5, y: 3.5, width: 7, height: 7, rx: 1.5 }),
					jsx("rect", { key: "c", x: 3.5, y: 13.5, width: 7, height: 7, rx: 1.5 }),
					jsx("path", { key: "d", d: "M17 13.5v8M13 17.5h8" }),
				],
			});
		}

		const BIG_WORKSPACE_API = "/_astronexus/workspaces";

		function bigWorkspaceStringList(value) {
			return Array.isArray(value)
				? value.map((item) => permissionText(item).trim()).filter((item) => item !== "")
				: [];
		}

		function bigWorkspaceToolList(value) {
			return String(value || "")
				.split(",")
				.map((item) => item.trim())
				.filter((item) => item !== "");
		}

		function bigWorkspaceRootLabel(root) {
			const device = permissionText(root && root.device).trim();
			const path = permissionText(root && root.path).trim();
			const role = permissionText(root && root.role).trim();
			const mode = permissionText(root && root.mode).trim();
			const name = permissionText(root && root.name).trim();
			return (device !== "" ? device + ":" : "") + path + " " + role + "/" + mode
				+ (name !== "" ? " (" + name + ")" : "");
		}

		function bigWorkspaceToolText(workspace) {
			const tools = workspace && workspace.tools && typeof workspace.tools === "object" ? workspace.tools : {};
			const allow = bigWorkspaceStringList(tools.allow);
			const deny = bigWorkspaceStringList(tools.deny);
			const parts = [];
			if (allow.length > 0) parts.push("allow: " + allow.join(", "));
			if (deny.length > 0) parts.push("deny: " + deny.join(", "));
			return parts.join("; ");
		}

		function cloudRootPathWithinBase(path, base) {
			const value = permissionText(path).trim();
			const root = permissionText(base).trim();
			if (value === "" || root === "") return false;
			const cleaned = value.replace(/[\\/]+$/, "");
			const baseCleaned = root.replace(/[\\/]+$/, "");
			if (baseCleaned === "") {
				return cleaned.startsWith("/") || /^[A-Za-z]:[\\/]/.test(value);
			}
			if (cleaned === baseCleaned) return true;
			return cleaned.startsWith(baseCleaned + "/") || cleaned.startsWith(baseCleaned + "\\");
		}

		function bigWorkspaceCreateBody(name, cloudRoot, t = defaultTranslate) {
			t = asTranslator(t);
			const trimmedName = permissionText(name, t).trim();
			const root = permissionText(cloudRoot, t).trim();
			if (trimmedName === "" || root === "") throw new Error(t("workspace.big.error.required"));
			return { name: trimmedName, cloudRootMode: "manual", cloudRoots: [root] };
		}

		function BigWorkspaceCreateForm({ t: providedT, renderFactorySlot, cloudRootBase, onCreated }) {
			const t = componentTranslator(providedT);
			const [open, setOpen] = useState(false);
			const [name, setName] = useState("");
			const [cloudRoot, setCloudRoot] = useState("");
			const [pickerOpen, setPickerOpen] = useState(false);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const acceptPickedRoot = (picked) => {
				const value = permissionText(picked, t).trim();
				setPickerOpen(false);
				if (value === "") return;
				const base = permissionText(cloudRootBase, t).trim();
				if (base !== "" && !cloudRootPathWithinBase(value, base)) {
					setError(t("workspace.big.error.cloudRootOutside", { path: base }));
					return;
				}
				setCloudRoot(value);
				setError("");
			};
			const chooseCloudRoot = () => {
				if (busy) return;
				setError("");
				if (typeof renderFactorySlot !== "function") {
					setError(t("workspace.big.create.directoryUnavailable"));
					return;
				}
				setPickerOpen(true);
			};
			const directoryFlow = typeof renderFactorySlot === "function"
				? renderFactorySlot("directory.browser", {
					open: open && pickerOpen,
					busy: false,
					onPicked: acceptPickedRoot,
					onCancel: () => setPickerOpen(false),
					onError: (message) => {
						setPickerOpen(false);
						const text = typeof message === "string" ? message.trim() : "";
						setError(text === "" ? t("workspace.big.create.directoryUnavailable") : text);
					},
				}, { fallback: null })
				: null;
			const submit = async () => {
				if (busy) return;
				let body;
				try {
					body = bigWorkspaceCreateBody(name, cloudRoot, t);
				} catch (failure) {
					setError(permissionErrorMessage(failure, t("workspace.big.error.required")));
					return;
				}
				const base = permissionText(cloudRootBase, t).trim();
				if (base !== "" && !cloudRootPathWithinBase(body.cloudRoots[0], base)) {
					setError(t("workspace.big.error.cloudRootOutside", { path: base }));
					return;
				}
				setBusy(true);
				setError("");
				try {
					await permissionRequestJson(BIG_WORKSPACE_API, {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}, t);
					setName("");
					setCloudRoot("");
					setPickerOpen(false);
					setOpen(false);
					if (typeof onCreated === "function") onCreated();
				} catch (failure) {
					setError(permissionErrorMessage(failure, t("workspace.big.error.create")));
				} finally {
					setBusy(false);
				}
			};
			return jsx("div", {
				className: "astronexus-ws-create",
				children: [
					jsx("div", {
						key: "toggle",
						className: "astronexus-ws-create-toggle",
						children: jsx("button", {
							type: "button",
							className: "astronexus-ws-btn astronexus-ws-btn--primary",
							"aria-expanded": open,
							onClick: () => {
								if (open) setPickerOpen(false);
								setOpen(!open);
							},
							children: open
								? t("workspace.big.create.collapse")
								: t("workspace.big.create.title"),
						}),
					}),
					open
						? jsx("div", {
							key: "form",
							className: "astronexus-ws-create-card",
							children: [
								jsx("h3", {
									key: "title",
									className: "astronexus-ws-card-title",
									children: t("workspace.big.create.title"),
								}),
								jsx("div", {
									key: "name",
									className: "astronexus-ws-form-grid",
									children: jsx("label", {
										className: "astronexus-ws-field",
										children: [
											jsx("span", { className: "astronexus-ws-label", children: t("workspace.big.create.name") }),
											jsx("input", {
												type: "text",
												className: "astronexus-ws-input",
												value: name,
												autoComplete: "off",
												spellCheck: false,
												disabled: busy,
												onChange: (event) => setName(event.target.value),
											}),
										],
									}),
								}),
								jsx("div", {
									key: "cloudRoot",
									className: "astronexus-ws-field",
									children: [
										jsx("span", {
											className: "astronexus-ws-label",
											children: t("workspace.big.create.cloudRoots"),
										}),
										jsx("div", {
											className: "astronexus-ws-root-picker",
											children: [
												jsx("div", {
													className: "astronexus-ws-selected-path" + (cloudRoot === "" ? " astronexus-ws-selected-path--empty" : ""),
													children: cloudRoot === ""
														? t("workspace.big.create.cloudRootEmpty")
														: cloudRoot,
												}),
												jsx("button", {
													type: "button",
													className: "astronexus-ws-btn",
													disabled: busy,
													onClick: chooseCloudRoot,
													children: t("workspace.big.create.chooseCloudRoot"),
												}),
											],
										}),
										jsx("p", {
											key: "hint",
											className: "astronexus-ws-hint",
											children: permissionText(cloudRootBase, t).trim() !== ""
												? t("workspace.big.create.cloudRootHint", {
													path: permissionText(cloudRootBase, t).trim(),
												})
												: t("workspace.big.create.cloudRootHintGeneric"),
										}),
									],
								}),
								directoryFlow === null
									? null
									: jsx("div", { key: "directoryFlow", children: directoryFlow }),
								jsx("div", {
									key: "actions",
									className: "astronexus-ws-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-ws-btn",
											disabled: busy,
											onClick: () => {
												setPickerOpen(false);
												setOpen(false);
											},
											children: t("common.cancel"),
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-ws-btn astronexus-ws-btn--primary",
											disabled: busy,
											onClick: () => { void submit(); },
											children: busy
												? t("workspace.big.create.busy")
												: t("workspace.big.create.submit"),
										}),
									],
								}),
								error !== ""
									? jsx("p", { key: "error", className: "astronexus-ws-error", role: "alert", children: error })
									: null,
							],
						})
						: null,
				],
			});
		}

		function BigWorkspaceCard({ workspace, isDefault, t: providedT, onChanged }) {
			const t = componentTranslator(providedT);
			const [busy, setBusy] = useState(false);
			const [error, setError] = useState("");
			const [editing, setEditing] = useState(false);
			const [addingRoot, setAddingRoot] = useState(false);
			const [permissionPreset, setPermissionPreset] = useState("");
			const [approvalPolicy, setApprovalPolicy] = useState("");
			const [network, setNetwork] = useState("allow");
			const [keyIssue, setKeyIssue] = useState("allow");
			const [allowTools, setAllowTools] = useState("");
			const [denyTools, setDenyTools] = useState("");
			const [device, setDevice] = useState("");
			const [devices, setDevices] = useState([]);
			const [devicesLoaded, setDevicesLoaded] = useState(false);
			const [path, setPath] = useState("");
			const [alias, setAlias] = useState("");
			const [role, setRole] = useState("primary");
			const [mode, setMode] = useState("rw");
			useEffect(() => {
				if (!addingRoot || devicesLoaded) return undefined;
				let cancelled = false;
				permissionRequestJson(DEVICE_API + "/list", {}, t)
					.then((payload) => {
						if (cancelled) return;
						setDevices(permissionObjects(payload.devices));
						setDevicesLoaded(true);
					})
					.catch(() => {
						if (cancelled) return;
						setDevicesLoaded(true);
					});
				return () => { cancelled = true; };
			}, [addingRoot, devicesLoaded]);
			const activeDevices = devices
				.map((entry) => deviceView(entry, t))
				.filter((view) => view.agentId !== "" && view.status === "active");
			const roots = Array.isArray(workspace.roots) ? workspace.roots : [];
			const cloudRoots = bigWorkspaceStringList(workspace.cloudRoots);
			const run = async (operation, fallback) => {
				if (busy) return;
				setBusy(true);
				setError("");
				try {
					await operation();
					if (typeof onChanged === "function") onChanged();
				} catch (failure) {
					setError(permissionErrorMessage(failure, fallback));
				} finally {
					setBusy(false);
				}
			};
			const beginEdit = () => {
				setPermissionPreset(permissionText(workspace.permissionPreset).trim());
				setApprovalPolicy(permissionText(workspace.approvalPolicy).trim());
				setNetwork(permissionText(workspace.network).trim() || "allow");
				setKeyIssue(permissionText(workspace.keyIssue).trim() || "allow");
				setAllowTools(bigWorkspaceStringList(workspace.tools && workspace.tools.allow).join(", "));
				setDenyTools(bigWorkspaceStringList(workspace.tools && workspace.tools.deny).join(", "));
				setError("");
				setEditing(true);
			};
			const savePolicy = () => run(async () => {
				const patch = {
					permissionPreset: permissionPreset.trim() === "" ? null : permissionPreset.trim(),
					approvalPolicy: approvalPolicy === "" ? null : approvalPolicy,
					network,
					keyIssue,
					tools: {
						allow: bigWorkspaceToolList(allowTools),
						deny: bigWorkspaceToolList(denyTools),
					},
				};
				await permissionRequestJson(BIG_WORKSPACE_API + "/edit", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({ workspaceId: workspace.workspaceId, patch }),
				}, t);
				setEditing(false);
			}, t("workspace.big.error.save"));
			const archive = () => run(async () => {
				await permissionRequestJson(BIG_WORKSPACE_API + "/archive", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						workspaceId: workspace.workspaceId,
						archived: workspace.archived !== true,
					}),
				}, t);
			}, t("workspace.big.error.archive"));
			const addRoot = () => run(async () => {
				if (device.trim() === "" || path.trim() === "") {
					throw new Error(t("workspace.big.error.root"));
				}
				await permissionRequestJson(BIG_WORKSPACE_API + "/roots", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify({
						workspaceId: workspace.workspaceId,
						device: device.trim(),
						path: path.trim(),
						...(alias.trim() === "" ? {} : { name: alias.trim() }),
						role,
						mode,
					}),
				}, t);
				setDevice("");
				setPath("");
				setAlias("");
				setAddingRoot(false);
			}, t("workspace.big.error.root"));
			const removeRoot = (root) => run(async () => {
				const named = permissionText(root.name).trim();
				await permissionRequestJson(BIG_WORKSPACE_API + "/roots/remove", {
					method: "POST",
					headers: { "Content-Type": "application/json" },
					body: JSON.stringify(named !== ""
						? { workspaceId: workspace.workspaceId, name: named }
						: { workspaceId: workspace.workspaceId, device: root.device, path: root.path }),
				}, t);
			}, t("workspace.big.error.root"));
			const select = (value, setter, options) => jsx("select", {
				className: "astronexus-ws-select",
				value,
				disabled: busy,
				onChange: (event) => setter(event.target.value),
				children: options.map((option) => jsx("option", {
					key: option,
					value: option,
					children: option === "" ? t("workspace.big.value.unset") : option,
				})),
			});
			return jsx("li", {
				className: "astronexus-ws-card",
				children: [
					jsx("div", {
						className: "astronexus-ws-card-head",
						children: [
							jsx("span", { className: "astronexus-ws-card-title", children: workspace.name }),
							jsx("span", { className: "astronexus-ws-chip", children: workspace.workspaceId }),
							isDefault
								? jsx("span", { className: "astronexus-ws-chip", children: t("workspace.big.defaultChip") })
								: null,
							workspace.archived === true
								? jsx("span", {
									className: "astronexus-ws-chip astronexus-ws-chip--danger",
									children: t("workspace.big.archivedChip"),
								})
								: null,
						],
					}),
					jsx("div", {
						className: "astronexus-ws-meta",
						children: [
							jsx(WorkspaceMeta, {
								key: "cloudRoots",
								label: t("workspace.big.meta.cloudRoots"),
								value: cloudRoots.length > 0 ? cloudRoots.join(", ") : t("workspace.big.value.unset"),
							}),
							jsx(WorkspaceMeta, {
								key: "tools",
								label: t("workspace.big.meta.tools"),
								value: bigWorkspaceToolText(workspace) || t("workspace.big.value.unset"),
							}),
							jsx(WorkspaceMeta, {
								key: "permissionPreset",
								label: t("workspace.big.meta.permissionPreset"),
								value: permissionText(workspace.permissionPreset).trim() || t("workspace.big.value.unset"),
							}),
							jsx(WorkspaceMeta, {
								key: "approvalPolicy",
								label: t("workspace.big.meta.approvalPolicy"),
								value: permissionText(workspace.approvalPolicy).trim() || t("workspace.big.value.unset"),
							}),
							jsx(WorkspaceMeta, {
								key: "network",
								label: t("workspace.big.meta.network"),
								value: permissionText(workspace.network).trim() || t("workspace.big.value.unset"),
							}),
							jsx(WorkspaceMeta, {
								key: "keyIssue",
								label: t("workspace.big.meta.keyIssue"),
								value: permissionText(workspace.keyIssue).trim() || t("workspace.big.value.unset"),
							}),
							jsx(WorkspaceMeta, {
								key: "bindings",
								label: t("workspace.big.meta.bindings"),
								value: String(workspace.sessionBindingCount ?? 0) + " / "
									+ String(workspace.scheduleBindingCount ?? 0),
							}),
						],
					}),
					roots.length > 0
						? jsx("ul", {
							className: "astronexus-ws-list",
							children: roots.map((root, index) => jsx("li", {
								key: String(index) + ":" + bigWorkspaceRootLabel(root),
								className: "astronexus-ws-actions",
								children: [
									jsx("span", {
										className: "astronexus-ws-hint",
										children: bigWorkspaceRootLabel(root),
									}),
									jsx("button", {
										type: "button",
										className: "astronexus-ws-btn",
										disabled: busy,
										onClick: () => { void removeRoot(root); },
										children: t("workspace.big.action.remove"),
									}),
								],
							})),
						})
						: jsx("p", {
							className: "astronexus-ws-hint",
							children: t("workspace.big.meta.roots") + ": " + t("workspace.big.value.unset"),
						}),
					jsx("div", {
						className: "astronexus-ws-actions",
						children: [
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: busy,
								onClick: () => { void archive(); },
								children: workspace.archived === true
									? t("workspace.big.action.unarchive")
									: t("workspace.big.action.archive"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: busy,
								onClick: beginEdit,
								children: t("workspace.big.action.edit"),
							}),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: busy,
								onClick: () => { setError(""); setAddingRoot(!addingRoot); },
								children: t("workspace.big.action.addRoot"),
							}),
						],
					}),
					editing
						? jsx("div", {
							className: "astronexus-ws-panel",
							children: [
								jsx("div", {
									className: "astronexus-ws-toolbar",
									children: [
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.policy.permissionPreset"),
												}),
												jsx("input", {
													type: "text",
													className: "astronexus-ws-input",
													value: permissionPreset,
													disabled: busy,
													onChange: (event) => setPermissionPreset(event.target.value),
												}),
											],
										}),
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.policy.approvalPolicy"),
												}),
												select(approvalPolicy, setApprovalPolicy, ["", "ask", "never"]),
											],
										}),
									],
								}),
								jsx("div", {
									className: "astronexus-ws-toolbar",
									children: [
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.policy.network"),
												}),
												select(network, setNetwork, ["allow", "ask", "deny"]),
											],
										}),
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.policy.keyIssue"),
												}),
												select(keyIssue, setKeyIssue, ["allow", "ask", "deny"]),
											],
										}),
									],
								}),
								jsx("div", {
									className: "astronexus-ws-toolbar",
									children: [
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.policy.allow"),
												}),
												jsx("input", {
													type: "text",
													className: "astronexus-ws-input",
													value: allowTools,
													disabled: busy,
													onChange: (event) => setAllowTools(event.target.value),
												}),
											],
										}),
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.policy.deny"),
												}),
												jsx("input", {
													type: "text",
													className: "astronexus-ws-input",
													value: denyTools,
													disabled: busy,
													onChange: (event) => setDenyTools(event.target.value),
												}),
											],
										}),
									],
								}),
								jsx("div", {
									className: "astronexus-ws-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-ws-btn astronexus-ws-btn--primary",
											disabled: busy,
											onClick: () => { void savePolicy(); },
											children: t("workspace.big.action.save"),
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-ws-btn",
											disabled: busy,
											onClick: () => { setEditing(false); setError(""); },
											children: t("workspace.big.action.cancel"),
										}),
									],
								}),
							],
						})
						: null,
					addingRoot
						? jsx("div", {
							className: "astronexus-ws-panel",
							children: [
								jsx("div", {
									className: "astronexus-ws-toolbar",
									children: [
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.root.device"),
												}),
												activeDevices.length === 0
													? jsx("span", {
														className: "astronexus-ws-hint",
														children: t("workspace.big.root.deviceEmpty"),
													})
													: jsx("div", {
														className: "astronexus-ws-pills",
														children: activeDevices.map((view) => {
															const active = device === view.agentId;
															return jsx("button", {
																key: view.agentId,
																type: "button",
																className: "astronexus-ws-pill" + (active ? " astronexus-ws-pill--active" : ""),
																"aria-pressed": active,
																disabled: busy,
																onClick: () => setDevice(view.agentId),
																children: [
																	jsx("span", { key: "label", children: view.label }),
																	jsx("span", {
																		key: "online",
																		className: "astronexus-ws-pill-status",
																		children: view.onlineLabel,
																	}),
																],
															});
														}),
													}),
											],
										}),
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.root.path"),
												}),
												jsx("input", {
													type: "text",
													className: "astronexus-ws-input",
													value: path,
													disabled: busy,
													onChange: (event) => setPath(event.target.value),
												}),
											],
										}),
									],
								}),
								jsx("div", {
									className: "astronexus-ws-toolbar",
									children: [
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.root.name"),
												}),
												jsx("input", {
													type: "text",
													className: "astronexus-ws-input",
													value: alias,
													disabled: busy,
													onChange: (event) => setAlias(event.target.value),
												}),
											],
										}),
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.root.role"),
												}),
												select(role, setRole, ["primary", "mirror", "archive", "scratch"]),
											],
										}),
										jsx("label", {
											className: "astronexus-ws-field",
											children: [
												jsx("span", {
													className: "astronexus-ws-label",
													children: t("workspace.big.root.mode"),
												}),
												select(mode, setMode, ["rw", "ro"]),
											],
										}),
									],
								}),
								jsx("div", {
									className: "astronexus-ws-actions",
									children: [
										jsx("button", {
											type: "button",
											className: "astronexus-ws-btn astronexus-ws-btn--primary",
											disabled: busy,
											onClick: () => { void addRoot(); },
											children: t("workspace.big.action.save"),
										}),
										jsx("button", {
											type: "button",
											className: "astronexus-ws-btn",
											disabled: busy,
											onClick: () => { setAddingRoot(false); setError(""); },
											children: t("workspace.big.action.cancel"),
										}),
									],
								}),
							],
						})
						: null,
					error !== ""
						? jsx("p", { className: "astronexus-ws-error", role: "alert", children: error })
						: null,
				],
			});
		}

		function BigWorkspaceRow({ workspace, isDefault, onOpen, t: providedT }) {
			const t = componentTranslator(providedT);
			const roots = Array.isArray(workspace.roots) ? workspace.roots.length : 0;
			const cloudRoots = bigWorkspaceStringList(workspace.cloudRoots).length;
			const preset = permissionText(workspace.permissionPreset).trim() || t("workspace.big.value.unset");
			const approval = permissionText(workspace.approvalPolicy).trim() || t("workspace.big.value.unset");
			const sub = [
				t("workspace.big.rootCount", { count: roots + cloudRoots }),
				t("workspace.big.summary.preset", { value: preset }),
				t("workspace.big.summary.approval", { value: approval }),
			].join(" · ");
			return jsx("li", {
				className: "astronexus-ws-row-item",
				children: jsx("button", {
					type: "button",
					className: "astronexus-ws-row",
					onClick: onOpen,
					children: [
						jsx("span", {
							key: "main",
							className: "astronexus-ws-row-main",
							children: [
								jsx("span", {
									key: "title",
									className: "astronexus-ws-row-title",
									children: workspace.name,
								}),
								jsx("span", { key: "sub", className: "astronexus-ws-row-sub", children: sub }),
							],
						}),
						jsx("span", {
							key: "side",
							className: "astronexus-ws-row-side",
							children: [
								isDefault
									? jsx("span", { key: "default", className: "astronexus-ws-chip", children: t("workspace.big.defaultChip") })
									: null,
								workspace.archived === true
									? jsx("span", {
										key: "archived",
										className: "astronexus-ws-chip astronexus-ws-chip--danger",
										children: t("workspace.big.archivedChip"),
									})
									: null,
							],
						}),
					],
				}),
			});
		}

		function BigWorkspacePanel({ t: providedT, renderFactorySlot }) {
			const t = componentTranslator(providedT);
			const [workspaces, setWorkspaces] = useState([]);
			const [defaultWorkspaceId, setDefaultWorkspaceId] = useState("");
			const [defaultWorkspaceError, setDefaultWorkspaceError] = useState("");
			const [cloudRootBase, setCloudRootBase] = useState("");
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);
			const [selectedWorkspaceKey, setSelectedWorkspaceKey] = useState("");
			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setLoading(true);
				(async () => {
					try {
						const payload = await permissionRequestJson(BIG_WORKSPACE_API, {
							signal: controller.signal,
						}, t);
						if (!alive) return;
						setWorkspaces(permissionObjects(payload && payload.workspaces));
						setDefaultWorkspaceId(permissionText(payload && payload.defaultWorkspaceId).trim());
						setCloudRootBase(permissionText(payload && payload.cloudRootBase).trim());
						const failure = payload && payload.defaultWorkspaceError;
						setDefaultWorkspaceError(
							failure && typeof failure.message === "string" ? failure.message : "",
						);
						setLoaded(true);
						setError("");
						setForbidden(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
						} else if (status === 401) {
							setError(t("common.sessionExpired"));
						} else {
							setError(t("workspace.big.error.load"));
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [reloadToken]);
			const refresh = useCallback(() => setReloadToken((value) => value + 1), []);
			const workspaceKey = (workspace) => permissionText(workspace.workspaceId).trim() || workspace.name;
			const selectedIndex = workspaces.findIndex((workspace) => workspaceKey(workspace) === selectedWorkspaceKey);
			const selectedWorkspace = selectedIndex >= 0 ? workspaces[selectedIndex] : null;
			if (selectedWorkspace !== null) {
				return jsx("div", {
					className: "astronexus-ws-panel",
					children: [
						jsx(WorkspaceDetailHeader, {
							key: "detail-head",
							title: t("workspace.detail.workspace"),
							onBack: () => setSelectedWorkspaceKey(""),
							t,
						}),
						jsx("ul", {
							key: "detail-card",
							className: "astronexus-ws-list",
							children: jsx(BigWorkspaceCard, {
								workspace: selectedWorkspace,
								isDefault: workspaceKey(selectedWorkspace) === defaultWorkspaceId,
								t,
								onChanged: refresh,
							}),
						}),
					],
				});
			}
			return jsx("div", {
				className: "astronexus-ws-panel",
				children: [
					jsx("div", {
						className: "astronexus-ws-toolbar",
						children: [
							jsx("p", { className: "astronexus-ws-hint", children: t("workspace.big.hint") }),
							jsx("button", {
								type: "button",
								className: "astronexus-ws-btn",
								disabled: loading,
								onClick: refresh,
								children: loading ? t("common.refreshing") : t("common.refresh"),
							}),
						],
					}),
					defaultWorkspaceError !== ""
						? jsx("p", {
							className: "astronexus-ws-error",
							role: "status",
							children: t("workspace.big.defaultError", { message: defaultWorkspaceError }),
						})
						: null,
					forbidden
						? jsx("p", {
							className: "astronexus-ws-error",
							role: "alert",
							children: t("workspace.big.forbidden"),
						})
						: loading && !loaded
							? jsx("p", {
								className: "astronexus-ws-hint",
								role: "status",
								children: t("workspace.big.loading"),
							})
							: error !== ""
								? jsx("div", {
									className: "astronexus-ws-empty",
									children: [
										jsx("p", { children: error }),
										jsx("div", {
											children: jsx("button", {
												type: "button",
												className: "astronexus-ws-btn",
												onClick: refresh,
												children: t("common.retry"),
											}),
										}),
									],
								})
								: jsx("div", {
									children: [
										jsx(BigWorkspaceCreateForm, {
											key: "create",
											t,
											renderFactorySlot,
											cloudRootBase,
											onCreated: refresh,
										}),
										jsx("p", {
											className: "astronexus-ws-hint",
											children: t("workspace.big.count", { count: workspaces.length }),
										}),
										workspaces.length === 0
											? jsx("div", {
												className: "astronexus-ws-empty",
												children: [
													jsx("p", { children: t("workspace.big.empty.title") }),
													jsx("p", { children: t("workspace.big.empty.hint") }),
												],
											})
											: jsx("ul", {
												className: "astronexus-ws-rows",
												children: workspaces.map((workspace) => jsx(BigWorkspaceRow, {
													key: workspaceKey(workspace),
													workspace,
													isDefault: workspaceKey(workspace) === defaultWorkspaceId,
													onOpen: () => setSelectedWorkspaceKey(workspaceKey(workspace)),
													t,
												})),
											}),
									],
								}),
				],
			});
		}

		function workspaceTabContent(tab, t, renderFactorySlot) {
			if (tab === "episodes") return jsx(WorkspaceEpisodePanel, { key: "episodes", t });
			if (tab === "workspaces") return jsx(BigWorkspacePanel, { key: "workspaces", t, renderFactorySlot });
			if (tab === "domains") return jsx(WorkspaceDomainsPanel, { key: "domains", t });
			return jsx(WorkspaceUsagePanel, { key: "usage", t });
		}

		function WorkspaceSection(props) {
			const t = componentTranslator(props && props.t);
			const renderFactorySlot = props && typeof props.renderFactorySlot === "function"
				? props.renderFactorySlot
				: null;
			const [tab, setTab] = useState("usage");
			const tabs = [
				{ id: "usage", label: t("workspace.tab.usage") },
				{ id: "episodes", label: t("workspace.tab.episodes") },
				{ id: "workspaces", label: t("workspace.big.tab") },
				{ id: "domains", label: t("workspace.tab.domains") },
			];
			return jsx("section", {
				className: "astronexus-ws-root",
				"aria-label": t("workspace.aria"),
				children: jsx("div", {
					className: "astronexus-ws-scroll",
					children: jsx("div", {
						className: "astronexus-ws-page",
						children: [
							jsx("header", {
								className: "astronexus-ws-header",
								children: [
									jsx("h1", { className: "astronexus-ws-title", children: t("workspace.title") }),
									jsx("p", {
										className: "astronexus-ws-subtitle",
										children: t("workspace.subtitle"),
									}),
								],
							}),
							jsx("nav", {
								className: "astronexus-ws-nav",
								"aria-label": t("workspace.nav.aria"),
								children: tabs.map((item) => jsx("button", {
									key: item.id,
									type: "button",
									className: "astronexus-ws-nav-item",
									"aria-current": tab === item.id ? "page" : undefined,
									onClick: () => setTab(item.id),
									children: item.label,
								})),
							}),
							jsx("div", {
								className: "astronexus-ws-content",
								children: workspaceTabContent(tab, t, renderFactorySlot),
							}),
						],
					}),
				}),
			});
		}

		const GATEWAY_API = "/_astronexus/client-gateway";
		const GATEWAY_PAIRING_LABEL_MAX = 64;
		const GATEWAY_PAIRING_STATUS_LABELS = {
			active: "gateway.pairCodes.status.active",
			used: "gateway.pairCodes.status.used",
			expired: "gateway.pairCodes.status.expired",
			revoked: "gateway.pairCodes.status.revoked",
			unknown: "gateway.pairCodes.status.unknown",
		};
		const GATEWAY_SESSION_STATUS_LABELS = {
			active: "gateway.sessions.status.active",
			expired: "gateway.sessions.status.expired",
			revoked: "gateway.sessions.status.revoked",
			unknown: "gateway.sessions.status.unknown",
		};
		const GATEWAY_AUTH_LABELS = {
			"owner-secret": "gateway.auth.owner-secret",
			"launch-token": "gateway.auth.launch-token",
			"pairing-code": "gateway.auth.pairing-code",
			"dsh-owner-session": "gateway.auth.dsh-owner-session",
			owner: "gateway.auth.owner",
		};

		function gatewayAuthLabel(creator, t = defaultTranslate) {
			const value = permissionObject(creator);
			const auth = permissionText(value.auth, t).trim();
			if (auth === "") return "—";
			return permissionLabel(auth, GATEWAY_AUTH_LABELS, t);
		}

		function gatewayPairingView(pairing, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(pairing);
			const status = permissionText(value.status, t).trim().toLowerCase() || "unknown";
			return {
				id: permissionText(value.id, t).trim(),
				code: permissionText(value.code, t).trim(),
				qrPayload: permissionText(value.qrPayload, t).trim(),
				label: permissionText(value.label, t).trim(),
				createdAt: formatPermissionTime(value.createdAt, t),
				expiresAt: formatPermissionTime(value.expiresAt, t),
				expiresIn: value.expiresIn,
				status,
				statusLabel: permissionLabel(status, GATEWAY_PAIRING_STATUS_LABELS, t),
				createdByLabel: gatewayAuthLabel(value.createdBy, t),
				canRevoke: status === "active",
			};
		}

		function gatewayPairingViews(pairingCodes, t = defaultTranslate) {
			return permissionObjects(pairingCodes).map((pairing) => gatewayPairingView(pairing, t));
		}

		function gatewaySessionView(session, t = defaultTranslate) {
			t = asTranslator(t);
			const value = permissionObject(session);
			const status = permissionText(value.status, t).trim().toLowerCase() || "unknown";
			return {
				id: permissionText(value.id, t).trim(),
				label: permissionText(value.label, t).trim(),
				createdAt: formatPermissionTime(value.createdAt, t),
				lastUsedAt: formatPermissionTime(value.lastUsedAt, t),
				expiresAt: formatPermissionTime(value.expiresAt, t),
				creatorLabel: gatewayAuthLabel(value.creator, t),
				status,
				statusLabel: permissionLabel(status, GATEWAY_SESSION_STATUS_LABELS, t),
				canRevoke: status === "active",
			};
		}

		function gatewaySessionViews(sessions, t = defaultTranslate) {
			return permissionObjects(sessions).map((session) => gatewaySessionView(session, t));
		}

		function gatewayPairingLabel(value, t = defaultTranslate) {
			const label = permissionText(value, t).trim();
			if (label === "") return undefined;
			if ([...label].length > GATEWAY_PAIRING_LABEL_MAX) {
				throw new Error(t("gateway.pair.error.label", { max: GATEWAY_PAIRING_LABEL_MAX }));
			}
			return label;
		}

		function gatewayPairingCreateRequest(input, t = defaultTranslate) {
			const value = permissionObject(input);
			const label = gatewayPairingLabel(value.label, t);
			return label === undefined ? {} : { label };
		}

		function gatewayPairingRevokeRequest(id, t = defaultTranslate) {
			const value = permissionText(id, t).trim();
			if (value === "") throw new Error(t("gateway.pair.error.missingId"));
			return { id: value };
		}

		function gatewaySessionRevokeRequest(id, all, t = defaultTranslate) {
			if (all === true) return { all: true };
			const value = permissionText(id, t).trim();
			if (value === "") throw new Error(t("gateway.sessions.error.missingId"));
			return { id: value };
		}

		function GatewayMeta(props) {
			return jsx("div", {
				className: "astronexus-gw-meta-item",
				children: [
					jsx("span", { className: "astronexus-gw-meta-label", children: props.label }),
					jsx("span", { className: "astronexus-gw-meta-value", children: props.value }),
				],
			});
		}

		function GatewayPairingSection(props) {
			const t = componentTranslator(props && props.t);
			const [sessions, setSessions] = useState([]);
			const [gatewayInfo, setGatewayInfo] = useState(null);
			const [loaded, setLoaded] = useState(false);
			const [loading, setLoading] = useState(true);
			const [error, setError] = useState("");
			const [forbidden, setForbidden] = useState(false);
			const [unavailable, setUnavailable] = useState(false);
			const [reloadToken, setReloadToken] = useState(0);
			const [label, setLabel] = useState("");
			const [busy, setBusy] = useState(false);
			const [createError, setCreateError] = useState("");
			const [created, setCreated] = useState(null);
			const [knownSessionIds, setKnownSessionIds] = useState([]);
			const [copied, setCopied] = useState("");
			const [revokingId, setRevokingId] = useState("");
			const [listError, setListError] = useState("");

			useEffect(() => {
				let alive = true;
				const controller = new AbortController();
				setLoading(true);
				(async () => {
					try {
						const [statusPayload, sessionPayload] = await Promise.all([
							permissionRequestJson(GATEWAY_API + "/status", { signal: controller.signal }, t),
							permissionRequestJson(GATEWAY_API + "/sessions", { signal: controller.signal }, t),
						]);
						if (!alive) return;
						setGatewayInfo(permissionObject(statusPayload.gateway));
						setSessions(permissionObjects(sessionPayload.sessions));
						setLoaded(true);
						setError("");
						setForbidden(false);
						setUnavailable(false);
					} catch (failure) {
						if (!alive || (failure && failure.name === "AbortError")) return;
						const status = failure && typeof failure.status === "number" ? failure.status : 0;
						if (status === 403) {
							setForbidden(true);
							setError("");
							setUnavailable(false);
						} else if (status === 404) {
							setUnavailable(true);
							setError("");
							setForbidden(false);
						} else if (status === 401) {
							setError(t("common.sessionExpired"));
						} else {
							setError(t("gateway.load.error"));
						}
					} finally {
						if (alive) setLoading(false);
					}
				})();
				return () => {
					alive = false;
					controller.abort();
				};
			}, [reloadToken]);

			const refresh = useCallback(() => {
				setCreated(null);
				setCopied("");
				setReloadToken((value) => value + 1);
			}, []);

			useEffect(() => {
				if (created === null) return undefined;
				const expiresAt = Number(created.expiresAt);
				if (!Number.isFinite(expiresAt)) return undefined;
				const delay = expiresAt - Date.now();
				if (delay <= 0) {
					setCreated(null);
					return undefined;
				}
				const timer = setTimeout(() => setCreated(null), Math.min(delay, 2_147_483_647));
				return () => clearTimeout(timer);
			}, [created]);
			useEffect(() => {
				if (created === null) return undefined;
				let alive = true;
				let timer;
				const poll = async () => {
					try {
						const payload = await permissionRequestJson(GATEWAY_API + "/sessions", {}, t);
						if (!alive) return;
						setSessions(permissionObjects(payload.sessions));
					} catch {
						// Polling is best-effort; the normal refresh still reports errors.
					} finally {
						if (alive) timer = setTimeout(poll, 3000);
					}
				};
				timer = setTimeout(poll, 3000);
				return () => {
					alive = false;
					clearTimeout(timer);
				};
			}, [created]);
			useEffect(() => {
				if (created === null) return;
				const known = new Set(knownSessionIds);
				const appeared = sessions.some((session) => {
					const id = permissionText(session && session.id).trim();
					return id !== "" && !known.has(id);
				});
				if (appeared) {
					setCreated(null);
					setCopied("");
				}
			}, [created, knownSessionIds, sessions]);

			const create = async () => {
				if (busy) return;
				setCreateError("");
				setCopied("");
				let body;
				try {
					body = gatewayPairingCreateRequest({ label }, t);
				} catch (failure) {
					setCreateError(permissionErrorMessage(
						failure,
						t("gateway.pair.error.label", { max: GATEWAY_PAIRING_LABEL_MAX }),
					));
					return;
				}
				setKnownSessionIds(sessions
					.map((session) => permissionText(session && session.id).trim())
					.filter((id) => id !== ""));
				setBusy(true);
				try {
					const payload = await permissionRequestJson(GATEWAY_API + "/pairing", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(body),
					}, t);
					setCreated(permissionObject(payload.pairing));
					setLabel("");
					setReloadToken((value) => value + 1);
				} catch (failure) {
					setCreateError(t("gateway.pair.error.generate", {
						message: permissionErrorMessage(failure, t("common.pleaseRetry")),
					}));
				} finally {
					setBusy(false);
				}
			};

			const revokeSession = async (id, all) => {
				if (revokingId !== "") return;
				if (
					all === true &&
					typeof window !== "undefined" &&
					typeof window.confirm === "function" &&
					!window.confirm(t("gateway.sessions.confirmAll"))
				) return;
				setListError("");
				setRevokingId(all === true ? "all" : id);
				try {
					await permissionRequestJson(GATEWAY_API + "/sessions/revoke", {
						method: "POST",
						headers: { "Content-Type": "application/json" },
						body: JSON.stringify(gatewaySessionRevokeRequest(id, all === true, t)),
					}, t);
					setReloadToken((value) => value + 1);
				} catch (failure) {
					setListError(t("gateway.sessions.error.revoke", {
						message: permissionErrorMessage(failure, t("common.pleaseRetry")),
					}));
				} finally {
					setRevokingId("");
				}
			};

			const copyText = async (text, key) => {
				if (typeof text !== "string" || text === "") return;
				try {
					if (
						typeof navigator !== "undefined" &&
						navigator.clipboard &&
						typeof navigator.clipboard.writeText === "function"
					) {
						await navigator.clipboard.writeText(text);
						setCopied(key);
						setListError("");
					} else {
						setListError(t("gateway.pair.copyFailed"));
					}
				} catch {
					setListError(t("gateway.pair.copyFailed"));
				}
			};

			const header = jsx("header", {
				className: "astronexus-gw-header",
				children: [
					jsx("h2", { className: "astronexus-gw-title", children: t("gateway.title") }),
					jsx("p", { className: "astronexus-gw-subtitle", children: t("gateway.subtitle") }),
				],
			});

			if (forbidden) {
				return jsx("section", {
					className: "astronexus-gw-root",
					"aria-label": t("gateway.title"),
					children: [
						header,
						jsx("p", { className: "astronexus-gw-empty", children: t("gateway.forbidden") }),
					],
				});
			}
			if (unavailable) {
				return jsx("section", {
					className: "astronexus-gw-root",
					"aria-label": t("gateway.title"),
					children: [
						header,
						jsx("p", { className: "astronexus-gw-empty", children: t("gateway.unavailable") }),
					],
				});
			}
			if (!loaded) {
				return jsx("section", {
					className: "astronexus-gw-root",
					"aria-label": t("gateway.title"),
					children: [
						header,
						loading
							? jsx("p", { className: "astronexus-gw-empty", children: t("gateway.loading") })
							: jsx("p", { className: "astronexus-gw-error", role: "alert", children: error }),
					],
				});
			}

			const sessionRows = gatewaySessionViews(sessions, t)
				.filter((row) => row.status === "active");
			const info = permissionObject(gatewayInfo);
			const infoPairing = permissionObject(info.pairing);
			const createdView = created === null ? null : gatewayPairingView(created, t);

			return jsx("section", {
				className: "astronexus-gw-root",
				"aria-label": t("gateway.title"),
				children: [
					header,
					jsx("div", {
						className: "astronexus-gw-toolbar",
						children: jsx("button", {
							type: "button",
							className: "astronexus-gw-btn",
							disabled: loading,
							onClick: refresh,
							children: loading ? t("gateway.refreshing") : t("gateway.refresh"),
						}),
					}),
					permissionText(infoPairing.gatewayUrl, t) !== ""
						? jsx("div", {
							className: "astronexus-gw-meta",
							children: [
								jsx(GatewayMeta, {
									key: "url",
									label: t("gateway.gatewayUrl"),
									value: permissionText(infoPairing.gatewayUrl, t),
								}),
								jsx(GatewayMeta, {
									key: "ttl",
									label: t("gateway.ttl"),
									value: t("gateway.ttl.seconds", { seconds: Number(infoPairing.ttlSeconds) || 0 }),
								}),
							],
						})
						: null,
					listError !== ""
						? jsx("p", { className: "astronexus-gw-error", role: "alert", children: listError })
						: null,
					jsx("div", {
						className: "astronexus-gw-panel",
						children: [
							jsx("h3", { className: "astronexus-gw-panel-title", children: t("gateway.pair.title") }),
							jsx("p", { className: "astronexus-gw-hint", children: t("gateway.pair.hint") }),
							jsx("div", {
								className: "astronexus-gw-field",
								children: [
									jsx("label", { className: "astronexus-gw-label", children: t("gateway.pair.label") }),
									jsx("input", {
										type: "text",
										className: "astronexus-gw-input",
										value: label,
										maxLength: GATEWAY_PAIRING_LABEL_MAX,
										placeholder: t("gateway.pair.placeholder"),
										disabled: busy,
										onChange: (event) => setLabel(event.target.value),
									}),
								],
							}),
							jsx("div", {
								className: "astronexus-gw-actions",
								children: jsx("button", {
									type: "button",
									className: "astronexus-gw-btn astronexus-gw-btn--primary",
									disabled: busy || loading,
									onClick: () => { void create(); },
									children: busy ? t("gateway.pair.generating") : t("gateway.pair.generate"),
								}),
							}),
							createError !== ""
								? jsx("p", { className: "astronexus-gw-error", role: "alert", children: createError })
								: null,
							createdView === null
								? null
								: jsx("div", {
									className: "astronexus-gw-code-box",
									"aria-live": "polite",
									children: [
										jsx("div", {
											className: "astronexus-gw-code-head",
											children: [
												jsx("span", { className: "astronexus-gw-chip", children: t("gateway.pair.code") }),
												jsx("button", {
													type: "button",
													className: "astronexus-gw-btn",
													onClick: () => { void copyText(createdView.code, "code"); },
													children: copied === "code" ? t("gateway.pair.copied") : t("gateway.pair.copy"),
												}),
											],
										}),
										jsx("code", { className: "astronexus-gw-code", children: createdView.code }),
										jsx("div", {
											className: "astronexus-gw-code-head",
											children: [
												jsx("span", { className: "astronexus-gw-chip", children: t("gateway.pair.qr") }),
												jsx("button", {
													type: "button",
													className: "astronexus-gw-btn",
													onClick: () => { void copyText(createdView.qrPayload, "qr"); },
													children: copied === "qr" ? t("gateway.pair.copied") : t("gateway.pair.copy"),
												}),
											],
										}),
										jsx("code", { className: "astronexus-gw-qr", children: createdView.qrPayload }),
										jsx("div", {
											className: "astronexus-gw-meta",
											children: [
												createdView.label !== ""
													? jsx(GatewayMeta, {
														key: "label",
														label: t("gateway.pair.label"),
														value: createdView.label,
													})
													: null,
												jsx(GatewayMeta, {
													key: "expires",
													label: t("gateway.pair.expires"),
													value: createdView.expiresAt,
												}),
												jsx(GatewayMeta, {
													key: "ttl",
													label: t("gateway.ttl"),
													value: t("gateway.pair.expiresIn", {
														seconds: Number(createdView.expiresIn) || 0,
													}),
												}),
											],
										}),
										jsx("p", {
											className: "astronexus-gw-hint",
											children: t("gateway.pair.onceHint"),
										}),
										jsx("div", {
											className: "astronexus-gw-actions",
											children: jsx("button", {
												type: "button",
												className: "astronexus-gw-btn",
												onClick: () => {
													setCreated(null);
													setCopied("");
												},
												children: t("gateway.pair.remove"),
											}),
										}),
									],
								}),
						],
					}),
					jsx("div", {
						className: "astronexus-gw-panel",
						children: [
							jsx("div", {
								className: "astronexus-gw-panel-head",
								children: [
									jsx("h3", {
										className: "astronexus-gw-panel-title",
										children: t("gateway.sessions.title"),
									}),
									sessionRows.some((row) => row.canRevoke)
										? jsx("button", {
											type: "button",
											className: "astronexus-gw-btn astronexus-gw-btn--danger",
											disabled: revokingId === "all",
											onClick: () => { void revokeSession("", true); },
											children: t("gateway.sessions.revokeAll"),
										})
										: null,
								],
							}),
							sessionRows.length === 0
								? jsx("p", { className: "astronexus-gw-empty", children: t("gateway.sessions.empty") })
								: jsx("ul", {
									className: "astronexus-gw-list",
									children: sessionRows.map((row) => jsx("li", {
										key: row.id,
										className: "astronexus-gw-item",
										"data-status": row.status,
										children: [
											jsx("div", {
												className: "astronexus-gw-item-head",
												children: [
													jsx("span", {
														className: "astronexus-gw-item-title",
														children: row.label === "" ? row.id : row.label,
													}),
													jsx("span", {
														className: "astronexus-gw-chip astronexus-gw-chip--" + row.status,
														children: row.statusLabel,
													}),
												],
											}),
											jsx("div", {
												className: "astronexus-gw-meta",
												children: [
													jsx(GatewayMeta, {
														key: "created",
														label: t("gateway.sessions.created"),
														value: row.createdAt,
													}),
													jsx(GatewayMeta, {
														key: "lastUsed",
														label: t("gateway.sessions.lastUsed"),
														value: row.lastUsedAt,
													}),
													jsx(GatewayMeta, {
														key: "expires",
														label: t("gateway.sessions.expires"),
														value: row.expiresAt,
													}),
													jsx(GatewayMeta, {
														key: "by",
														label: t("gateway.createdBy"),
														value: row.creatorLabel,
													}),
												],
											}),
											row.canRevoke
												? jsx("div", {
													className: "astronexus-gw-actions",
													children: jsx("button", {
														type: "button",
														className: "astronexus-gw-btn astronexus-gw-btn--danger",
														disabled: revokingId === row.id,
														onClick: () => { void revokeSession(row.id, false); },
														children: t("gateway.sessions.revoke"),
													}),
												})
												: null,
										],
									})),
								}),
						],
					}),
					jsx("p", { className: "astronexus-gw-note", children: t("gateway.note") }),
				],
			});
		}

		function apply(ctx) {
			localeRuntime = ctx && ctx.locale ? ctx.locale : null;
			const tag = document.createElement("style");
			tag.dataset.plugin = "@astronexus/dsh-plugin-ui";
			tag.textContent = permissionsCss + devicesCss + workspaceCss + polishCss + gatewayCss;
			document.head.appendChild(tag);
			workspaceSessionService = ctx && ctx.sessions ? ctx.sessions : null;
			workspaceGoalRemote = ctx && ctx.remote && ctx.remote.goals ? ctx.remote.goals : null;
			workspaceRemoteService = ctx && ctx.remote ? ctx.remote : null;
			workspaceConnectionResetSubscribe = ctx && typeof ctx.on === "function"
				? (listener) => ctx.on("connection/reset", listener)
				: null;
			if (ctx && typeof ctx.effect === "function") {
				ctx.effect(() => () => tag.remove());
			}
			if (ctx && ctx.locale && typeof ctx.locale.register === "function") {
				if (typeof ctx.effect === "function") {
					ctx.effect(() => ctx.locale.register(NS, dictionaries), "astronexus ui: dictionaries");
				} else {
					ctx.locale.register(NS, dictionaries);
				}
			}
			const t = runtimeTranslator();
			loadPermissionNotificationTitle();
			if (ctx && ctx.contextMenus && typeof ctx.contextMenus.register === "function") {
				const refreshSessions = async () => {
					if (!ctx.sessions || typeof ctx.sessions.refresh !== "function") return;
					try {
						await ctx.sessions.refresh();
					} catch (failure) {
						console.warn("[astronexus] refresh sessions failed", failure);
					}
				};
				const contribution = createSessionDeleteContribution({ refresh: refreshSessions, t });
				if (typeof ctx.effect === "function") {
					ctx.effect(() => ctx.contextMenus.register(contribution));
				} else {
					ctx.contextMenus.register(contribution);
				}
			}
			if (ctx && ctx.slots) {
				ctx.slots.inject("conversation.session.panel.section", () => {
					const disposeGoal = ctx.slots.register({
						name: "conversation.session.panel.section",
						id: "astronexus-goal",
						order: 260,
						label: () => t("section.goal"),
						locale: NS,
					}, GoalPanelSection);
					const disposePermissions = ctx.slots.register({
						name: "conversation.session.panel.section",
						id: "astronexus-permissions",
						order: 300,
						label: () => t("section.permissions"),
						locale: NS,
					}, DevicePermissionsSection);
					return () => {
						disposeGoal();
						disposePermissions();
					};
				});
				ctx.slots.inject("sidebar.panellist", () => ctx.slots.register({
					name: "sidebar.panellist",
					id: WORKSPACE_PANEL_ID,
					order: 20,
					label: () => t("workspace.title"),
					locale: NS,
				}, WorkspacePanelIcon));
				ctx.slots.inject("main", () => ctx.slots.register({
					name: "main",
					key: WORKSPACE_PANEL_ID,
					locale: NS,
				}, WorkspaceSection));
				ctx.slots.inject("settings.section", () => {
					const disposeDevices = ctx.slots.register({
						name: "settings.section",
						id: "astronexus-devices",
						order: 30,
						label: () => t("section.devices"),
						locale: NS,
					}, DeviceManagementSection);
					const disposeGateway = ctx.slots.register({
						name: "settings.section",
						id: "astronexus-client-gateway",
						order: 32,
						label: () => t("section.clientGateway"),
						locale: NS,
					}, GatewayPairingSection);
					return () => {
						if (typeof disposeDevices === "function") disposeDevices();
						if (typeof disposeGateway === "function") disposeGateway();
					};
				});
			}
		}

		// 只读测试入口：供 Node 单测验证纯展示 helper，UI 运行时不读取。
		exports.__i18nTest = Object.freeze({
			NS,
			dictionaries,
			translateFor(locale) {
				return makeTranslator(null, locale);
			},
			makeTranslator,
			componentTranslator,
		});
		exports.__permissionsTest = Object.freeze({
			permissionText,
			permissionObjects,
			permissionStreamSnapshot,
			permissionLabel,
			formatPermissionTime,
			permissionHistoryRequests,
			permissionPanelState,
			permissionHistoryView,
			permissionHistoryRow,
			permissionWorkspaceTarget,
			permissionWorkspaceOptions,
			permissionNotificationPermission,
			permissionNotificationDecision,
			permissionNewPending,
			permissionNotificationContent,
			permissionNotificationPlan,
			DevicePermissionsSection,
			PermissionsPanel,
			PendingRequestCard,
		});
		exports.__devicesTest = Object.freeze({
			DEVICE_LABEL_MAX,
			deviceListState,
			deviceStreamUpdate,
			deviceView,
			devicePairRequest,
			deviceRenameRequest,
			deviceRevokeRequest,
			deviceDeleteRequest,
			deviceRotateRequest,
			devicePairingView,
			DEVICE_ENABLEMENT_LABELS,
			deviceRouteEnableRequest,
			deviceRoutePrimaryRequest,
			deviceRouteClearRequest,
			deviceRouteConfirmation,
			deviceRouteErrorMessage,
			DeviceManagementSection,
		});
		exports.__workspaceTest = Object.freeze({
			WORKSPACE_PANEL_ID,
			workspaceErrorMessage,
			workspaceSessionOptions,
			workspaceUsageStreamSnapshot,
			workspaceUsageView,
			workspaceUsageListState,
			workspaceEpisodeView,
			workspaceEpisodeListState,
			workspaceDomainListState,
			workspaceDomainView,
			workspaceDomainOptions,
			workspaceDomainFilterQuery,
			workspaceDomainScopeBody,
			workspaceUsageUrl,
			workspaceUsageStreamUrl,
			workspaceEpisodeListUrl,
			workspaceDomainSessionBody,
			workspaceCreateDomainSession,
			workspaceDomainCreateErrorMessage,
			workspaceDomainEditorBody,
			WorkspaceDetailHeader,
			GoalPanelSection,
			goalPanelStatus,
			WorkspaceUsageRow,
			WorkspaceEpisodeRow,
			BigWorkspaceRow,
			WorkspaceDomainRow,
			WorkspaceDomainEditor,
			WorkspaceDomainFilter,
			WorkspaceDomainCard,
			WorkspaceDomainList,
			WorkspaceDomainsPanel,
			WorkspaceUsageCard,
			WorkspaceEpisodeCard,
			BigWorkspaceCreateForm,
			bigWorkspaceCreateBody,
			cloudRootPathWithinBase,
			BigWorkspaceCard,
			BigWorkspacePanel,
			bigWorkspaceRootLabel,
			bigWorkspaceToolText,
			WorkspacePanelIcon,
			WorkspaceSection,
			workspaceTabContent,
		});
		exports.__gatewayPairingTest = Object.freeze({
			GATEWAY_PAIRING_LABEL_MAX,
			gatewayAuthLabel,
			gatewayPairingView,
			gatewayPairingViews,
			gatewaySessionView,
			gatewaySessionViews,
			gatewayPairingCreateRequest,
			gatewayPairingRevokeRequest,
			gatewaySessionRevokeRequest,
			GatewayPairingSection,
		});
		exports.__sessionDeleteTest = Object.freeze({
			createSessionDeleteContribution,
			deleteSessionRequest,
		});
		exports.apply = apply;
		exports.inject = ["slots", "contextMenus", "sessions", "locale", "remote", "remote.goals"];
		exports.name = "astronexus-ui";
		return module.exports;
	},
});
