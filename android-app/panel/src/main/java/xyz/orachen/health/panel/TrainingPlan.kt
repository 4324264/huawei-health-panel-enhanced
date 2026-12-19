package xyz.orachen.health.panel

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate

/** Persists the optional AI training plan (feature switch + latest plan + last AI review time). */
internal class TrainingPlanStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("panel_plan", Context.MODE_PRIVATE)

    fun enabled(): Boolean = prefs.getBoolean("enabled", true)
    fun setEnabled(value: Boolean) = prefs.edit().putBoolean("enabled", value).apply()

    fun plan(): JSONObject? = prefs.getString("plan", null)?.let { runCatching { JSONObject(it) }.getOrNull() }
    fun savePlan(plan: JSONObject?) {
        if (plan == null) prefs.edit().remove("plan").apply()
        else prefs.edit().putString("plan", plan.toString()).apply()
    }

    fun lastCheckAt(): Long = prefs.getLong("last_check_at", 0L)
    fun setLastCheckAt(at: Long) = prefs.edit().putLong("last_check_at", at).apply()

    fun profile(): JSONObject = prefs.getString("profile", null)?.let { runCatching { JSONObject(it) }.getOrNull() } ?: JSONObject()
    fun saveProfile(profile: JSONObject) = prefs.edit().putString("profile", profile.toString()).apply()

    fun equipment(): JSONArray = prefs.getString("equipment", null)?.let { runCatching { JSONArray(it) }.getOrNull() } ?: JSONArray()
    fun saveEquipment(equipment: JSONArray) = prefs.edit().putString("equipment", equipment.toString()).apply()

    fun equipmentNote(): String = prefs.getString("equipment_note", "") ?: ""
    fun saveEquipmentNote(note: String) = prefs.edit().putString("equipment_note", note).apply()
}

/** Equipment / training-condition options the user can own; used by the plan form, prompts and AI auto-ticking. */
internal object TrainingPlanEquipment {
    val labels: Map<String, String> = linkedMapOf(
        "watch" to "运动手表或手环（可监测心率）",
        "shoes" to "跑鞋",
        "treadmill" to "跑步机",
        "gym" to "健身房器械",
        "dumbbell" to "哑铃或壶铃",
        "band" to "弹力带",
        "mat" to "瑜伽垫",
        "bike" to "自行车或骑行台",
        "pool" to "游泳池",
        "rope" to "跳绳",
        "outdoor" to "户外跑步场地",
        "trail" to "山地或徒步路线",
    )

    fun promptList(): String = labels.entries.joinToString("，") { "${it.key}=${it.value}" }
}

/** Parses the JSON that the AI returns for training-plan generation and completion review. */
internal object AiPlanParser {
    private val kinds = setOf("run", "strength", "cross", "walk", "rest", "other")
    private val dayStatuses = setOf("done", "partial", "missed", "pending")
    private val reviewStatuses = setOf("on_track", "behind", "ahead")
    private val fences = Regex("```(?:json)?", RegexOption.IGNORE_CASE)
    private val datePattern = Regex("^\\d{4}-\\d{2}-\\d{2}$")

    private fun extractObject(text: String): JSONObject? {
        val cleaned = text.replace(fences, "").trim()
        val start = cleaned.indexOf('{')
        val end = cleaned.lastIndexOf('}')
        if (start < 0 || end <= start) return null
        return runCatching { JSONObject(cleaned.substring(start, end + 1)) }.getOrNull()
    }

    /** Returns a normalized plan (days from today onward, chronological, initial statuses pending) or null. */
    fun parsePlan(text: String, today: LocalDate): JSONObject? {
        val root = extractObject(text) ?: return null
        val raw = root.optJSONObject("plan") ?: root
        val rawDays = raw.optJSONArray("days") ?: return null
        val collected = ArrayList<Pair<LocalDate, JSONObject>>()
        for (i in 0 until rawDays.length()) {
            val item = rawDays.optJSONObject(i) ?: continue
            val dateText = item.optString("date").trim()
            if (!datePattern.matches(dateText)) continue
            val date = runCatching { LocalDate.parse(dateText) }.getOrNull() ?: continue
            if (date < today) continue
            val kind = item.optString("kind").trim().lowercase().takeIf { it in kinds } ?: "other"
            val title = item.optString("title").trim().take(40).ifEmpty { kindLabel(kind) }
            val detail = item.optString("detail").trim().take(240)
            val day = JSONObject().put("date", dateText).put("kind", kind).put("title", title).put("detail", detail)
            val target = item.optJSONObject("target")
            if (target != null) {
                val clean = JSONObject()
                val duration = target.optDouble("min_duration_min", Double.NaN)
                if (!duration.isNaN() && duration > 0.0 && duration < 1440.0) clean.put("min_duration_min", duration)
                val distance = target.optDouble("min_distance_km", Double.NaN)
                if (!distance.isNaN() && distance > 0.0 && distance < 500.0) clean.put("min_distance_km", distance)
                if (clean.length() > 0) day.put("target", clean)
            }
            day.put("status", "pending").put("actual", "").put("note", "")
            collected.add(date to day)
        }
        val unique = LinkedHashMap<String, JSONObject>()
        for ((date, day) in collected.sortedBy { it.first }) {
            if (unique.size >= 14) break
            unique[date.toString()] = day
        }
        if (unique.isEmpty()) return null
        val days = JSONArray()
        for (day in unique.values) days.put(day)
        val dates = unique.keys.toList()
        return JSONObject()
            .put("title", raw.optString("title").trim().take(24).ifEmpty { "训练计划" })
            .put("goal", raw.optString("goal").trim().take(80))
            .put("summary", raw.optString("summary").trim().take(200))
            .put("days", days)
            .put("start_date", dates.first())
            .put("end_date", dates.last())
    }

    /** Returns `{days:[{date,status,actual,note}], completion, status, comment}` or null. */
    fun parseReview(text: String): JSONObject? {
        val root = extractObject(text) ?: return null
        val raw = root.optJSONObject("review") ?: root
        val rawDays = raw.optJSONArray("days") ?: JSONArray()
        val days = JSONArray()
        for (i in 0 until rawDays.length()) {
            val item = rawDays.optJSONObject(i) ?: continue
            val dateText = item.optString("date").trim()
            if (!datePattern.matches(dateText)) continue
            val status = item.optString("status").trim().lowercase().takeIf { it in dayStatuses } ?: "pending"
            days.put(
                JSONObject().put("date", dateText).put("status", status)
                    .put("actual", item.optString("actual").trim().take(120))
                    .put("note", item.optString("note").trim().take(160)),
            )
        }
        val completion = raw.optString("completion").trim().take(60)
        val comment = raw.optString("comment").trim().take(300)
        if (days.length() == 0 && completion.isEmpty() && comment.isEmpty()) return null
        return JSONObject().put("days", days).put("completion", completion)
            .put("status", raw.optString("status").trim().lowercase().takeIf { it in reviewStatuses } ?: "on_track")
            .put("comment", comment)
    }

    /** Parses the AI equipment suggestion: `{equipment:[ids], reason}`. Returns null when no valid JSON is found. */
    fun parseEquipment(text: String): JSONObject? {
        val root = extractObject(text) ?: return null
        val raw = root.optJSONArray("equipment")
        val picked = LinkedHashSet<String>()
        if (raw != null) {
            for (i in 0 until raw.length()) {
                val id = raw.optString(i).trim().lowercase()
                if (id in TrainingPlanEquipment.labels) picked.add(id)
            }
        }
        if (raw == null && root.optString("reason").isBlank()) return null
        val out = JSONArray()
        for (id in picked) out.put(id)
        return JSONObject().put("equipment", out).put("reason", root.optString("reason").trim().take(80))
    }

    private fun kindLabel(kind: String): String = when (kind) {
        "run" -> "跑步训练"
        "strength" -> "力量训练"
        "cross" -> "交叉训练"
        "walk" -> "步行"
        "rest" -> "休息日"
        else -> "训练"
    }
}
