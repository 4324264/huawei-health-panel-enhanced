/* 本地网页服务：在手机上开启后，用电脑浏览器打开面板的网页版 / 桌面版视图。
   原生层通过 window.__panelNative 的 web* 方法通信（webState / webAction / saveWebConfig）。 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  let state = null;
  let pollTimer = null;
  let pendingToggle = null;
  let pendingSince = 0;

  function nativeApi() {
    const api = window.__panelNative;
    return api && typeof api.webState === "function" ? api : null;
  }

  function call(method, ...args) {
    const api = nativeApi();
    if (!api || typeof api[method] !== "function") return null;
    try {
      const raw = api[method](...args);
      return raw ? JSON.parse(raw) : null;
    } catch (_) {
      return null;
    }
  }

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function haptic(kind = "tick") {
    fetch(`/api/v1/local/haptic?kind=${encodeURIComponent(kind)}`, { method: "POST" }).catch(() => {});
  }

  function showToast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => el.classList.add("hidden"), 2400);
  }

  function loadState() {
    const next = call("webState");
    if (next && typeof next === "object") state = next;
    return state;
  }

  function activeOf(s) {
    return Boolean(s && (s.status === "running" || s.status === "starting"));
  }

  function statusMeta(s) {
    switch (s && s.status) {
      case "running":
        return { cls: "is-ok", label: "运行中" };
      case "starting":
        return { cls: "is-pending", label: "正在启动" };
      case "failed":
        return { cls: "is-error", label: s.status_label || "启动失败" };
      default:
        return { cls: "", label: "已停止" };
    }
  }

  function copyText(text) {
    const value = String(text || "");
    if (!value) return;
    const fallback = () => {
      try {
        const area = document.createElement("textarea");
        area.value = value;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        document.execCommand("copy");
        area.remove();
        showToast("已复制");
      } catch (_) {
        showToast("复制失败，请长按选择复制");
      }
    };
    if (navigator.clipboard && typeof navigator.clipboard.writeText === "function") {
      navigator.clipboard.writeText(value).then(() => showToast("已复制")).catch(fallback);
    } else fallback();
  }

  function addressRow(label, sub, url, copyKey) {
    return `<div class="web-address-block">
      <div class="ai-settings-row">
        <div>
          <div class="row-title">${escapeHtml(label)}</div>
          <div class="row-sub">${escapeHtml(sub)}</div>
        </div>
        <button type="button" class="text-link-btn" data-web-copy="${escapeHtml(copyKey)}">复制</button>
      </div>
      <div class="web-address"><code>${escapeHtml(url)}</code></div>
    </div>`;
  }

  function render() {
    const box = $("web-content");
    if (!box) return;
    if (!nativeApi()) {
      box.innerHTML = '<div class="ai-settings-note">本地网页服务需要在 Health Panel App 内使用。</div>';
      return;
    }
    const s = loadState() || { port: 18766, lan: false, active: false, status: "stopped", status_label: "已停止", url: "http://127.0.0.1:18766/", lan_url: null, lan_ip: null };
    const meta = statusMeta(s);
    const active = activeOf(s);
    const starting = pendingToggle === "start" && !active && Date.now() - pendingSince < 4000;
    const stopping = pendingToggle === "stop" && active && Date.now() - pendingSince < 4000;
    const checked = pendingToggle === "start" ? true : pendingToggle === "stop" ? false : active;
    const busy = starting || stopping || s.status === "starting";
    const port = Number(s.port) || 18766;
    const lanUrl = s.lan && s.lan_url ? s.lan_url : "";
    const forwardCmd = `adb forward tcp:${port} tcp:${port}`;
    const note = s.lan
      ? "同一 Wi-Fi 下的设备都可以访问上面的局域网地址，请仅在受信任的网络中开启。"
      : `电脑通过 USB 连接时，可在电脑终端执行 <code class="web-inline-code">${escapeHtml(forwardCmd)}</code>，再打开本机地址；或开启「允许局域网访问」后使用局域网地址。`;

    box.innerHTML = `
      <div class="ai-settings-card">
        <div class="ai-settings-row">
          <div>
            <div class="row-title">本地网页服务 <span class="web-status ${meta.cls}">${escapeHtml(meta.label)}</span></div>
            <div class="row-sub">开启后可用电脑浏览器打开面板的网页版 / 桌面版视图；关闭后立即停止服务</div>
          </div>
          <button type="button" class="ios-switch-btn" role="switch" aria-checked="${checked ? "true" : "false"}" aria-label="开启本地网页服务" data-web-toggle ${busy && pendingToggle ? "disabled" : ""}><span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span></button>
        </div>
      </div>

      <div class="ai-settings-section-title">访问地址</div>
      <div class="ai-settings-card">
        ${addressRow("本机地址", active ? "手机浏览器可直接打开；电脑可用下方端口转发访问" : "开启服务后生效", s.url || `http://127.0.0.1:${port}/`, "local")}
        ${s.lan ? addressRow("局域网地址", s.lan_ip ? "同一 Wi-Fi 下的电脑 / 平板浏览器打开" : "未检测到可用的局域网 IPv4 地址", lanUrl || "未连接局域网", "lan") : ""}
        ${active ? "" : `<div class="web-forward-row">
          <div class="web-forward-cmd"><code>${escapeHtml(forwardCmd)}</code></div>
          <button type="button" class="text-link-btn" data-web-copy="forward">复制命令</button>
        </div>`}
      </div>

      <div class="ai-settings-section-title">服务设置</div>
      <div class="ai-settings-card">
        <div class="ai-settings-row">
          <div>
            <div>允许局域网访问</div>
            <div class="row-sub">关闭时仅绑定 127.0.0.1，只能在本机或通过 USB 端口转发访问</div>
          </div>
          <button type="button" class="ios-switch-btn" role="switch" aria-checked="${s.lan ? "true" : "false"}" aria-label="允许局域网访问" data-web-lan ${active ? "disabled" : ""}><span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span></button>
        </div>
        <div class="ai-settings-row web-port-row">
          <div>
            <div>端口</div>
            <div class="row-sub">1024–65535，默认 18766</div>
          </div>
          <div class="web-port-edit">
            <input id="web-port-input" class="ios-input web-port-input" type="number" inputmode="numeric" min="1024" max="65535" step="1" value="${port}" aria-label="服务端口" ${active ? "disabled" : ""}>
            <button type="button" class="ios-btn-secondary" id="web-port-save" ${active ? "disabled" : ""}>保存</button>
          </div>
        </div>
      </div>
      <div class="ai-settings-note">${note}</div>
      <div class="ai-settings-note">网页版为只读视图，数据只在本机提供；同步、导出、AI 解读与 Health Connect 等操作仍需在手机上完成。服务运行时会在通知栏显示常驻通知，可随时在此处或通知栏停止。</div>
    `;
  }

  function refresh() {
    loadState();
    if (pendingToggle) {
      const active = activeOf(state);
      const done = (pendingToggle === "start" && active) || (pendingToggle === "stop" && !active);
      if (done || Date.now() - pendingSince > 4000) pendingToggle = null;
    }
    if ($("web-dialog")?.open) render();
  }

  function startPolling() {
    stopPolling();
    pollTimer = setInterval(refresh, 600);
  }

  function stopPolling() {
    if (pollTimer) {
      clearInterval(pollTimer);
      pollTimer = null;
    }
  }

  function openDialog() {
    const dialog = $("web-dialog");
    if (!dialog) return;
    loadState();
    render();
    if (!dialog.open) {
      dialog.showModal();
      window.__syncNativeBackState?.();
    }
    startPolling();
  }

  async function closeDialog() {
    const dialog = $("web-dialog");
    if (!dialog || !dialog.open || dialog.classList.contains("is-closing")) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const surface = dialog.querySelector(".glass-modal-surface");
    dialog.classList.add("is-closing");
    if (surface && !reduced && surface.animate) {
      const animation = surface.animate(
        [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(12px) scale(.96)" }],
        { duration: 200, easing: "cubic-bezier(.4, 0, 1, 1)", fill: "forwards" }
      );
      await animation.finished.catch(() => {});
      animation.cancel();
    }
    dialog.classList.remove("is-closing");
    if (dialog.open) dialog.close();
    window.__syncNativeBackState?.();
  }

  function onContentClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest("[data-web-toggle]")) {
      const s = loadState() || {};
      const active = activeOf(s);
      const action = active ? "stop" : "start";
      if (pendingToggle) return;
      pendingToggle = action;
      pendingSince = Date.now();
      haptic("tick");
      call("webAction", action);
      render();
      setTimeout(refresh, 500);
      return;
    }
    if (target.closest("[data-web-lan]")) {
      const s = loadState() || {};
      if (activeOf(s)) {
        showToast("请先停止网页服务");
        return;
      }
      const nextLan = !s.lan;
      haptic("tick");
      call("saveWebConfig", Number(s.port) || 18766, nextLan);
      s.lan = nextLan;
      state = s;
      render();
      return;
    }
    if (target.closest("#web-port-save")) {
      const s = loadState() || {};
      if (activeOf(s)) {
        showToast("请先停止网页服务");
        return;
      }
      const raw = $("web-port-input")?.value.trim() || "";
      const port = Number(raw);
      if (!Number.isInteger(port) || port < 1024 || port > 65535) {
        showToast("端口需在 1024–65535 之间");
        return;
      }
      haptic("tick");
      call("saveWebConfig", port, Boolean(s.lan));
      s.port = port;
      s.url = `http://127.0.0.1:${port}/`;
      state = s;
      render();
      return;
    }
    const copyBtn = target.closest("[data-web-copy]");
    if (copyBtn) {
      const s = loadState() || {};
      const key = copyBtn.dataset.webCopy;
      const port = Number(s.port) || 18766;
      haptic("tick");
      if (key === "lan") copyText(s.lan_url || "");
      else if (key === "forward") copyText(`adb forward tcp:${port} tcp:${port}`);
      else copyText(s.url || `http://127.0.0.1:${port}/`);
    }
  }

  function init() {
    const dialog = $("web-dialog");
    if (!dialog) return;
    $("web-service-settings")?.addEventListener("click", openDialog);
    $("web-close")?.addEventListener("click", closeDialog);
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeDialog();
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) closeDialog();
    });
    dialog.addEventListener("close", () => {
      stopPolling();
      pendingToggle = null;
      window.__syncNativeBackState?.();
    });
    dialog.nextElementSibling?.addEventListener("click", closeDialog);
    $("web-content")?.addEventListener("click", onContentClick);
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
