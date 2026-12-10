"use strict";

const $ = (id) => document.getElementById(id);
const sessionKey = "lumino-verifier-session";
const invitation = new URLSearchParams(window.location.hash.slice(1)).get("invite");
if (window.location.hash) history.replaceState(null, "", window.location.pathname);
if (invitation) sessionStorage.removeItem(sessionKey);
let sessionToken = invitation ? null : sessionStorage.getItem(sessionKey);

async function api(method, query = "", body = null) {
  const response = await fetch(`/api/portal-workspace?external=verifier${query}`, {
    method, headers: { ...(sessionToken ? { Authorization: `Bearer ${sessionToken}` } : {}),
      ...(body ? { "Content-Type": "application/json" } : {}) },
    ...(body ? { body: JSON.stringify(body) } : {}), cache: "no-store",
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok || !payload.ok) throw new Error(payload.error?.message || "请求失败，请稍后重试");
  return payload.data;
}

const dateTime = (value) => new Date(value).toLocaleString("zh-CN", { hour12: false });
const node = (tag, text, className = "") => {
  const element = document.createElement(tag);
  element.textContent = text;
  if (className) element.className = className;
  return element;
};

function renderFindings(current) {
  const list = $("findings");
  list.replaceChildren();
  if (!current.findings.length) list.append(node("p", "核查员尚未提出发现。"));
  for (const finding of current.findings) {
    const card = node("article", "", "verifier-finding");
    const status = { OPEN: "待回复", ANSWERED: "已回复，待关闭", CLOSED: "已关闭" }[finding.status];
    const severity = { NON_CONFORMITY: "不符合项", MISSTATEMENT: "错报", RECOMMENDATION: "改进建议" }[finding.severity];
    card.append(node("strong", `${finding.ref} · ${severity} · ${status}`), node("p", finding.text),
      node("small", `${finding.createdBy || "核查员"} 提出 · ${dateTime(finding.createdAt)}`));
    for (const event of finding.history) card.append(node("small", `${dateTime(event.at)} · ${event.author} · ${event.kind === "CLOSED" ? "关闭依据" : "回复"}：${event.text}`));
    if (current.status === "OPEN" && finding.status !== "CLOSED") {
      const form = document.createElement("form");
      form.dataset.finding = finding.id;
      const label = node("label", "关闭依据");
      const textarea = document.createElement("textarea");
      textarea.name = "text"; textarea.minLength = 2; textarea.maxLength = 2000; textarea.required = true;
      label.append(textarea);
      const button = node("button", "关闭这条发现", "button button--secondary button--sm");
      button.type = "submit";
      form.append(label, button);
      card.append(form);
    }
    list.append(card);
  }
}

async function showCase() {
  const data = await api("GET");
  const current = data.case;
  $("invitePanel").hidden = true;
  $("emptyPanel").hidden = true;
  $("casePanel").hidden = false;
  $("enterprise").textContent = `${data.enterprise} · ${data.year} 年`;
  $("organization").textContent = `${current.verifier} · ${data.verifierName}（${data.recipientEmail}）`;
  $("snapshot").textContent = `第 ${current.snapshotRevision} 版 · SHA-256 ${current.estimateSha256}`;
  $("caseStatus").textContent = current.status === "OPEN" ? "核查进行中"
    : `${{ VERIFIED: "核查通过", VERIFIED_WITH_COMMENTS: "通过（附意见）", NOT_VERIFIED: "核查未通过" }[current.conclusion]} · ${current.reportRef} · ${current.closedBy}`;
  $("findingForm").hidden = current.status !== "OPEN";
  $("conclusionForm").hidden = current.status !== "OPEN";
  renderFindings(current);
}

$("inviteForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true; $("inviteError").textContent = "";
  try {
    const result = await api("POST", "", { token: invitation, email: form.elements.email.value.trim(), name: form.elements.name.value.trim() });
    sessionToken = result.token;
    sessionStorage.setItem(sessionKey, sessionToken);
    await showCase();
  } catch (error) { $("inviteError").textContent = error.message; }
  finally { button.disabled = false; }
});

$("findingForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector("button");
  button.disabled = true; $("caseError").textContent = "";
  try {
    await api("PATCH", "", { operation: "add_finding", ref: form.elements.ref.value.trim(),
      severity: form.elements.severity.value, text: form.elements.text.value.trim() });
    form.reset(); await showCase();
  } catch (error) { $("caseError").textContent = error.message; }
  finally { button.disabled = false; }
});

$("findings").addEventListener("submit", async (event) => {
  const form = event.target.closest("form[data-finding]");
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector("button");
  button.disabled = true; $("caseError").textContent = "";
  try {
    await api("PATCH", "", { operation: "close_finding", findingId: form.dataset.finding, text: form.elements.text.value.trim() });
    await showCase();
  } catch (error) { $("caseError").textContent = error.message; button.disabled = false; }
});

$("conclusionForm").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  if (!window.confirm("记录核查结论并结束本次核查？之后不能再新增发现。")) return;
  const button = form.querySelector("button");
  button.disabled = true; $("caseError").textContent = "";
  try {
    await api("PATCH", "", { operation: "close_verification", conclusion: form.elements.conclusion.value,
      reportRef: form.elements.reportRef.value.trim(), reportDate: form.elements.reportDate.value });
    await showCase();
  } catch (error) { $("caseError").textContent = error.message; }
  finally { button.disabled = false; }
});

$("downloadButton").addEventListener("click", async () => {
  const button = $("downloadButton");
  button.disabled = true; $("caseError").textContent = "";
  try {
    const response = await fetch("/api/portal-workspace?external=verifier&download=1", {
      headers: { Authorization: `Bearer ${sessionToken}` }, cache: "no-store",
    });
    if (!response.ok) throw new Error("下载失败，请重新打开邀请或联系 Lumino 专家");
    const url = URL.createObjectURL(await response.blob());
    const link = document.createElement("a");
    link.href = url; link.download = "CBAM核查资料包.xlsx"; link.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  } catch (error) { $("caseError").textContent = error.message; }
  finally { button.disabled = false; }
});

$("leaveButton").addEventListener("click", () => {
  sessionStorage.removeItem(sessionKey); sessionToken = null;
  $("casePanel").hidden = true; $("emptyPanel").hidden = false;
});

if (sessionToken) showCase().catch(() => {
  sessionStorage.removeItem(sessionKey); sessionToken = null;
  $("casePanel").hidden = true; $("invitePanel").hidden = !invitation; $("emptyPanel").hidden = Boolean(invitation);
});
else { $("invitePanel").hidden = !invitation; $("emptyPanel").hidden = Boolean(invitation); }
