"use strict";

// One viewport-aware tooltip for inline help and labelled controls. The bubble
// lives outside cards; open dialogs get their own top-layer tooltip.
(() => {
  const selector = "[data-tip], [data-portal-tooltip]";
  let active = null;
  let bubble = null;
  const tooltipText = (element) => element?.getAttribute("data-tip") || element?.getAttribute("data-portal-tooltip") || "";
  function hide() {
    active = null;
    if (bubble) bubble.hidden = true;
  }
  function place() {
    if (!active || !bubble || bubble.hidden) return;
    if (!active.isConnected) return hide();
    const anchor = active.getBoundingClientRect();
    const box = bubble.getBoundingClientRect();
    const edge = 12;
    const left = Math.max(edge, Math.min(anchor.left + anchor.width / 2 - box.width / 2, window.innerWidth - box.width - edge));
    let top = anchor.top - box.height - 8;
    if (top < edge) top = anchor.bottom + 8;
    bubble.style.left = `${left}px`;
    bubble.style.top = `${Math.max(edge, Math.min(top, window.innerHeight - box.height - edge))}px`;
  }
  function show(element) {
    const message = tooltipText(element);
    if (!message || element.closest("[hidden]")) return;
    active = element;
    if (!bubble) {
      bubble = document.createElement("span");
      bubble.className = "portal-tooltip-bubble";
      bubble.setAttribute("role", "tooltip");
    }
    const container = element.closest("dialog[open]") || document.body;
    if (bubble.parentElement !== container) container.append(bubble);
    bubble.textContent = message;
    bubble.hidden = false;
    place();
  }
  document.addEventListener("pointerover", (event) => {
    const element = event.target.closest?.(selector);
    if (element && element !== active) show(element);
  });
  document.addEventListener("pointerout", (event) => {
    if (active && active.contains(event.target) && !active.contains(event.relatedTarget) && document.activeElement !== active) hide();
  });
  document.addEventListener("focusin", (event) => {
    const element = event.target.closest?.(selector);
    if (element) show(element);
  });
  document.addEventListener("focusout", (event) => {
    if (active && active.contains(event.target) && !active.contains(event.relatedTarget)) hide();
  });
  document.addEventListener("keydown", (event) => { if (event.key === "Escape") hide(); });
  document.addEventListener("pointerdown", (event) => { if (active && !active.contains(event.target)) hide(); });
  window.addEventListener("scroll", place, true);
  window.addEventListener("resize", place);
})();
