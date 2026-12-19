"""Read-only export of the normalized panel database, shaped for Android Health Connect records.

Every record carries a stable ``id`` (used as Health Connect clientRecordId) and local-time
millisecond timestamps. The native layer maps each group onto the corresponding Health Connect
record type; nothing here performs I/O beyond reading ``panel.sqlite``.
"""
from __future__ import annotations

import datetime as dt
import json
import sqlite3
import time
from pathlib import Path

from db import open_health_db

HOUR_MS = 3600_000
MAX_RECORDS_PER_TYPE = 4000


def _day_start_ms(date_str: str) -> int:
    d = dt.datetime.strptime(date_str, "%Y-%m-%d")
    return int(d.timestamp() * 1000)


def _round(value, digits=1):
    try:
        return round(float(value), digits)
    except (TypeError, ValueError):
        return None


def _exercise_type(name: str | None) -> str:
    n = (name or "").strip()
    upper = n.upper()
    if "游泳" in n or "泳" in n:
        return "swimming_open_water" if ("开放" in n or "公开" in n or "户外" in n) else "swimming_pool"
    if "跑步" in n or "慢跑" in n or "马拉松" in n:
        return "running_treadmill" if ("室内" in n or "跑步机" in n) else "running"
    if "骑行" in n or "单车" in n or "自行车" in n:
        return "biking_stationary" if ("室内" in n or "动感" in n) else "biking"
    if "步行" in n or "走路" in n or "散步" in n:
        return "walking"
    if "徒步" in n or "登山" in n or "爬山" in n or "远足" in n or "越野" in n:
        return "hiking"
    if "力量" in n or "器械" in n or "健身" in n or "撸铁" in n:
        return "strength_training"
    if "瑜伽" in n:
        return "yoga"
    if "椭圆" in n:
        return "elliptical"
    if "划船" in n:
        return "rowing_machine"
    if "HIIT" in upper or "高强度间歇" in n:
        return "hiit"
    if "篮球" in n:
        return "basketball"
    if "羽毛球" in n:
        return "badminton"
    if "足球" in n:
        return "soccer"
    if "跳绳" in n:
        return "jump_rope"
    if "舞蹈" in n or "跳舞" in n:
        return "dancing"
    if "网球" in n:
        return "tennis"
    if "乒乓" in n:
        return "table_tennis"
    if "滑雪" in n:
        return "skiing"
    if "划水" in n or "桨板" in n:
        return "paddling"
    return "other"


def _clamp(value, low, high):
    return max(low, min(high, value))


def _rows(con: sqlite3.Connection, sql: str, params=()):
    try:
        return con.execute(sql, params).fetchall()
    except sqlite3.Error:
        return []


def export_records(database_path, since_ms: int = 0) -> str:
    db = Path(database_path)
    if not db.is_file():
        return "{}"
    con = open_health_db(db, readonly=True)
    try:
        return json.dumps(_build(con, int(since_ms or 0)), ensure_ascii=False, separators=(",", ":"))
    finally:
        con.close()


def _build(con: sqlite3.Connection, since_ms: int) -> dict:
    now_ms = int(time.time() * 1000)
    out: dict[str, list] = {}

    def add(kind: str, record: dict):
        out.setdefault(kind, []).append(record)

    # ---- daily aggregates: steps / active calories / distance / basal metabolic rate ----
    hourly: dict[tuple[str, int], dict] = {}
    for r in _rows(
        con,
        "SELECT metric, date, ts_ms, value FROM vitals_points "
        "WHERE metric IN ('steps_hourly', 'calories_hourly') AND ts_ms + ? > ? ORDER BY ts_ms",
        (HOUR_MS, since_ms),
    ):
        hour_ms = (int(r["ts_ms"]) // HOUR_MS) * HOUR_MS
        slot = hourly.setdefault((r["date"], hour_ms), {})
        slot["steps" if r["metric"] == "steps_hourly" else "calories"] = r["value"]
    days_with_hourly_steps = {key[0] for key, slot in hourly.items() if slot.get("steps") is not None}
    days_with_hourly_calories = {key[0] for key, slot in hourly.items() if slot.get("calories") is not None}

    for r in _rows(
        con,
        "SELECT date, steps, calories_kcal, distance_m, basal_metabolism_kcal, hr_rest FROM daily_summary ORDER BY date",
    ):
        date_str = r["date"]
        day_start = _day_start_ms(date_str)
        day_end = day_start + 24 * HOUR_MS
        if day_end <= since_ms:
            continue
        day_end_capped = min(day_end, now_ms)
        if day_end_capped <= day_start:
            continue
        # steps
        if date_str in days_with_hourly_steps:
            for (d, hour_ms), slot in sorted(hourly.items()):
                if d != date_str:
                    continue
                value = _round(slot.get("steps"), 0)
                end = min(hour_ms + HOUR_MS, day_end_capped)
                if value is None or value <= 0 or end <= hour_ms:
                    continue
                add("steps", {"id": f"hp-steps-{hour_ms}", "start_ms": hour_ms, "end_ms": end, "count": int(value)})
        elif r["steps"] is not None and r["steps"] > 0 and day_start + HOUR_MS > since_ms:
            add("steps", {"id": f"hp-steps-{date_str}", "start_ms": day_start, "end_ms": day_end_capped, "count": int(r["steps"])})
        # active calories
        if date_str in days_with_hourly_calories:
            for (d, hour_ms), slot in sorted(hourly.items()):
                if d != date_str:
                    continue
                value = _round(slot.get("calories"), 2)
                end = min(hour_ms + HOUR_MS, day_end_capped)
                if value is None or value <= 0 or end <= hour_ms:
                    continue
                add("active_calories", {"id": f"hp-active-{hour_ms}", "start_ms": hour_ms, "end_ms": end, "kcal": value})
        elif r["calories_kcal"] is not None and r["calories_kcal"] > 0 and day_start + HOUR_MS > since_ms:
            add("active_calories", {"id": f"hp-active-{date_str}", "start_ms": day_start, "end_ms": day_end_capped, "kcal": _round(r["calories_kcal"], 2)})
        # distance
        if r["distance_m"] is not None and r["distance_m"] > 0 and day_start + HOUR_MS > since_ms:
            add("distance", {"id": f"hp-distance-{date_str}", "start_ms": day_start, "end_ms": day_end_capped, "meters": _round(r["distance_m"], 1)})
        # basal metabolic rate (kcal/day) as a sample at local noon
        if r["basal_metabolism_kcal"] is not None and r["basal_metabolism_kcal"] > 0:
            at = min(day_start + 12 * HOUR_MS, now_ms)
            if at > since_ms:
                add("basal_metabolic_rate", {"id": f"hp-bmr-{date_str}", "time_ms": at, "kcal_per_day": _round(r["basal_metabolism_kcal"], 1)})
        # resting heart rate sample at local 08:00
        if r["hr_rest"] is not None and 25 <= r["hr_rest"] <= 220:
            at = min(day_start + 8 * HOUR_MS, now_ms)
            if at > since_ms:
                add("resting_heart_rate", {"id": f"hp-rhr-{date_str}", "time_ms": at, "bpm": int(round(r["hr_rest"]))})

    # ---- heart rate, grouped into hourly records ----
    hr_buckets: dict[int, list[tuple[int, int]]] = {}
    for r in _rows(
        con,
        "SELECT ts_ms, value FROM vitals_points WHERE metric = 'heart_rate' AND ts_ms + ? > ? ORDER BY ts_ms",
        (HOUR_MS, since_ms),
    ):
        bpm = int(round(r["value"]))
        if not 25 <= bpm <= 260:
            continue
        ts = int(r["ts_ms"])
        if ts > now_ms:
            continue
        hr_buckets.setdefault((ts // HOUR_MS) * HOUR_MS, []).append((ts, bpm))
    for hour_ms, samples in sorted(hr_buckets.items()):
        end = min(hour_ms + HOUR_MS, now_ms)
        if end <= hour_ms:
            continue
        samples = [(ts, bpm) for ts, bpm in samples if hour_ms <= ts <= end]
        if not samples:
            continue
        add("heart_rate", {
            "id": f"hp-hr-{hour_ms}", "start_ms": hour_ms, "end_ms": end,
            "samples": [{"ts_ms": ts, "bpm": bpm} for ts, bpm in samples],
        })

    # ---- point vitals: HRV, SpO2, body temperature ----
    for r in _rows(
        con,
        "SELECT metric, ts_ms, value FROM vitals_points WHERE metric IN ('hrv_rmssd', 'hrv', 'spo2', 'body_temperature') AND ts_ms >= ? ORDER BY ts_ms",
        (since_ms,),
    ):
        ts = int(r["ts_ms"])
        if ts > now_ms:
            continue
        value = _round(r["value"], 2)
        if value is None:
            continue
        if r["metric"] in ("hrv_rmssd", "hrv"):
            if 1 <= value <= 500:
                add("hrv", {"id": f"hp-hrv-{ts}", "time_ms": ts, "ms": value})
        elif r["metric"] == "spo2":
            if 50 <= value <= 100:
                add("oxygen_saturation", {"id": f"hp-spo2-{ts}", "time_ms": ts, "pct": _round(value, 1)})
        elif r["metric"] == "body_temperature":
            if 25 <= value <= 45:
                add("body_temperature", {"id": f"hp-bt-{ts}", "time_ms": ts, "celsius": value})

    # ---- sleep sessions with stages ----
    for r in _rows(
        con,
        "SELECT start_ms, end_ms, session_type, stages_json, avg_breath_rate FROM sleep_sessions WHERE end_ms > ? ORDER BY start_ms",
        (since_ms,),
    ):
        start, end = int(r["start_ms"]), min(int(r["end_ms"]), now_ms)
        if end <= start:
            continue
        stages = []
        try:
            parsed = json.loads(r["stages_json"]) if r["stages_json"] else []
        except (TypeError, ValueError):
            parsed = []
        if isinstance(parsed, list):
            for item in parsed:
                if not isinstance(item, dict):
                    continue
                code = str(item.get("stage") or "")
                if code not in ("deep", "light", "rem", "awake"):
                    continue
                s, e = int(item.get("start_ms") or 0), int(item.get("end_ms") or 0)
                s, e = _clamp(s, start, end), _clamp(e, start, end)
                if e > s:
                    stages.append({"start_ms": s, "end_ms": e, "type": code})
        stages.sort(key=lambda st: st["start_ms"])
        add("sleep", {
            "id": f"hp-sleep-{start}", "start_ms": start, "end_ms": end,
            "title": "小睡" if r["session_type"] == "nap" else "夜间睡眠", "stages": stages,
        })
        rate = _round(r["avg_breath_rate"], 1)
        if rate is not None and 4 <= rate <= 40:
            add("respiratory_rate", {"id": f"hp-rr-{start}", "time_ms": min((start + end) // 2, now_ms), "rpm": rate})

    # ---- workouts ----
    for r in _rows(con, "SELECT start_ms, end_ms, sport_name FROM workouts WHERE end_ms > ? ORDER BY start_ms", (since_ms,)):
        start, end = int(r["start_ms"]), min(int(r["end_ms"]), now_ms)
        if end <= start:
            continue
        name = r["sport_name"] or "运动"
        add("exercise", {
            "id": f"hp-workout-{start}", "start_ms": start, "end_ms": end,
            "title": name, "type": _exercise_type(name),
        })

    # ---- body composition ----
    for r in _rows(
        con,
        "SELECT start_ms, weight_kg, body_fat_pct, water_mass_kg, bone_salt_kg, muscle_mass_kg, height_cm, bmr_kcal "
        "FROM body_composition WHERE start_ms > ? ORDER BY start_ms",
        (since_ms - 1,),
    ):
        ts = int(r["start_ms"])
        if ts > now_ms:
            continue
        weight = _round(r["weight_kg"], 2)
        if weight is not None and 20 <= weight <= 400:
            add("weight", {"id": f"hp-weight-{ts}", "time_ms": ts, "kg": weight})
        fat = _round(r["body_fat_pct"], 1)
        if fat is not None and 3 <= fat <= 75:
            add("body_fat", {"id": f"hp-fat-{ts}", "time_ms": ts, "pct": fat})
            if weight:
                lean = _round(weight * (1 - fat / 100.0), 2)
                if lean and 10 <= lean <= 300:
                    add("lean_body_mass", {"id": f"hp-lean-{ts}", "time_ms": ts, "kg": lean})
        water = _round(r["water_mass_kg"], 2)
        if water is not None and 5 <= water <= 200:
            add("body_water", {"id": f"hp-water-{ts}", "time_ms": ts, "kg": water})
        bone = _round(r["bone_salt_kg"], 2)
        if bone is not None and 0.5 <= bone <= 15:
            add("bone_mass", {"id": f"hp-bone-{ts}", "time_ms": ts, "kg": bone})
        height = _round(r["height_cm"], 1)
        if height is not None and 90 <= height <= 250:
            add("height", {"id": f"hp-height-{ts}", "time_ms": ts, "cm": height})
        bmr = _round(r["bmr_kcal"], 1)
        if bmr is not None and 300 <= bmr <= 6000:
            add("basal_metabolic_rate", {"id": f"hp-bmr-scale-{ts}", "time_ms": ts, "kcal_per_day": bmr})

    for kind, items in list(out.items()):
        if len(items) > MAX_RECORDS_PER_TYPE:
            out[kind] = items[-MAX_RECORDS_PER_TYPE:]
    return out
