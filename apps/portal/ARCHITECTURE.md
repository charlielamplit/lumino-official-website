# Lumino CBAM Portal 前端模块说明

> 更新日期：2026-11-27
> 适用范围：`Demo/lumino-site/apps/portal/`（内核在 `packages/agent/`）

## 1. 当前结构

门户保持无构建工具的静态原型形态，但不再由单一 `app.js` 承担全部职责。Agent 内核已迁至独立包，便于分仓／分部署。

| 文件 | 职责 | 不应包含 |
|---|---|---|
| `packages/agent/domain/workflow-engine.js` | 业务对象状态、合法迁移、审计事件、年度聚合 | 页面文案与 DOM |
| `packages/agent/domain/annual-project-view-model.js` | 年度项目、范围、计划、角色、季度状态 → 年度页动态投影 | DOM、写命令与固定客户数据 |
| `packages/agent/domain/agent-context.js` | 年度项目、工作流、期间和对象引用 → Agent Context Contract | 授权判断、DOM 与模型调用 |
| `packages/agent/domain/cbam-golden-path.js` | p06–p08 的门禁、权限、幂等与领域对象回读 | 页面私有完成状态 |
| `packages/agent/domain/data-asset-engine.js` | 企业数据资产版本、确认、服务绑定、血缘、Snapshot / Transformation / CalculationRun、STALE 传播 | 页面文案与 DOM |
| `packages/agent/domain/stage-gates.js` | CBAM／PCF 分步校验门禁 | 页面文案与 DOM |
| `packages/agent/runtime/capability-catalog.js` | businessType ↔ stage／prompt 版本 | 模型调用 |
| `packages/agent/runtime/agent-task-engine.js` | Agent 任务状态机（幂等 serialNo） | 正式事实确认 |
| `packages/agent/runtime/proposal-bridge.js` | 任务结果 → PROPOSED 资产／绑定 | confirm／lock |
| `packages/agent/schemas/*.schema.json` | 资产、绑定、提议、快照、转换、计算运行契约 | 运行时逻辑 |
| `packages/shared/service-contract.js` | 公开服务契约（site／portal 共用） | 门户会话状态 |
| `runtime/portal-config.js` | 角色、导航、年度 Mock、门户状态、工作流与资产种子 | 页面模板与事件监听 |
| `runtime/asset-view-model.js` | 企业数据资产的授权只读投影 | 页面 DOM 与写命令 |
| `runtime/shared-center-view-model.js` | 跨服务任务与受控交付物的授权只读投影 | 平行工作流状态与页面 DOM |
| `runtime/portal-core.js` | 状态持久化、Shell、共享组件、Drawer、门禁 ctx 投影 | 具体角色页面 |
| `pages/multi-service-pages.js` | 共用工作台和服务目录模板、跨服务页面、PCF 频道 | CBAM 客户主流程细节 |
| `pages/customer-pages.js` | 共用 CBAM 页面组件、演示工作流页面、真实租户页面投影 | 平台角色页面与全局事件 |
| `pages/role-pages.js` | 专家、复核、运营、商务、外部与平台治理页面 | 客户主流程实现 |
| `runtime/portal-events.js` | 登录、导航、表单、Drawer、资产绑定确认与工作流操作事件 | 页面大段 HTML |
| `app.js` | 查询参数启动、在线/离线入口 | 业务规则、页面模板、组件样式 |

**只有一套产品界面。** 客户、员工和对外演示用同一套页面、同一套接口、同一个 Agent，只是登录的企业不同；对外演示登录服务器上的样例企业。原型冻结在 `apps/portal-prototype/`，只作对照，不修改，差距见 `docs/design/prototype-gaps.md`。2026-12-07 之前门户曾同时有原型和真实两套页面，见 `docs/pitfalls.md` 第 1 条。

## 2. 脚本装载顺序

`index.html` 必须保持以下顺序：

1. `../../packages/agent/domain/workflow-engine.js`
2. `../../packages/agent/domain/data-asset-engine.js`
3. `../../packages/agent/domain/stage-gates.js`
4. `../../packages/agent/domain/annual-project-view-model.js`
5. `../../packages/agent/domain/agent-context.js`
6. `../../packages/agent/domain/cbam-golden-path.js`
7. `../../packages/agent/runtime/capability-catalog.js`
8. `../../packages/agent/runtime/agent-task-engine.js`
9. `../../packages/agent/runtime/proposal-bridge.js`
10. `../../packages/shared/service-contract.js`
11. `runtime/portal-permissions.js`
12. `runtime/portal-config.js`（创建 `assetRegistry` 与 `agentTaskEngine`）
13. `runtime/asset-view-model.js`
14. `runtime/shared-center-view-model.js`
15. `runtime/portal-core.js`
16. `pages/multi-service-pages.js`
17. `pages/customer-pages.js`
18. `pages/role-pages.js`
19. `runtime/portal-events.js`
20. `app.js`
21. `runtime/agent-catalog.js`
22. `runtime/agent-runtime.js`

当前文件使用经典 `defer` 脚本共享同一个全局词法环境。若未来改为 ES Modules，需要一次性显式导出/导入依赖，不得混用两种依赖方式。

## 3. 企业数据资产边界

- 企业主档、设施、产品、证据与活动数据以 `AssetRegistry` 为权威来源；服务通过 `ServiceBinding` 锁定具体 `assetVersionId`。
- PCF / CBAM 页面应读取资产池与绑定状态，不得再硬编码企业主数字作为唯一真相。
- 工作流对象可继续表示案例进度，但正式输入版本与失效传播由资产引擎持有；workflow `calculationRun` 通过 `metadata.assetSnapshotId` / `assetRunId` 关联。
- Agent 只能写入 `PROPOSED` / `NEEDS_CONFIRMATION`；企业事实与服务绑定确认必须由授权角色执行。
- Agent Runtime 任务（`agentTaskEngine`）完成后必须经 `proposal-bridge` 落提议；禁止在 events 里把提取结果直接标为已确认。

## 4. 页面与组件约束

- 页面标题统一通过 `pageHeader()`；状态统一通过 `statusChip()`；操作统一使用 `.button--primary`、`.button--secondary` 或 `.text-button`。
- 同一工作区原则上只保留一个绿色主操作。相同动作同时出现在页头和下一步条时，页头或局部动作降为次级。
- 新增、编辑、上传和记录详情统一进入 Drawer；Toast 只确认结果，不替代表单或详情。
- 企业主档、年度管理和团队权限属于跨年度上下文，不显示年度/季度选择器。
- 宽表格在较窄桌面中只允许面板内部横向滚动，工作区本身不得横向溢出。
- 工作流详情中的状态路径必须来自 `LuminoWorkflow.definitions`，页面不得另造不完整状态集合。
- 年度项目页必须通过 `LuminoAnnualProjectView.buildAnnualProjectView()` 生成项目、范围、计划、角色、周期和里程碑文案；模板中不得固定企业、年度、数量、版本或责任人。
- 服务启动授权和未完成年度项目创建阶段不得展示 Agent；项目启动收资后，Agent 应绑定年度项目与工作对象，不能只以页面 ID 作为业务上下文。

## 5. 新增页面的最低验收

每个页面合并前至少验证：

1. 角色导航能进入，存在唯一 `h1`，主内容不是空白；
2. 页面上下文与对象粒度一致，跨年度页面不出现季度选择器；
3. 主要操作不超过一个，按钮使用统一组件和尺寸；
4. 表格、长标识和操作列在桌面宽度下不截断工作区；
5. 新增、编辑、上传或详情按钮能打开有内容的 Drawer；
6. 失败、锁定、无权限或待补资料都有恢复动作；
7. 控制台无错误，并通过 `node --check`、`packages/agent` 测试与 `git diff --check`。
8. CBAM／PCF 关键推进动作已调用对应 `assertStageGate`，失败时有 Toast 且不静默跳步。

## 6. 下一步拆分边界

`styles.css` 仍然较大。下一轮若拆分，按 `tokens-and-base.css`、`shell-and-components.css`、`customer-pages.css`、`role-pages.css` 分层；只做机械迁移并保持装载顺序，不在同一提交中重做视觉方案。
