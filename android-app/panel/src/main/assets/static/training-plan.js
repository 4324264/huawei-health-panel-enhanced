/* 训练计划：在「体能训练」页展示由 AI 根据每日健康数据制定的 7 天训练计划，并跟踪完成情况。
   开关在「更多」页；原生桥方法：planState / planSetEnabled / planGenerate / planCheck；
   事件通过 window.__aiEventHooks 接收（plan_started / plan_done / plan_error 及 progress 事件）。 */
(() => {
  "use strict";

  const $ = (id) => document.getElementById(id);

  const CAL_ICON =
    '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3.5" y="5" width="17" height="15" rx="3"/><path d="M8 3v4M16 3v4M3.5 10h17"/><path d="M8.5 14.5l2.2 2.2 4.3-4.4"/></svg>';

  const KIND_META = {
    run: { label: "跑步", color: "var(--apple-red)", bg: "rgba(255,45,85,0.14)" },
    strength: { label: "力量", color: "#5E5CE6", bg: "rgba(94,92,230,0.14)" },
    cross: { label: "交叉", color: "var(--apple-orange)", bg: "rgba(255,149,0,0.16)" },
    walk: { label: "步行", color: "#30B0C7", bg: "rgba(48,176,199,0.14)" },
    rest: { label: "休息", color: "var(--apple-green)", bg: "rgba(40,205,65,0.15)" },
    other: { label: "训练", color: "var(--apple-blue)", bg: "rgba(0,122,255,0.14)" },
  };
  const STATUS_META = {
    done: { label: "已完成", cls: "is-done" },
    partial: { label: "部分完成", cls: "is-partial" },
    missed: { label: "未完成", cls: "is-missed" },
    pending: { label: "待进行", cls: "is-pending" },
  };
  const REVIEW_META = {
    on_track: { label: "按计划进行", cls: "is-ok" },
    behind: { label: "进度落后", cls: "is-warn" },
    ahead: { label: "超前完成", cls: "is-info" },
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
  const QUICK_IDEAS = ["本周恢复跑量，以轻松跑为主", "帮我准备一次 5 公里测试", "最近比较累，安排恢复周"];

  let state = { enabled: true, busy: false, plan: null, consent: false, hasProvider: false };
  let pending = null;
  let lastInstruction = "";

  function nativeApi() {
    const api = window.__panelNative;
    return api && typeof api.planState === "function" ? api : null;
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

  function pad2(v) {
    return String(v).padStart(2, "0");
  }

  function todayStr() {
    const d = new Date();
    return `${d.getFullYear()}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}`;
  }

  function dateParts(dateStr) {
    const parts = String(dateStr || "").split("-").map(Number);
    if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) return { md: String(dateStr || ""), dow: "" };
    const [y, m, d] = parts;
    const dow = ["周日", "周一", "周二", "周三", "周四", "周五", "周六"][new Date(y, m - 1, d).getDay()];
    return { md: `${m}-${d}`, dow };
  }

  function monthDay(dateStr) {
    const parts = String(dateStr || "").split("-").map(Number);
    return parts.length === 3 && parts[1] && parts[2] ? `${parts[1]}月${parts[2]}日` : String(dateStr || "");
  }

  function fmtTime(ts) {
    const n = Number(ts);
    if (!n) return "";
    const d = new Date(n);
    const now = new Date();
    const hm = `${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
    return d.toDateString() === now.toDateString() ? hm : `${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${hm}`;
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
    const next = call("planState");
    if (next && typeof next === "object" && next.ok !== false) {
      state = {
        enabled: Boolean(next.enabled),
        busy: Boolean(next.busy),
        plan: next.plan && typeof next.plan === "object" ? next.plan : null,
        consent: Boolean(next.consent),
        hasProvider: Boolean(next.hasProvider),
      };
    }
    return state;
  }

  // ---------------------------------------------------------------------------
  // Rendering
  // ---------------------------------------------------------------------------

  function planBadge(plan) {
    if (plan && plan.review && typeof plan.review === "object") {
      const meta = REVIEW_META[plan.review.status] || REVIEW_META.on_track;
      return `<span class="tp-badge ${meta.cls}">${escapeHtml(meta.label)}</span>`;
    }
    return `<span class="tp-badge">${plan ? "7 天计划" : "AI 制定"}</span>`;
  }

  function subText(plan) {
    if (!plan) return "由 AI 根据你的每日数据制定并跟踪完成情况";
    const parts = [plan.title || "训练计划"];
    if (plan.goal) parts.push(plan.goal);
    if (plan.start_date && plan.end_date) parts.push(`${monthDay(plan.start_date)}–${monthDay(plan.end_date)}`);
    return parts.join(" · ");
  }

  function pendingToolsHtml() {
    if (!pending || !pending.tools || !pending.tools.length) return "";
    return `<div class="tp-tools">${pending.tools
      .map((t) => {
        const label = TOOL_LABELS[t.name] || t.name;
        const running = t.ok === null || t.ok === undefined;
        const cls = running ? "is-running" : t.ok ? "" : "is-error";
        return `<span class="ai-tool-chip ${cls}">${escapeHtml(label)}${cls === "is-error" ? " · 失败" : ""}</span>`;
      })
      .join("")}</div>`;
  }

  function reviewHtml(plan) {
    const r = plan && plan.review;
    if (!r || typeof r !== "object") return "";
    const meta = REVIEW_META[r.status] || REVIEW_META.on_track;
    const metaLine = [r.updatedAt ? `更新于 ${fmtTime(r.updatedAt)}` : "", r.model || ""].filter(Boolean).join(" · ");
    return `<div class="tp-review">
      <div class="tp-review-top">
        <span class="tp-review-title">${r.completion ? `AI 评估 · ${escapeHtml(r.completion)}` : "AI 评估"}</span>
        <span class="tp-badge ${meta.cls}">${escapeHtml(meta.label)}</span>
      </div>
      ${r.comment ? `<div class="tp-review-comment">${escapeHtml(r.comment)}</div>` : ""}
      ${metaLine ? `<div class="tp-review-meta">${escapeHtml(metaLine)}</div>` : ""}
    </div>`;
  }

  function targetText(target) {
    if (!target || typeof target !== "object") return "";
    const parts = [];
    if (target.min_duration_min) parts.push(`约 ${Math.round(Number(target.min_duration_min))} 分钟`);
    if (target.min_distance_km) parts.push(`${Number(target.min_distance_km)} 公里`);
    return parts.join(" · ");
  }

  function planDaysHtml(plan) {
    const days = Array.isArray(plan.days) ? plan.days : [];
    if (!days.length) return "";
    const today = todayStr();
    const rows = days
      .map((d) => {
        const kind = KIND_META[d.kind] || KIND_META.other;
        const status = STATUS_META[d.status] || STATUS_META.pending;
        const parts = dateParts(d.date);
        const target = targetText(d.target);
        return `<div class="tp-day${d.date === today ? " is-today" : ""}">
          <div class="tp-day-date"><div class="tp-day-md">${escapeHtml(parts.md)}</div><div class="tp-day-dow">${d.date === today ? "今天" : escapeHtml(parts.dow)}</div></div>
          <div class="tp-day-main">
            <div class="tp-day-title-row"><span class="tp-kind" style="color:${kind.color};background:${kind.bg}">${escapeHtml(kind.label)}</span><span class="tp-day-title">${escapeHtml(d.title || kind.label)}</span></div>
            ${d.detail ? `<div class="tp-day-detail">${escapeHtml(d.detail)}</div>` : ""}
            ${target ? `<div class="tp-day-detail">目标：${escapeHtml(target)}</div>` : ""}
            ${d.actual ? `<div class="tp-day-actual">实际：${escapeHtml(d.actual)}</div>` : ""}
            ${d.note ? `<div class="tp-day-note">${escapeHtml(d.note)}</div>` : ""}
          </div>
          <span class="tp-day-status ${status.cls}">${escapeHtml(status.label)}</span>
        </div>`;
      })
      .join("");
    return `${reviewHtml(plan)}<div class="tp-days">${rows}</div>`;
  }

  function instructionHtml() {
    const placeholder = state.plan
      ? "可选：告诉 AI 如何调整，例如：本周只有 3 天能跑，每次 30 分钟"
      : "可选：告诉 AI 你的目标或要求，例如：本周只有 3 天能跑，每次 30 分钟";
    return `<div class="tp-instruction-row">
      <input id="tp-instruction" class="ios-input" type="text" maxlength="200" autocomplete="off" placeholder="${placeholder}" value="${escapeHtml(lastInstruction)}">
      <div class="tp-chips">${QUICK_IDEAS.map((s) => `<button type="button" class="tp-chip" data-tp-chip="${escapeHtml(s)}">${escapeHtml(s)}</button>`).join("")}</div>
    </div>`;
  }

  function actionsHtml(plan, busy) {
    const disabled = busy ? " disabled" : "";
    if (!state.hasProvider && nativeApi()) {
      return `<div class="tp-actions"><button type="button" class="ai-btn ai-btn-primary" data-tp-action="settings">配置 AI 服务商</button></div>`;
    }
    if (!plan) {
      return `<div class="tp-actions">
        <button type="button" class="ai-btn ai-btn-primary" data-tp-action="generate"${disabled}>AI 制定计划</button>
        <button type="button" class="ai-btn ai-btn-secondary" data-tp-action="settings">AI 设置</button>
      </div>`;
    }
    return `<div class="tp-actions">
      <button type="button" class="ai-btn ai-btn-primary" data-tp-action="generate"${disabled}>让 AI 调整计划</button>
      <button type="button" class="ai-btn ai-btn-secondary" data-tp-action="check"${disabled}>AI 评估完成情况</button>
    </div>`;
  }

  function syncMoreToggle() {
    document.querySelectorAll("[data-plan-toggle]").forEach((btn) => btn.setAttribute("aria-checked", state.enabled ? "true" : "false"));
  }

  function render() {
    const section = $("training-plan-section");
    if (!section) return;
    if (nativeApi()) loadState();
    syncMoreToggle();
    if (!nativeApi() || !state.enabled) {
      section.classList.add("hidden");
      section.innerHTML = "";
      return;
    }
    section.classList.remove("hidden");
    const plan = state.plan;
    const busy = Boolean(pending) || state.busy;
    const progressText = pending ? pending.text : "AI 正在处理训练计划…";
    let body;
    if (busy) {
      body = `<div class="tp-progress"><span class="ai-spinner" aria-hidden="true"></span><span>${escapeHtml(progressText)}</span></div>${pendingToolsHtml()}`;
    } else if (!state.hasProvider) {
      body = '<div class="tp-empty">还没有配置 AI 服务商。在「更多 → AI 解读」中添加服务商并同意授权后，AI 就能读取你的近期睡眠、恢复与训练数据，为你制定每日训练计划并跟踪完成情况。</div>';
    } else if (!state.consent) {
      body = '<div class="tp-empty">让 AI 制定和评估训练计划会把你的健康数据发送给你配置的服务商。点击下方按钮并同意授权后即可开始。</div>' + instructionHtml();
    } else if (!plan) {
      body = '<div class="tp-empty">让 AI 读取你近期的睡眠、恢复与训练数据，为你制定接下来 7 天的训练计划；同步到新数据后 AI 会评估每天是否按计划完成。你也可以直接告诉 AI 你的目标或要求。</div>' + instructionHtml();
    } else {
      body = planDaysHtml(plan) + instructionHtml();
    }
    const note = plan ? '<div class="tp-hint">完成情况由 AI 读取本机训练与健康数据判断，可在「更多 → 训练计划」关闭此功能。</div>' : "";
    section.innerHTML = `<div class="card tp-card">
      <div class="tp-head">
        <div class="tp-head-left">
          <span class="tp-icon" aria-hidden="true">${CAL_ICON}</span>
          <div class="tp-head-text">
            <div class="tp-title-line"><h2 class="tp-title">训练计划</h2>${planBadge(plan)}</div>
            <div class="tp-sub">${escapeHtml(subText(plan))}</div>
          </div>
        </div>
      </div>
      ${body}
      ${busy ? "" : actionsHtml(plan, busy)}
      ${busy ? "" : note}
    </div>`;
  }

  // ---------------------------------------------------------------------------
  // Actions & events
  // ---------------------------------------------------------------------------

  function handleStartFailure(error, retry) {
    if (error === "consent") {
      if (typeof window.__aiAskConsent === "function") window.__aiAskConsent(retry);
      else showToast("需要先同意 AI 解读授权");
      return;
    }
    if (error === "provider") {
      showToast("请先添加 AI 服务商");
      if (typeof window.__aiOpenSettings === "function") window.__aiOpenSettings("list");
      return;
    }
    if (error === "disabled") {
      showToast("训练计划已在「更多」中关闭");
      loadState();
      render();
      return;
    }
    if (error === "noplan") {
      showToast("还没有训练计划");
      return;
    }
    showToast("无法开始，请稍后重试");
  }

  function startGenerate() {
    if (pending) return;
    const instruction = ($("tp-instruction")?.value || "").trim();
    const res = call("planGenerate", JSON.stringify({ instruction }));
    if (!res || !res.ok) {
      handleStartFailure(res && res.error, startGenerate);
      return;
    }
    pending = { requestId: res.requestId, action: "generate", text: "正在根据你的健康数据制定训练计划…", tools: [] };
    lastInstruction = "";
    render();
  }

  function startCheck() {
    if (pending) return;
    const res = call("planCheck");
    if (!res || !res.ok) {
      handleStartFailure(res && res.error, startCheck);
      return;
    }
    pending = { requestId: res.requestId, action: "check", text: "正在读取近期数据评估完成情况…", tools: [] };
    render();
  }

  function onAiEvent(ev) {
    if (!ev || typeof ev !== "object") return false;
    const isPlanEvent = typeof ev.type === "string" && ev.type.startsWith("plan_");
    const p = pending;
    if (!p || ev.requestId !== p.requestId) {
      // A background (auto) plan check finished: refresh the card if it is on screen.
      if (ev.type === "plan_done") {
        loadState();
        render();
        return true;
      }
      return isPlanEvent;
    }
    switch (ev.type) {
      case "status":
        p.text = p.action === "check" ? "正在读取近期数据评估完成情况…" : "正在思考训练安排…";
        render();
        return true;
      case "reasoning":
      case "delta":
        return true;
      case "tool_start":
        p.tools.push({ name: ev.name, ok: null });
        p.text = `正在查询${TOOL_LABELS[ev.name] || "健康数据"}…`;
        render();
        return true;
      case "tool_end": {
        const tool = p.tools.find((t) => t.name === ev.name && (t.ok === null || t.ok === undefined));
        if (tool) tool.ok = Boolean(ev.ok);
        render();
        return true;
      }
      case "plan_started":
        p.text = p.action === "check" ? "正在读取近期数据评估完成情况…" : "正在根据你的健康数据制定训练计划…";
        render();
        return true;
      case "plan_done":
        pending = null;
        loadState();
        render();
        haptic("confirm");
        showToast(ev.message || (p.action === "check" ? "已更新完成情况" : "训练计划已生成"));
        return true;
      case "plan_error":
        pending = null;
        render();
        haptic("reject");
        showToast(ev.message || "操作失败");
        return true;
      case "error":
        pending = null;
        render();
        if (ev.code !== "cancelled") {
          haptic("reject");
          showToast(ev.message || "请求失败");
        }
        return true;
      default:
        return false;
    }
  }

  function onSectionClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target) return;
    const chip = target.closest("[data-tp-chip]");
    if (chip) {
      const input = $("tp-instruction");
      if (input) {
        input.value = chip.dataset.tpChip || "";
        lastInstruction = input.value;
        input.focus();
      }
      haptic("tick");
      return;
    }
    const btn = target.closest("[data-tp-action]");
    if (!btn || btn.disabled) return;
    const action = btn.dataset.tpAction;
    haptic("tick");
    if (action === "generate") startGenerate();
    else if (action === "check") startCheck();
    else if (action === "settings") {
      if (typeof window.__aiOpenSettings === "function") window.__aiOpenSettings("list");
      else showToast("请在「更多 → AI 解读」中配置服务商");
    }
  }

  function onSectionInput(event) {
    if (event.target instanceof Element && event.target.id === "tp-instruction") lastInstruction = event.target.value;
  }

  function onMoreClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    const btn = target?.closest("[data-plan-toggle]");
    if (!btn) return;
    if (!nativeApi()) {
      showToast("训练计划需要在 Health Panel App 内使用");
      return;
    }
    haptic("tick");
    const next = !state.enabled;
    const res = call("planSetEnabled", next);
    if (res && res.ok !== false) {
      loadState();
      render();
      showToast(next ? "已开启训练计划" : "已关闭训练计划");
    }
  }

  function init() {
    window.__aiEventHooks = window.__aiEventHooks || [];
    window.__aiEventHooks.push(onAiEvent);
    const section = $("training-plan-section");
    section?.addEventListener("click", onSectionClick);
    section?.addEventListener("input", onSectionInput);
    $("tab-more")?.addEventListener("click", onMoreClick);
    window.__renderTrainingPlan = render;
    const tab = $("tab-workouts");
    if (tab && typeof MutationObserver === "function") {
      new MutationObserver(() => {
        if (!tab.classList.contains("hidden")) render();
      }).observe(tab, { attributes: true, attributeFilter: ["class"] });
    }
    // Refresh the toggle shown in 更多 when that tab becomes visible.
    const moreTab = $("tab-more");
    if (moreTab && typeof MutationObserver === "function") {
      new MutationObserver(() => {
        if (!moreTab.classList.contains("hidden")) {
          if (nativeApi()) loadState();
          syncMoreToggle();
        }
      }).observe(moreTab, { attributes: true, attributeFilter: ["class"] });
    }
    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
