"use strict";

const $ = (id) => document.getElementById(id);
const sessionKey = "lumino-importer-packet-session";
const invitation = new URLSearchParams(window.location.hash.slice(1)).get("invite");
if (window.location.hash) history.replaceState(null, "", window.location.pathname);
if (invitation) sessionStorage.removeItem(sessionKey);
let sessionToken = invitation ? null : sessionStorage.getItem(sessionKey);

async function request(method, path, body) {
  const response = await fetch(`/api/portal-workspace?external=importer${path}`, {
    method, headers: { ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) {
    const message = {
      AUTH_REQUIRED: "访问已过期，请联系发送方重新生成邀请链接。",
      RESOURCE_NOT_FOUND: "邀请链接已失效，或收件邮箱与分享记录不一致。",
      VALIDATION_FAILED: "资料包已变化，或填写内容不完整；请核对后重试。",
      REVISION_CONFLICT: "该资料包的收件状态已变化，请刷新后核对。",
    }[payload.error?.code] || "请求失败，请稍后重试。";
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return payload.data;
}

const when = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false });
async function showPacket() {
  const data = await request("GET", "", null);
  $("invitePanel").hidden = true;
  $("emptyPanel").hidden = true;
  $("packetPanel").hidden = false;
  $("enterprise").textContent = data.enterprise;
  $("importer").textContent = data.importer;
  $("period").textContent = `${data.year} 年 Q${data.quarter}`;
  $("version").textContent = `第 ${data.revision} 版 · SHA-256 ${data.sha256}`;
  $("sharedAt").textContent = when(data.sharedAt);
  $("summary").textContent = `${data.summary.shipmentCount} 笔 · ${data.summary.quantityT} 吨 · ${data.summary.embeddedTco2e} tCO₂e`
    + (data.summary.provisionalCount ? `（其中 ${data.summary.provisionalCount} 笔为暂定值：出口方生产年度数据尚未完整，按截至 ${data.summary.provisionalThrough} 的数据计算；年度确定后会发新版本）` : "");
  $("packetStatus").textContent = data.receipt ? `${data.receipt.recipientName} 已于 ${when(data.receipt.confirmedAt)} 通过受邀链接确认收到这一版。`
    : data.current ? `当前版本 · 访问人 ${data.recipientName}（${data.recipientEmail}）` : "来源或版本已变化：这是历史资料包，不能再确认当前版本。请联系发送方。";
  $("receiptForm").hidden = Boolean(data.receipt) || !data.current;
}

$("inviteForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true;
  $("inviteError").textContent = "";
  try {
    const result = await request("POST", "", { token: invitation,
      email: form.elements.email.value.trim(), name: form.elements.name.value.trim() });
    sessionToken = result.token;
    sessionStorage.setItem(sessionKey, sessionToken);
    await showPacket();
  } catch (error) { $("inviteError").textContent = error.message; }
  finally { button.disabled = false; }
});

$("downloadButton").addEventListener("click", async () => {
  const button = $("downloadButton");
  button.disabled = true;
  $("receiptError").textContent = "";
  try {
    const response = await fetch("/api/portal-workspace?external=importer&download=1", { headers: { Authorization: `Bearer ${sessionToken}` }, cache: "no-store" });
    if (!response.ok) throw new Error("下载失败，请重新打开邀请或联系发送方");
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url;
    link.download = "CBAM季度数据包.xlsx";
    link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { $("receiptError").textContent = error.message; }
  finally { button.disabled = false; }
});

$("receiptForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const button = event.currentTarget.querySelector("button");
  button.disabled = true;
  $("receiptError").textContent = "";
  try { await request("PATCH", "", { operation: "confirm_receipt", accepted: true }); await showPacket(); }
  catch (error) { $("receiptError").textContent = error.message; }
  finally { button.disabled = false; }
});

$("leaveButton").addEventListener("click", () => { sessionStorage.removeItem(sessionKey); sessionToken = null;
  $("packetPanel").hidden = true; $("emptyPanel").hidden = false; });

if (sessionToken) showPacket().catch(() => { sessionStorage.removeItem(sessionKey); sessionToken = null;
  $("packetPanel").hidden = true; $("invitePanel").hidden = !invitation; $("emptyPanel").hidden = Boolean(invitation); });
else { $("invitePanel").hidden = !invitation; $("emptyPanel").hidden = Boolean(invitation); }
