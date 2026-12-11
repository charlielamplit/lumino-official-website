(function () {
  "use strict";
  const i18n = window.LuminoI18n || {
    detectLang: () => "zh",
    setLang: () => {},
    applyDataI18n: () => {},
  };

  const navDef = [
    { id: "services", href: "/apps/site/home.html#services", zh: "我们的服务", en: "Services" },
    { id: "platform", href: "/apps/site/platform.html", zh: "我们的平台", en: "Platform" },
    { id: "industries", href: "/apps/site/industries/", zh: "解决方案", en: "Industries" },
    { id: "tools", href: "/apps/site/tools/", zh: "合规工具", en: "Compliance tools" },
    { id: "knowledge", href: "/apps/site/knowledge/", zh: "行业知识库", en: "Insights" },
    { id: "about", href: "/apps/site/about.html", zh: "关于我们", en: "About" },
    { id: "contact", href: "/apps/site/contact.html", zh: "联系我们", en: "Contact" },
  ];

  function lang() { return i18n.detectLang(); }
  function label(item) { return lang() === "en" ? item.en : item.zh; }
  function withLang(href) {
    if (!href || href.startsWith("#")) return href;
    try {
      const url = new URL(href, location.origin);
      url.searchParams.set("lang", lang());
      return url.pathname + url.search + url.hash;
    } catch (_) { return href; }
  }
  function navLinks(current) {
    return navDef.map((item) => {
      const on = item.id === current || (current === "cases" && item.id === "industries");
      return `<a href="${withLang(item.href)}" ${on ? 'aria-current="page"' : ""}>${label(item)}</a>`;
    }).join("");
  }

  class LuminoHeader extends HTMLElement {
    connectedCallback() {
      const current = this.getAttribute("current") || "";
      const links = navLinks(current);
      const L = lang();
      const consult = L === "en" ? "Book a consultation" : "预约咨询";
      const portal = L === "en" ? "Client portal" : "客户门户";
      const menu = L === "en" ? "Menu" : "菜单";
      this.innerHTML = `<a class="skip" href="#main" style="position:absolute;left:-9999px">${L === "en" ? "Skip to content" : "跳到主要内容"}</a>
        <header class="site-header">
          <div class="site-header__row">
            <a class="brand-lockup" href="${withLang("/apps/site/home.html")}" aria-label="铄垣 Lumino">
              <picture>
                <source type="image/webp" srcset="/apps/site/site/assets/brand/mark-128.webp">
                <img class="brand-mark" src="/apps/site/site/assets/brand/mark-128.png" width="88" height="64" alt="">
              </picture>
              <span class="brand-text" aria-hidden="false">
                <span class="brand-shuoyuan">铄垣</span><span class="brand-sep" aria-hidden="true">|</span><span class="brand-lumino">LUMiNO</span>
              </span>
            </a>
            <nav class="site-nav" aria-label="${L === "en" ? "Primary" : "主导航"}">${links}</nav>
            <div class="header-actions">
              <div class="lang-switch" aria-label="Language">
                <a href="#" data-lang="zh" aria-current="${L === "zh"}">中</a>
                <a href="#" data-lang="en" aria-current="${L === "en"}">EN</a>
              </div>
              <a class="portal-entry" href="/apps/portal"><span>${portal}</span><b aria-hidden="true">↗</b></a>
              <a class="header-cta" href="${withLang("/apps/site/contact.html")}">${consult}</a>
              <button class="menu-button" type="button" aria-label="${menu}" aria-expanded="false" aria-controls="site-mobile-nav">
                <span class="menu-button__icon" aria-hidden="true"><i></i><i></i><i></i></span>
              </button>
            </div>
          </div>
          <div class="mobile-nav-shell" data-open="false">
            <nav id="site-mobile-nav" class="mobile-nav" aria-label="Mobile">${links}<a href="/apps/portal">${portal} ↗</a><a href="${withLang("/apps/site/contact.html")}">${consult}</a></nav>
          </div>
        </header>`;

      this.querySelectorAll("[data-lang]").forEach((el) => {
        el.addEventListener("click", (event) => {
          event.preventDefault();
          i18n.setLang(el.getAttribute("data-lang"));
        });
      });
      const button = this.querySelector(".menu-button");
      const shell = this.querySelector(".mobile-nav-shell");
      const close = () => { button.setAttribute("aria-expanded", "false"); shell.dataset.open = "false"; };
      button.addEventListener("click", () => {
        const open = button.getAttribute("aria-expanded") !== "true";
        button.setAttribute("aria-expanded", String(open));
        shell.dataset.open = String(open);
      });
      shell.addEventListener("click", (event) => { if (event.target.closest("a")) close(); });
      document.addEventListener("keydown", (event) => { if (event.key === "Escape") close(); });
    }
  }

  class LuminoFooter extends HTMLElement {
    connectedCallback() {
      const L = lang();
      const svcLinks = [
        { zh: "欧盟碳边境调节", en: "EU CBAM", href: "/apps/site/services/cbam/" },
        { zh: "产品碳足迹", en: "Product carbon footprint", href: "/apps/site/services/pcf/" },
        { zh: "ESG 报告", en: "ESG reporting", href: "/apps/site/services/esg/" },
        { zh: "碳盘查", en: "GHG inventory", href: "/apps/site/services/ghg-inventory/" },
        { zh: "碳资产与绿证", en: "Carbon assets & EACs", href: "/apps/site/services/carbon-assets/" },
        { zh: "出口合规服务", en: "Export compliance", href: "/apps/site/services/export-compliance/" },
      ];
      const resource = [
        { zh: "我们的平台", en: "Platform", href: "/apps/site/platform.html" },
        { zh: "解决方案", en: "Industries", href: "/apps/site/industries/" },
        { zh: "典型服务场景", en: "Typical scenarios", href: "/apps/site/cases/" },
        { zh: "合规工具", en: "Compliance tools", href: "/apps/site/tools/" },
        { zh: "行业知识库", en: "Insights", href: "/apps/site/knowledge/" },
      ];
      const company = [
        { zh: "关于我们", en: "About", href: "/apps/site/about.html" },
        { zh: "联系我们", en: "Contact", href: "/apps/site/contact.html" },
        { zh: "隐私与数据处理", en: "Privacy & data", href: "/apps/site/legal/privacy.html" },
        { zh: "Cookie 与本地存储", en: "Cookies & storage", href: "/apps/site/legal/cookies.html" },
        { zh: "用户内容与数据许可", en: "Content & data licence", href: "/apps/site/legal/content-licence.html" },
        { zh: "客户门户 ↗", en: "Client portal ↗", href: "/apps/portal" },
      ];
      const col = (titleZh, titleEn, items) =>
        `<div class="footer-col"><strong>${L === "en" ? titleEn : titleZh}</strong>${items.map((i) => `<a href="${withLang(i.href)}">${L === "en" ? i.en : i.zh}</a>`).join("")}</div>`;

      this.innerHTML = `<footer class="site-footer"><div class="site-footer__inner">
        <div class="footer-brand">
          <a class="footer-brand__link" href="${withLang("/apps/site/home.html")}" aria-label="Lumino">
            <img class="brand-lockup-img" src="/apps/site/site/assets/brand/footer-final-1680.png" width="1680" height="458" alt="${L === "en" ? "Lumino logo · Lumino Environmental Technology(Shanghai) Co.,Ltd." : "铄垣 Lumino 标识 · 上海铄垣环保科技有限公司"}" decoding="async">
          </a>
          <p data-i18n-zh="出口与制造企业的碳与 ESG 合规服务" data-i18n-en="Carbon and ESG compliance for exporters and manufacturers"></p>
        </div>
        <nav class="footer-links" aria-label="${L === "en" ? "Footer" : "页脚导航"}">
          ${col("服务", "Services", svcLinks)}
          ${col("资源", "Resources", resource)}
          ${col("公司", "Company", company)}
        </nav>
        <div class="copyright">
          <span data-i18n-zh="© 2026 上海铄垣环保科技有限公司 · Lumino" data-i18n-en="© 2026 Lumino Environmental Technology(Shanghai) Co.,Ltd. · Lumino"></span>
          <span class="footer-icp" data-icp hidden></span>
        </div>
      </div></footer>`;
      i18n.applyDataI18n(this);
      // The ICP record number lives in icp.js only; load it once and fill this footer.
      if (window.LuminoIcp) window.LuminoIcp.fill(this);
      // Pages load icp.js themselves (it fills the footer when it runs); this is only a fallback.
      else if (!document.querySelector('script[src*="/site/icp.js"]')) {
        const script = document.createElement("script");
        script.src = "/apps/site/site/icp.js";
        script.dataset.luminoIcp = "1";
        document.head.append(script);
      }
    }
  }

  customElements.define("lumino-header", LuminoHeader);
  customElements.define("lumino-footer", LuminoFooter);

  let revealIo = null;
  function preferReducedMotion() {
    return !!(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  }
  function revealAll(targets) {
    targets.forEach((el) => el.classList.add("is-in"));
    document.documentElement.classList.remove("js-reveal");
  }
  function enhanceChrome(root) {
    const scope = root || document;
    const header = document.querySelector(".site-header");
    const headerHost = document.querySelector("lumino-header");
    if (header && !header.dataset.scrollBound) {
      header.dataset.scrollBound = "1";
      const onScroll = () => {
        const on = window.scrollY > 8;
        header.classList.toggle("is-scrolled", on);
        if (headerHost) headerHost.classList.toggle("is-scrolled", on);
      };
      onScroll();
      window.addEventListener("scroll", onScroll, { passive: true });
    }
    const selector = [
      ".m-section__head", ".m-service-tile", ".m-ind-cell", ".m-card",
      ".m-dual > *", ".m-platform > *", ".m-standards", ".m-closing",
      ".m-page-hero .wrap > *",
      ".ind-hero-block", ".ind-bg",
      ".ind-helps-wrap", ".ind-helps", ".ind-chain-wrap", ".ind-chain",
      ".ind-layout", ".ind-help", ".ind-pkg",
      ".ind-band", ".ind-help-card", ".ind-pkg-card", ".ind-intro__copy", ".ind-intro__media",
      ".ind-steps", ".ind-req-block", ".ind-prep",
      ".pf-map", ".pf-shots", ".pf-diagram", ".pf-stack > *",
      ".about-team", ".about-mission", ".about-principles", ".about-partners",
      ".tools-layout", ".contact-layout", ".svc-layout", ".svc-detail > *",
      ".ins-grid", ".ins-card", ".case-stack > *", ".case-row",
      ".tool-feature", ".m-row-list"
    ].join(", ");
    const targets = [...scope.querySelectorAll(selector)].filter((el) => !el.closest(".m-hero"));
    /* Dynamic subtrees (e.g. industries detail) must not stay opacity:0 if IO misses. */
    const dynamic = !!(root && root !== document);
    targets.forEach((el, i) => {
      if (el.classList.contains("m-reveal") && el.classList.contains("is-in")) return;
      el.classList.add("m-reveal");
      el.style.setProperty("--d", `${Math.min(i % 6, 5) * 60}ms`);
      if (dynamic) el.classList.add("is-in");
    });
    if (preferReducedMotion() || !("IntersectionObserver" in window)) {
      revealAll(targets);
      return;
    }
    if (dynamic) return;
    try {
      document.documentElement.classList.add("js-reveal");
      if (!revealIo) {
        revealIo = new IntersectionObserver((entries) => {
          entries.forEach((e) => {
            if (e.isIntersecting) {
              e.target.classList.add("is-in");
              revealIo.unobserve(e.target);
            }
          });
        }, { rootMargin: "0px 0px -6% 0px", threshold: 0.08 });
      }
      targets.forEach((el) => {
        if (!el.classList.contains("is-in")) revealIo.observe(el);
      });
      /* Failsafe: never leave content invisible if IO stalls. */
      window.setTimeout(() => {
        targets.forEach((el) => el.classList.add("is-in"));
      }, 1800);
    } catch (_) {
      revealAll(targets);
    }
  }
  window.LuminoEnhanceChrome = enhanceChrome;

  function scrollPageToTop() {
    const el = document.scrollingElement || document.documentElement;
    el.scrollTop = 0;
    document.body.scrollTop = 0;
    window.scrollTo(0, 0);
  }

  /** Full page navigations start at top; keep in-page #anchors working. */
  function preferTopOnNavigation() {
    if ("scrollRestoration" in history) history.scrollRestoration = "manual";
    if (!location.hash) scrollPageToTop();
  }

  preferTopOnNavigation();
  window.addEventListener("pageshow", (event) => {
    if (!location.hash) scrollPageToTop();
    // bfcache restores often keep old scroll; force top after restore
    if (event.persisted && !location.hash) {
      requestAnimationFrame(scrollPageToTop);
    }
  });

  document.addEventListener("DOMContentLoaded", () => {
    if (!location.hash) scrollPageToTop();
    i18n.applyDataI18n(document);
    enhanceChrome();
  });
})();
