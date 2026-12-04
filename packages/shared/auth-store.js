// Where sign-in is kept. By default only in this tab (sessionStorage). With "keep me
// signed in" on this device, also in localStorage, so every tab of this browser shares it
// until it expires on the server or the person signs out. Signing out clears both.
(function (root) {
  "use strict";
  const FLAG = "lumino-keep-signed-in";
  const store = (name) => { try { return root[name] || null; } catch (_) { return null; } };
  const keep = () => { try { return store("localStorage")?.getItem(FLAG) === "1"; } catch (_) { return false; } };
  root.LuminoAuthStore = {
    keep,
    setKeep(on) { try { if (on) store("localStorage").setItem(FLAG, "1"); else store("localStorage").removeItem(FLAG); } catch (_) { /* optional */ } },
    getItem(key) {
      try {
        const here = store("sessionStorage")?.getItem(key);
        if (here !== null && here !== undefined) return here;
        return keep() ? store("localStorage")?.getItem(key) ?? null : null;
      } catch (_) { return null; }
    },
    setItem(key, value) {
      try { store("sessionStorage")?.setItem(key, value); } catch (_) { /* optional */ }
      try { if (keep()) store("localStorage")?.setItem(key, value); else store("localStorage")?.removeItem(key); } catch (_) { /* optional */ }
    },
    removeItem(key) {
      try { store("sessionStorage")?.removeItem(key); } catch (_) { /* optional */ }
      try { store("localStorage")?.removeItem(key); } catch (_) { /* optional */ }
    },
  };
})(typeof globalThis !== "undefined" ? globalThis : this);
