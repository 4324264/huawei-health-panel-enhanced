/* 训练计划：
   - 体能训练页：训练计划卡片（AI 制定 / 调整 / 评估完成情况、手动编辑每天安排与计划信息）
   - 更多 → 训练计划「管理」：功能开关、个人信息、设备与训练条件（手动勾选 + 描述让 AI 自动勾选）、从本机读取身高体重
   原生桥：planState / planSetEnabled / planGenerate / planCheck / planSaveSettings / planAutoFill /
           planAutoEquipment / planUpdateDay / planUpdateMeta；事件通过 window.__aiEventHooks 接收。 */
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
  const KINDS = [
    { id: "run", label: "跑步" },
    { id: "walk", label: "步行" },
    { id: "strength", label: "力量" },
    { id: "cross", label: "交叉" },
    { id: "rest", label: "休息" },
    { id: "other", label: "其他" },
  ];
  const STATUS_META = {
    done: { label: "已完成", cls: "is-done" },
    partial: { label: "部分完成", cls: "is-partial" },
    missed: { label: "未完成", cls: "is-missed" },
    pending: { label: "待进行", cls: "is-pending" },
  };
  const EDIT_STATUSES = [
    { id: "pending", label: "待进行" },
    { id: "done", label: "已完成" },
    { id: "partial", label: "部分完成" },
    { id: "missed", label: "未完成" },
  ];
  const REVIEW_META = {
    on_track: { label: "按计划进行", cls: "is-ok" },
    behind: { label: "进度落后", cls: "is-warn" },
    ahead: { label: "超前完成", cls: "is-info" },
  };
  const GENDERS = [
    { id: "male", label: "男" },
    { id: "female", label: "女" },
    { id: "other", label: "其他" },
  ];
  const LEVELS = [
    { id: "beginner", label: "新手" },
    { id: "intermediate", label: "规律训练" },
    { id: "advanced", label: "进阶" },
  ];
  const EQUIPMENT = [
    { id: "watch", label: "运动手表 / 手环" },
    { id: "shoes", label: "跑鞋" },
    { id: "treadmill", label: "跑步机" },
    { id: "gym", label: "健身房器械" },
    { id: "dumbbell", label: "哑铃 / 壶铃" },
    { id: "band", label: "弹力带" },
    { id: "mat", label: "瑜伽垫" },
    { id: "bike", label: "自行车 / 骑行台" },
    { id: "pool", label: "游泳池" },
    { id: "rope", label: "跳绳" },
    { id: "outdoor", label: "户外跑步场地" },
    { id: "trail", label: "山地 / 徒步路线" },
  ];
  const EQUIPMENT_LABEL = Object.fromEntries(EQUIPMENT.map((e) => [e.id, e.label]));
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

  let state = {
    enabled: true,
    busy: false,
    plan: null,
    consent: false,
    hasProvider: false,
    profile: {},
    equipment: [],
    equipmentNote: "",
  };
  let pending = null; // { requestId, action: "generate"|"check"|"equipment", text, tools }
  let lastInstruction = "";
  let manageDraft = null;
  let editDraft = null;
  let metaDraft = null;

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

  function syncBack() {
    window.__syncNativeBackState?.();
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
        profile: next.profile && typeof next.profile === "object" ? { ...next.profile } : {},
        equipment: Array.isArray(next.equipment) ? next.equipment.filter((x) => typeof x === "string") : [],
        equipmentNote: typeof next.equipmentNote === "string" ? next.equipmentNote : "",
      };
      syncMoreManageHint();
    }
    return state;
  }

  function syncMoreManageHint() {
    const sub = document.querySelector("#training-plan-settings")?.closest(".settings-row")?.querySelector(".row-sub");
    if (sub) sub.textContent = state.enabled ? "AI 读取每日数据制定训练计划并跟踪完成情况" : "已关闭 · 可在此重新开启并设置个人信息与设备";
  }

  // ---------------------------------------------------------------------------
  // Glass dialog helpers
  // ---------------------------------------------------------------------------

  async function closeGlassDialog(dialog) {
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
    syncBack();
  }

  function bindGlassDialog(dialog, contentSelector, onClick, onInput) {
    if (!dialog) return;
    $(`${dialog.id.replace("-dialog", "-close")}`)?.addEventListener("click", () => closeGlassDialog(dialog));
    dialog.addEventListener("cancel", (event) => {
      event.preventDefault();
      closeGlassDialog(dialog);
    });
    dialog.addEventListener("click", (event) => {
      if (event.target === dialog) closeGlassDialog(dialog);
    });
    dialog.addEventListener("close", () => syncBack());
    dialog.nextElementSibling?.addEventListener("click", () => closeGlassDialog(dialog));
    $(contentSelector)?.addEventListener("click", onClick);
    if (onInput) $(contentSelector)?.addEventListener("input", onInput);
  }

  // ---------------------------------------------------------------------------
  // Workouts-page plan card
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
          <div class="tp-day-side">
            <span class="tp-day-status ${status.cls}">${escapeHtml(status.label)}</span>
            <button type="button" class="tp-day-edit" data-tp-action="edit-day" data-date="${escapeHtml(d.date)}">编辑</button>
          </div>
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

  function render() {
    const section = $("training-plan-section");
    if (!section) return;
    if (nativeApi()) loadState();
    if (!nativeApi() || !state.enabled) {
      section.classList.add("hidden");
      section.innerHTML = "";
      return;
    }
    section.classList.remove("hidden");
    const plan = state.plan;
    const busy = Boolean(pending && pending.action !== "equipment") || state.busy;
    const progressText = pending && pending.action !== "equipment" ? pending.text : "AI 正在处理训练计划…";
    let body;
    if (busy) {
      body = `<div class="tp-progress"><span class="ai-spinner" aria-hidden="true"></span><span>${escapeHtml(progressText)}</span></div>${pendingToolsHtml()}`;
    } else if (!state.hasProvider) {
      body = '<div class="tp-empty">还没有配置 AI 服务商。在「更多 → AI 解读」中添加服务商并同意授权后，AI 就能读取你的近期睡眠、恢复与训练数据，为你制定每日训练计划并跟踪完成情况。</div>';
    } else if (!state.consent) {
      body = '<div class="tp-empty">让 AI 制定和评估训练计划会把你的健康数据发送给你配置的服务商。点击下方按钮并同意授权后即可开始。</div>' + instructionHtml();
    } else if (!plan) {
      body = '<div class="tp-empty">让 AI 读取你近期的睡眠、恢复与训练数据，结合「更多 → 训练计划」里的个人信息与设备条件，为你制定接下来 7 天的训练计划；同步到新数据后 AI 会评估每天是否按计划完成。你也可以直接告诉 AI 你的目标或要求。</div>' + instructionHtml();
    } else {
      body = planDaysHtml(plan) + instructionHtml();
    }
    const note = plan ? '<div class="tp-hint">计划由 AI 生成，可点每天右侧的「编辑」手动调整；完成情况由 AI 读取本机数据判断；个人信息与设备条件在「更多 → 训练计划」中设置。</div>' : "";
    const editBtn = plan ? '<button type="button" class="tp-head-edit" data-tp-action="edit-plan">编辑计划</button>' : "";
    section.innerHTML = `<div class="card tp-card">
      <div class="tp-head">
        <div class="tp-head-left">
          <span class="tp-icon" aria-hidden="true">${CAL_ICON}</span>
          <div class="tp-head-text">
            <div class="tp-title-line"><h2 class="tp-title">训练计划</h2>${planBadge(plan)}</div>
            <div class="tp-sub">${escapeHtml(subText(plan))}</div>
          </div>
        </div>
        <div class="tp-head-right">${editBtn}</div>
      </div>
      ${body}
      ${busy ? "" : actionsHtml(plan, busy)}
      ${busy ? "" : note}
    </div>`;
  }

  // ---------------------------------------------------------------------------
  // Manage dialog (更多 → 训练计划 → 管理)
  // ---------------------------------------------------------------------------

  function chipsHtml(items, selected, attr) {
    const set = new Set(Array.isArray(selected) ? selected : selected ? [selected] : []);
    return items
      .map((item) => {
        const on = set.has(item.id);
        return `<button type="button" class="tp-select-chip${on ? " is-selected" : ""}" data-${attr}="${escapeHtml(item.id)}" aria-pressed="${on ? "true" : "false"}"><span class="tp-chip-check" aria-hidden="true">✓</span>${escapeHtml(item.label)}</button>`;
      })
      .join("");
  }

  function openManageDialog() {
    const dialog = $("tp-manage-dialog");
    if (!dialog) return;
    if (nativeApi()) loadState();
    const p = state.profile || {};
    manageDraft = {
      enabled: state.enabled,
      profile: {
        gender: p.gender || "",
        age: p.age != null ? String(p.age) : "",
        height_cm: p.height_cm != null ? String(p.height_cm) : "",
        weight_kg: p.weight_kg != null ? String(p.weight_kg) : "",
        level: p.level || "",
        goal: p.goal || "",
        limits: p.limits || "",
      },
      equipment: state.equipment.slice(),
      equipmentNote: state.equipmentNote || "",
    };
    renderManage();
    if (!dialog.open) {
      dialog.showModal();
      syncBack();
    }
  }

  function renderManage() {
    const box = $("tp-manage-content");
    if (!box || !manageDraft) return;
    if (!nativeApi()) {
      box.innerHTML = '<div class="ai-settings-note">训练计划需要在 Health Panel App 内使用。</div>';
      return;
    }
    const d = manageDraft;
    box.innerHTML = `
      <div class="ai-settings-card">
        <div class="ai-settings-row">
          <div>
            <div class="row-title">启用训练计划</div>
            <div class="row-sub">关闭后体能训练页不显示训练计划卡片，也不会自动评估完成情况</div>
          </div>
          <button type="button" class="ios-switch-btn" role="switch" aria-checked="${d.enabled ? "true" : "false"}" aria-label="启用训练计划" data-mg-enabled><span class="ios-switch" aria-hidden="true"><span class="ios-switch-knob"></span></span></button>
        </div>
      </div>

      <div class="ai-settings-section-title">个人信息</div>
      <div class="ai-settings-card">
        <div class="tp-field">
          <span class="field-label">性别</span>
          <div class="tp-chip-group" id="mg-gender">${chipsHtml(GENDERS, d.profile.gender, "mg-gender")}</div>
        </div>
        <div class="tp-form-grid">
          <label class="tp-field"><span class="field-label">年龄（岁）</span><input id="mg-age" class="ios-input" type="number" inputmode="numeric" min="10" max="100" step="1" value="${escapeHtml(d.profile.age)}"></label>
          <label class="tp-field"><span class="field-label">身高（cm）</span><input id="mg-height" class="ios-input" type="number" inputmode="decimal" min="100" max="250" step="0.5" value="${escapeHtml(d.profile.height_cm)}"></label>
          <label class="tp-field"><span class="field-label">体重（kg）</span><input id="mg-weight" class="ios-input" type="number" inputmode="decimal" min="25" max="300" step="0.1" value="${escapeHtml(d.profile.weight_kg)}"></label>
        </div>
        <div class="tp-field">
          <span class="field-label">训练水平</span>
          <div class="tp-chip-group" id="mg-level">${chipsHtml(LEVELS, d.profile.level, "mg-level")}</div>
        </div>
        <label class="tp-field"><span class="field-label">训练目标</span><input id="mg-goal" class="ios-input" type="text" maxlength="120" autocomplete="off" placeholder="例如：减脂 / 备战 10 公里 / 保持健康" value="${escapeHtml(d.profile.goal)}"></label>
        <label class="tp-field"><span class="field-label">伤病或限制</span><input id="mg-limits" class="ios-input" type="text" maxlength="160" autocomplete="off" placeholder="例如：膝盖偶尔不适，避免长距离下坡（可留空）" value="${escapeHtml(d.profile.limits)}"></label>
        <div class="tp-inline-action">
          <button type="button" class="ios-btn-secondary" data-mg-action="autofill">从本机健康数据读取身高体重</button>
          <span class="ai-field-hint" id="mg-autofill-hint">读取体脂秤记录里的身高、体重、年龄和性别</span>
        </div>
      </div>

      <div class="ai-settings-section-title">设备与训练条件</div>
      <div class="ai-settings-card">
        <div class="ai-field-hint">勾选你目前拥有的设备和场地，AI 制定计划时只会安排你具备条件的训练（例如只有手环和跑鞋时不会安排器械力量训练或游泳）。</div>
        <div class="tp-chip-group tp-equip-grid" id="mg-equip">${chipsHtml(EQUIPMENT, d.equipment, "mg-equip")}</div>
        <label class="tp-field"><span class="field-label">或者直接告诉 AI 你有什么</span><input id="mg-equip-note" class="ios-input" type="text" maxlength="200" autocomplete="off" placeholder="例如：只有运动手环和跑鞋，平时在小区户外跑步，没有健身房器械" value="${escapeHtml(d.equipmentNote)}"></label>
        <div class="tp-inline-action">
          <button type="button" class="ios-btn-secondary" data-mg-action="auto-equip" id="mg-auto-equip-btn">让 AI 根据描述自动勾选</button>
          <span class="ai-field-hint" id="mg-equip-hint">AI 会结合你的描述与本机训练记录勾选上面的设备，可再手动调整</span>
        </div>
      </div>

      <div class="ai-settings-note">AI 制定计划时会参考以上个人信息、设备条件以及从本机健康数据读取的睡眠、恢复与训练记录。个人信息与设备条件可以同时手动填写和交给 AI 识别。</div>
      <div class="tp-form-actions">
        <button type="button" class="ai-btn ai-btn-secondary" data-mg-action="cancel">取消</button>
        <button type="button" class="ai-btn ai-btn-primary" data-mg-action="save">保存</button>
      </div>`;
    if (pending && pending.action === "equipment") setManageEquipHint(pending.text, true);
  }

  function syncManageInputs() {
    if (!manageDraft) return;
    const age = $("mg-age")?.value.trim();
    const height = $("mg-height")?.value.trim();
    const weight = $("mg-weight")?.value.trim();
    manageDraft.profile.age = age || "";
    manageDraft.profile.height_cm = height || "";
    manageDraft.profile.weight_kg = weight || "";
    manageDraft.profile.goal = $("mg-goal")?.value || "";
    manageDraft.profile.limits = $("mg-limits")?.value || "";
    manageDraft.equipmentNote = $("mg-equip-note")?.value || "";
  }

  function setManageChip(groupId, value, multi) {
    const group = $(groupId);
    if (!group) return;
    const key = groupId === "mg-gender" ? "mgGender" : groupId === "mg-level" ? "mgLevel" : "mgEquip";
    group.querySelectorAll(".tp-select-chip").forEach((chip) => {
      const id = chip.dataset[key];
      const on = multi ? (value || []).includes(id) : id === value;
      chip.classList.toggle("is-selected", on);
      chip.setAttribute("aria-pressed", on ? "true" : "false");
    });
  }

  function setManageEquipHint(text, pendingState, isError) {
    const hint = $("mg-equip-hint");
    if (hint) {
      hint.innerHTML = pendingState
        ? `<span class="ai-spinner" style="width:11px;height:11px;border-width:1.5px;vertical-align:-1px;margin-right:4px"></span>${escapeHtml(text || "")}`
        : escapeHtml(text || "");
      hint.style.color = isError ? "var(--apple-red)" : "";
    }
    const btn = $("mg-auto-equip-btn");
    if (btn) btn.disabled = Boolean(pendingState);
  }

  function onManageClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !manageDraft) return;
    if (target.closest("[data-mg-enabled]")) {
      manageDraft.enabled = !manageDraft.enabled;
      target.closest("[data-mg-enabled]")?.setAttribute("aria-checked", manageDraft.enabled ? "true" : "false");
      haptic("tick");
      return;
    }
    const gender = target.closest("[data-mg-gender]");
    if (gender) {
      const id = gender.dataset.mgGender || "";
      manageDraft.profile.gender = manageDraft.profile.gender === id ? "" : id;
      setManageChip("mg-gender", manageDraft.profile.gender, false);
      haptic("tick");
      return;
    }
    const level = target.closest("[data-mg-level]");
    if (level) {
      const id = level.dataset.mgLevel || "";
      manageDraft.profile.level = manageDraft.profile.level === id ? "" : id;
      setManageChip("mg-level", manageDraft.profile.level, false);
      haptic("tick");
      return;
    }
    const equip = target.closest("[data-mg-equip]");
    if (equip) {
      const id = equip.dataset.mgEquip || "";
      const set = new Set(manageDraft.equipment);
      if (set.has(id)) set.delete(id);
      else set.add(id);
      manageDraft.equipment = Array.from(set);
      setManageChip("mg-equip", manageDraft.equipment, true);
      haptic("tick");
      return;
    }
    const action = target.closest("[data-mg-action]")?.dataset.mgAction;
    if (!action) return;
    if (action === "cancel") {
      closeGlassDialog($("tp-manage-dialog"));
      return;
    }
    if (action === "autofill") {
      syncManageInputs();
      haptic("tick");
      const res = call("planAutoFill");
      const hint = $("mg-autofill-hint");
      if (!res || !res.ok) {
        if (hint) {
          hint.textContent = (res && res.error) || "暂时无法读取本机身体数据";
          hint.style.color = "var(--apple-red)";
        }
        return;
      }
      const found = [];
      if (res.gender === "male" || res.gender === "female") {
        manageDraft.profile.gender = res.gender;
        setManageChip("mg-gender", res.gender, false);
        found.push(res.gender === "male" ? "性别男" : "性别女");
      }
      if (res.age) {
        manageDraft.profile.age = String(Math.round(Number(res.age)));
        if ($("mg-age")) $("mg-age").value = manageDraft.profile.age;
        found.push(`年龄 ${manageDraft.profile.age} 岁`);
      }
      if (res.height_cm) {
        manageDraft.profile.height_cm = String(Math.round(Number(res.height_cm) * 10) / 10);
        if ($("mg-height")) $("mg-height").value = manageDraft.profile.height_cm;
        found.push(`身高 ${manageDraft.profile.height_cm} cm`);
      }
      if (res.weight_kg) {
        manageDraft.profile.weight_kg = String(Math.round(Number(res.weight_kg) * 10) / 10);
        if ($("mg-weight")) $("mg-weight").value = manageDraft.profile.weight_kg;
        found.push(`体重 ${manageDraft.profile.weight_kg} kg`);
      }
      if (hint) {
        if (found.length) {
          hint.textContent = `已读取：${found.join("、")}${res.body_fat_pct ? `（体脂 ${res.body_fat_pct}%）` : ""}`;
          hint.style.color = "";
        } else {
          hint.textContent = "本机暂未找到身体测量记录，可同步体脂秤数据后再试或手动填写";
          hint.style.color = "var(--apple-red)";
        }
      }
      return;
    }
    if (action === "auto-equip") {
      startAutoEquipment();
      return;
    }
    if (action === "save") {
      syncManageInputs();
      haptic("tick");
      const num = (v) => {
        const n = Number(String(v || "").trim());
        return Number.isFinite(n) && n > 0 ? n : null;
      };
      const profile = { ...manageDraft.profile };
      profile.age = num(profile.age);
      profile.height_cm = num(profile.height_cm);
      profile.weight_kg = num(profile.weight_kg);
      const payload = {
        enabled: manageDraft.enabled,
        profile,
        equipment: manageDraft.equipment,
        equipmentNote: manageDraft.equipmentNote.trim(),
      };
      const res = call("planSaveSettings", JSON.stringify(payload));
      if (res && res.ok === false) {
        showToast(res.error || "保存失败");
        return;
      }
      loadState();
      render();
      closeGlassDialog($("tp-manage-dialog"));
      showToast("训练计划设置已保存");
      return;
    }
  }

  function onManageInput(event) {
    if (!manageDraft) return;
    if (event.target instanceof Element && event.target.id === "mg-equip-note") {
      manageDraft.equipmentNote = event.target.value;
    }
  }

  function startAutoEquipment() {
    if (!manageDraft || (pending && pending.action === "equipment")) return;
    syncManageInputs();
    haptic("tick");
    const res = call("planAutoEquipment", JSON.stringify({ note: manageDraft.equipmentNote }));
    if (!res || !res.ok) {
      const err = res && res.error;
      if (err === "consent" && typeof window.__aiAskConsent === "function") {
        window.__aiAskConsent(startAutoEquipment);
        return;
      }
      handleStartFailure(err, startAutoEquipment);
      return;
    }
    pending = { requestId: res.requestId, action: "equipment", text: "AI 正在根据描述与训练记录勾选设备…" };
    setManageEquipHint(pending.text, true);
  }

  function applyEquipmentResult(equipment, reason) {
    const ids = (Array.isArray(equipment) ? equipment : []).filter((id) => EQUIPMENT_LABEL[id]);
    if (manageDraft) {
      manageDraft.equipment = ids;
      setManageChip("mg-equip", ids, true);
      const names = ids.map((id) => EQUIPMENT_LABEL[id]);
      const msg = ids.length
        ? `已自动勾选 ${ids.length} 项：${names.join("、")}${reason ? `（${reason}）` : ""}`
        : `AI 没有勾选任何设备${reason ? `：${reason}` : ""}，请手动勾选或补充描述`;
      setManageEquipHint(`${msg}。可手动调整后点「保存」。`, false);
    }
  }

  // ---------------------------------------------------------------------------
  // Day / meta edit dialogs
  // ---------------------------------------------------------------------------

  function openDayEditor(date) {
    const dialog = $("tp-day-dialog");
    const plan = state.plan;
    const day = plan && Array.isArray(plan.days) ? plan.days.find((d) => d.date === date) : null;
    if (!dialog || !day) return;
    editDraft = {
      date: day.date,
      kind: KIND_META[day.kind] ? day.kind : "other",
      title: day.title || "",
      detail: day.detail || "",
      duration: day.target && day.target.min_duration_min ? String(day.target.min_duration_min) : "",
      distance: day.target && day.target.min_distance_km ? String(day.target.min_distance_km) : "",
      status: STATUS_META[day.status] ? day.status : "pending",
      actual: day.actual || "",
      note: day.note || "",
    };
    renderDayEditor();
    if (!dialog.open) {
      dialog.showModal();
      syncBack();
    }
  }

  function renderDayEditor() {
    const box = $("tp-day-content");
    if (!box || !editDraft) return;
    const d = editDraft;
    const parts = dateParts(d.date);
    box.innerHTML = `
      <div class="ai-settings-card">
        <div class="tp-edit-head">
          <span class="tp-edit-date">${escapeHtml(d.date)} · ${escapeHtml(parts.dow)}${d.date === todayStr() ? " · 今天" : ""}</span>
          <span class="tp-badge">手动调整</span>
        </div>
        <div class="tp-field">
          <span class="field-label">类型</span>
          <div class="tp-chip-group" id="day-kind">${KINDS.map((k) => `<button type="button" class="tp-select-chip${k.id === d.kind ? " is-selected" : ""}" data-day-kind="${k.id}" aria-pressed="${k.id === d.kind ? "true" : "false"}">${escapeHtml(k.label)}</button>`).join("")}</div>
        </div>
        <label class="tp-field"><span class="field-label">标题</span><input id="day-title" class="ios-input" type="text" maxlength="40" autocomplete="off" value="${escapeHtml(d.title)}"></label>
        <label class="tp-field"><span class="field-label">安排说明</span><input id="day-detail" class="ios-input" type="text" maxlength="240" autocomplete="off" placeholder="时长 / 强度 / 心率区间或注意事项" value="${escapeHtml(d.detail)}"></label>
        <div class="tp-form-grid tp-form-grid-2">
          <label class="tp-field"><span class="field-label">目标时长（分钟）</span><input id="day-duration" class="ios-input" type="number" inputmode="decimal" min="0" max="600" step="1" value="${escapeHtml(d.duration)}"></label>
          <label class="tp-field"><span class="field-label">目标距离（公里）</span><input id="day-distance" class="ios-input" type="number" inputmode="decimal" min="0" max="300" step="0.1" value="${escapeHtml(d.distance)}"></label>
        </div>
        <div class="tp-field">
          <span class="field-label">完成状态</span>
          <div class="tp-chip-group" id="day-status">${EDIT_STATUSES.map((s) => `<button type="button" class="tp-select-chip${s.id === d.status ? " is-selected" : ""}" data-day-status="${s.id}" aria-pressed="${s.id === d.status ? "true" : "false"}">${escapeHtml(s.label)}</button>`).join("")}</div>
        </div>
        <label class="tp-field"><span class="field-label">实际完成情况</span><input id="day-actual" class="ios-input" type="text" maxlength="120" autocomplete="off" placeholder="例如：跑步 5.2 公里 32 分钟" value="${escapeHtml(d.actual)}"></label>
        <label class="tp-field"><span class="field-label">备注 / 点评</span><input id="day-note" class="ios-input" type="text" maxlength="160" autocomplete="off" placeholder="可选" value="${escapeHtml(d.note)}"></label>
      </div>
      <div class="tp-form-actions">
        <button type="button" class="ai-btn ai-btn-secondary" data-day-action="cancel">取消</button>
        <button type="button" class="ai-btn ai-btn-primary" data-day-action="save">保存</button>
      </div>`;
  }

  function onDayClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !editDraft) return;
    const kind = target.closest("[data-day-kind]");
    if (kind) {
      editDraft.kind = kind.dataset.dayKind;
      $("day-kind")?.querySelectorAll(".tp-select-chip").forEach((c) => {
        const on = c.dataset.dayKind === editDraft.kind;
        c.classList.toggle("is-selected", on);
        c.setAttribute("aria-pressed", on ? "true" : "false");
      });
      haptic("tick");
      return;
    }
    const status = target.closest("[data-day-status]");
    if (status) {
      editDraft.status = status.dataset.dayStatus;
      $("day-status")?.querySelectorAll(".tp-select-chip").forEach((c) => {
        const on = c.dataset.dayStatus === editDraft.status;
        c.classList.toggle("is-selected", on);
        c.setAttribute("aria-pressed", on ? "true" : "false");
      });
      haptic("tick");
      return;
    }
    const action = target.closest("[data-day-action]")?.dataset.dayAction;
    if (!action) return;
    if (action === "cancel") {
      closeGlassDialog($("tp-day-dialog"));
      return;
    }
    if (action === "save") {
      haptic("tick");
      const num = (v) => {
        const n = Number(String(v || "").trim());
        return Number.isFinite(n) && n > 0 ? n : 0;
      };
      const duration = num($("day-duration")?.value);
      const distance = num($("day-distance")?.value);
      const targetObj = {};
      if (duration > 0) targetObj.min_duration_min = duration;
      if (distance > 0) targetObj.min_distance_km = distance;
      const payload = {
        date: editDraft.date,
        kind: editDraft.kind,
        title: $("day-title")?.value.trim() || "",
        detail: $("day-detail")?.value.trim() || "",
        status: editDraft.status,
        actual: $("day-actual")?.value.trim() || "",
        note: $("day-note")?.value.trim() || "",
        target: targetObj,
      };
      const res = call("planUpdateDay", JSON.stringify(payload));
      if (!res || !res.ok) {
        showToast((res && res.error) || "保存失败");
        return;
      }
      loadState();
      render();
      closeGlassDialog($("tp-day-dialog"));
      showToast("已更新当天安排");
    }
  }

  function openMetaEditor() {
    const dialog = $("tp-meta-dialog");
    const plan = state.plan;
    if (!dialog || !plan) return;
    metaDraft = { title: plan.title || "", goal: plan.goal || "", summary: plan.summary || "" };
    renderMetaEditor();
    if (!dialog.open) {
      dialog.showModal();
      syncBack();
    }
  }

  function renderMetaEditor() {
    const box = $("tp-meta-content");
    if (!box || !metaDraft) return;
    box.innerHTML = `
      <div class="ai-settings-card">
        <label class="tp-field"><span class="field-label">计划标题</span><input id="meta-title" class="ios-input" type="text" maxlength="24" autocomplete="off" value="${escapeHtml(metaDraft.title)}"></label>
        <label class="tp-field"><span class="field-label">计划目标</span><input id="meta-goal" class="ios-input" type="text" maxlength="80" autocomplete="off" value="${escapeHtml(metaDraft.goal)}"></label>
        <label class="tp-field"><span class="field-label">计划说明</span><input id="meta-summary" class="ios-input" type="text" maxlength="200" autocomplete="off" value="${escapeHtml(metaDraft.summary)}"></label>
      </div>
      <div class="tp-form-actions">
        <button type="button" class="ai-btn ai-btn-secondary" data-meta-action="cancel">取消</button>
        <button type="button" class="ai-btn ai-btn-primary" data-meta-action="save">保存</button>
      </div>`;
  }

  function onMetaClick(event) {
    const target = event.target instanceof Element ? event.target : null;
    if (!target || !metaDraft) return;
    const action = target.closest("[data-meta-action]")?.dataset.metaAction;
    if (!action) return;
    if (action === "cancel") {
      closeGlassDialog($("tp-meta-dialog"));
      return;
    }
    if (action === "save") {
      haptic("tick");
      const payload = {
        title: $("meta-title")?.value.trim() || "",
        goal: $("meta-goal")?.value.trim() || "",
        summary: $("meta-summary")?.value.trim() || "",
      };
      const res = call("planUpdateMeta", JSON.stringify(payload));
      if (!res || !res.ok) {
        showToast((res && res.error) || "保存失败");
        return;
      }
      loadState();
      render();
      closeGlassDialog($("tp-meta-dialog"));
      showToast("已更新计划信息");
    }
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
      if (ev.type === "plan_done") {
        loadState();
        render();
        return true;
      }
      return isPlanEvent;
    }
    if (p.action === "equipment") {
      switch (ev.type) {
        case "status":
          p.text = "AI 正在根据描述与训练记录勾选设备…";
          if ($("tp-manage-dialog")?.open) setManageEquipHint(p.text, true);
          return true;
        case "reasoning":
        case "delta":
          return true;
        case "tool_start":
          p.text = `正在查询${TOOL_LABELS[ev.name] || "健康数据"}…`;
          if ($("tp-manage-dialog")?.open) setManageEquipHint(p.text, true);
          return true;
        case "tool_end":
          return true;
        case "plan_started":
          p.text = "AI 正在根据描述与训练记录勾选设备…";
          if ($("tp-manage-dialog")?.open) setManageEquipHint(p.text, true);
          return true;
        case "plan_equipment_done": {
          pending = null;
          applyEquipmentResult(ev.equipment, ev.reason || "");
          haptic("confirm");
          return true;
        }
        case "plan_error":
        case "error": {
          pending = null;
          const msg = ev.message || "AI 自动勾选失败，请重试";
          if ($("tp-manage-dialog")?.open) setManageEquipHint(msg, false, true);
          if (ev.code !== "cancelled") {
            haptic("reject");
            showToast(msg);
          }
          return true;
        }
        default:
          return false;
      }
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
    else if (action === "edit-day") openDayEditor(btn.dataset.date || "");
    else if (action === "edit-plan") openMetaEditor();
    else if (action === "settings") {
      if (typeof window.__aiOpenSettings === "function") window.__aiOpenSettings("list");
      else showToast("请在「更多 → AI 解读」中配置服务商");
    }
  }

  function onSectionInput(event) {
    if (event.target instanceof Element && event.target.id === "tp-instruction") lastInstruction = event.target.value;
  }

  function init() {
    window.__aiEventHooks = window.__aiEventHooks || [];
    window.__aiEventHooks.push(onAiEvent);
    const section = $("training-plan-section");
    section?.addEventListener("click", onSectionClick);
    section?.addEventListener("input", onSectionInput);
    $("training-plan-settings")?.addEventListener("click", openManageDialog);
    bindGlassDialog($("tp-manage-dialog"), "tp-manage-content", onManageClick, onManageInput);
    bindGlassDialog($("tp-day-dialog"), "tp-day-content", onDayClick);
    bindGlassDialog($("tp-meta-dialog"), "tp-meta-content", onMetaClick);
    window.__renderTrainingPlan = render;
    const tab = $("tab-workouts");
    if (tab && typeof MutationObserver === "function") {
      new MutationObserver(() => {
        if (!tab.classList.contains("hidden")) render();
      }).observe(tab, { attributes: true, attributeFilter: ["class"] });
    }
    render();
  }

  if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", init);
  else init();
})();
