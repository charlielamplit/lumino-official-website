# CBAM 正式 Portal 上线运行手册

跟踪：[#181](https://github.com/charlielamplit/lumino-official-website/issues/181) · 日期：2026-12-02

本手册写明正式 Portal 从关闭到首家客户试跑的步骤。标 **【需同意】** 的步骤涉及购买、云配置、外部条款或生产数据，须负责人逐项同意后执行。不在公开仓库或 issue 中写服务器地址、账号和密钥。

## 0. 部署位置

- **正式 Portal 只在腾讯云服务器开启**（国内客户、数据在国内）。Vercel 上保持 `PORTAL_AUTH_ENABLED` 不设置，正式 Portal 接口在 Vercel 返回 503。【需同意】
- 数据库：腾讯云 PostgreSQL，与服务器同地域、内网访问。
- 原始文件：腾讯云标准 COS 桶（不是开发测试用的轻量对象存储）。

## 1. 前置条件

| # | 事项 | 说明 | 状态 |
|---|---|---|---|
| 1 | 购买 PostgreSQL【需同意】 | 规格与预算见本地成本核算表；开启自动备份（保留 ≥ 7 天）、仅内网访问、独立账号 | 未开始 |
| 2 | 新建 COS 桶【需同意】 | 私有读写；版本控制开启；服务端加密 SSE-COS；不开静态网站与 CORS；生命周期：非当前版本 90 天后删除；子账号只授权该桶 `portal-evidence/*` 读写 | 未开始 |
| 3 | 安装 ClamAV【需同意】 | 服务器 `apt install clamav`，`freshclam` 定时更新；`EVIDENCE_CLAMSCAN_BIN=/usr/bin/clamscan` | 未开始 |
| 4 | 模型数据条款【需同意】 | aiberm 条款书面确认，隐私说明补充稿审定发布后，才设置 `PORTAL_EXTRACTION_ENABLED` | 未开始 |
| 5 | 隐私说明【需同意】 | 见 `docs/legal/drafts/2026-12-02-portal-launch-privacy-addendum.md` | 草稿 |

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
| `STAFF_SESSION_TTL_HOURS` | `12` | 第 4 步 |

## 3. 建库与迁移【需同意】

```bash
DATABASE_URL=… node scripts/db/migrate.mjs --dry-run   # 列出将执行的 001–030
DATABASE_URL=… node scripts/db/migrate.mjs             # 执行；重复执行全部跳过
```

演练（2026-12-02，本地合成库）：新库 001→030 全部成功；重复执行全部 `skip`。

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

日常操作在 Portal 中完成：运营（ops/admin 角色）登录后进入“客户与项目”，可开通新客户（生成管理员设置密码链接）、为管理员重新生成链接、指派/改派/撤销专家；Lumino 管理员还可停用专家账号。客户企业管理员或负责人在“成员与权限”邀请成员、重新生成链接（忘记密码）、停用成员。系统不发邮件，链接由操作人转发。

每日检查待指派专家的项目（通知接入企业微信之前）：`DATABASE_URL=… node scripts/db/unassigned-projects.mjs`，或看“客户与项目”页的“未指派专家”。客户新建下一年度时会自动沿用上一年度的专家。

## 5. 文件上传与扫描【需同意】

1. 配置第 2 节的 COS 与扫描变量。
2. 安装 Worker 服务模板：`sudo cp deploy/systemd/lumino-worker@.service /etc/systemd/system/ && sudo systemctl daemon-reload`。
3. 依次启用：`sudo systemctl enable --now lumino-worker@evidence-scan`，再 `lumino-worker@evidence-parse`。
4. 之后每次发布，`scripts/tencent-activate-release.sh` 会自动重启已启用的 Worker；Worker 启动失败只报错，不回滚网站。

## 6. 开启 Portal【需同意】

设置 `PORTAL_AUTH_ENABLED=1`，重启 `lumino-site`。

## 7. 冒烟测试

```bash
SMOKE_BASE_URL=https://… SMOKE_EMAIL=… SMOKE_PASSWORD=… \
SMOKE_EXPERT_EMAIL=… SMOKE_EXPERT_PASSWORD=… node scripts/ops/portal-smoke.mjs
```

只读：登录、读取工作区与 00–09 进度、专家项目列表、退出；不写数据，不打印令牌。用专门的测试企业账号，不要用客户账号。

## 8. Agent 识别【需同意】

前置条件 4 完成后，设置 `PORTAL_EXTRACTION_*`，启用 `lumino-worker@extraction`。先只对试跑企业开启。

## 9. 备份与恢复

- 数据库：云数据库自动备份 + 每日 `pg_dump -Fc` 到独立 COS 路径（保留 30 天）。
- 原始文件：COS 版本控制；桶本身不做跨账号复制（待定）。
- 恢复演练（2026-12-02，本地合成库 229 KB）：`pg_restore` 约 1 秒；30 个迁移全部识别为已执行；表与行数一致；不可修改的触发器仍然生效；测算校验码与原库一致。正式库上线后按同样步骤每季度演练一次，并记录在 #181。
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
- 发给进口商、核查报告文件挂载、成员邀请仍在系统外进行。
