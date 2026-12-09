# Lumino Portal

`apps/portal/` 是客户和员工使用的同一套产品。登录后先进入工作台；客户首次进入 CBAM 且尚无年度项目时，才看到项目引导。样例企业与普通企业使用相同的页面和操作，区别是租户及其数据。冻结的设计原型位于 [`apps/portal-prototype/`](../portal-prototype/)；它的固定数字和交互不代表产品能力。

## 登录与数据边界

- 客户通过服务端会话访问所属租户的 PostgreSQL 项目、资料和核算记录。员工使用独立会话。普通客户不会读取样例企业的数据。
- 管理员用 `npm run db:provision-portal-account` 发放客户账号；需要数据库和 `PORTAL_AUTH_ENABLED=1`。演示企业账号须单独配置为演示租户。登录页“样例企业”进入产品；“原型（设计参考）”打开独立原型。本机可使用测试入口，部署环境不公开该入口。
- 年度项目引导依次确认企业与年度、产品与 CN 码、设施、范围。CN 目录支持搜索、多选和批量粘贴，行业由编码反显。完成引导后继续使用同一 Portal 的 CBAM 导航。

## 已接入的 CBAM 流程

1. 建立年度项目、产品、设施及生产关系；建立具体设施与季度的材料计划。
2. 上传原始文件并入证据资产池。支持 PDF、XLSX、JPG、PNG、UTF-8 TXT/CSV；单份最多 3 MiB。服务端记录哈希、版本关系和租户归属，私有 COS 保存原件。安全扫描通过后才允许下载和解析。[分类与入池契约](../../docs/contracts/enterprise-evidence-classification-v1.md)说明资产归类。
3. 解析 TXT/CSV、XLSX 和文字版 PDF。开启指定租户的模型提取后，后台把可解析文字送至已配置的 aiberm.com 网关，生成带原文位置的天然气用量候选；服务端再次核对原文、单位与期间。企业负责人具名确认后才成为正式用量。图片、扫描版 PDF 和 Word 目前不做文字识别，需人工补录。
4. 在当前已接通的范围内，继续完成范围确认、数据选用、输入快照、内部测算、监测计划、专家复核、审批及交付包生成。各步骤依赖具体项目数据和权限，不能将样例企业的结果视为客户结果。
5. 企业 Agent 可回答与本企业项目相关的问题；开放问题使用模型，固定操作仍需用户逐项确认。模型输出及操作建议不替代具名人员的核对和签字。

按进口商与季度生成的资料包、分享记录和企业代录回执原件已接入真实项目；代录仅为待确认线索。企业可为有工作邮箱的分享记录生成一次性邀请，由企业自行发送。受邀链接访问方只能查看、下载该版资料包并在平台内确认收到；链接领取不等于邮箱或法定身份核验。独立复核也已接入。外部核查员入口和碳足迹服务仍在[原型与产品差距清单](../../docs/design/prototype-gaps.md)中。真实客户上线还需核对模型供应商数据处理约定、生产 COS/PostgreSQL 配置、备份、权限及运行监控。

## 运行依赖

先执行 `npm run db:migrate`。正式上传需要 `PORTAL_EVIDENCE_UPLOAD_ENABLED=1`、`PORTAL_EVIDENCE_SCAN_ENABLED=1`、私有 `COS_BUCKET` / `COS_REGION` / `COS_SECRET_ID` / `COS_SECRET_KEY`，以及运行中的 `npm run db:evidence-scan-worker`、`npm run db:evidence-parse-worker`。扫描环境需安装并更新 ClamAV；配置不全时上传关闭，不回退到浏览器或本地文件。COS 权限限制在该桶 `portal-evidence/*` 前缀，浏览器不接收凭证。模型候选另需 `npm run db:extraction-worker`、`PORTAL_EXTRACTION_ENABLED=1` 和明确列出的 `PORTAL_EXTRACTION_TENANTS`；默认关闭。详情见[架构说明](ARCHITECTURE.md)。

本地预览从仓库根目录运行：

```bash
node scripts/local-site-server.mjs 4174
```

打开 `/portal/`。客户联调先配置 `DATABASE_URL`，迁移数据库，再以 `PORTAL_CUSTOMER_EMAIL`、`PORTAL_CUSTOMER_PASSWORD`（至少 12 位）、`PORTAL_CUSTOMER_NAME`、`PORTAL_TENANT_SLUG`、`PORTAL_TENANT_NAME` 运行 `npm run db:provision-portal-account`。启动时设置 `PORTAL_AUTH_ENABLED=1`。浏览器键盘与隔离检查见 `qa/portal-customer-keyboard-check.cjs`；该脚本会创建测试账号，只能在隔离测试库运行。

## 实现边界

- 页面通过服务端权限和阶段门禁处理命令，隐藏按钮不代表授权。
- 资产和共享中心的可见性由对应 ViewModel 决定，页面不得直接投影全量数据。
- Agent 的建议和操作在年度项目及业务对象上下文中执行，不参与服务启动授权。
