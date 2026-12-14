# CBAM 正式 Portal 上线运行手册

跟踪：[#181](https://github.com/charlielamplit/lumino-official-website/issues/181) · 日期：2026-12-02，2026-12-04 更新（迁移到 039、演练重做、服务器容量、试跑剧本），2026-12-11 更新（迁移到 063、正式桶已建）

本手册写明正式 Portal 从关闭到首家客户试跑的步骤。标 **【需同意】** 的步骤涉及购买、云配置、外部条款或生产数据，须负责人逐项同意后执行。不在公开仓库或 issue 中写服务器地址、账号和密钥。

## 0. 部署位置

- **正式 Portal 只在腾讯云服务器开启**（国内客户、数据在国内）。Vercel 上保持 `PORTAL_AUTH_ENABLED` 不设置，正式 Portal 接口在 Vercel 返回 503。【需同意】
- 数据库：腾讯云 PostgreSQL，与服务器同地域、内网访问。
- 原始文件：腾讯云标准 COS 桶（不是开发测试用的轻量对象存储）。

## 1. 前置条件

| # | 事项 | 说明 | 状态 |
|---|---|---|---|
| 1 | 购买 PostgreSQL【需同意】 | 规格与预算见本地成本核算表；开启自动备份（保留 ≥ 7 天）、仅内网访问、独立账号 | 未开始 |
| 2 | 新建 COS 桶【需同意】 | 私有读写；版本控制开启；服务端加密 SSE-COS；不开静态网站与 CORS；生命周期：非当前版本 90 天后删除；子账号只授权该桶 `portal-evidence/*` 读写 | 桶 `lumino-0001`（上海）已于 2026-12-05 建好，已开版本控制、SSE-COS、非当前版本 90 天生命周期；其余设置与正式子账号待核对和新建 |
| 3 | 安装 ClamAV【需同意】 | 服务器 `apt install clamav`，`freshclam` 定时更新；`EVIDENCE_CLAMSCAN_BIN=/usr/bin/clamscan` | 未开始 |
| 4 | 模型数据条款【需同意】 | aiberm 条款书面确认，隐私说明补充稿审定发布后，才设置 `PORTAL_EXTRACTION_ENABLED` | 未开始 |
| 5 | 隐私说明【需同意】 | 见 `docs/legal/drafts/2026-12-02-portal-launch-privacy-addendum.md` | 草稿 |
| 6 | 服务器容量【需同意】 | 现有服务器 2 核 2 GB。`clamscan` 每扫一个文件都要载入病毒库，约占 1 GB 内存、耗时数十秒；常驻的 `clamd` 约 1.5 GB，放不下。需决定：升级到 4 GB，或接受逐个文件慢速扫描（试跑量级可行，需实测） | 未开始 |

生产库接上后，官网留资也随之恢复：目前生产没有 `DATABASE_URL`，自 2026-11-18 起留资接口返回 503（见 #76）。

## 2. 环境变量（服务器 `/var/www/lumino.shared/.env`）

| 变量 | 值 | 何时设置 |
|---|---|---|
| `DATABASE_URL` | 生产库连接串（含独立账号） | 第 3 步 |
| `LEADS_STORE` | `postgres` | 第 3 步（线索切换另见 #76） |
| `PORTAL_AUTH_ENABLED` | `1` | 第 6 步 |
| `COS_BUCKET` `COS_REGION` `COS_SECRET_ID` `COS_SECRET_KEY` | 正式桶与其受限子账号 | 第 5 步 |
| `PORTAL_EVIDENCE_UPLOAD_ENABLED` | `1` | 第 5 步 |
| `PORTAL_EVIDENCE_SCAN_ENABLED` / `EVIDENCE_CLAMSCAN_BIN` | `1` / `/usr/bin/clamscan` | 第 5 步 |
| `PORTAL_EXTRACTION_ENABLED` / `PORTAL_EXTRACTION_TENANTS` / `PORTAL_INTAKE_MODEL` | `1` / 试跑企业的 slug / 模型名 | 第 8 步，前置条件 4 之后 |
| `EVIDENCE_OCR_PROVIDER` 及其配置 | `off`（默认）/ `tesseract` / `tencent` | 第 8 步之后，单独同意 |
| `STAFF_SESSION_TTL_HOURS` | `12` | 第 4 步 |

## 3. 建库与迁移【需同意】

```bash
DATABASE_URL=… node scripts/db/migrate.mjs --dry-run   # 列出将执行的 001–066（065 随 #323）
DATABASE_URL=… node scripts/db/migrate.mjs             # 执行；重复执行全部跳过
```

演练（2026-12-04，本地合成库）：
- 2026-12-14 起迁移到 066（065 随 #323 合入）；上线前须按当前代码重做下面两项演练。
- 新库 001→039 全部成功，用时不到 1 秒；重复执行 39 个全部 `skip`。
- 升级：先用 030 时的代码建库并开通一个企业，再用当前代码执行，031→039 依次成功，企业与用户数据不变。

## 4. 账号【需同意】

```bash
# Lumino 员工（含专家），只在服务器上设置 STAFF_USERS 一次性执行
DATABASE_URL=… STAFF_USERS='邮箱:密码:expert:姓名' node scripts/db/provision-staff.mjs
# 客户企业管理员（不设密码：输出一次性设置密码链接，72 小时有效，由运营转发）
DATABASE_URL=… PORTAL_CUSTOMER_EMAIL=… PORTAL_CUSTOMER_NAME=… PORTAL_TENANT_NAME=… \
  PORTAL_PUBLIC_URL=https://luminoyou.cn/portal/ node scripts/db/provision-portal-account.mjs
# 指派专家（也可在 Portal“客户与项目”页操作）
DATABASE_URL=… node scripts/db/assign-expert.mjs --expert … --tenant … --year 2026 --by …
```

日常操作在 Portal 中完成：运营（ops/admin 角色）登录后进入“客户与项目”，可开通新客户（生成管理员设置密码链接）、为管理员重新生成链接、指派/改派/撤销专家；Lumino 管理员还可停用专家账号。客户企业管理员或负责人在“成员与权限”邀请成员、重新生成链接（忘记密码）、停用成员。系统不发邮件，链接由操作人转发（外部通知见 #200）。官网线索可在“客户与项目”中直接开通为客户，线索与客户相互关联。

每日检查待指派专家的项目（通知接入企业微信之前）：`DATABASE_URL=… node scripts/db/unassigned-projects.mjs`，或看“客户与项目”页的“未指派专家”。客户新建下一年度时会自动沿用上一年度的专家。

## 5. 文件上传与扫描【需同意】

1. 配置第 2 节的 COS 与扫描变量。
2. 安装 Worker 服务模板：`sudo cp deploy/systemd/lumino-worker@.service /etc/systemd/system/ && sudo systemctl daemon-reload`。
3. 依次启用：`sudo systemctl enable --now lumino-worker@evidence-scan`，再 `lumino-worker@evidence-parse`。
4. 之后每次发布，`scripts/tencent-activate-release.sh` 会自动重启已启用的 Worker；Worker 启动失败只报错，不回滚网站。

## 6. 开启 Portal【需同意】

设置 `PORTAL_AUTH_ENABLED=1`，重启 `lumino-site`。

开启 Portal 后启用期限提醒：`sudo systemctl enable --now lumino-worker@deadline-reminder`。它每小时把临近到期、到期当天和逾期（每周一次）的提醒写入责任人的站内提醒，按北京时间计算日期；不发邮件或短信。已封存年度不再生成提醒。

同一个任务还负责**自然封存**（#308）：从未人工封存过的年度，在生产年度结束满 12 个月后（年度 N 在 N+2 年 1 月 1 日，北京时间）由系统封存，封存记录写明“系统自然封存”和当时各步骤的完成情况；到期前 30 天给企业管理员和项目协调人发站内提醒。期限可用 `ANNUAL_NATURAL_SEAL_MONTHS`（1–60，默认 12）和 `ANNUAL_NATURAL_SEAL_NOTICE_DAYS`（1–180，默认 30）调整。人工封存过、之后开启了更正的年度不会被自然封存，须由人再次封存。

## 7. 冒烟测试

2026-12-04 在本地服务上用合成账号运行：登录、工作区 10 个字段、退出全部通过；`release` 一项在本地失败，是因为本地没有 `RELEASE_SHA`，生产上有。

```bash
SMOKE_BASE_URL=https://… SMOKE_EMAIL=… SMOKE_PASSWORD=… \
SMOKE_EXPERT_EMAIL=… SMOKE_EXPERT_PASSWORD=… node scripts/ops/portal-smoke.mjs
```

只读：登录、读取工作区与 00–09 进度、专家项目列表、退出；不写数据，不打印令牌。用专门的测试企业账号，不要用客户账号。

## 8. Agent 识别【需同意】

前置条件 4 完成后，设置 `PORTAL_EXTRACTION_*`，启用 `lumino-worker@extraction`。先只对试跑企业开启。

扫描件与照片（#204，单独同意）：设置 `EVIDENCE_OCR_PROVIDER` 后重启 `lumino-worker@evidence-parse`。只对开启 Agent 的企业识别。
- `tesseract`：本机识别、资料不外传；服务器需 `apt install tesseract-ocr tesseract-ocr-chi-sim poppler-utils`。中文与“Nm³”等符号的准确度有限，单位的常见误读会自动校正并记录在识别结果里。
- `tencent`：腾讯云 OCR，准确度更高；须开通 OCR 服务（按量计费）并为其单独建受限子账号密钥（`EVIDENCE_OCR_SECRET_ID/KEY`），开通与费用需负责人同意。
- 开启前上传、已转人工的图片和扫描件：在“系统状态”点“用文字识别重试”。

## 9. 备份与恢复

- 数据库：云数据库自动备份 + 每日 `pg_dump -Fc` 到独立 COS 路径（保留 30 天）。
- 原始文件：COS 版本控制；桶本身不做跨账号复制（待定）。
- 恢复演练（2026-12-04，本地 UAT 库，备份 511 KB）：`pg_dump` 0.3 秒、`pg_restore` 0.5 秒；39 个迁移全部识别为已执行；50 张表行数逐一一致；18 个触发器都在，审计记录仍不可修改。（2026-12-02 曾在 030 结构上演练过一次，结果相同。）正式库上线后按同样步骤每季度演练一次，并记录在 #181。
- 详见 `postgres-backup-restore-runbook.md`。

## 10. 回滚

| 情况 | 做法 |
|---|---|
| 新版本有问题 | `scripts/tencent-activate-release.sh rollback …`（同时重启已启用的 Worker） |
| 需要立即关闭 Portal | 去掉 `PORTAL_AUTH_ENABLED`，重启 `lumino-site`；数据保留 |
| 停止读取文件或调用模型 | `sudo systemctl disable --now lumino-worker@extraction`（或对应 Worker） |
| 数据损坏 | 停 Portal 与 Worker，从最近备份恢复到新库，核对后切换 `DATABASE_URL` |

## 11. 已知限制

- 单个文件上限 3 MiB；扫描件与图片暂不能读出文字（等模型读图）。
- Worker 单实例串行处理；首家客户量级足够，后续按量调整。
- 尚无告警：Worker 失败只在 `journalctl -u lumino-worker@…` 可见，待接企业微信通知。
- 发给进口商：文件在系统外发送，系统内登记发送记录；回执附件待做（#203）。
- 成员邀请与重设密码：在 Portal 内生成链接，由人转发（#200）。
- 材料计划不分派到具体资料员（#201）；扫描件与照片暂不能读出文字（#204）。
- 试跑的具体安排见 `first-customer-trial-playbook.md`。
