"use strict";





  // What each service covers; CBAM shows the enterprise's own year. Other services are opened on request.
  const SERVICE_SCOPE = {
    pcf: [["工作范围", "产品边界"], ["交付方向", "碳足迹报告"]],
    esg: [["工作范围", "议题与指标"], ["交付方向", "ESG 报告"]],
    inventory: [["工作范围", "组织边界"], ["交付方向", "盘查报告"]],
    assets: [["工作范围", "绿电需求"], ["交付方向", "履约记录"]],
    export: [["工作范围", "法规识别"], ["交付方向", "合规交付"]],
  };
  function serviceOverviewFacts(service, tenant) {
    if (service.id !== "cbam") return [...(SERVICE_SCOPE[service.id] || [["工作范围", "待确认"]]), ["服务状态", "可咨询开通"]];
    const project = tenant?.projects?.[0];
    const records = (tenant?.records || []).filter((record) => record.projectId === project?.id);
    const count = (kind) => records.filter((record) => record.kind === kind).length;
    return [["年度项目", project ? `${project.year} 年` : "待建立"], ["产品范围", `${count("product")} 个`], ["生产设施", `${count("facility")} 座`]];
  }

  function serviceOverviewAction(service) {
    return service.id === "cbam" ? 'data-customer-view="cbam"' : "disabled";
  }

  function serviceOverviewIcon(service) {
    const icon = {
      cbam: "landmark",
      pcf: "footprints",
      esg: "notebook-tabs",
      inventory: "cloud-cog",
      assets: "leaf",
      export: "ship",
    }[service.id] || "layers-3";
    const url = lucideIcon(icon);
    return `<span class="service-overview-card__icon" aria-hidden="true"><i style="-webkit-mask-image:url(${url});mask-image:url(${url})"></i></span>`;
  }

  function serviceOverviewCard(service, tenant = null) {
    const facts = serviceOverviewFacts(service, tenant);
    return `<article class="service-overview-card">
      <header>
        <span class="service-overview-card__identity">${serviceOverviewIcon(service)}<span class="service-overview-card__code">${safe(service.code)}</span></span>
        <button class="service-overview-card__enter" type="button" ${serviceOverviewAction(service, tenant)} aria-label="${tenant && service.id !== "cbam" ? "可咨询开通" : `查看${safe(service.name)}`}">${tenant && service.id !== "cbam" ? "可咨询开通" : "查看服务"} <span aria-hidden="true">→</span></button>
      </header>
      <div class="service-overview-card__copy">
        <h3>${safe(service.name)}</h3>
        <p>${safe(service.description)}</p>
      </div>
      <dl>${facts.map(([label, value]) => `<div><dt>${safe(label)}</dt><dd>${safe(value)}</dd></div>`).join("")}</dl>
    </article>`;
  }




  function servicesHubMarkup(tenant = null) {
    const services = Object.values(serviceRegistry);
    return `
      <div class="service-hub-shell">
        ${pageHeader(`${services.length} 项企业服务`, "服务总览")}
        <div class="service-overview-grid service-overview-grid--page">${services.map((service) => serviceOverviewCard(service, tenant)).join("")}</div>
      </div>`;
  }


  function workbenchGreeting(name) {
    const hour = new Date().getHours();
    const hello = hour < 12 ? "早上好" : hour < 18 ? "下午好" : "晚上好";
    return `${hello}，${name}`;
  }

  function orgShortName(name = "") {
    return String(name).replace(/(股份)?有限公司$/u, "").trim() || name || "当前企业";
  }


  function workbenchMarkup({ crumb, actor, nextAction, queuePreview, serviceCards, consultLink = "", taskAction = 'data-page="shared-tasks"', queueTitle = "我的待办 · 所有服务" }) {
    return `
      <div class="workbench" data-template="T1">
        <header class="workbench__head">
          <div>
            <p class="workbench__meta">${safe(crumb)}</p>
            <h1>${safe(workbenchGreeting(actor))}</h1>
          </div>
        </header>

        ${nextAction}

        <div class="workbench-grid workbench-grid--proto">
          <section class="ds-card workbench-todo" aria-labelledby="workbenchQueueTitle">
            <header class="ds-card__head">
              <h2 id="workbenchQueueTitle">${safe(queueTitle)}</h2>
              <button class="text-button" type="button" ${taskAction}>全部任务 →</button>
            </header>
            ${queuePreview}
          </section>
          <div class="workbench-col workbench-col--services">
            ${serviceCards || `<p class="workbench-quiet">暂无开通服务。</p>`}
            ${consultLink}
          </div>
        </div>
      </div>`;
  }























