/* Health Connect 写入面板（更多 → Health Connect）。
   原生层：window.__panelNative 的 hc* 方法；事件由 window.__onHcEvent 推送。 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);
  let state = { status: "unavailable", enabled: [], granted: [], auto: true, busy: false, lastWriteAt: 0, lastSummary: "", lastError: null, types: [] };
  let dialogOpen = false;

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function fmtTime(ts) {
    const n = Number(ts);
    if (!n) return "";
    const d = new Date(n);
    const now = new Date();
    const pad = (v) => String(v).padStart(2, "0");
    const hm = `${pad(d.getHours())}:${pad(d.getMinutes())}`;
    return d.toDateString() === now.toDateString() ? hm : `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${hm}`;
  }

  function showToast(msg) {
    const el = $("toast");
    if (!el) return;
    el.textContent = msg;
    el.classList.remove("hidden");
    clearTimeout(showToast.timer);
    showToast.timer = setTimeout(() => el.classList.add("hidden"), 2400);
  }

  function haptic(kind = "tick") {
    fetch(`/api/v1/local/haptic?kind=${encodeURIComponent(kind)}`, { method: "POST" }).catch(() => {});
  }

  function syncBack() {
    window.__syncNativeBackState?.();
  }

  function nativeApi() {
    const api = window.__panelNative;
    return api && typeof api.hcState === "function" ? api : null;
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

  function mergeState(next) {
    if (!next || typeof next !== "object") return;
    state = {
      status: next.status || "unavailable",
      enabled: Array.isArray(next.enabled) ? next.enabled : [],
      granted: Array.isArray(next.granted) ? next.granted : [],
      auto: Boolean(next.auto),
      busy: Boolean(next.busy),
      lastWriteAt: Number(next.lastWriteAt) || 0,
      lastSummary: next.lastSummary || "",
      lastError: next.lastError || null,
      types: Array.isArray(next.types) ? next.types.filter((t) => t && typeof t.id === "string") : [],
    };
  }

  function loadState() {
    const next = call("hcState");
    if (!next) return false;
    mergeState(next);
    return true;
  }

  function statusLabel(status) {
    if (status === "available") return "可用";
    if (status === "update_required") return "需要更新 Health Connect";
    return "不可用";
  }

  function statusHint(status) {
    if (status === "available") return "Health Connect 可用";
    if (status === "update_required") return "请先在应用商店更新 Health Connect 后再使用";
    return "此设备不支持 Health Connect，或尚未安装 Health Connect";
  }

  function render() {
    const box = $("hc-content");
    if (!box) return;
    if (!nativeApi()) {
      box.innerHTML = '<div class="ai-settings-note">Health Connect 需要在 Health Panel App 内使用。</div>';
      return;
    }
    const available = state.status === "available";
    const types = state.types;
    const enabledTypes = types.filter((t) => state.enabled.includes(t.id));
    const grantedEnabled = enabledTypes.filter((t) => state.granted.includes(t.id));
    const missing = enabledTypes.length - grantedEnabled.length;
    const canWrite = available && grantedEnabled.length > 0 && !state.busy;
    const statusColor = available ? "var(--apple-green)" : "var(--apple-orange)";
    box.innerHTML = `
      <div class="ai-settings-card">
        <div class="ai-settings-row">
          <div>
            <div class="row-title" style="display:flex;align-items:center;gap:6px">Health Connect
              <span class="ai-active-tag" style="color:${statusColor};background:color-mix(in srgb, ${statusColor} 15%, transparent)">${escapeHtml(statusLabel(state.status))}</span>
            </div>
            <div class="row-sub">${escapeHtml(statusHint(state.status))}${available ? ` · 已授权 ${grantedEnabled.length} / ${enabledTypes.length} 类` : ""}</div>
          </div>
        </div>
        <div class="row-sub">把本机健康数据写入 Android Health Connect，供你授权的其他健康应用读取。数据只在本机流转。</div>
        <div class="ai-settings-row">
          <div>
            <div>同步后自动写入</div>
            <div class="row-sub">每次同步到新数据后增量写入；已写入的记录按版本号更新，不会重复</div>
          </div>
          <button type="button" class="ios-switch-btn" role="switch" aria-checked="${state.auto ? "true" : "false"}" aria-label="同步后自动写入" data-hc-auto ${available ? "" : "disabled"}><span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span></button>
        </div>
        ${available && missing > 0 ? `<button type="button" class="ai-btn ai-btn-primary" data-hc-action="grant">授权写入权限（${missing} 类待授权）</button>` : ""}
        <div class="ai-insight-actions">
          <button type="button" class="ai-btn ai-btn-primary" data-hc-action="write" ${canWrite ? "" : "disabled"}>${state.busy ? "正在写入…" : "立即写入"}</button>
          <button type="button" class="ai-btn ai-btn-secondary" data-hc-action="rewrite" ${canWrite ? "" : "disabled"}>重新写入全部</button>
        </div>
        ${state.busy ? '<div class="ai-thinking-row"><span class="ai-spinner" aria-hidden="true"></span><span>正在写入 Health Connect…</span></div>' : ""}
        ${state.lastSummary || state.lastWriteAt ? `<div class="ai-card-meta">上次写入：${escapeHtml(state.lastSummary || "—")}${state.lastWriteAt ? " · " + escapeHtml(fmtTime(state.lastWriteAt)) : ""}</div>` : ""}
        ${state.lastError ? `<div class="ai-form-error">${escapeHtml(state.lastError)}</div>` : ""}
      </div>
      <div class="ai-settings-section-title">写入的数据类型</div>
      <div class="ai-settings-card">
        ${types.map((t) => {
          const on = state.enabled.includes(t.id);
          const granted = state.granted.includes(t.id);
          return `<div class="ai-settings-row">
            <div>
              <div>${escapeHtml(t.title)}</div>
              <div class="row-sub">${on ? (granted ? "已授权" : "未授权 · 写入前需要授权") : "不写入"}</div>
            </div>
            <button type="button" class="ios-switch-btn" role="switch" aria-checked="${on ? "true" : "false"}" aria-label="${escapeHtml(t.title)}" data-hc-type="${escapeHtml(t.id)}" ${available ? "" : "disabled"}><span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span></button>
          </div>`;
        }).join("")}
      </div>
      <div class="ai-settings-note">写入只针对你在此开启并已授权的数据类型，且只写入本应用自己产生的记录。可以在系统 Health Connect 中随时撤销授权；「重新写入全部」会先删除本应用之前写入的记录，再用本机现有数据完整重写。数据格式按 Health Connect 的对应记录类型映射。</div>
    `;
  }

  function openDialog() {
    const dialog = $("hc-dialog");
    if (!dialog) return;
    loadState();
    render();
    dialogOpen = true;
    if (!dialog.open) {
      dialog.showModal();
      syncBack();
    }
  }

  async function closeDialog() {
    const dialog = $("hc-dialog");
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
    dialogOpen = false;
    syncBack();
  }

  function saveConfig(patch) {
    const payload = {
      enabled: patch.enabled != null ? patch.enabled : state.enabled,
      auto: patch.auto != null ? patch.auto : state.auto,
    };
    const res = call("hcSaveConfig", JSON.stringify(payload));
    if (res && res.ok) {
      if (res.state) mergeState(res.state);
      else mergeState({ ...state, ...payload });
    } else {
      showToast((res && res.error) || "保存失败");
      loadState();
    }
    render();
  }

  function handleEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    if (ev.type === "started") {
      state = { ...state, busy: true, lastError: null };
      if (dialogOpen) render();
    } else if (ev.type === "state" && ev.state) {
      mergeState(ev.state);
      if (dialogOpen) render();
    } else if (ev.type === "done") {
      if (ev.state) mergeState(ev.state);
      state = { ...state, busy: false };
      if (ev.ok) {
        const summary = ev.summary || "写入完成";
        if (ev.counts && typeof ev.counts === "object") {
          // keep the compact summary from the native layer
        }
        showToast(summary);
      } else {
        showToast(ev.error || "写入失败");
      }
      if (dialogOpen) render();
    }
  }

  function onContentClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    if (target.closest("[data-hc-auto]")) {
      haptic("tick");
      saveConfig({ auto: !state.auto });
      return;
    }
    const typeBtn = target.closest("[data-hc-type]");
    if (typeBtn) {
      const id = typeBtn.dataset.hcType;
      const next = state.enabled.includes(id) ? state.enabled.filter((x) => x !== id) : [...state.enabled, id];
      haptic("tick");
      saveConfig({ enabled: next });
      return;
    }
    const action = target.closest("[data-hc-action]");
    if (action) {
      const kind = action.dataset.hcAction;
      if (kind === "grant") {
        haptic("tick");
        const res = call("hcRequestPermissions");
        if (!res || !res.ok) showToast((res && res.error) || "无法请求权限");
      } else if (kind === "write" || kind === "rewrite") {
        if (state.busy) return;
        haptic("tick");
        const res = call("hcWrite", kind === "rewrite" ? "all" : "incremental");
        if (!res || !res.ok) {
          showToast((res && res.error) || "无法写入");
          return;
        }
        state = { ...state, busy: true, lastError: null };
        render();
      }
    }
  }

  function bindEvents() {
    $("health-connect-settings")?.addEventListener("click", openDialog);
    const dialog = $("hc-dialog");
    if (dialog) {
      $("hc-close")?.addEventListener("click", closeDialog);
      dialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        closeDialog();
      });
      dialog.addEventListener("click", (event) => {
        if (event.target === dialog) closeDialog();
      });
      dialog.addEventListener("close", () => {
        dialogOpen = false;
        syncBack();
      });
      $("hc-content")?.addEventListener("click", onContentClick);
    }
    dialog?.nextElementSibling?.addEventListener("click", closeDialog);
  }

  function init() {
    bindEvents();
    window.__onHcEvent = handleEvent;
    loadState();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
