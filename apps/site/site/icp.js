// ICP 备案号：网站底部展示，并链接到工信部备案系统首页（腾讯云备案要求，文档 243/61412）。
// 只在这里填写一次；官网各页（site-shell.js 的页脚）与 Portal 登录页都从这里读取。
// 公安联网备案通过后，在 PUBLIC_SECURITY 中填写备案号与公安备案系统给出的链接。
(function () {
  "use strict";
  const ICP = ""; // 例如 "沪ICP备2026000000号-1"，以备案系统显示为准
  const PUBLIC_SECURITY = { number: "", href: "" }; // 例如 { number: "沪公网安备31010000000000号", href: "https://beian.mps.gov.cn/#/query/webSearch?code=31010000000000" }

  function fill(root = document) {
    for (const slot of root.querySelectorAll("[data-icp]")) {
      if (slot.dataset.icpFilled) continue;
      const parts = [];
      if (ICP) parts.push(`<a href="https://beian.miit.gov.cn/" target="_blank" rel="noopener noreferrer">${ICP}</a>`);
      if (PUBLIC_SECURITY.number) parts.push(`<a href="${PUBLIC_SECURITY.href}" target="_blank" rel="noopener noreferrer">${PUBLIC_SECURITY.number}</a>`);
      slot.innerHTML = parts.join(" ");
      slot.hidden = !parts.length;
      slot.dataset.icpFilled = "1";
    }
  }

  window.LuminoIcp = { fill, ICP };
  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", () => fill());
  else fill();
})();
