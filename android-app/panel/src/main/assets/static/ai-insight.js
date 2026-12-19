/* AI 解读模块：摘要页卡片、全屏对话面板（可调用本机只读 MCP 工具）、服务商设置与隐私授权。
   与原生层通过 window.__panelNative 的 ai* 桥接方法通信，事件由 window.__onAiEvent 推送。
   数据全部来自原生层与 SharedPreferences，本文件不保存任何 API Key。 */
(() => {
  "use strict";

  const AI_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 3l1.9 5.4L19.5 10l-5.6 1.6L12 17l-1.9-5.4L4.5 10l5.6-1.6z"/><path d="M19 15.5l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8z"/></svg>';
  const CHECK_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="5 13 10 18 19 7"/></svg>';
  const WARN_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4.5l8.5 14.5h-17z"/><path d="M12 10v4"/><circle cx="12" cy="16.6" r="0.6" fill="currentColor" stroke="none"/></svg>';
  const ALERT_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 7.5v5.5"/><circle cx="12" cy="16.2" r="0.7" fill="currentColor" stroke="none"/></svg>';
  const INFO_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="7.8" r="0.7" fill="currentColor" stroke="none"/></svg>';
  const TOOL_ICON = '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L4 17v3h3l5.3-5.3a4 4 0 0 0 5.4-5.4l-2.6 2.6-2-2z"/></svg>';

  const STATUS_META = {
    good: { color: "var(--apple-green)", bg: "rgba(40,205,65,0.15)", icon: CHECK_ICON },
    warn: { color: "var(--apple-orange)", bg: "rgba(255,149,0,0.16)", icon: WARN_ICON },
    alert: { color: "var(--apple-red)", bg: "rgba(255,45,85,0.14)", icon: ALERT_ICON },
    info: { color: "var(--apple-blue)", bg: "rgba(0,122,255,0.14)", icon: INFO_ICON },
  };
  const TOOL_LABELS = {
    get_health_overview: "健康概览",
    get_daily_summary: "每日摘要",
    get_day_detail: "单日详情",
    get_metric_detail: "指标详情",
    list_workouts: "训练记录",
    get_workout_detail: "训练详情",
    get_sleep_sessions: "睡眠记录",
    get_ecg_records: "心电图记录",
    get_pro_insights: "专业洞察",
  };
  const SUGGESTIONS = ["最近睡眠质量怎么样？", "我最近的训练负荷合理吗？", "静息心率和 HRV 趋势如何？"];

  const $ = (id) => document.getElementById(id);

  let state = { providers: [], activeId: null, consent: false, autoUpdate: false, busy: false, insight: null, transcript: [], presets: [] };
  const ui = {
    pending: null,
    testRequests: {},
    testResults: {},
    settingsView: "list",
    editing: null,
    draft: null,
    consentRetry: null,
    confirmAction: null,
  };

  // -------------------------------------------------------------------------
  // Small helpers
  // -------------------------------------------------------------------------

  function escapeHtml(value) {
    return String(value == null ? "" : value).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  }

  function renderMarkdown(text) {
    const source = String(text == null ? "" : text).replace(/\r\n?/g, "\n");
    const lines = source.split("\n");
    const out = [];
    let list = null;
    const closeList = () => {
      if (list) {
        out.push(`</${list}>`);
        list = null;
      }
    };
    const inline = (escaped) =>
      escaped
        .replace(/`([^`]+)`/g, "<code>$1</code>")
        .replace(/\*\*([^*]+)\*\*/g, "<strong>$1</strong>")
        .replace(/(^|[^*])\*([^*\n]+)\*/g, "$1<em>$2</em>");
    for (const raw of lines) {
      const line = raw.replace(/\s+$/, "");
      const heading = line.match(/^\s*(#{1,4})\s+(.*)$/);
      const bullet = line.match(/^\s*[-*•]\s+(.*)$/);
      const numbered = line.match(/^\s*\d+[.、)]\s+(.*)$/);
      if (heading) {
        closeList();
        const level = Math.min(4, heading[1].length) + 2;
        out.push(`<h${level} class="ai-md-h">${inline(escapeHtml(heading[2]))}</h${level}>`);
      } else if (bullet) {
        if (list !== "ul") {
          closeList();
          out.push('<ul class="ai-md-list">');
          list = "ul";
        }
        out.push(`<li>${inline(escapeHtml(bullet[1]))}</li>`);
      } else if (numbered) {
        if (list !== "ol") {
          closeList();
          out.push('<ol class="ai-md-list">');
          list = "ol";
        }
        out.push(`<li>${inline(escapeHtml(numbered[1]))}</li>`);
      } else if (!line.trim()) {
        closeList();
      } else {
        closeList();
        out.push(`<p class="ai-md-p">${inline(escapeHtml(line))}</p>`);
      }
    }
    closeList();
    return out.join("");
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

  function shortUrl(url) {
    return String(url || "").replace(/^https?:\/\//, "").replace(/\/$/, "");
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

  // -------------------------------------------------------------------------
  // Native bridge
  // -------------------------------------------------------------------------

  function nativeApi() {
    const api = window.__panelNative;
    return api && typeof api.aiState === "function" ? api : null;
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

  function loadState() {
    const next = call("aiState");
    if (!next || typeof next !== "object") return false;
    state = {
      providers: Array.isArray(next.providers) ? next.providers : [],
      activeId: next.activeId ?? null,
      consent: Boolean(next.consent),
      autoUpdate: Boolean(next.autoUpdate),
      busy: Boolean(next.busy),
      insight: next.insight && typeof next.insight === "object" ? next.insight : null,
      transcript: Array.isArray(next.transcript) ? next.transcript : [],
      presets: Array.isArray(next.presets) ? next.presets : state.presets,
    };
    return true;
  }

  function activeProvider() {
    const list = state.providers;
    return list.find((p) => p.id === state.activeId) || list[0] || null;
  }

  function providerById(id) {
    return state.providers.find((p) => p.id === id) || null;
  }

  // -------------------------------------------------------------------------
  // Summary card
  // -------------------------------------------------------------------------

  function renderBadges(statuses) {
    if (!Array.isArray(statuses) || !statuses.length) return "";
    return statuses
      .slice(0, 6)
      .map((s) => {
        const meta = STATUS_META[s && s.level] || STATUS_META.info;
        return `<span class="ai-status-badge" style="color:${meta.color};background:${meta.bg}" title="${escapeHtml((s && s.label) || "")}">${meta.icon}<span>${escapeHtml((s && s.label) || "")}</span></span>`;
      })
      .join("");
  }

  function progressText() {
    const p = ui.pending;
    if (!p) return "";
    const lastTool = p.tools.length ? p.tools[p.tools.length - 1] : null;
    if (lastTool && (lastTool.ok === null || lastTool.ok === undefined)) {
      return `正在查询${TOOL_LABELS[lastTool.name] || "健康数据"}…`;
    }
    if (p.status === "calling_tool") return "正在查询本机健康数据…";
    return p.mode === "insight" ? "正在分析你的健康数据…" : "正在思考…";
  }

  function renderCard() {
    const card = $("summary-ai-card");
    if (!card) return;
    const insight = state.insight;
    const provider = activeProvider();
    const pendingInsight = ui.pending && ui.pending.mode === "insight";
    const hasBridge = Boolean(nativeApi());
    let bodyHtml;
    let badgesHtml = "";
    let metaHtml = "";
    let openLabel = "展开对话 ›";
    if (!hasBridge) {
      bodyHtml = '<div class="ai-card-empty">AI 解读需要在 Health Panel App 内使用。</div>';
      metaHtml = '<span class="ai-card-meta">未连接</span>';
      openLabel = "";
    } else if (pendingInsight) {
      bodyHtml = `<div class="ai-card-progress"><span class="ai-spinner" aria-hidden="true"></span><span>${escapeHtml(progressText())}</span></div>`;
      metaHtml = '<span class="ai-card-meta">正在生成解读…</span>';
    } else if (insight) {
      badgesHtml = renderBadges(insight.statuses);
      bodyHtml = `<div class="ai-card-summary">${escapeHtml(insight.summary || "")}</div>`;
      const meta = [insight.provider, insight.model].filter(Boolean).map(escapeHtml).join(" · ");
      metaHtml = `<span class="ai-card-meta">更新于 ${escapeHtml(fmtTime(insight.updatedAt))}${meta ? " · " + meta : ""}</span>`;
    } else if (provider) {
      bodyHtml = `<div class="ai-card-empty">${escapeHtml(
        state.consent
          ? "还没有生成今日解读。点按展开，AI 会结合本机健康数据给出解读与建议。"
          : "展开后点击「生成今日解读」，同意授权后即可获得基于本机健康数据的解读。"
      )}</div>`;
      metaHtml = `<span class="ai-card-meta">${escapeHtml(provider.name)}${provider.model ? " · " + escapeHtml(provider.model) : ""}</span>`;
    } else {
      bodyHtml = '<div class="ai-card-empty">尚未配置 AI 服务商。点按选择主流服务商或自定义接口，即可生成健康解读。</div>';
      metaHtml = '<span class="ai-card-meta">未配置</span>';
      openLabel = "去设置 ›";
    }
    card.innerHTML = `
      <div class="ai-card-head">
        <div class="ai-card-title"><span class="ai-card-icon" aria-hidden="true">${AI_ICON}</span><span>AI 解读</span></div>
        <div class="ai-card-badges">${badgesHtml}</div>
      </div>
      ${bodyHtml}
      <div class="ai-card-foot">${metaHtml}<span class="ai-card-open">${openLabel}</span></div>
    `;
  }

  // -------------------------------------------------------------------------
  // Full-screen panel
  // -------------------------------------------------------------------------

  function toolChipsHtml(tools) {
    if (!Array.isArray(tools) || !tools.length) return "";
    return `<div class="ai-tool-chips">${tools
      .map((t) => {
        const label = TOOL_LABELS[t.name] || t.name;
        const running = t.ok === null || t.ok === undefined;
        const cls = running ? "is-running" : t.ok ? "" : "is-error";
        const icon = running ? '<span class="ai-spinner" style="width:10px;height:10px;border-width:1.5px"></span>' : TOOL_ICON;
        return `<span class="ai-tool-chip ${cls}">${icon}${escapeHtml(label)}${cls === "is-error" ? " · 失败" : ""}</span>`;
      })
      .join("")}</div>`;
  }

  function statusRowHtml() {
    if (!ui.pending) return "";
    return `<div class="ai-thinking-row"><span class="ai-spinner" aria-hidden="true"></span><span>${escapeHtml(progressText())}</span></div>`;
  }

  function renderInsightBlock() {
    const box = $("ai-panel-insight");
    if (!box) return;
    if (!nativeApi()) {
      box.innerHTML = '<div class="card ai-section-card"><div class="ai-card-empty">AI 解读需要在 Health Panel App 内使用。</div></div>';
      return;
    }
    const insight = state.insight;
    const p = ui.pending;
    if (p && p.mode === "insight") {
      box.innerHTML = `<div class="card ai-section-card">
        <div class="ai-section-title-row"><div class="ai-section-heading"><span class="ai-card-icon">${AI_ICON}</span>今日解读</div></div>
        <div class="ai-thinking-row"><span class="ai-spinner" aria-hidden="true"></span><span>${escapeHtml(progressText())}</span></div>
        ${toolChipsHtml(p.tools)}
      </div>`;
      return;
    }
    if (insight) {
      const meta = [insight.provider, insight.model].filter(Boolean).map(escapeHtml).join(" · ");
      box.innerHTML = `<div class="card ai-section-card">
        <div class="ai-section-title-row">
          <div class="ai-section-heading"><span class="ai-card-icon">${AI_ICON}</span>今日解读</div>
          <div class="ai-card-badges">${renderBadges(insight.statuses)}</div>
        </div>
        <div class="ai-insight-detail">${renderMarkdown(insight.detail || insight.summary || "")}</div>
        <div class="ai-card-foot">
          <span class="ai-card-meta">更新于 ${escapeHtml(fmtTime(insight.updatedAt))}${meta ? " · " + meta : ""}</span>
          <div class="ai-insight-actions"><button type="button" class="ai-btn ai-btn-secondary" data-ai-action="regenerate" ${ui.pending ? "disabled" : ""}>重新生成</button></div>
        </div>
      </div>`;
      return;
    }
    const provider = activeProvider();
    const message = !provider
      ? "还没有配置 AI 服务商。前往设置选择 DeepSeek、通义千问、智谱 GLM、Kimi、OpenAI 等，或添加自定义 OpenAI 兼容接口。"
      : state.consent
        ? "还没有生成今日解读。AI 会读取本机健康摘要（近 30 天概览与专业洞察），给出睡眠、恢复和训练负荷方面的解读。"
        : "生成解读前需要你同意：AI 解读会把健康数据发送给你选择的服务商。";
    box.innerHTML = `<div class="card ai-section-card">
      <div class="ai-section-title-row"><div class="ai-section-heading"><span class="ai-card-icon">${AI_ICON}</span>今日解读</div></div>
      <div class="ai-card-empty">${escapeHtml(message)}</div>
      <div class="ai-insight-actions">
        ${provider
          ? `<button type="button" class="ai-btn ai-btn-primary" data-ai-action="generate" ${ui.pending ? "disabled" : ""}>生成今日解读</button>`
          : `<button type="button" class="ai-btn ai-btn-primary" data-ai-action="settings">添加 AI 服务商</button>`}
      </div>
    </div>`;
  }

  function renderChat() {
    const box = $("ai-chat-messages");
    if (!box) return;
    const p = ui.pending;
    const parts = [];
    for (const m of state.transcript) {
      if (!m || typeof m !== "object") continue;
      if (m.role === "user") {
        parts.push(`<div class="ai-msg ai-msg-user"><div class="ai-bubble ai-bubble-user">${escapeHtml(m.text || "")}</div></div>`);
      } else if (m.role === "assistant") {
        parts.push(
          `<div class="ai-msg ai-msg-assistant"><div class="card ai-bubble ai-bubble-assistant"><div class="ai-bubble-text">${renderMarkdown(m.text || "")}</div>${toolChipsHtml(m.tools)}</div></div>`
        );
      }
    }
    if (p && p.mode === "chat") {
      parts.push(`<div class="ai-msg ai-msg-user"><div class="ai-bubble ai-bubble-user">${escapeHtml(p.userText)}</div></div>`);
      parts.push(`<div class="ai-msg ai-msg-assistant"><div class="card ai-bubble ai-bubble-assistant">
        <div class="ai-bubble-text is-streaming${p.streamText ? "" : " hidden"}" id="ai-streaming-text">${escapeHtml(p.streamText || "")}</div>
        <div id="ai-streaming-status">${statusRowHtml()}</div>
        ${toolChipsHtml(p.tools)}
      </div></div>`);
    }
    if (!parts.length) {
      parts.push(`<div class="ai-suggestions">${SUGGESTIONS.map((s) => `<button type="button" class="ai-suggest-chip" data-ai-suggest="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join("")}</div>`);
    }
    box.innerHTML = parts.join("");
    updateComposer();
  }

  function renderPanel() {
    const dialog = $("ai-panel-dialog");
    if (!dialog) return;
    const chip = $("ai-panel-provider-chip");
    const provider = activeProvider();
    if (chip) chip.textContent = provider ? `当前 · ${provider.name}${provider.model ? " / " + provider.model : ""}` : "未配置服务商";
    renderInsightBlock();
    renderChat();
  }

  function updateStreamingBubble() {
    const p = ui.pending;
    if (!p || p.mode !== "chat") return;
    const scroll = $("ai-panel-scroll");
    const stick = scroll ? scroll.scrollHeight - scroll.scrollTop - scroll.clientHeight < 180 : false;
    const textEl = $("ai-streaming-text");
    if (textEl) {
      textEl.textContent = p.streamText;
      textEl.classList.toggle("hidden", !p.streamText);
    } else {
      renderChat();
    }
    const statusEl = $("ai-streaming-status");
    if (statusEl) statusEl.innerHTML = statusRowHtml();
    if (stick && scroll) scroll.scrollTop = scroll.scrollHeight;
  }

  function updateComposer() {
    const send = $("ai-chat-send");
    const input = $("ai-chat-input");
    if (!send || !input) return;
    if (ui.pending) {
      send.textContent = "停止";
      send.classList.add("is-stop");
      send.disabled = false;
    } else {
      send.textContent = "发送";
      send.classList.remove("is-stop");
      send.disabled = !nativeApi() || !input.value.trim();
    }
  }

  function scrollPanelToBottom() {
    const scroll = $("ai-panel-scroll");
    if (scroll) scroll.scrollTop = scroll.scrollHeight;
  }

  function openPanel() {
    const dialog = $("ai-panel-dialog");
    if (!dialog) return;
    closeModal($("ai-settings-dialog"), ".glass-modal-surface");
    loadState();
    if (!dialog.open) {
      $("app-shell")?.classList.add("ai-panel-open");
      dialog.showModal();
      syncBack();
    }
    renderPanel();
    requestAnimationFrame(scrollPanelToBottom);
  }

  async function closePanel() {
    const dialog = $("ai-panel-dialog");
    if (!dialog || !dialog.open || dialog.classList.contains("is-closing")) return;
    dialog.classList.add("is-closing");
    const shell = dialog.querySelector(".ai-panel-shell");
    if (shell && !matchMedia("(prefers-reduced-motion: reduce)").matches && shell.animate) {
      const animation = shell.animate(
        [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(14px) scale(.985)" }],
        { duration: 200, easing: "ease-in", fill: "forwards" }
      );
      await animation.finished.catch(() => {});
      animation.cancel();
    }
    dialog.classList.remove("is-closing");
    dialog.close();
    $("app-shell")?.classList.remove("ai-panel-open");
    syncBack();
  }

  // -------------------------------------------------------------------------
  // Starting runs, consent
  // -------------------------------------------------------------------------

  function handleStartFailure(error, retry) {
    if (error === "consent") {
      askConsent(retry);
      return;
    }
    if (error === "provider") {
      showToast("请先添加 AI 服务商");
      openSettings("list");
      return;
    }
    if (error === "empty") {
      showToast("请输入要提问的内容");
      return;
    }
    showToast(nativeApi() ? "无法开始，请稍后重试" : "AI 解读需要在 Health Panel App 内使用");
  }

  function startInsight() {
    if (ui.pending) return;
    const res = call("aiStart", JSON.stringify({ mode: "insight" }));
    if (!res || !res.ok) {
      handleStartFailure(res && res.error, startInsight);
      return;
    }
    ui.pending = { requestId: res.requestId, mode: "insight", tools: [], status: "thinking" };
    renderCard();
    if ($("ai-panel-dialog")?.open) renderPanel();
  }

  function sendChat(rawText) {
    const input = $("ai-chat-input");
    const text = String(rawText != null ? rawText : input ? input.value : "").trim();
    if (!text || ui.pending) return;
    const res = call("aiStart", JSON.stringify({ mode: "chat", text }));
    if (!res || !res.ok) {
      handleStartFailure(res && res.error, () => sendChat(text));
      return;
    }
    if (input) {
      input.value = "";
      resizeInput();
    }
    ui.pending = { requestId: res.requestId, mode: "chat", userText: text, streamText: "", tools: [], status: "thinking" };
    renderCard();
    renderPanel();
    requestAnimationFrame(scrollPanelToBottom);
  }

  function cancelPending() {
    call("aiCancel");
    ui.pending = null;
    renderCard();
    renderPanel();
  }

  function finishPending() {
    ui.pending = null;
  }

  function handleEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    if (ev.type === "test") {
      const id = ui.testRequests[ev.requestId];
      if (id) {
        delete ui.testRequests[ev.requestId];
        ui.testResults[id] = { ok: Boolean(ev.ok), message: ev.message || "", latencyMs: ev.latencyMs || 0, model: ev.model || "" };
        if ($("ai-settings-dialog")?.open) renderSettings();
      }
      return;
    }
    const p = ui.pending;
    if (!p || ev.requestId !== p.requestId) return;
    switch (ev.type) {
      case "status":
        p.status = ev.status || "thinking";
        renderCard();
        if ($("ai-panel-dialog")?.open) {
          if (p.mode === "insight") renderInsightBlock();
          else updateStreamingBubble();
        }
        break;
      case "tool_start":
        p.tools.push({ callId: ev.callId, name: ev.name, arguments: ev.arguments || {}, ok: null, ms: 0 });
        renderCard();
        if ($("ai-panel-dialog")?.open) renderPanel();
        break;
      case "tool_end": {
        const tool = p.tools.find((t) => t.callId === ev.callId);
        if (tool) {
          tool.ok = Boolean(ev.ok);
          tool.ms = ev.ms || 0;
        }
        if ($("ai-panel-dialog")?.open) renderPanel();
        break;
      }
      case "delta":
        if (p.mode === "chat") {
          p.streamText += ev.text || "";
          updateStreamingBubble();
        }
        break;
      case "reasoning":
        break;
      case "insight":
        if (ev.insight) state.insight = ev.insight;
        break;
      case "message":
        if (ev.message) state.transcript.push(ev.message);
        break;
      case "done":
        finishPending();
        loadState();
        renderCard();
        if ($("ai-panel-dialog")?.open) renderPanel();
        break;
      case "error":
        finishPending();
        if (ev.code !== "cancelled") showToast(ev.message || "请求失败");
        loadState();
        renderCard();
        if ($("ai-panel-dialog")?.open) renderPanel();
        break;
      default:
        break;
    }
  }

  function askConsent(retry) {
    const dialog = $("ai-consent-dialog");
    if (!dialog) return;
    ui.consentRetry = retry || null;
    const provider = activeProvider();
    const text = $("ai-consent-text");
    if (text) {
      text.textContent = provider
        ? `AI 解读会把本机的健康数据（如睡眠、心率、HRV、训练摘要）发送给你选择的服务商「${provider.name}」（${shortUrl(provider.baseUrl)}）进行处理，这些数据将离开本机。\n\n只有在你主动点击生成解读或提问时才会发送；你可以随时在「更多 → AI 解读」中撤回授权。`
        : "请先添加一个 AI 服务商，再启用 AI 解读。";
    }
    dialog.showModal();
    syncBack();
  }

  function agreeConsent() {
    call("aiSetConsent", true);
    loadState();
    closeModal($("ai-consent-dialog"), ".glass-modal-surface").then(() => {
      renderCard();
      if ($("ai-panel-dialog")?.open) renderPanel();
      const retry = ui.consentRetry;
      ui.consentRetry = null;
      if (retry) retry();
    });
  }

  // -------------------------------------------------------------------------
  // Modal helpers
  // -------------------------------------------------------------------------

  async function closeModal(dialog, surfaceSelector) {
    if (!dialog || !dialog.open || dialog.classList.contains("is-closing")) return;
    const reduced = matchMedia("(prefers-reduced-motion: reduce)").matches;
    const surface = dialog.querySelector(surfaceSelector);
    dialog.classList.add("is-closing");
    if (surface && !reduced && surface.animate) {
      const animation = surface.animate(
        [{ opacity: 1, transform: "none" }, { opacity: 0, transform: "translateY(10px) scale(.97)" }],
        { duration: 180, easing: "ease-in", fill: "forwards" }
      );
      await animation.finished.catch(() => {});
      animation.cancel();
    }
    dialog.classList.remove("is-closing");
    if (dialog.open) dialog.close();
    syncBack();
  }

  function openConfirm(title, message, confirmLabel, danger, action) {
    const dialog = $("ai-confirm-dialog");
    if (!dialog) return;
    $("ai-confirm-title").textContent = title;
    $("ai-confirm-text").textContent = message;
    const okBtn = $("ai-confirm-ok");
    okBtn.textContent = confirmLabel;
    okBtn.classList.toggle("ai-btn-danger", Boolean(danger));
    okBtn.classList.toggle("ai-btn-primary", !danger);
    ui.confirmAction = action;
    dialog.showModal();
    syncBack();
  }

  // -------------------------------------------------------------------------
  // Settings dialog
  // -------------------------------------------------------------------------

  function testResultHtml(id) {
    const r = ui.testResults[id];
    if (!r) return "";
    if (r.pending) return '<span class="ai-thinking-row" style="font-size:11.5px"><span class="ai-spinner" style="width:10px;height:10px;border-width:1.5px"></span>正在测试连接…</span>';
    if (r.ok) return `<span class="is-ok">连接正常 · ${escapeHtml(String(r.latencyMs))} ms${r.model ? " · " + escapeHtml(r.model) : ""}</span>`;
    return `<span class="is-error">${escapeHtml(r.message || "连接失败")}</span>`;
  }

  function providerRowHtml(p) {
    const active = p.id === state.activeId || (!state.activeId && state.providers[0] === p);
    const result = ui.testResults[p.id];
    const resultCls = result && !result.pending ? (result.ok ? " is-ok" : " is-error") : "";
    return `<div class="ai-provider-row">
      <div class="ai-provider-main">
        <div class="ai-provider-name">${escapeHtml(p.name)}${active ? '<span class="ai-active-tag">当前</span>' : ""}</div>
        <div class="ai-provider-sub">${escapeHtml(p.model || "未填写模型")} · ${escapeHtml(shortUrl(p.baseUrl))}${p.hasKey ? "" : " · 无密钥"}</div>
        <div class="ai-provider-test${resultCls}" id="ai-test-${escapeHtml(p.id)}">${testResultHtml(p.id)}</div>
      </div>
      <div class="ai-provider-actions">
        ${active ? "" : `<button class="text-link-btn" type="button" data-ai-provider-action="activate" data-id="${escapeHtml(p.id)}">设为当前</button>`}
        <button class="text-link-btn" type="button" data-ai-provider-action="test" data-id="${escapeHtml(p.id)}">测试</button>
        <button class="text-link-btn" type="button" data-ai-provider-action="edit" data-id="${escapeHtml(p.id)}">编辑</button>
        <button class="text-link-btn danger-text" type="button" data-ai-provider-action="delete" data-id="${escapeHtml(p.id)}">删除</button>
      </div>
    </div>`;
  }

  function renderSettings() {
    const box = $("ai-settings-content");
    const title = $("ai-settings-title");
    if (!box) return;
    loadState();
    if (!nativeApi()) {
      if (title) title.textContent = "AI 解读设置";
      box.innerHTML = '<div class="ai-settings-note">AI 解读需要在 Health Panel App 内使用。</div>';
      return;
    }
    if (ui.settingsView === "edit" && ui.draft) {
      renderProviderForm(box, title);
      return;
    }
    ui.settingsView = "list";
    if (title) title.textContent = "AI 解读设置";
    const providers = state.providers;
    box.innerHTML = `
      <div class="ai-settings-card">
        <div class="row-title">隐私与授权</div>
        <div class="row-sub">AI 解读会把本机健康数据发送给你选择的 AI 服务商。功能默认关闭，只有你同意并主动生成或提问时才会联网。</div>
        <div class="ai-settings-row">
          <span>允许 AI 解读发送健康数据</span>
          <button type="button" class="ios-switch-btn" role="switch" aria-checked="${state.consent ? "true" : "false"}" aria-label="允许 AI 解读发送健康数据" data-ai-setting="consent"><span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span></button>
        </div>
        <div class="ai-settings-row">
          <div>
            <div>数据更新后自动生成解读</div>
            <div class="row-sub">同步到新数据时自动刷新摘要页解读（最长每 30 分钟一次）</div>
          </div>
          <button type="button" class="ios-switch-btn" role="switch" aria-checked="${state.autoUpdate ? "true" : "false"}" aria-label="数据更新后自动生成解读" data-ai-setting="autoUpdate" ${state.consent ? "" : "disabled"}><span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span></button>
        </div>
      </div>

      <div class="ai-settings-section-title">AI 服务商</div>
      <div class="ai-settings-card" id="ai-provider-list">
        ${providers.length ? providers.map(providerRowHtml).join("") : '<div class="ai-settings-empty">还没有添加服务商。点击下方按钮，可选择主流服务商或自定义 OpenAI 兼容接口。</div>'}
      </div>
      <button type="button" class="ai-btn ai-btn-secondary" id="ai-add-provider">+ 添加服务商</button>

      <div class="ai-settings-actions">
        <button type="button" class="text-link-btn" id="ai-clear-insight">清除解读结果</button>
        <button type="button" class="text-link-btn" id="ai-clear-transcript">清除对话记录</button>
      </div>
      <div class="ai-settings-note">API Key 只保存在本机，由 Android Keystore 加密存储，不会出现在网页层或日志中。对话与解读记录同样只保存在本机。AI 生成内容仅供参考，不构成医疗建议。</div>
    `;
  }

  function renderProviderForm(box, title) {
    const draft = ui.draft;
    const presets = state.presets.length ? state.presets : [{ id: "custom", name: "自定义（OpenAI 兼容）", baseUrl: "", defaultModel: "", requiresKey: false, hint: "任意 OpenAI 兼容接口地址" }];
    const preset = presets.find((p) => p.id === draft.preset) || presets[presets.length - 1];
    const editing = Boolean(draft.id);
    if (title) title.textContent = editing ? "编辑服务商" : "添加服务商";
    const keyHint = preset.requiresKey === false
      ? "该服务商可留空 API Key。Key 仅保存在本机（Android Keystore 加密）。"
      : draft.hasKey
        ? "已保存 API Key，留空表示保持不变。Key 仅保存在本机（Android Keystore 加密）。"
        : "API Key 仅保存在本机（Android Keystore 加密），不会出现在网页层。";
    box.innerHTML = `
      <div class="ai-settings-card">
        <label class="ai-field">
          <span class="field-label">服务商类型</span>
          <select id="ai-form-preset" class="ios-input ai-select">
            ${presets.map((p) => `<option value="${escapeHtml(p.id)}" ${p.id === draft.preset ? "selected" : ""}>${escapeHtml(p.name)}</option>`).join("")}
          </select>
        </label>
        <div class="ai-field-hint" id="ai-form-preset-hint">${escapeHtml(preset.hint || "OpenAI 兼容接口（/chat/completions）")}</div>
        <label class="ai-field">
          <span class="field-label">名称</span>
          <input id="ai-form-name" class="ios-input" type="text" maxlength="40" autocomplete="off" placeholder="例如：我的 DeepSeek" value="${escapeHtml(draft.name || "")}">
        </label>
        <label class="ai-field">
          <span class="field-label">接口地址</span>
          <input id="ai-form-baseurl" class="ios-input" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://api.deepseek.com/v1" value="${escapeHtml(draft.baseUrl || "")}">
        </label>
        <div class="ai-field-hint">填写官方 Base URL 即可；未包含 /chat/completions 时会自动补全。</div>
        <label class="ai-field">
          <span class="field-label">模型</span>
          <input id="ai-form-model" class="ios-input" type="text" maxlength="80" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="模型名称" value="${escapeHtml(draft.model || "")}">
        </label>
        <label class="ai-field">
          <span class="field-label">API Key</span>
          <input id="ai-form-apikey" class="ios-input" type="password" autocomplete="off" placeholder="${draft.hasKey ? "已保存，留空保持不变" : (preset.requiresKey === false ? "本地服务可留空" : "sk-…")}">
        </label>
        <div class="ai-field-hint">${escapeHtml(keyHint)}</div>
        <div class="ai-form-error hidden" id="ai-form-error"></div>
      </div>
      <div class="ai-form-actions">
        <button type="button" class="ai-btn ai-btn-secondary" id="ai-form-cancel">取消</button>
        <button type="button" class="ai-btn ai-btn-primary" id="ai-form-save">保存</button>
      </div>
    `;
  }

  function openProviderForm(provider) {
    const presets = state.presets;
    if (!presets.length) {
      showToast("无法加载服务商预设");
      return;
    }
    const preset = provider ? presets.find((p) => p.id === provider.preset) || presets[presets.length - 1] : presets[0];
    ui.settingsView = "edit";
    ui.editing = provider || null;
    ui.draft = {
      id: provider ? provider.id : null,
      preset: preset.id,
      name: provider ? provider.name : preset.name,
      baseUrl: provider ? provider.baseUrl : preset.baseUrl,
      model: provider ? provider.model : preset.defaultModel || "",
      hasKey: provider ? Boolean(provider.hasKey) : false,
    };
    renderSettings();
  }

  function onPresetChanged(select) {
    const presets = state.presets;
    const next = presets.find((p) => p.id === select.value);
    const prev = presets.find((p) => p.id === (ui.draft && ui.draft.preset));
    if (!next || !ui.draft) return;
    const nameEl = $("ai-form-name");
    const urlEl = $("ai-form-baseurl");
    const modelEl = $("ai-form-model");
    if (nameEl && (!nameEl.value.trim() || (prev && nameEl.value.trim() === prev.name))) nameEl.value = next.name;
    if (urlEl && (!urlEl.value.trim() || (prev && urlEl.value.trim() === prev.baseUrl))) urlEl.value = next.baseUrl;
    if (modelEl && (!modelEl.value.trim() || (prev && modelEl.value.trim() === (prev.defaultModel || "")))) modelEl.value = next.defaultModel || "";
    ui.draft.preset = next.id;
    const hint = $("ai-form-preset-hint");
    if (hint) hint.textContent = next.hint || "OpenAI 兼容接口（/chat/completions）";
    const keyInput = $("ai-form-apikey");
    if (keyInput) {
      keyInput.placeholder = ui.draft.hasKey ? "已保存，留空保持不变" : next.requiresKey === false ? "本地服务可留空" : "sk-…";
    }
  }

  function saveProviderForm() {
    const preset = $("ai-form-preset")?.value || "custom";
    const name = $("ai-form-name")?.value.trim() || "";
    const baseUrl = $("ai-form-baseurl")?.value.trim() || "";
    const model = $("ai-form-model")?.value.trim() || "";
    const apiKey = $("ai-form-apikey")?.value.trim() || "";
    const errorEl = $("ai-form-error");
    if (!baseUrl) {
      if (errorEl) {
        errorEl.textContent = "请填写接口地址";
        errorEl.classList.remove("hidden");
      }
      return;
    }
    if (!model) {
      if (errorEl) {
        errorEl.textContent = "请填写模型名称";
        errorEl.classList.remove("hidden");
      }
      return;
    }
    const payload = { name: name || "AI 服务商", preset, baseUrl, model, apiKey };
    if (ui.draft && ui.draft.id) payload.id = ui.draft.id;
    const res = call("aiSaveProvider", JSON.stringify(payload));
    if (!res || !res.ok) {
      if (errorEl) {
        errorEl.textContent = (res && res.error) || "保存失败";
        errorEl.classList.remove("hidden");
      }
      return;
    }
    ui.settingsView = "list";
    ui.editing = null;
    ui.draft = null;
    loadState();
    renderSettings();
    renderCard();
    if ($("ai-panel-dialog")?.open) renderPanel();
    showToast("服务商已保存");
    haptic("confirm");
  }

  function openSettings(view) {
    const dialog = $("ai-settings-dialog");
    if (!dialog) return;
    ui.settingsView = view === "edit" ? ui.settingsView : "list";
    if (ui.settingsView === "edit" && !ui.draft) ui.settingsView = "list";
    loadState();
    renderSettings();
    if (!dialog.open) {
      dialog.showModal();
      syncBack();
    }
  }

  function onSettingsClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const setting = target.closest("[data-ai-setting]");
    if (setting) {
      const key = setting.dataset.aiSetting;
      if (key === "consent") {
        const next = !state.consent;
        call("aiSetConsent", next);
        if (!next) call("aiSetAutoUpdate", false);
        loadState();
        renderSettings();
        renderCard();
        if ($("ai-panel-dialog")?.open) renderPanel();
        haptic("tick");
      } else if (key === "autoUpdate") {
        if (!state.consent) return;
        call("aiSetAutoUpdate", !state.autoUpdate);
        loadState();
        renderSettings();
        haptic("tick");
      }
      return;
    }
    const action = target.closest("[data-ai-provider-action]");
    if (action) {
      const id = action.dataset.id;
      const provider = providerById(id);
      if (!provider) return;
      const kind = action.dataset.aiProviderAction;
      if (kind === "activate") {
        call("aiSetActive", id);
        loadState();
        renderSettings();
        renderCard();
        if ($("ai-panel-dialog")?.open) renderPanel();
        haptic("tick");
      } else if (kind === "test") {
        const res = call("aiTest", id);
        if (!res || !res.ok) {
          showToast((res && res.error) || "无法测试连接");
          return;
        }
        ui.testRequests[res.requestId] = id;
        ui.testResults[id] = { pending: true };
        renderSettings();
      } else if (kind === "edit") {
        openProviderForm(provider);
      } else if (kind === "delete") {
        openConfirm("删除服务商", `确定删除「${provider.name}」吗？已保存的 API Key 会一并清除。`, "删除", true, () => {
          call("aiDeleteProvider", id);
          delete ui.testResults[id];
          loadState();
          renderSettings();
          renderCard();
          if ($("ai-panel-dialog")?.open) renderPanel();
          showToast("已删除");
        });
      }
      return;
    }
    if (target.closest("#ai-add-provider")) {
      openProviderForm(null);
      return;
    }
    if (target.closest("#ai-clear-insight")) {
      call("aiClearInsight");
      loadState();
      renderCard();
      renderSettings();
      if ($("ai-panel-dialog")?.open) renderPanel();
      showToast("已清除解读结果");
      return;
    }
    if (target.closest("#ai-clear-transcript")) {
      call("aiClearTranscript");
      loadState();
      renderSettings();
      if ($("ai-panel-dialog")?.open) renderPanel();
      showToast("已清除对话记录");
      return;
    }
    if (target.closest("#ai-form-cancel")) {
      ui.settingsView = "list";
      ui.editing = null;
      ui.draft = null;
      renderSettings();
      return;
    }
    if (target.closest("#ai-form-save")) {
      saveProviderForm();
    }
  }

  function onSettingsChange(event) {
    const target = event.target;
    if (target instanceof Element && target.id === "ai-form-preset") onPresetChanged(target);
  }

  // -------------------------------------------------------------------------
  // Panel interactions
  // -------------------------------------------------------------------------

  function onPanelClick(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    const action = target.closest("[data-ai-action]");
    if (action) {
      const kind = action.dataset.aiAction;
      if (kind === "generate" || kind === "regenerate") {
        haptic("tick");
        startInsight();
      } else if (kind === "settings") {
        openSettings("list");
      }
      return;
    }
    const suggestion = target.closest("[data-ai-suggest]");
    if (suggestion) {
      haptic("tick");
      sendChat(suggestion.dataset.aiSuggest);
    }
  }

  function resizeInput() {
    const input = $("ai-chat-input");
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(120, Math.max(36, input.scrollHeight))}px`;
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  function bindEvents() {
    const card = $("summary-ai-card");
    if (card) {
      card.addEventListener("click", () => {
        haptic("tick");
        openPanel();
      });
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          openPanel();
        }
      });
    }

    const panel = $("ai-panel-dialog");
    if (panel) {
      $("ai-panel-back")?.addEventListener("click", closePanel);
      $("ai-panel-settings")?.addEventListener("click", () => openSettings("list"));
      panel.addEventListener("cancel", (event) => {
        event.preventDefault();
        closePanel();
      });
      panel.addEventListener("close", () => {
        $("app-shell")?.classList.remove("ai-panel-open");
        syncBack();
      });
      panel.addEventListener("click", onPanelClick);
      const send = $("ai-chat-send");
      const input = $("ai-chat-input");
      send?.addEventListener("click", () => {
        if (ui.pending) cancelPending();
        else sendChat();
      });
      input?.addEventListener("input", () => {
        resizeInput();
        updateComposer();
      });
      input?.addEventListener("keydown", (event) => {
        if (event.key === "Enter" && !event.shiftKey && !event.isComposing) {
          event.preventDefault();
          if (!ui.pending) sendChat();
        }
      });
    }

    const settings = $("ai-settings-dialog");
    if (settings) {
      $("ai-settings-done")?.addEventListener("click", () => closeModal(settings, ".glass-modal-surface"));
      settings.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (ui.settingsView === "edit") {
          ui.settingsView = "list";
          ui.editing = null;
          ui.draft = null;
          renderSettings();
        } else {
          closeModal(settings, ".glass-modal-surface");
        }
      });
      settings.addEventListener("click", (event) => {
        if (event.target === settings) closeModal(settings, ".glass-modal-surface");
      });
      settings.addEventListener("close", () => syncBack());
      $("ai-settings-content")?.addEventListener("click", onSettingsClick);
      $("ai-settings-content")?.addEventListener("change", onSettingsChange);
    }
    settings?.nextElementSibling?.addEventListener("click", () => {
      if (ui.settingsView === "edit") {
        ui.settingsView = "list";
        ui.editing = null;
        ui.draft = null;
        renderSettings();
      } else {
        closeModal(settings, ".glass-modal-surface");
      }
    });

    const consent = $("ai-consent-dialog");
    if (consent) {
      $("ai-consent-cancel")?.addEventListener("click", () => {
        ui.consentRetry = null;
        closeModal(consent, ".glass-modal-surface");
      });
      $("ai-consent-agree")?.addEventListener("click", agreeConsent);
      consent.addEventListener("cancel", (event) => {
        event.preventDefault();
        ui.consentRetry = null;
        closeModal(consent, ".glass-modal-surface");
      });
      consent.addEventListener("click", (event) => {
        if (event.target === consent) {
          ui.consentRetry = null;
          closeModal(consent, ".glass-modal-surface");
        }
      });
      consent.addEventListener("close", () => syncBack());
    }
    consent?.nextElementSibling?.addEventListener("click", () => {
      ui.consentRetry = null;
      closeModal(consent, ".glass-modal-surface");
    });

    const confirm = $("ai-confirm-dialog");
    if (confirm) {
      $("ai-confirm-cancel")?.addEventListener("click", () => closeModal(confirm, ".glass-modal-surface"));
      $("ai-confirm-ok")?.addEventListener("click", () => {
        const action = ui.confirmAction;
        ui.confirmAction = null;
        closeModal(confirm, ".glass-modal-surface").then(() => action?.());
      });
      confirm.addEventListener("cancel", (event) => {
        event.preventDefault();
        ui.confirmAction = null;
        closeModal(confirm, ".glass-modal-surface");
      });
      confirm.addEventListener("click", (event) => {
        if (event.target === confirm) closeModal(confirm, ".glass-modal-surface");
      });
      confirm.addEventListener("close", () => syncBack());
    }
    confirm?.nextElementSibling?.addEventListener("click", () => closeModal(confirm, ".glass-modal-surface"));

    $("ai-service-settings")?.addEventListener("click", () => openSettings("list"));
  }

  function init() {
    bindEvents();
    window.__onAiEvent = handleEvent;
    loadState();
    renderCard();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
