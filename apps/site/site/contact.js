(function () {
  const form = document.getElementById("contactForm");
  const message = document.getElementById("formMessage");
  const params = new URLSearchParams(location.search);
  const requested = params.get("serviceId");
  const select = document.getElementById("serviceSelect");
  const industrySelect = document.getElementById("industrySelect");
  const timelineField = document.getElementById("timelineField");
  const safeToken = (value, max) => String(value || "").match(new RegExp(`^[a-zA-Z0-9_-]{1,${max}}$`))?.[0] || "";
  if (requested && select) {
    if (select.options) {
      if ([...select.options].some((option) => option.value === requested)) select.value = requested;
    } else {
      select.value = requested;
    }
  }
  if (industrySelect && params.get("industry")) {
    const ind = params.get("industry");
    if ([...industrySelect.options].some((o) => o.value === ind)) industrySelect.value = ind;
  }
  if (timelineField && params.get("timeline")) timelineField.value = params.get("timeline");
  const source = params.get("source");
  const topic = safeToken(params.get("topic"), 80);
  const interactionId = safeToken(params.get("interactionId"), 80);
  document.getElementById("sourceField").value = source === "advisor"
    ? ["advisor", topic || "unresolved", interactionId].filter(Boolean).join(":").slice(0, 120)
    : source || document.referrer || "public-contact";

  // From the calculator (directly or via the portal): the trial goes with the request.
  const trial = /^calculator/.test(source || "") && /^\d{8}$/.test(params.get("cnCode") || "") ? {
    cnCode: params.get("cnCode"),
    quantity: Number(params.get("quantity")) > 0 ? Number(params.get("quantity")) : null,
    year: /^20\d{2}$/.test(params.get("year") || "") ? Number(params.get("year")) : null,
    estimatedCostCny: Number(params.get("estimatedCostCny")) >= 0 ? Number(params.get("estimatedCostCny")) : null,
    sector: String(params.get("sector") || "").replace(/[<>]/g, "").slice(0, 60),
  } : null;
  const noteField = form.elements.namedItem("note");
  // From the advisor: what the visitor asked there, to edit rather than retype.
  const asked = /^advisor/.test(source || "") ? String(params.get("q") || "").replace(/\s+/g, " ").trim().slice(0, 200) : "";
  const topicLabel = /^advisor/.test(source || "") ? String(params.get("tl") || "").replace(/[<>]/g, "").slice(0, 60) : "";
  if (asked && noteField && !noteField.value) noteField.value = `在问答顾问里问过：${asked}${topicLabel ? `（话题：${topicLabel}）` : ""}\n补充：`;
  if (trial && noteField && !noteField.value) {
    noteField.value = `申请开通 CBAM 服务。试算：${trial.year || ""} 年 CN ${trial.cnCode}${trial.quantity ? ` · ${trial.quantity.toLocaleString("zh-CN")} 吨` : ""}${trial.estimatedCostCny !== null ? ` · 估算 ¥${Math.round(trial.estimatedCostCny).toLocaleString("zh-CN")}` : ""}`;
  }

  const show = (text, tone) => {
    message.textContent = text;
    message.dataset.tone = tone;
    message.hidden = false;
  };

  form.addEventListener("submit", async (event) => {
    event.preventDefault();
    const data = new FormData(form);
    if (!form.checkValidity()) {
      form.reportValidity();
      show("请先补齐所有必填信息。", "error");
      return;
    }
    // Opening an account sends a set-password link to this address.
    if (!String(data.get("email") || "").trim()) {
      show("请填写工作邮箱：开通账号时，设置密码的链接会发到这个邮箱。", "error");
      return;
    }
    if (!data.get("consent")) {
      show("请先勾选联系授权。", "error");
      return;
    }
    if (!navigator.onLine) {
      show("当前处于离线状态。内容仍保留在页面中，请恢复网络后重试。", "error");
      return;
    }

    const fingerprint = [data.get("company"), data.get("serviceId"), data.get("note")].join("|");
    if (sessionStorage.getItem("lumino-contact-last") === fingerprint) {
      show("这项需求刚刚已经登记，请勿重复提交。", "error");
      return;
    }

    const button = form.querySelector('button[type="submit"]');
    const originalLabel = button.textContent;
    button.disabled = true;
    button.textContent = "提交中…";

    const payload = {
      company: String(data.get("company") || "").trim(),
      name: String(data.get("name") || "").trim(),
      phone: String(data.get("phone") || "").trim(),
      email: String(data.get("email") || "").trim(),
      industry: String(data.get("industry") || "").trim(),
      timeline: String(data.get("timeline") || "").trim(),
      serviceId: String(data.get("serviceId") || "").trim(),
      note: String(data.get("note") || "").trim(),
      source: String(data.get("source") || "public-contact"),
      requestType: String(data.get("requestType") || "service-consultation"),
      consent: true,
      context: trial,
    };

    const client = window.LuminoLeadsClient;
    if (!client) {
      show("线索客户端未加载，请刷新后重试。输入内容已保留。", "error");
      button.disabled = false;
      button.textContent = originalLabel;
      return;
    }

    const result = await client.submitLead(payload);
    if (!result.ok) {
      show(result.error || "提交失败，请检查信息后重试。输入内容已保留。", "error");
      button.disabled = false;
      button.textContent = originalLabel;
      return;
    }

    if (result.channel === "api" && result.persisted) {
      sessionStorage.setItem("lumino-contact-last", fingerprint);
      const notifyHint = result.notified || result.notifyStatus === "sent"
        ? "对接人通知已发送。"
        : result.notifyStatus === "queued"
          ? "对接人通知已进入发送队列。"
          : "对接人通知状态暂未确认；无需重复提交，请保留该编号。";
      show(`需求已保存至数据库（编号 ${result.leadId}）。${notifyHint}`, "success");
    } else {
      show("本次咨询未正式提交。输入内容仍保留在页面中，请稍后重试或发送邮件至 contacts@luminoyou.com。", "error");
    }
    button.disabled = false;
    button.textContent = originalLabel;
  });
})();
