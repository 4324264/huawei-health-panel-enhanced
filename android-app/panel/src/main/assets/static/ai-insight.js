/* AI 解读模块：摘要页卡片、原生视图栈详情页（容器变换打开）、模型/思考模式控制、服务商设置与隐私授权。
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
  const CHEV_ICON = '<svg class="glass-select-chev" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>';

  const $ = (id) => document.getElementById(id);

  let state = { providers: [], activeId: null, consent: false, autoUpdate: false, busy: false, insight: null, transcript: [], presets: [] };
  const ui = {
    pending: null,
    testRequests: {},
    testResults: {},
    modelRequests: {},
    models: {},
    formModelRequestId: null,
    formModels: null,
    settingsView: "list",
    editing: null,
    draft: null,
    consentRetry: null,
    confirmAction: null,
    picker: null,
    pickerOpen: false,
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
    for (let index = 0; index < lines.length; index += 1) {
      const line = lines[index].replace(/\s+$/, "");
      if (line.includes("|") && index + 1 < lines.length && /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)+\|?\s*$/.test(lines[index + 1])) {
        closeList();
        const cells = (row) => row.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.trim());
        const header = cells(line);
        const body = [];
        index += 2;
        while (index < lines.length && lines[index].includes("|") && lines[index].trim()) {
          body.push(cells(lines[index]));
          index += 1;
        }
        index -= 1;
        out.push(
          `<div class="ai-md-table-wrap"><table class="ai-md-table"><thead><tr>${header.map((c) => `<th>${inline(escapeHtml(c))}</th>`).join("")}</tr></thead><tbody>${body
            .map((row) => `<tr>${row.map((c) => `<td>${inline(escapeHtml(c))}</td>`).join("")}</tr>`)
            .join("")}</tbody></table></div>`
        );
        continue;
      }
      if (/^\s*(-{3,}|\*{3,}|_{3,})\s*$/.test(line)) {
        closeList();
        out.push('<hr class="ai-md-hr">');
        continue;
      }
      const heading = line.match(/^\s*(#{1,6})\s+(.*)$/);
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
    const providers = Array.isArray(next.providers)
      ? next.providers.map((p) => ({
          id: p.id,
          name: p.name,
          preset: p.preset,
          baseUrl: p.baseUrl,
          model: p.model,
          hasKey: Boolean(p.hasKey),
          thinking: Boolean(p.thinking),
        }))
      : [];
    state = {
      providers,
      activeId: next.activeId ?? null,
      consent: Boolean(next.consent),
      autoUpdate: Boolean(next.autoUpdate),
      busy: Boolean(next.busy),
      insight: next.insight && typeof next.insight === "object" ? next.insight : null,
      transcript: Array.isArray(next.transcript) ? next.transcript : [],
      sessionId: next.sessionId ?? null,
      sessions: Array.isArray(next.sessions)
        ? next.sessions.map((s) => ({
            id: s.id,
            date: s.date,
            createdAt: Number(s.createdAt) || 0,
            updatedAt: Number(s.updatedAt) || 0,
            count: Number(s.count) || 0,
            preview: s.preview || "",
          }))
        : [],
      // Presets only carry the service type (name, base URL, key hint). Model lists always come from the cloud.
      presets: Array.isArray(next.presets) ? next.presets.filter((p) => p && typeof p === "object").map((p) => ({ ...p })) : state.presets,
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

  function presetOf(provider) {
    if (!provider) return null;
    return state.presets.find((p) => p.id === provider.preset) || null;
  }

  function thinkingHint(provider) {
    if (!provider) return "";
    switch (provider.preset) {
      case "deepseek":
      case "zhipu":
      case "kimi":
      case "doubao":
        return "开启后模型会先思考再作答（thinking.type）；部分模型始终思考或无法关闭";
      case "qwen":
      case "siliconflow":
        return "开启后模型会先思考再作答（enable_thinking）";
      case "openai":
        return "开启时附加 reasoning_effort=medium，请选择支持推理的模型";
      case "gemini":
      case "ollama":
        return "开启附加 reasoning_effort=medium，关闭附加 reasoning_effort=none";
      default:
        return "自定义接口不附加思考参数，以服务商实际支持为准";
    }
  }

  function isViewActive() {
    const view = $("ai-insight-view");
    return Boolean(view && (!view.classList.contains("hidden") || view.classList.contains("ct-sheet-layer")));
  }

  // -------------------------------------------------------------------------
  // Day-based conversation sessions
  // -------------------------------------------------------------------------

  function pad2(v) {
    return String(v).padStart(2, "0");
  }

  function dateKey(d) {
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function todayStr() {
    return dateKey(new Date());
  }

  function monthDay(dateStr) {
    const parts = String(dateStr || "").split("-").map(Number);
    return parts.length === 3 && parts[1] && parts[2] ? `${parts[1]}月${parts[2]}日` : String(dateStr || "");
  }

  function dateLabel(dateStr, withWeekday = true) {
    if (!dateStr) return "";
    const parts = String(dateStr).split("-").map(Number);
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return String(dateStr);
    const [y, m, d] = parts;
    const now = new Date();
    const today = dateKey(now);
    const yesterday = dateKey(new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1));
    let base;
    if (dateStr === today) base = "今天";
    else if (dateStr === yesterday) base = "昨天";
    else base = `${y !== now.getFullYear() ? y + "年" : ""}${m}月${d}日`;
    if (!withWeekday) return base;
    if (dateStr === today || dateStr === yesterday) return `${base} · ${monthDay(dateStr)}`;
    const weekday = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][new Date(y, m - 1, d).getDay()];
    return `${base} ${weekday}`;
  }

  function activeSession() {
    return state.sessions.find((s) => s.id === state.sessionId) || null;
  }

  function isHistoryView() {
    const session = activeSession();
    return Boolean(session && session.date !== todayStr());
  }

  function scrollToChat() {
    const head = document.querySelector(".ai-chat-section-head");
    if (!head) return;
    const top = head.getBoundingClientRect().top + window.scrollY - 72;
    window.scrollTo({ top: Math.max(0, top), behavior: "instant" });
  }

  function composerBoxEl() {
    return $("ai-view-body")?.querySelector(".ai-composer-box:not(.hidden)") || $("ai-view-body")?.querySelector(".ai-history-composer:not(.hidden)") || null;
  }

  function isNearLatest() {
    const foot = document.querySelector("#ai-view-body .ai-chat-footnote");
    const composer = composerBoxEl();
    if (!foot || !composer) return window.innerHeight + window.scrollY >= document.documentElement.scrollHeight - 180;
    return composer.getBoundingClientRect().top - foot.getBoundingClientRect().bottom <= 110;
  }

  /** Scrolls so the end of the latest answer sits just above the floating composer (about five characters of gap). */
  function scrollToLatest(force = false) {
    const foot = document.querySelector("#ai-view-body .ai-chat-footnote");
    const messages = $("ai-chat-messages");
    if (!foot || !messages) return;
    if ($("ai-insight-view")?.classList.contains("hidden")) return;
    const composer = composerBoxEl();
    if (!composer) return;
    const maxScroll = Math.max(0, document.documentElement.scrollHeight - window.innerHeight);
    const target = Math.round(window.scrollY + foot.getBoundingClientRect().bottom - composer.getBoundingClientRect().top + 46);
    const clamped = Math.max(0, Math.min(maxScroll, target));
    if (force || Math.abs(clamped - window.scrollY) > 1) window.scrollTo({ top: clamped, behavior: "instant" });
  }

  // -------------------------------------------------------------------------
  // Summary card
  // -------------------------------------------------------------------------

  function renderBadges(statuses, limit = 6) {
    if (!Array.isArray(statuses) || !statuses.length) return "";
    return statuses
      .slice(0, limit)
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
    if (p.reasoning) return p.mode === "insight" ? "正在思考并分析你的健康数据…" : "正在思考…";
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
    let rightHtml = '<span class="hero-meta-date">展开 ›</span>';
    let footHtml = "";
    if (!hasBridge) {
      bodyHtml = '<div class="ai-card-empty">AI 解读需要在 Health Panel App 内使用。</div>';
      rightHtml = "";
    } else if (pendingInsight) {
      bodyHtml = `<div class="ai-card-progress"><span class="ai-spinner" aria-hidden="true"></span><span>${escapeHtml(progressText())}</span></div>`;
      footHtml = '<span class="ai-card-meta">正在生成解读…</span>';
    } else if (insight) {
      bodyHtml = `<div class="ai-card-summary">${escapeHtml(insight.summary || "")}</div>`;
      const badges = renderBadges(insight.statuses, 4);
      if (badges) rightHtml = `<div class="ai-card-badges">${badges}</div>`;
      const meta = [insight.provider, insight.model].filter(Boolean).map(escapeHtml).join(" · ");
      footHtml = `<span class="ai-card-meta">更新于 ${escapeHtml(fmtTime(insight.updatedAt))}${meta ? " · " + meta : ""}</span><span class="ai-card-open">查看与对话 ›</span>`;
    } else if (provider) {
      bodyHtml = `<div class="ai-card-empty">${escapeHtml(state.consent ? "还没有生成今日解读，点按查看或生成。" : "点按展开，同意授权后生成基于本机健康数据的解读。")}</div>`;
      footHtml = `<span class="ai-card-meta">${escapeHtml(provider.name)}${provider.model ? " · " + escapeHtml(provider.model) : ""}</span>`;
    } else {
      bodyHtml = '<div class="ai-card-empty">尚未配置 AI 服务商，点按选择主流服务商或自定义接口。</div>';
      rightHtml = '<span class="hero-meta-date">去设置 ›</span>';
    }
    card.innerHTML = `
      <div class="hero-top ai-card-head">
        <span class="hero-cat" style="color:var(--apple-blue)">
          <span class="cat-dot" style="background:rgba(0,122,255,0.14);color:var(--apple-blue)">${AI_ICON}</span>
          AI 解读
        </span>
        ${rightHtml}
      </div>
      ${bodyHtml}
      ${footHtml ? `<div class="ai-card-foot">${footHtml}</div>` : ""}
    `;
  }

  // -------------------------------------------------------------------------
  // AI view (native view-stack page rendered into #ai-view-body)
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

  function renderHeaderMeta() {
    const subline = $("ai-view-subline");
    const text = $("ai-view-subline-text");
    const provider = activeProvider();
    if (subline && text) {
      if (!nativeApi()) {
        subline.classList.add("hidden");
      } else {
        subline.classList.remove("hidden");
        const label = provider
          ? `${provider.name} · ${provider.model || "未选择模型"} · 思考模式${provider.thinking ? "开" : "关"}`
          : "未配置服务商 · 点击添加";
        text.textContent = label;
        subline.setAttribute("aria-label", provider ? "切换模型、思考模式或管理服务商" : "添加 AI 服务商");
      }
    }
    const think = $("ai-composer-thinking");
    if (think) {
      think.setAttribute("aria-checked", provider && provider.thinking ? "true" : "false");
      think.disabled = !provider;
      think.classList.toggle("hidden", !nativeApi());
    }
    const history = isHistoryView();
    const historyBar = $("ai-history-bar");
    const historyDate = $("ai-history-bar-date");
    if (historyBar) {
      historyBar.classList.toggle("hidden", !history || !nativeApi());
      if (history && historyDate) historyDate.textContent = dateLabel(activeSession().date);
    }
    const composerBox = $("ai-view-body")?.querySelector(".ai-composer-box");
    const historyComposer = $("ai-history-composer");
    const historyText = $("ai-history-composer-text");
    if (composerBox && historyComposer) {
      composerBox.classList.toggle("hidden", history);
      historyComposer.classList.toggle("hidden", !history);
      if (history && historyText) historyText.textContent = `正在查看 ${monthDay(activeSession().date)} 的对话`;
    }
  }

  function renderInsightBlock() {
    const box = $("ai-view-insight");
    if (!box) return;
    if (!nativeApi()) {
      box.innerHTML = "";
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
        ${insight.reasoning ? `<details class="ai-reasoning"><summary>思考过程</summary><div class="ai-reasoning-text">${escapeHtml(insight.reasoning)}</div></details>` : ""}
        <div class="ai-insight-detail">${renderMarkdown(insight.detail || insight.summary || "")}</div>
        <div class="ai-card-foot">
          <span class="ai-card-meta">更新于 ${escapeHtml(fmtTime(insight.updatedAt))}${meta ? " · " + meta : ""}</span>
          <div class="ai-insight-actions"><button type="button" class="ai-btn ai-btn-secondary" data-ai-action="regenerate" ${ui.pending ? "disabled" : ""}>重新生成</button></div>
        </div>
      </div>`;
      return;
    }
    const provider = activeProvider();
    let message;
    if (!provider) {
      message = "还没有配置 AI 服务商。";
    } else if (state.consent) {
      message = "还没有生成今日解读。AI 会读取本机健康摘要（近 30 天概览与专业洞察），给出睡眠、恢复和训练负荷方面的解读。";
    } else {
      message = "生成解读前需要你同意：AI 解读会把健康数据发送给你选择的服务商。";
    }
    box.innerHTML = `<div class="card ai-section-card">
      <div class="ai-section-title-row"><div class="ai-section-heading"><span class="ai-card-icon">${AI_ICON}</span>今日解读</div></div>
      <div class="ai-card-empty">${escapeHtml(message)}</div>
      ${provider ? `<div class="ai-insight-actions"><button type="button" class="ai-btn ai-btn-primary" data-ai-action="generate" ${ui.pending ? "disabled" : ""}>生成今日解读</button></div>` : ""}
    </div>`;
  }

  function assistantBubbleHtml(m) {
    const reasoning = m.reasoning ? `<details class="ai-reasoning"><summary>思考过程</summary><div class="ai-reasoning-text">${escapeHtml(m.reasoning)}</div></details>` : "";
    return `<div class="card ai-bubble ai-bubble-assistant">${reasoning}<div class="ai-bubble-text">${renderMarkdown(m.text || "")}</div>${toolChipsHtml(m.tools)}</div>`;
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
        parts.push(`<div class="ai-msg ai-msg-assistant">${assistantBubbleHtml(m)}</div>`);
      }
    }
    if (p && p.mode === "chat") {
      parts.push(`<div class="ai-msg ai-msg-user"><div class="ai-bubble ai-bubble-user">${escapeHtml(p.userText)}</div></div>`);
      parts.push(`<div class="ai-msg ai-msg-assistant"><div class="card ai-bubble ai-bubble-assistant">
        <details class="ai-reasoning${p.reasoning ? "" : " hidden"}" id="ai-streaming-reasoning"${p.reasoning ? " open" : ""}><summary>思考过程</summary><div class="ai-reasoning-text" id="ai-streaming-reasoning-text">${escapeHtml(p.reasoning || "")}</div></details>
        <div class="ai-bubble-text is-streaming${p.streamText ? "" : " hidden"}" id="ai-streaming-text">${escapeHtml(p.streamText || "")}</div>
        <div id="ai-streaming-status">${statusRowHtml()}</div>
        ${toolChipsHtml(p.tools)}
      </div></div>`);
    }
    if (!parts.length) {
      if (isHistoryView()) {
        parts.push('<div class="ai-card-empty ai-history-empty">这一天的对话没有内容。</div>');
      } else {
        parts.push(`<div class="ai-suggestions">${SUGGESTIONS.map((s) => `<button type="button" class="ai-suggest-chip" data-ai-suggest="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join("")}</div>`);
      }
    }
    box.innerHTML = parts.join("");
    updateComposer();
  }

  function renderHistory() {
    const box = $("ai-chat-history");
    if (!box) return;
    if (!nativeApi()) {
      box.innerHTML = "";
      box.classList.add("hidden");
      return;
    }
    const list = state.sessions.filter((s) => s.id !== state.sessionId);
    if (!list.length) {
      box.innerHTML = "";
      box.classList.add("hidden");
      return;
    }
    const today = todayStr();
    const items = list
      .map((s) => {
        const isToday = s.date === today;
        const meta = s.count ? `${s.count} 条消息` : "暂无消息";
        return `<button type="button" class="ai-history-item" data-ai-session="${escapeHtml(s.id)}">
          <div class="ai-history-main">
            <div class="ai-history-date">${escapeHtml(dateLabel(s.date))}${isToday ? '<span class="ai-history-tag">今天</span>' : ""}<span class="ai-history-count">${escapeHtml(meta)}</span></div>
            <div class="ai-history-preview">${escapeHtml(s.preview || "暂无消息")}</div>
          </div>
          <span class="ai-history-open">查看 ›</span>
        </button>`;
      })
      .join("");
    box.innerHTML = `<div class="section-head ai-history-head"><h2>历史对话</h2><span class="card-note">按天保存 · 点按查看</span></div>
      <div class="card ai-history-card">${items}</div>`;
    box.classList.remove("hidden");
  }

  function updateStreamingBubble() {
    const p = ui.pending;
    if (!p || p.mode !== "chat") return;
    const stick = isNearLatest();
    const textEl = $("ai-streaming-text");
    if (textEl) {
      textEl.textContent = p.streamText;
      textEl.classList.toggle("hidden", !p.streamText);
    } else {
      renderChat();
    }
    const reasoningBox = $("ai-streaming-reasoning");
    const reasoningText = $("ai-streaming-reasoning-text");
    if (reasoningBox && reasoningText) {
      reasoningBox.classList.toggle("hidden", !p.reasoning);
      if (p.reasoning) reasoningBox.open = true;
      reasoningText.textContent = p.reasoning || "";
    }
    const statusEl = $("ai-streaming-status");
    if (statusEl) statusEl.innerHTML = statusRowHtml();
    if (stick && p.streamText) scrollToLatest();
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
      send.disabled = !nativeApi() || isHistoryView() || !input.value.trim();
    }
  }

  function renderAiView() {
    const body = ensureViewSkeleton();
    if (!body) return;
    renderHeaderMeta();
    renderInsightBlock();
    renderChat();
    renderHistory();
    updateComposer();
  }

  function ensureViewSkeleton() {
    const body = $("ai-view-body");
    if (!body) return null;
    if (body.dataset.aiSkeleton === "1") return body;
    body.dataset.aiSkeleton = "1";
    body.innerHTML = `
      <div id="ai-view-insight"></div>
      <div class="section-head ai-chat-section-head"><h2>问问 AI</h2><button type="button" class="ai-new-chat-btn" data-ai-action="new-session" aria-label="开启新对话">新对话</button></div>
      <div id="ai-chat-messages" class="ai-chat-messages"></div>
      <div class="ai-chat-footnote">AI 可通过只读工具查询本机健康数据 · 内容仅供参考，不构成医疗建议</div>
      <div id="ai-chat-history" class="ai-history-section hidden"></div>
      <div class="ai-view-composer">
        <div class="ai-composer-box liquid-glass">
          <div class="ai-composer-row">
            <textarea id="ai-chat-input" class="ai-chat-input" rows="1" placeholder="问问你的健康数据…" enterkeyhint="send" aria-label="输入健康问题"></textarea>
            <button type="button" id="ai-chat-send" class="ai-send-btn" disabled>发送</button>
          </div>
          <div class="ai-composer-bar">
            <button type="button" class="ai-think-toggle" role="switch" aria-checked="false" aria-label="思考模式" id="ai-composer-thinking" data-ai-action="toggle-thinking">
              <span class="ai-think-name">思考模式</span>
              <span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span>
            </button>
          </div>
        </div>
        <div class="ai-history-composer liquid-glass hidden" id="ai-history-composer">
          <span class="ai-history-composer-text" id="ai-history-composer-text">正在查看历史对话</span>
          <button type="button" class="ai-send-btn" id="ai-history-today-btn">回到今天</button>
        </div>
      </div>`;
    window.__mountGlassSurface?.(body.querySelector(".ai-composer-box"), { size: "small", radius: 28 });
    window.__mountGlassSurface?.(body.querySelector(".ai-history-composer"), { size: "small", radius: 28 });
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
    return body;
  }

  function resizeInput() {
    const input = $("ai-chat-input");
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(120, Math.max(36, input.scrollHeight))}px`;
  }

  function onViewClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const action = target.closest("[data-ai-action]");
    if (action) {
      const kind = action.dataset.aiAction;
      if (kind === "generate" || kind === "regenerate") {
        haptic("tick");
        startInsight();
      } else if (kind === "settings") {
        openSettings("list");
      } else if (kind === "pick-model") {
        haptic("tick");
        openPicker("model");
      } else if (kind === "toggle-thinking") {
        haptic("tick");
        const provider = activeProvider();
        if (provider) updateActiveProvider({ thinking: !provider.thinking });
      } else if (kind === "new-session") {
        haptic("tick");
        if (ui.pending && ui.pending.mode === "chat") cancelPending();
        const res = call("aiNewSession");
        if (res && res.ok) {
          loadState();
          renderAiView();
          scrollToChat();
          showToast("已开启新对话");
        }
      }
      return;
    }
    const sessionBtn = target.closest("[data-ai-session]");
    if (sessionBtn) {
      haptic("tick");
      if (ui.pending && ui.pending.mode === "chat") cancelPending();
      const res = call("aiSelectSession", sessionBtn.dataset.aiSession);
      if (res && res.ok) {
        loadState();
        renderAiView();
        window.scrollTo({ top: 0, behavior: "instant" });
      } else if (res && res.error) {
        showToast(res.error);
      }
      return;
    }
    const suggestion = target.closest("[data-ai-suggest]");
    if (suggestion) {
      haptic("tick");
      sendChat(suggestion.dataset.aiSuggest);
    }
  }

  // -------------------------------------------------------------------------
  // Model picker
  // -------------------------------------------------------------------------

  function candidateModels(provider) {
    const seen = new Set();
    const out = [];
    const push = (model, meta) => {
      const name = String(model || "").trim();
      if (!name || seen.has(name)) return;
      seen.add(name);
      out.push({ model: name, meta });
    };
    push(provider.model, "当前使用");
    const fetched = ui.models[provider.id];
    if (fetched && fetched.list) for (const m of fetched.list) push(m, "云端模型列表");
    return out;
  }

  function pickerDialog() {
    return $("ai-model-dialog");
  }

  function openPicker(kind) {
    const dialog = pickerDialog();
    if (!dialog) return;
    if (kind === "model") {
      const provider = activeProvider();
      if (!provider) {
        openSettings("list");
        return;
      }
      if (!ui.models[provider.id]) requestModelList(provider);
    } else if (kind === "preset") {
      if (!ui.draft) return;
    } else if (kind === "form-model") {
      if (!ui.draft) return;
    } else if (kind === "session") {
      // no native prefetch needed
    } else {
      return;
    }
    ui.picker = { kind };
    ui.pickerOpen = true;
    renderPicker();
    if (!dialog.open) {
      dialog.showModal();
      syncBack();
    }
  }

  function pickerRow(label, meta, selected, attrs) {
    return `<button type="button" class="glass-select-option ${selected ? "is-selected" : ""}" role="option" aria-selected="${selected ? "true" : "false"}" ${attrs}>
      <div>
        <div class="glass-select-opt-main">${escapeHtml(label)}</div>
        ${meta ? `<div class="glass-select-opt-meta">${escapeHtml(meta)}</div>` : ""}
      </div>
      ${selected ? '<span class="glass-select-check" aria-hidden="true">✓</span>' : ""}
    </button>`;
  }

  function pickerStatusRow(text, pending) {
    return `<div class="ai-picker-status${pending ? " is-pending" : ""}">${pending ? '<span class="ai-spinner" aria-hidden="true"></span>' : ""}<span>${escapeHtml(text)}</span></div>`;
  }

  function renderPicker() {
    const dialog = pickerDialog();
    const listEl = $("ai-model-list");
    const titleEl = $("ai-model-title");
    const subEl = $("ai-model-sub");
    const picker = ui.picker;
    if (!dialog || !listEl || !picker) return;
    let title = "选择模型";
    let sub = "";
    let rows = "";
    if (picker.kind === "model") {
      const provider = activeProvider();
      if (!provider) return;
      const cached = ui.models[provider.id];
      sub = provider.name;
      if (cached && cached.pending) sub += " · 正在从云端获取模型列表…";
      else if (cached && cached.error) sub += ` · 获取失败：${cached.error}`;
      else if (cached && cached.list && cached.list.length) sub += ` · 已从云端获取 ${cached.list.length} 个模型`;
      else sub += " · 暂无云端模型列表";
      rows = candidateModels(provider)
        .map((opt) => pickerRow(opt.model, opt.meta, opt.model === provider.model, `data-picker-model="${escapeHtml(opt.model)}"`))
        .join("");
      if (cached && cached.pending && !(cached.list && cached.list.length)) rows += pickerStatusRow("正在从云端获取模型列表…", true);
      else if (cached && cached.error && !(cached.list && cached.list.length)) rows += pickerStatusRow(cached.error, false);
    } else if (picker.kind === "preset") {
      title = "服务商类型";
      sub = "选择内置服务商预设，或自定义 OpenAI 兼容接口";
      rows = state.presets
        .map((p) => {
          const meta = p.baseUrl ? shortUrl(p.baseUrl) : p.hint || "OpenAI 兼容接口";
          return pickerRow(p.name, meta, p.id === (ui.draft && ui.draft.preset), `data-picker-preset="${escapeHtml(p.id)}"`);
        })
        .join("");
    } else if (picker.kind === "form-model") {
      title = "选择模型";
      const fm = ui.formModels;
      const current = ($("ai-form-model")?.value || (ui.draft && ui.draft.model) || "").trim();
      if (fm && fm.pending) sub = "正在从云端获取模型列表…";
      else if (fm && fm.list && fm.list.length) sub = `已从云端获取 ${fm.list.length} 个模型`;
      else if (fm && fm.ok === false) sub = fm.message || "获取模型列表失败";
      else sub = "还没有从云端获取模型列表";
      const seen = new Set();
      const modelRows = [];
      if (current) {
        seen.add(current);
        modelRows.push(pickerRow(current, "当前填写", true, `data-picker-form-model="${escapeHtml(current)}"`));
      }
      if (fm && fm.list) {
        for (const m of fm.list) {
          if (seen.has(m)) continue;
          seen.add(m);
          modelRows.push(pickerRow(m, "云端获取", m === current, `data-picker-form-model="${escapeHtml(m)}"`));
        }
      }
      rows = modelRows.join("");
      if (fm && fm.pending) rows += pickerStatusRow("正在从云端获取模型列表…", true);
      else if (!rows) rows = pickerStatusRow("请先在上一页点击「从云端获取模型列表」", false);
    } else if (picker.kind === "session") {
      title = "选择对话日期";
      sub = "按天查看之前的对话";
      const today = todayStr();
      if (!state.sessions.length) {
        rows = pickerStatusRow("还没有历史对话", false);
      } else {
        rows = state.sessions
          .map((s) => {
            const label = s.date === today ? `今天 · ${monthDay(s.date)}` : dateLabel(s.date);
            const meta = s.preview || (s.count ? `${s.count} 条消息` : "暂无消息");
            return pickerRow(label, meta, s.id === state.sessionId, `data-picker-session="${escapeHtml(s.id)}"`);
          })
          .join("");
      }
    }
    if (titleEl) titleEl.textContent = title;
    if (subEl) {
      subEl.textContent = sub;
      subEl.classList.toggle("hidden", !sub);
    }
    listEl.innerHTML = rows;
  }

  function onModelPickerClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const action = target.closest("[data-model-action]");
    const dialog = pickerDialog();
    const picker = ui.picker || { kind: "model" };
    if (action) {
      const kind = action.dataset.modelAction;
      if (kind === "refresh") {
        if (picker.kind === "model") {
          const provider = activeProvider();
          if (provider) requestModelList(provider);
        } else if (picker.kind === "form-model") {
          closeModal(dialog).then(() => fetchFormModels());
        }
      } else if (kind === "edit") {
        closeModal(dialog).then(() => {
          const provider = activeProvider();
          if (provider) openProviderForm(provider);
          else openSettings("list");
        });
      } else if (kind === "manage") {
        closeModal(dialog).then(() => openSettings("list"));
      }
      return;
    }
    if (picker.kind === "model") {
      const option = target.closest("[data-picker-model]");
      if (option) {
        const model = option.dataset.pickerModel;
        haptic("tick");
        const provider = activeProvider();
        closeModal(dialog).then(() => {
          if (provider && model) updateActiveProvider({ model });
        });
      }
    } else if (picker.kind === "preset") {
      const option = target.closest("[data-picker-preset]");
      if (option) {
        haptic("tick");
        const id = option.dataset.pickerPreset;
        closeModal(dialog).then(() => applyPresetChange(id));
      }
    } else if (picker.kind === "form-model") {
      const option = target.closest("[data-picker-form-model]");
      if (option) {
        haptic("tick");
        const model = option.dataset.pickerFormModel;
        closeModal(dialog).then(() => setFormModel(model));
      }
    } else if (picker.kind === "session") {
      const option = target.closest("[data-picker-session]");
      if (option) {
        haptic("tick");
        const id = option.dataset.pickerSession;
        closeModal(dialog).then(() => selectSessionById(id));
      }
    }
  }

  function selectSessionById(id) {
    if (!id) return;
    if (ui.pending && ui.pending.mode === "chat") cancelPending();
    const res = call("aiSelectSession", id);
    if (res && res.ok) {
      loadState();
      renderAiView();
    } else if (res && res.error) {
      showToast(res.error);
    }
  }

  function requestModelList(provider) {
    const res = call("aiListModels", provider.id);
    if (!res || !res.ok) {
      ui.models[provider.id] = { list: [], error: (res && res.error) || "无法获取模型列表" };
      if (ui.pickerOpen) renderPicker();
      return;
    }
    ui.modelRequests[res.requestId] = provider.id;
    ui.models[provider.id] = { list: (ui.models[provider.id] && ui.models[provider.id].list) || [], pending: true };
    if (ui.pickerOpen) renderPicker();
  }

  function updateActiveProvider(patch) {
    const provider = activeProvider();
    if (!provider) {
      openSettings("list");
      return false;
    }
    const payload = {
      id: provider.id,
      name: provider.name,
      preset: provider.preset,
      baseUrl: provider.baseUrl,
      model: patch.model != null ? patch.model : provider.model,
      thinking: patch.thinking != null ? patch.thinking : provider.thinking,
      apiKey: "",
    };
    const res = call("aiSaveProvider", JSON.stringify(payload));
    if (!res || !res.ok) {
      showToast((res && res.error) || "保存失败");
      return false;
    }
    loadState();
    renderCard();
    if (isViewActive()) renderAiView();
    if ($("ai-settings-dialog")?.open) renderSettings();
    return true;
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
    ui.pending = { requestId: res.requestId, mode: "insight", tools: [], status: "thinking", reasoning: "" };
    renderCard();
    if (isViewActive()) renderAiView();
  }

  function sendChat(rawText) {
    const input = $("ai-chat-input");
    const text = String(rawText != null ? rawText : input ? input.value : "").trim();
    if (!text || ui.pending) return;
    if (isHistoryView()) {
      showToast("正在查看历史对话，请先回到今天或开启新对话");
      return;
    }
    const res = call("aiStart", JSON.stringify({ mode: "chat", text }));
    if (!res || !res.ok) {
      if (res && res.error === "history") {
        const ensured = call("aiEnsureSession");
        if (ensured && ensured.ok) {
          loadState();
          if (!isHistoryView()) {
            sendChat(text);
            return;
          }
        }
        showToast("正在查看历史对话，请先回到今天或开启新对话");
        return;
      }
      handleStartFailure(res && res.error, () => sendChat(text));
      return;
    }
    if (input) {
      input.value = "";
      resizeInput();
    }
    ui.pending = { requestId: res.requestId, mode: "chat", userText: text, streamText: "", reasoning: "", tools: [], status: "thinking" };
    renderCard();
    if (isViewActive()) renderAiView();
    requestAnimationFrame(() => scrollToLatest(true));
  }

  function cancelPending() {
    call("aiCancel");
    ui.pending = null;
    renderCard();
    if (isViewActive()) renderAiView();
  }

  function handleEvent(ev) {
    if (!ev || typeof ev !== "object") return;
    if (Array.isArray(window.__aiEventHooks)) {
      for (const hook of window.__aiEventHooks) {
        try {
          if (hook(ev)) return;
        } catch (_) {}
      }
    }
    if (ev.type === "test") {
      const id = ui.testRequests[ev.requestId];
      if (id) {
        delete ui.testRequests[ev.requestId];
        ui.testResults[id] = { ok: Boolean(ev.ok), message: ev.message || "", latencyMs: ev.latencyMs || 0, model: ev.model || "" };
        if ($("ai-settings-dialog")?.open) renderSettings();
      }
      return;
    }
    if (ev.type === "models") {
      if (ui.formModelRequestId && ev.requestId === ui.formModelRequestId) {
        ui.formModelRequestId = null;
        const list = Array.isArray(ev.models) ? ev.models.filter((m) => typeof m === "string" && m) : [];
        applyFormModels({ ok: Boolean(ev.ok), list, message: ev.message || "" });
        return;
      }
      const id = ui.modelRequests[ev.requestId];
      if (id) {
        delete ui.modelRequests[ev.requestId];
        const list = Array.isArray(ev.models) ? ev.models.filter((m) => typeof m === "string" && m) : [];
        ui.models[id] = { list, error: ev.ok ? "" : ev.message || "获取失败" };
        if (ui.pickerOpen) renderPicker();
      }
      return;
    }
    const p = ui.pending;
    if (!p || ev.requestId !== p.requestId) return;
    switch (ev.type) {
      case "status":
        p.status = ev.status || "thinking";
        renderCard();
        if (isViewActive()) {
          if (p.mode === "insight") renderInsightBlock();
          else updateStreamingBubble();
        }
        break;
      case "reasoning":
        p.reasoning = (p.reasoning || "") + (ev.text || "");
        if (p.reasoning.length > 8000) p.reasoning = p.reasoning.slice(-8000);
        if (isViewActive()) {
          if (p.mode === "chat") updateStreamingBubble();
          else renderInsightBlock();
        }
        break;
      case "tool_start":
        p.tools.push({ callId: ev.callId, name: ev.name, arguments: ev.arguments || {}, ok: null, ms: 0 });
        renderCard();
        if (isViewActive()) renderAiView();
        break;
      case "tool_end": {
        const tool = p.tools.find((t) => t.callId === ev.callId);
        if (tool) {
          tool.ok = Boolean(ev.ok);
          tool.ms = ev.ms || 0;
        }
        if (isViewActive()) renderAiView();
        break;
      }
      case "delta":
        if (p.mode === "chat") {
          p.streamText += ev.text || "";
          if (isViewActive()) updateStreamingBubble();
        }
        break;
      case "insight":
        if (ev.insight) state.insight = ev.insight;
        break;
      case "message":
        if (ev.message) state.transcript.push(ev.message);
        break;
      case "done": {
        const stick = isNearLatest();
        ui.pending = null;
        loadState();
        renderCard();
        if (isViewActive()) {
          renderAiView();
          if (stick) requestAnimationFrame(() => scrollToLatest(true));
        }
        break;
      }
      case "error": {
        const stick = isNearLatest();
        ui.pending = null;
        if (ev.code !== "cancelled") showToast(ev.message || "请求失败");
        loadState();
        renderCard();
        if (isViewActive()) {
          renderAiView();
          if (stick) requestAnimationFrame(() => scrollToLatest(true));
        }
        break;
      }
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
    closeModal($("ai-consent-dialog")).then(() => {
      renderCard();
      if (isViewActive()) renderAiView();
      const retry = ui.consentRetry;
      ui.consentRetry = null;
      if (retry) retry();
    });
  }

  // -------------------------------------------------------------------------
  // Modal helpers
  // -------------------------------------------------------------------------

  async function closeModal(dialog) {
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
    if (dialog.id === "ai-model-dialog") ui.pickerOpen = false;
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
        <div class="ai-provider-name">${escapeHtml(p.name)}${active ? '<span class="ai-active-tag">当前</span>' : ""}${p.thinking ? '<span class="ai-active-tag ai-thinking-tag">思考</span>' : ""}</div>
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
    const presets = state.presets.length ? state.presets : [{ id: "custom", name: "自定义（OpenAI 兼容）", baseUrl: "", requiresKey: false, hint: "任意 OpenAI 兼容接口地址" }];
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
        <div class="ai-field">
          <span class="field-label">服务商类型</span>
          <button type="button" class="ai-picker-trigger" id="ai-form-preset-trigger" data-ai-pick="preset" aria-haspopup="dialog" aria-label="选择服务商类型">
            <span class="ai-picker-value" id="ai-form-preset-value">${escapeHtml(preset.name)}</span>
            ${CHEV_ICON}
          </button>
        </div>
        <div class="ai-field-hint" id="ai-form-preset-hint">${escapeHtml(preset.hint || "OpenAI 兼容接口（/chat/completions）")}</div>
        <label class="ai-field">
          <span class="field-label">名称</span>
          <input id="ai-form-name" class="ios-input" type="text" maxlength="40" autocomplete="off" placeholder="例如：我的 AI 服务商" value="${escapeHtml(draft.name || "")}">
        </label>
        <label class="ai-field">
          <span class="field-label">接口地址</span>
          <input id="ai-form-baseurl" class="ios-input" type="url" inputmode="url" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="https://api.deepseek.com/v1" value="${escapeHtml(draft.baseUrl || "")}">
        </label>
        <div class="ai-field-hint">填写官方 Base URL 即可；未包含 /chat/completions 时会自动补全。</div>
        <label class="ai-field">
          <span class="field-label">模型</span>
          <input id="ai-form-model" class="ios-input" type="text" maxlength="80" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="从云端获取后选择，或手动输入模型名称" value="${escapeHtml(draft.model || "")}">
        </label>
        <div class="ai-model-fetch-row">
          <button type="button" class="ios-btn-secondary" id="ai-form-fetch-models">从云端获取模型列表</button>
          <span class="ai-field-hint" id="ai-form-models-hint">调用服务商的 /models 接口获取全部可用模型</span>
        </div>
        <button type="button" class="ai-picker-trigger hidden" id="ai-form-model-trigger" data-ai-pick="form-model" aria-haspopup="dialog" aria-label="选择云端模型">
          <span class="ai-picker-value" id="ai-form-model-value">选择模型</span>
          <span class="ai-picker-count" id="ai-form-model-count"></span>
          ${CHEV_ICON}
        </button>
        <div class="ai-settings-row">
          <div>
            <div>思考模式</div>
            <div class="row-sub">开启后模型先思考再作答；在「AI 解读」页的输入框处也可随时切换</div>
          </div>
          <button type="button" class="ios-switch-btn" role="switch" aria-checked="${draft.thinking ? "true" : "false"}" aria-label="思考模式" id="ai-form-thinking" data-ai-draft-thinking><span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span></button>
        </div>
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
    syncFormModelTrigger();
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
      model: provider ? provider.model : "",
      thinking: provider ? Boolean(provider.thinking) : false,
      hasKey: provider ? Boolean(provider.hasKey) : false,
    };
    ui.formModelRequestId = null;
    ui.formModels = null;
    renderSettings();
    // Editing a saved provider: fetch its model list from the cloud right away.
    if (provider && provider.hasKey) fetchFormModels();
  }

  function setFormModelsHint(text, isError) {
    const hint = $("ai-form-models-hint");
    if (!hint) return;
    hint.textContent = text || "";
    hint.style.color = isError ? "var(--apple-red)" : "";
  }

  function fetchFormModels() {
    if (!nativeApi()) {
      setFormModelsHint("需要在 Health Panel App 内使用", true);
      return;
    }
    const preset = (ui.draft && ui.draft.preset) || "custom";
    const baseUrl = $("ai-form-baseurl")?.value.trim() || "";
    const apiKey = $("ai-form-apikey")?.value.trim() || "";
    if (!baseUrl) {
      setFormModelsHint("请先填写接口地址", true);
      return;
    }
    const payload = { preset, baseUrl, apiKey };
    if (ui.draft && ui.draft.id) payload.id = ui.draft.id;
    const res = call("aiFetchModels", JSON.stringify(payload));
    if (!res || !res.ok) {
      setFormModelsHint((res && res.error) || "无法获取模型列表", true);
      return;
    }
    ui.formModelRequestId = res.requestId;
    ui.formModels = { pending: true, list: [] };
    setFormModelsHint("正在从云端获取模型列表…", false);
    syncFormModelTrigger();
    if (ui.pickerOpen && ui.picker && ui.picker.kind === "form-model") renderPicker();
  }

  function syncFormModelTrigger() {
    const trigger = $("ai-form-model-trigger");
    if (!trigger) return;
    const fm = ui.formModels;
    const list = fm && fm.ok && Array.isArray(fm.list) ? fm.list : [];
    trigger.classList.toggle("hidden", !list.length);
    if (!list.length) return;
    const current = ($("ai-form-model")?.value || "").trim();
    const valueEl = $("ai-form-model-value");
    const countEl = $("ai-form-model-count");
    if (valueEl) {
      valueEl.textContent = current || "选择模型";
      valueEl.classList.toggle("is-placeholder", !current);
    }
    if (countEl) countEl.textContent = `已获取 ${list.length} 个`;
  }

  function setFormModel(model) {
    const name = String(model || "").trim();
    const input = $("ai-form-model");
    if (input) input.value = name;
    if (ui.draft) ui.draft.model = name;
    const errorEl = $("ai-form-error");
    if (errorEl) errorEl.classList.add("hidden");
    syncFormModelTrigger();
    haptic("tick");
  }

  function applyFormModels(result) {
    ui.formModels = result;
    if (ui.settingsView !== "edit") return;
    const list = result.ok && Array.isArray(result.list) ? result.list : [];
    if (!result.ok) {
      setFormModelsHint(result.message || "获取失败", true);
      syncFormModelTrigger();
      if (ui.pickerOpen && ui.picker && ui.picker.kind === "form-model") renderPicker();
      return;
    }
    setFormModelsHint(
      list.length ? `已从云端获取 ${list.length} 个模型，点击下方选择` : result.message || "服务商没有返回模型",
      !list.length
    );
    syncFormModelTrigger();
    if (ui.pickerOpen && ui.picker && ui.picker.kind === "form-model") {
      renderPicker();
    } else if (list.length && $("ai-settings-dialog")?.open) {
      // Let the user pick from the freshly fetched cloud list straight away.
      openPicker("form-model");
    }
  }

  function applyPresetChange(id) {
    const presets = state.presets;
    const next = presets.find((p) => p.id === id);
    const prev = presets.find((p) => p.id === (ui.draft && ui.draft.preset));
    if (!next || !ui.draft) return;
    const nameEl = $("ai-form-name");
    const urlEl = $("ai-form-baseurl");
    const modelEl = $("ai-form-model");
    if (nameEl && (!nameEl.value.trim() || (prev && nameEl.value.trim() === prev.name))) nameEl.value = next.name;
    if (urlEl && (!urlEl.value.trim() || (prev && urlEl.value.trim() === prev.baseUrl))) urlEl.value = next.baseUrl;
    ui.draft.preset = next.id;
    ui.draft.model = modelEl ? modelEl.value.trim() : "";
    ui.formModelRequestId = null;
    ui.formModels = null;
    const valueEl = $("ai-form-preset-value");
    if (valueEl) valueEl.textContent = next.name;
    syncFormModelTrigger();
    setFormModelsHint("调用服务商的 /models 接口获取全部可用模型", false);
    const hint = $("ai-form-preset-hint");
    if (hint) hint.textContent = next.hint || "OpenAI 兼容接口（/chat/completions）";
    const keyInput = $("ai-form-apikey");
    if (keyInput) {
      keyInput.placeholder = ui.draft.hasKey ? "已保存，留空保持不变" : next.requiresKey === false ? "本地服务可留空" : "sk-…";
    }
  }

  function saveProviderForm() {
    const preset = (ui.draft && ui.draft.preset) || "custom";
    const name = $("ai-form-name")?.value.trim() || "";
    const baseUrl = $("ai-form-baseurl")?.value.trim() || "";
    const model = $("ai-form-model")?.value.trim() || "";
    const apiKey = $("ai-form-apikey")?.value.trim() || "";
    const thinking = Boolean(ui.draft && ui.draft.thinking);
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
        errorEl.textContent = "请先获取并选择模型，或手动填写模型名称";
        errorEl.classList.remove("hidden");
      }
      return;
    }
    const payload = { name: name || "AI 服务商", preset, baseUrl, model, thinking, apiKey };
    if (ui.draft && ui.draft.id) payload.id = ui.draft.id;
    const res = call("aiSaveProvider", JSON.stringify(payload));
    if (!res || !res.ok) {
      if (errorEl) {
        errorEl.textContent = (res && res.error) || "保存失败";
        errorEl.classList.remove("hidden");
      }
      return;
    }
    // The saved base URL / key may have changed, so drop the cached cloud model list for this provider.
    if (ui.draft && ui.draft.id) delete ui.models[ui.draft.id];
    ui.settingsView = "list";
    ui.editing = null;
    ui.draft = null;
    loadState();
    renderSettings();
    renderCard();
    if (isViewActive()) renderAiView();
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
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const pick = target.closest("[data-ai-pick]");
    if (pick) {
      haptic("tick");
      openPicker(pick.dataset.aiPick);
      return;
    }
    if (target.closest("[data-ai-draft-thinking]")) {
      if (ui.draft) {
        ui.draft.thinking = !ui.draft.thinking;
        const btn = target.closest("[data-ai-draft-thinking]");
        btn.setAttribute("aria-checked", ui.draft.thinking ? "true" : "false");
        haptic("tick");
      }
      return;
    }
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
        if (isViewActive()) renderAiView();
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
        if (isViewActive()) renderAiView();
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
          delete ui.models[id];
          loadState();
          renderSettings();
          renderCard();
          if (isViewActive()) renderAiView();
          showToast("已删除");
        });
      }
      return;
    }
    if (target.closest("#ai-add-provider")) {
      openProviderForm(null);
      return;
    }
    if (target.closest("#ai-form-fetch-models")) {
      haptic("tick");
      fetchFormModels();
      return;
    }
    if (target.closest("#ai-clear-insight")) {
      call("aiClearInsight");
      loadState();
      renderCard();
      renderSettings();
      if (isViewActive()) renderAiView();
      showToast("已清除解读结果");
      return;
    }
    if (target.closest("#ai-clear-transcript")) {
      call("aiClearTranscript");
      call("aiEnsureSession");
      loadState();
      renderSettings();
      if (isViewActive()) renderAiView();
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

  function onSettingsInput(event) {
    const target = event.target;
    if (!(target instanceof Element)) return;
    if (target.id === "ai-form-model") {
      if (ui.draft) ui.draft.model = target.value;
      syncFormModelTrigger();
      const errorEl = $("ai-form-error");
      if (errorEl) errorEl.classList.add("hidden");
    }
  }

  // -------------------------------------------------------------------------
  // Events
  // -------------------------------------------------------------------------

  function bindEvents() {
    const card = $("summary-ai-card");
    if (card) {
      card.addEventListener("click", () => {
        haptic("tick");
        window.__openAiView?.(card);
      });
      card.addEventListener("keydown", (event) => {
        if (event.key === "Enter" || event.key === " ") {
          event.preventDefault();
          window.__openAiView?.(card);
        }
      });
    }

    $("ai-view-body")?.addEventListener("click", onViewClick);
    $("ai-view-subline")?.addEventListener("click", () => {
      haptic("tick");
      openPicker("model");
    });
    $("ai-history-bar")?.addEventListener("click", () => {
      haptic("tick");
      openPicker("session");
    });
    $("ai-history-today-btn")?.addEventListener("click", () => {
      haptic("tick");
      const res = call("aiEnsureSession");
      if (res && res.ok) {
        loadState();
        renderAiView();
        scrollToChat();
      }
    });

    const settings = $("ai-settings-dialog");
    if (settings) {
      $("ai-settings-done")?.addEventListener("click", () => closeModal(settings));
      settings.addEventListener("cancel", (event) => {
        event.preventDefault();
        if (ui.settingsView === "edit") {
          ui.settingsView = "list";
          ui.editing = null;
          ui.draft = null;
          renderSettings();
        } else {
          closeModal(settings);
        }
      });
      settings.addEventListener("click", (event) => {
        if (event.target === settings) closeModal(settings);
      });
      settings.addEventListener("close", () => syncBack());
      $("ai-settings-content")?.addEventListener("click", onSettingsClick);
      $("ai-settings-content")?.addEventListener("input", onSettingsInput);
    }
    settings?.nextElementSibling?.addEventListener("click", () => {
      if (ui.settingsView === "edit") {
        ui.settingsView = "list";
        ui.editing = null;
        ui.draft = null;
        renderSettings();
      } else {
        closeModal(settings);
      }
    });

    const modelDialog = $("ai-model-dialog");
    if (modelDialog) {
      $("ai-model-close")?.addEventListener("click", () => closeModal(modelDialog));
      modelDialog.addEventListener("cancel", (event) => {
        event.preventDefault();
        closeModal(modelDialog);
      });
      modelDialog.addEventListener("click", (event) => {
        if (event.target === modelDialog) closeModal(modelDialog);
      });
      modelDialog.addEventListener("close", () => {
        ui.pickerOpen = false;
        ui.picker = null;
        syncBack();
      });
      $("ai-model-list")?.addEventListener("click", onModelPickerClick);
    }
    modelDialog?.nextElementSibling?.addEventListener("click", () => closeModal(modelDialog));

    const consent = $("ai-consent-dialog");
    if (consent) {
      $("ai-consent-cancel")?.addEventListener("click", () => {
        ui.consentRetry = null;
        closeModal(consent);
      });
      $("ai-consent-agree")?.addEventListener("click", agreeConsent);
      consent.addEventListener("cancel", (event) => {
        event.preventDefault();
        ui.consentRetry = null;
        closeModal(consent);
      });
      consent.addEventListener("click", (event) => {
        if (event.target === consent) {
          ui.consentRetry = null;
          closeModal(consent);
        }
      });
      consent.addEventListener("close", () => syncBack());
    }
    consent?.nextElementSibling?.addEventListener("click", () => {
      ui.consentRetry = null;
      closeModal(consent);
    });

    const confirm = $("ai-confirm-dialog");
    if (confirm) {
      $("ai-confirm-cancel")?.addEventListener("click", () => closeModal(confirm));
      $("ai-confirm-ok")?.addEventListener("click", () => {
        const action = ui.confirmAction;
        ui.confirmAction = null;
        closeModal(confirm).then(() => action?.());
      });
      confirm.addEventListener("cancel", (event) => {
        event.preventDefault();
        ui.confirmAction = null;
        closeModal(confirm);
      });
      confirm.addEventListener("click", (event) => {
        if (event.target === confirm) closeModal(confirm);
      });
      confirm.addEventListener("close", () => syncBack());
    }
    confirm?.nextElementSibling?.addEventListener("click", () => closeModal(confirm));

    $("ai-service-settings")?.addEventListener("click", () => openSettings("list"));
  }

  function init() {
    bindEvents();
    window.__onAiEvent = handleEvent;
    window.__renderAiView = () => {
      if (!loadState()) return;
      renderAiView();
    };
    // Called whenever the AI page opens: a new day starts a fresh conversation automatically.
    window.__onAiViewOpened = () => {
      if (!nativeApi()) return;
      const res = call("aiEnsureSession");
      if (res && res.ok) loadState();
    };
    // Shared helpers for the training-plan module and other features that reuse the AI provider settings.
    window.__aiAskConsent = (retry) => askConsent(retry);
    window.__aiOpenSettings = (view) => openSettings(view === "edit" ? "edit" : "list");
    loadState();
    renderCard();
    ensureViewSkeleton();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
