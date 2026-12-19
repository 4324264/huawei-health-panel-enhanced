package xyz.orachen.health.panel

import android.content.Context
import org.json.JSONArray
import org.json.JSONObject
import java.time.LocalDate
import java.util.concurrent.ExecutorService
import java.util.concurrent.Executors

/**
 * Runs the in-app AI 解读 feature: the insight run behind the summary card, the tool-calling chat,
 * connection tests and the optional auto-refresh after new health data arrives.
 */
internal class AiController(
    private val store: AiProviderStore,
    private val planStore: TrainingPlanStore,
    private val transport: AiTransport,
    private val toolExecutor: (String, JSONObject) -> String,
    private val emit: (JSONObject) -> Unit,
    private val profileReader: () -> String = { "{\"ok\":false}" },
) {
    constructor(context: Context, toolExecutor: (String, JSONObject) -> String, emit: (JSONObject) -> Unit) :
        this(AiProviderStore(context), TrainingPlanStore(context), HttpAiTransport(), toolExecutor, emit)

    constructor(
        context: Context,
        toolExecutor: (String, JSONObject) -> String,
        profileReader: () -> String,
        emit: (JSONObject) -> Unit,
    ) : this(AiProviderStore(context), TrainingPlanStore(context), HttpAiTransport(), toolExecutor, emit, profileReader)

    private val protocol = PanelMcpProtocol { name, arguments -> toolExecutor(name, arguments) }
    private val tools: JSONArray = protocol.toolDefinitions()
    private val agentExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private val testExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    @Volatile private var currentToken: AiCancelToken? = null
    @Volatile private var currentRequest: String? = null
    @Volatile private var running = false
    @Volatile private var planRequest: String? = null
    @Volatile private var lastAutoUpdate = 0L
    @Volatile private var lastAutoPlanCheck = 0L
    private var sequence = 0

    fun state(): JSONObject {
        val providers = JSONArray()
        for (provider in store.list()) providers.put(provider.toJson())
        val sessionId = store.activeSessionId()
        val transcript = if (sessionId != null) store.sessionMessages(sessionId) else JSONArray()
        return JSONObject()
            .put("providers", providers)
            .put("activeId", store.activeId() ?: JSONObject.NULL)
            .put("consent", store.consent())
            .put("autoUpdate", store.autoUpdate())
            .put("busy", running)
            .put("insight", store.insight() ?: JSONObject.NULL)
            .put("sessionId", sessionId ?: JSONObject.NULL)
            .put("sessions", store.sessionSummaries())
            .put("transcript", transcript)
            .put("presets", AiPresets.presetsJson())
    }

    /** Called when the AI page opens: resumes today's conversation or starts a new one for the day. */
    fun ensureTodaySession(): JSONObject = runCatching {
        store.ensureTodaySession(LocalDate.now().toString())
        JSONObject().put("ok", true)
    }.getOrElse { JSONObject().put("ok", false).put("error", it.message ?: "无法开始新对话") }

    fun newSession(): JSONObject = runCatching {
        store.newSession(LocalDate.now().toString())
        JSONObject().put("ok", true)
    }.getOrElse { JSONObject().put("ok", false).put("error", it.message ?: "无法开启新对话") }

    fun selectSession(id: String): JSONObject = runCatching {
        store.selectSession(id)
        JSONObject().put("ok", true)
    }.getOrElse { JSONObject().put("ok", false).put("error", it.message ?: "无法打开对话") }

    fun saveProvider(input: JSONObject): JSONObject = try {
        JSONObject().put("ok", true).put("provider", store.save(input).toJson())
    } catch (error: IllegalArgumentException) {
        JSONObject().put("ok", false).put("error", error.message ?: "保存失败")
    }

    fun deleteProvider(id: String) {
        store.delete(id)
    }

    fun setActive(id: String) {
        store.setActive(id)
    }

    fun setConsent(value: Boolean) = store.setConsent(value)
    fun setAutoUpdate(value: Boolean) = store.setAutoUpdate(value)
    fun clearTranscript() = store.clearTranscript()
    fun clearInsight() = store.clearInsight()

    fun testProvider(id: String): JSONObject {
        val provider = store.list().firstOrNull { it.id == id }
            ?: return JSONObject().put("ok", false).put("error", "服务商不存在")
        val key = store.keyFor(id)
        val requestId = "t" + synchronized(this) { ++sequence }
        testExecutor.execute {
            val started = System.nanoTime()
            val result = try {
                val messages = JSONArray().put(JSONObject().put("role", "user").put("content", "请只回复 OK"))
                val turn = transport.complete(AiCancelToken(), provider.baseUrl, key, provider.model, provider.preset, false, messages, JSONArray()) {}
                val latency = (System.nanoTime() - started) / 1_000_000
                JSONObject().put("type", "test").put("requestId", requestId).put("ok", true)
                    .put("message", "连接正常").put("latencyMs", latency).put("model", provider.model)
            } catch (error: AiException) {
                JSONObject().put("type", "test").put("requestId", requestId).put("ok", false)
                    .put("message", error.message ?: "连接失败").put("latencyMs", 0).put("model", provider.model)
            } catch (error: Exception) {
                JSONObject().put("type", "test").put("requestId", requestId).put("ok", false)
                    .put("message", "连接失败：${error.message ?: "未知错误"}").put("latencyMs", 0).put("model", provider.model)
            }
            emitSafely(result)
        }
        return JSONObject().put("ok", true).put("requestId", requestId)
    }

    /** Fetches the provider's OpenAI-compatible `GET /models` list for the saved-provider model picker. */
    fun listModels(id: String): JSONObject {
        val provider = store.list().firstOrNull { it.id == id }
            ?: return JSONObject().put("ok", false).put("error", "服务商不存在")
        return fetchModels(
            JSONObject().put("id", provider.id).put("baseUrl", provider.baseUrl).put("preset", provider.preset),
        )
    }

    /**
     * Fetches `GET .../models` for a provider draft as well: baseUrl comes from the form and an
     * unsaved API Key may be passed directly; an empty key falls back to the stored one (by id).
     */
    fun fetchModels(input: JSONObject): JSONObject {
        val baseUrl = input.optString("baseUrl").trim()
        val id = input.optString("id").trim()
        val offeredKey = input.optString("apiKey").trim()
        val key = when {
            offeredKey.isNotEmpty() && offeredKey != "null" -> offeredKey
            id.isNotEmpty() && id != "null" -> store.keyFor(id)
            else -> null
        }
        val url = try {
            AiPresets.modelsUrl(baseUrl)
        } catch (error: IllegalArgumentException) {
            return JSONObject().put("ok", false).put("error", error.message ?: "接口地址不正确")
        }
        val requestId = "m" + synchronized(this) { ++sequence }
        testExecutor.execute {
            var event: JSONObject
            try {
                val connection = (java.net.URL(url).openConnection() as java.net.HttpURLConnection).apply {
                    requestMethod = "GET"
                    connectTimeout = 15_000
                    readTimeout = 20_000
                    setRequestProperty("Accept", "application/json")
                    if (!key.isNullOrEmpty()) setRequestProperty("Authorization", "Bearer $key")
                }
                try {
                    val status = connection.responseCode
                    val body = (if (status in 200..299) connection.inputStream else connection.errorStream)
                        ?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }.orEmpty()
                    event = if (status in 200..299) {
                        val models = parseModelIds(body)
                        JSONObject().put("ok", true).put("models", JSONArray(models))
                            .put("message", if (models.isEmpty()) "服务商没有返回模型" else "")
                    } else {
                        JSONObject().put("ok", false).put("models", JSONArray()).put("message", AiSse.describeError(status, body))
                    }
                } finally {
                    connection.disconnect()
                }
            } catch (error: Exception) {
                event = JSONObject().put("ok", false).put("models", JSONArray()).put("message", error.message ?: "无法获取模型列表")
            }
            event.put("type", "models").put("requestId", requestId)
            emitSafely(event)
        }
        return JSONObject().put("ok", true).put("requestId", requestId)
    }

    private fun parseModelIds(body: String): List<String> {
        val out = LinkedHashSet<String>()
        val root = runCatching { JSONObject(body) }.getOrNull() ?: return emptyList()
        root.optJSONArray("data")?.let { array ->
            for (index in 0 until array.length()) {
                val item = array.optJSONObject(index) ?: continue
                val idText = item.optString("id").ifEmpty { item.optString("name") }
                if (idText.isNotEmpty() && idText != "null") out.add(idText)
            }
        }
        root.optJSONArray("models")?.let { array ->
            for (index in 0 until array.length()) {
                val item = array.optJSONObject(index) ?: continue
                val name = item.optString("name").ifEmpty { item.optString("model") }
                if (name.isNotEmpty() && name != "null") out.add(name)
            }
        }
        return out.take(300)
    }

    fun start(input: JSONObject): JSONObject {
        if (!store.consent()) return JSONObject().put("ok", false).put("error", "consent")
        val provider = store.active() ?: return JSONObject().put("ok", false).put("error", "provider")
        val mode = if (input.optString("mode") == "chat") "chat" else "insight"
        val text = input.optString("text").trim()
        if (mode == "chat" && text.isEmpty()) {
            return JSONObject().put("ok", false).put("error", "empty")
        }
        val today = LocalDate.now().toString()
        val session = if (mode == "chat") store.activeSession() else null
        if (mode == "chat" && (session == null || session.optString("date") != today)) {
            return JSONObject().put("ok", false).put("error", "history")
        }
        val sessionId = session?.optString("id")
        val key = store.keyFor(provider.id)
        val requestId = launch()
        agentExecutor.execute {
            val startedAt = System.currentTimeMillis()
            emitSafely(JSONObject().put("type", "started").put("requestId", requestId).put("mode", mode))
            if (mode == "insight") runInsight(requestId, provider, key, startedAt)
            else runChat(requestId, provider, key, text, startedAt, sessionId!!)
        }
        return JSONObject().put("ok", true).put("requestId", requestId)
    }

    fun cancel(): Boolean {
        val token = currentToken ?: return false
        token.cancel()
        return true
    }

    fun maybeAutoUpdate(dataChanged: Boolean) {
        if (!dataChanged || running) return
        if (!store.autoUpdate() || !store.consent()) return
        val provider = store.active() ?: return
        val now = System.currentTimeMillis()
        val updatedAt = store.insight()?.optLong("updatedAt", 0L) ?: 0L
        if (now - updatedAt < AUTO_UPDATE_MIN_INTERVAL_MS || now - lastAutoUpdate < AUTO_UPDATE_MIN_INTERVAL_MS) return
        lastAutoUpdate = now
        val key = store.keyFor(provider.id)
        val requestId = launch()
        agentExecutor.execute {
            emitSafely(JSONObject().put("type", "started").put("requestId", requestId).put("mode", "insight"))
            runInsight(requestId, provider, key, System.currentTimeMillis())
        }
    }

    // ---------------------------------------------------------------------------------------------
    // Optional AI training plan
    // ---------------------------------------------------------------------------------------------

    fun planState(): JSONObject = JSONObject()
        .put("enabled", planStore.enabled())
        .put("busy", planRequest != null)
        .put("plan", planStore.plan() ?: JSONObject.NULL)
        .put("consent", store.consent())
        .put("hasProvider", store.active() != null)
        .put("profile", planStore.profile())
        .put("equipment", planStore.equipment())
        .put("equipmentNote", planStore.equipmentNote())

    fun planSetEnabled(value: Boolean): JSONObject {
        planStore.setEnabled(value)
        return planState()
    }

    fun planAutoFill(): JSONObject = runCatching {
        val parsed = JSONObject(profileReader())
        if (!parsed.optBoolean("ok", false)) JSONObject().put("ok", false).put("error", "暂时无法读取本机身体数据")
        else parsed.put("ok", true)
    }.getOrElse { JSONObject().put("ok", false).put("error", it.message ?: "读取失败") }

    fun planSaveSettings(input: JSONObject): JSONObject {
        if (input.has("enabled")) planStore.setEnabled(input.optBoolean("enabled", planStore.enabled()))
        if (input.has("profile")) {
            val src = input.optJSONObject("profile") ?: JSONObject()
            val clean = JSONObject()
            val gender = src.optString("gender").trim().lowercase()
            if (gender in setOf("male", "female", "other")) clean.put("gender", gender)
            val age = src.optInt("age", 0)
            if (age in 10..100) clean.put("age", age)
            val height = src.optDouble("height_cm", Double.NaN)
            if (!height.isNaN() && height in 100.0..250.0) clean.put("height_cm", height)
            val weight = src.optDouble("weight_kg", Double.NaN)
            if (!weight.isNaN() && weight in 25.0..300.0) clean.put("weight_kg", weight)
            val level = src.optString("level").trim().lowercase()
            if (level in setOf("beginner", "intermediate", "advanced")) clean.put("level", level)
            val goal = src.optString("goal").trim().take(120)
            if (goal.isNotEmpty()) clean.put("goal", goal)
            val limits = src.optString("limits").trim().take(160)
            if (limits.isNotEmpty()) clean.put("limits", limits)
            planStore.saveProfile(clean)
        }
        if (input.has("equipment")) {
            val raw = input.optJSONArray("equipment") ?: JSONArray()
            val picked = LinkedHashSet<String>()
            for (i in 0 until raw.length()) {
                val id = raw.optString(i).trim().lowercase()
                if (id in TrainingPlanEquipment.labels) picked.add(id)
            }
            val clean = JSONArray()
            for (id in picked) clean.put(id)
            planStore.saveEquipment(clean)
        }
        if (input.has("equipmentNote")) planStore.saveEquipmentNote(input.optString("equipmentNote").trim().take(300))
        return planState()
    }

    fun planAutoEquipment(input: JSONObject): JSONObject {
        if (!planStore.enabled()) return JSONObject().put("ok", false).put("error", "disabled")
        if (!store.consent()) return JSONObject().put("ok", false).put("error", "consent")
        val provider = store.active() ?: return JSONObject().put("ok", false).put("error", "provider")
        val note = input.optString("note").trim().ifEmpty { planStore.equipmentNote() }.take(300)
        val key = store.keyFor(provider.id)
        val requestId = launch()
        planRequest = requestId
        agentExecutor.execute {
            emitSafely(JSONObject().put("type", "plan_started").put("requestId", requestId).put("action", "equipment"))
            try {
                val result = runPlanEquipment(requestId, provider, key, note)
                if (result != null) {
                    emitSafely(
                        JSONObject().put("type", "plan_equipment_done").put("requestId", requestId)
                            .put("equipment", result.optJSONArray("equipment") ?: JSONArray())
                            .put("reason", result.optString("reason")).put("message", result.optString("reason")),
                    )
                } else {
                    emitSafely(JSONObject().put("type", "plan_error").put("requestId", requestId).put("message", "AI 没有返回有效的设备判断，请重试"))
                }
            } catch (error: Exception) {
                emitSafely(JSONObject().put("type", "plan_error").put("requestId", requestId).put("message", error.message ?: "AI 自动勾选失败"))
            } finally {
                finish(requestId)
            }
        }
        return JSONObject().put("ok", true).put("requestId", requestId)
    }

    fun planUpdateDay(input: JSONObject): JSONObject {
        val plan = planStore.plan() ?: return JSONObject().put("ok", false).put("error", "noplan")
        val date = input.optString("date").trim()
        val merged = JSONObject(plan.toString())
        val days = merged.optJSONArray("days") ?: JSONArray()
        var matched = false
        for (i in 0 until days.length()) {
            val day = days.optJSONObject(i) ?: continue
            if (day.optString("date") != date) continue
            if (input.has("kind")) {
                val kind = input.optString("kind").trim().lowercase()
                if (kind in setOf("run", "strength", "cross", "walk", "rest", "other")) day.put("kind", kind)
            }
            if (input.has("title")) day.put("title", input.optString("title").trim().take(40).ifEmpty { "训练" })
            if (input.has("detail")) day.put("detail", input.optString("detail").trim().take(240))
            if (input.has("status")) {
                val status = input.optString("status").trim().lowercase()
                if (status in setOf("pending", "done", "partial", "missed")) day.put("status", status)
            }
            if (input.has("actual")) day.put("actual", input.optString("actual").trim().take(120))
            if (input.has("note")) day.put("note", input.optString("note").trim().take(160))
            if (input.has("target")) {
                val src = input.optJSONObject("target")
                val clean = JSONObject()
                val duration = src?.optDouble("min_duration_min", Double.NaN) ?: Double.NaN
                if (!duration.isNaN() && duration > 0.0 && duration < 1440.0) clean.put("min_duration_min", duration)
                val distance = src?.optDouble("min_distance_km", Double.NaN) ?: Double.NaN
                if (!distance.isNaN() && distance > 0.0 && distance < 500.0) clean.put("min_distance_km", distance)
                if (clean.length() > 0) day.put("target", clean) else day.remove("target")
            }
            matched = true
            break
        }
        if (!matched) return JSONObject().put("ok", false).put("error", "没有找到这一天的安排")
        merged.put("updatedAt", System.currentTimeMillis())
        planStore.savePlan(merged)
        return JSONObject().put("ok", true).put("plan", merged)
    }

    fun planUpdateMeta(input: JSONObject): JSONObject {
        val plan = planStore.plan() ?: return JSONObject().put("ok", false).put("error", "noplan")
        val merged = JSONObject(plan.toString())
        if (input.has("title")) merged.put("title", input.optString("title").trim().take(24).ifEmpty { "训练计划" })
        if (input.has("goal")) merged.put("goal", input.optString("goal").trim().take(80))
        if (input.has("summary")) merged.put("summary", input.optString("summary").trim().take(200))
        merged.put("updatedAt", System.currentTimeMillis())
        planStore.savePlan(merged)
        return JSONObject().put("ok", true).put("plan", merged)
    }

    fun planGenerate(input: JSONObject): JSONObject {
        if (!planStore.enabled()) return JSONObject().put("ok", false).put("error", "disabled")
        if (!store.consent()) return JSONObject().put("ok", false).put("error", "consent")
        val provider = store.active() ?: return JSONObject().put("ok", false).put("error", "provider")
        val instruction = input.optString("instruction").trim().take(600)
        val previous = planStore.plan()
        val key = store.keyFor(provider.id)
        val requestId = launch()
        planRequest = requestId
        agentExecutor.execute {
            emitSafely(JSONObject().put("type", "plan_started").put("requestId", requestId).put("action", "generate"))
            try {
                val plan = runPlanGenerate(requestId, provider, key, instruction, previous)
                if (plan != null) {
                    planStore.savePlan(plan)
                    emitSafely(
                        JSONObject().put("type", "plan_done").put("requestId", requestId).put("action", "generate")
                            .put("plan", plan).put("message", "训练计划已生成"),
                    )
                } else {
                    emitSafely(JSONObject().put("type", "plan_error").put("requestId", requestId).put("message", "AI 没有返回有效的训练计划，请重试"))
                }
            } catch (error: Exception) {
                emitSafely(JSONObject().put("type", "plan_error").put("requestId", requestId).put("message", error.message ?: "训练计划生成失败"))
            } finally {
                finish(requestId)
            }
        }
        return JSONObject().put("ok", true).put("requestId", requestId)
    }

    fun planCheck(): JSONObject {
        if (!planStore.enabled()) return JSONObject().put("ok", false).put("error", "disabled")
        if (!store.consent()) return JSONObject().put("ok", false).put("error", "consent")
        val provider = store.active() ?: return JSONObject().put("ok", false).put("error", "provider")
        val plan = planStore.plan() ?: return JSONObject().put("ok", false).put("error", "noplan")
        val key = store.keyFor(provider.id)
        val requestId = launch()
        planRequest = requestId
        dispatchPlanCheck(requestId, provider, key, plan)
        return JSONObject().put("ok", true).put("requestId", requestId)
    }

    fun maybeAutoPlanCheck(dataChanged: Boolean) {
        if (!dataChanged || running) return
        if (!planStore.enabled() || !store.consent()) return
        val plan = planStore.plan() ?: return
        val provider = store.active() ?: return
        val now = System.currentTimeMillis()
        val last = maxOf(planStore.lastCheckAt(), lastAutoPlanCheck)
        if (now - last < AUTO_PLAN_CHECK_MIN_INTERVAL_MS) return
        lastAutoPlanCheck = now
        val key = store.keyFor(provider.id)
        val requestId = launch()
        planRequest = requestId
        dispatchPlanCheck(requestId, provider, key, plan)
    }

    private fun dispatchPlanCheck(requestId: String, provider: AiProvider, key: String?, plan: JSONObject) {
        agentExecutor.execute {
            emitSafely(JSONObject().put("type", "plan_started").put("requestId", requestId).put("action", "check"))
            try {
                val review = runPlanCheck(requestId, provider, key, plan)
                if (review != null) {
                    val merged = mergePlanReview(plan, review, provider)
                    planStore.savePlan(merged)
                    planStore.setLastCheckAt(System.currentTimeMillis())
                    emitSafely(
                        JSONObject().put("type", "plan_done").put("requestId", requestId).put("action", "check")
                            .put("plan", merged).put("message", review.optString("comment").ifEmpty { "已更新完成情况" }),
                    )
                } else {
                    emitSafely(JSONObject().put("type", "plan_error").put("requestId", requestId).put("message", "AI 没有返回有效的评估结果"))
                }
            } catch (error: Exception) {
                emitSafely(JSONObject().put("type", "plan_error").put("requestId", requestId).put("message", error.message ?: "训练计划评估失败"))
            } finally {
                finish(requestId)
            }
        }
    }

    private fun prefetchContext(tools: List<Pair<String, JSONObject>>): String {
        val context = StringBuilder()
        for ((name, arguments) in tools) {
            val text = runCatching { toolExecutor(name, arguments) }.getOrElse { "{\"error\":\"数据暂不可用\"}" }
            val capped = if (text.length > MAX_PREFETCH_CHARS) text.take(MAX_PREFETCH_CHARS) + "…" else text
            context.append("### ").append(name).append("\n").append(capped).append("\n\n")
        }
        return context.toString()
    }

    private fun runPlanGenerate(
        requestId: String,
        provider: AiProvider,
        key: String?,
        instruction: String,
        previous: JSONObject?,
    ): JSONObject? {
        val token = currentToken ?: return null
        val today = LocalDate.now()
        val context = prefetchContext(
            listOf("get_health_overview" to JSONObject().put("days", 14), "list_workouts" to JSONObject().put("limit", 10)),
        )
        val prompt = StringBuilder()
            .append("今天是 ").append(today).append("。下面是从本机健康数据库预取的近期数据（JSON），需要更多细节时可以调用工具查询。\n\n")
            .append(context)
            .append(profileContext())
        if (previous != null) {
            prompt.append("## 当前训练计划（JSON，可在此基础上按用户要求调整）\n").append(previous).append("\n\n")
        }
        if (instruction.isNotEmpty()) {
            prompt.append("## 用户的要求\n").append(instruction).append("\n\n")
        } else {
            prompt.append("用户没有额外要求，请根据数据自行制定合适的计划。\n\n")
        }
        prompt.append("请制定从今天（").append(today).append("）开始连续 7 天的训练计划，并严格按约定的 JSON 结构输出。")
        val messages = JSONArray()
            .put(JSONObject().put("role", "system").put("content", AiPrompts.PLAN_GENERATE))
            .put(JSONObject().put("role", "user").put("content", prompt.toString()))
        val content = runAgent(requestId, provider, key, messages, token)
        if (content.isNullOrBlank()) return null
        val now = System.currentTimeMillis()
        return AiPlanParser.parsePlan(content, today)?.apply {
            put("provider", provider.name).put("model", provider.model)
            put("createdAt", now).put("updatedAt", now)
        }
    }

    private fun runPlanCheck(requestId: String, provider: AiProvider, key: String?, plan: JSONObject): JSONObject? {
        val token = currentToken ?: return null
        val today = LocalDate.now()
        val context = prefetchContext(
            listOf("get_health_overview" to JSONObject().put("days", 10), "list_workouts" to JSONObject().put("limit", 20)),
        )
        val prompt = "今天是 $today。下面是用户当前的训练计划（JSON）和从本机健康数据库预取的近期数据（JSON），需要更多细节时可以调用工具查询。\n\n" +
            "## 当前训练计划\n$plan\n\n## 近期数据\n$context\n" +
            "请逐日评估计划截至今天（$today）的完成情况，并严格按约定的 JSON 结构输出。"
        val messages = JSONArray()
            .put(JSONObject().put("role", "system").put("content", AiPrompts.PLAN_CHECK))
            .put(JSONObject().put("role", "user").put("content", prompt))
        val content = runAgent(requestId, provider, key, messages, token)
        if (content.isNullOrBlank()) return null
        return AiPlanParser.parseReview(content)
    }

    private fun formatNumber(value: Double): String =
        if (value == Math.floor(value)) value.toInt().toString() else String.format(java.util.Locale.US, "%.1f", value)

    private fun profileContext(): String {
        val profile = planStore.profile()
        val equipment = planStore.equipment()
        val note = planStore.equipmentNote().trim()
        val lines = ArrayList<String>()
        when (profile.optString("gender")) {
            "male" -> lines.add("性别：男")
            "female" -> lines.add("性别：女")
            "other" -> lines.add("性别：其他")
        }
        val age = profile.optInt("age", 0)
        if (age in 10..100) lines.add("年龄：$age 岁")
        val height = profile.optDouble("height_cm", Double.NaN)
        if (!height.isNaN()) lines.add("身高：${formatNumber(height)} cm")
        val weight = profile.optDouble("weight_kg", Double.NaN)
        if (!weight.isNaN()) lines.add("体重：${formatNumber(weight)} kg")
        when (profile.optString("level")) {
            "beginner" -> lines.add("训练水平：新手")
            "intermediate" -> lines.add("训练水平：有规律训练")
            "advanced" -> lines.add("训练水平：进阶")
        }
        val goal = profile.optString("goal").trim()
        if (goal.isNotEmpty()) lines.add("训练目标：$goal")
        val limits = profile.optString("limits").trim()
        if (limits.isNotEmpty()) lines.add("伤病或限制：$limits")
        val names = ArrayList<String>()
        for (i in 0 until equipment.length()) TrainingPlanEquipment.labels[equipment.optString(i)]?.let { names.add(it) }
        if (names.isNotEmpty()) lines.add("拥有的设备与场地：" + names.joinToString("、"))
        if (note.isNotEmpty()) lines.add("用户对设备或训练条件的补充描述：$note")
        val hasEquipment = names.isNotEmpty() || note.isNotEmpty()
        return buildString {
            append("## 用户资料与训练条件\n")
            if (lines.isEmpty()) append("（用户未填写个人信息）\n") else for (line in lines) append("- ").append(line).append("\n")
            if (hasEquipment) {
                append("请严格遵守上面的设备与场地条件：没有相应器械或场地就不要安排该项训练（如没有健身房器械或哑铃不要安排器械力量训练，没有泳池不要安排游泳；只有手环和跑鞋时以跑步、步行和徒手训练为主）。\n")
            }
            append("\n")
        }
    }

    private fun runPlanEquipment(requestId: String, provider: AiProvider, key: String?, note: String): JSONObject? {
        val token = currentToken ?: return null
        val context = prefetchContext(
            listOf("get_health_overview" to JSONObject().put("days", 30), "list_workouts" to JSONObject().put("limit", 20)),
        )
        val noteText = if (note.isEmpty()) "（用户没有填写补充描述，请仅根据资料与训练记录保守判断）" else note
        val prompt = "今天是 ${LocalDate.now()}。请根据用户的描述、用户资料与近期健康 / 训练数据，判断用户目前具备哪些训练设备与条件。\n\n" +
            profileContext() + "## 用户的描述\n$noteText\n\n## 近期数据（JSON）\n$context\n" +
            "请只勾选有把握的设备 / 条件，并严格按约定的 JSON 结构输出。"
        val messages = JSONArray()
            .put(JSONObject().put("role", "system").put("content", AiPrompts.PLAN_EQUIPMENT))
            .put(JSONObject().put("role", "user").put("content", prompt))
        val content = runAgent(requestId, provider, key, messages, token)
        if (content.isNullOrBlank()) return null
        return AiPlanParser.parseEquipment(content)
    }

    private fun mergePlanReview(plan: JSONObject, review: JSONObject, provider: AiProvider): JSONObject {
        val merged = JSONObject(plan.toString())
        val reviewDays = HashMap<String, JSONObject>()
        val rawReview = review.optJSONArray("days") ?: JSONArray()
        for (i in 0 until rawReview.length()) {
            val item = rawReview.optJSONObject(i) ?: continue
            reviewDays[item.optString("date")] = item
        }
        val today = LocalDate.now().toString()
        val days = merged.optJSONArray("days") ?: JSONArray()
        for (i in 0 until days.length()) {
            val day = days.optJSONObject(i) ?: continue
            val date = day.optString("date")
            val entry = reviewDays[date]
            if (entry != null) {
                day.put("status", entry.optString("status", "pending"))
                day.put("actual", entry.optString("actual", ""))
                day.put("note", entry.optString("note", ""))
            } else if (date < today && day.optString("status") == "pending") {
                day.put("status", "missed")
            }
        }
        merged.put(
            "review",
            JSONObject().put("completion", review.optString("completion"))
                .put("status", review.optString("status"))
                .put("comment", review.optString("comment"))
                .put("updatedAt", System.currentTimeMillis())
                .put("provider", provider.name).put("model", provider.model),
        )
        merged.put("updatedAt", System.currentTimeMillis())
        return merged
    }

    fun shutdown() {
        cancel()
        agentExecutor.shutdownNow()
        testExecutor.shutdownNow()
    }

    private fun launch(): String {
        cancel()
        val token = AiCancelToken()
        val requestId = "r" + synchronized(this) { ++sequence }
        currentToken = token
        currentRequest = requestId
        running = true
        return requestId
    }

    private fun finish(requestId: String) {
        synchronized(this) {
            if (planRequest == requestId) planRequest = null
            if (currentRequest == requestId) {
                running = false
                currentToken = null
                currentRequest = null
            }
        }
    }

    private fun runInsight(requestId: String, provider: AiProvider, key: String?, startedAt: Long) {
        val token = currentToken ?: return
        var usage: JSONObject? = null
        var reasoning = ""
        try {
            val content = runAgent(requestId, provider, key, buildInsightMessages(), token, onFinished = { text, u ->
                reasoning = text
                usage = u
            })
            if (content != null) {
                val insight = AiInsightParser.parse(content)
                    .put("provider", provider.name).put("model", provider.model)
                    .put("updatedAt", System.currentTimeMillis())
                if (reasoning.isNotEmpty()) insight.put("reasoning", reasoning.take(4000))
                store.saveInsight(insight)
                emitSafely(JSONObject().put("type", "insight").put("requestId", requestId).put("insight", insight))
                emitDone(requestId, usage, startedAt)
            }
        } catch (error: Exception) {
            emitSafely(JSONObject().put("type", "error").put("requestId", requestId).put("code", "error").put("message", error.message ?: "请求失败"))
        } finally {
            finish(requestId)
        }
    }

    private fun runChat(requestId: String, provider: AiProvider, key: String?, text: String, startedAt: Long, sessionId: String) {
        val token = currentToken ?: return
        var usage: JSONObject? = null
        var reasoning = ""
        var content: String? = null
        val usedTools = JSONArray()
        val pendingTools = HashMap<String, JSONObject>()
        try {
            val transcript = store.sessionMessages(sessionId)
            transcript.put(
                JSONObject().put("role", "user").put("text", text).put("tools", JSONArray()).put("ts", System.currentTimeMillis()),
            )
            store.saveSessionMessages(sessionId, transcript)
            content = runAgent(
                requestId, provider, key, buildChatMessages(transcript), token,
                onToolStart = { event ->
                    val item = JSONObject().put("name", event.name).put("arguments", event.arguments)
                    pendingTools[event.callId] = item
                    usedTools.put(item)
                },
                onToolEnd = { event ->
                    pendingTools.remove(event.callId)?.put("ok", event.ok)?.put("ms", event.ms)
                },
                onFinished = { textReasoning, u ->
                    reasoning = textReasoning
                    usage = u
                },
            )
            if (content != null) {
                val updated = store.sessionMessages(sessionId)
                val message = JSONObject().put("role", "assistant").put("text", content).put("tools", usedTools)
                    .put("ts", System.currentTimeMillis())
                if (reasoning.isNotEmpty()) message.put("reasoning", reasoning.take(4000))
                updated.put(message)
                store.saveSessionMessages(sessionId, updated)
                emitSafely(
                    JSONObject().put("type", "message").put("requestId", requestId).put("sessionId", sessionId).put("message", message),
                )
                emitDone(requestId, usage, startedAt)
            }
        } catch (error: Exception) {
            emitSafely(JSONObject().put("type", "error").put("requestId", requestId).put("code", "error").put("message", error.message ?: "请求失败"))
        } finally {
            finish(requestId)
        }
    }

    private fun runAgent(
        requestId: String,
        provider: AiProvider,
        key: String?,
        messages: JSONArray,
        token: AiCancelToken,
        onToolStart: (AiAgent.AiEvent.ToolStart) -> Unit = {},
        onToolEnd: (AiAgent.AiEvent.ToolEnd) -> Unit = {},
        onFinished: (String, JSONObject?) -> Unit = { _, _ -> },
    ): String? {
        val agent = AiAgent(transport, toolExecutor) { event ->
            when (event) {
                is AiAgent.AiEvent.Status ->
                    emitSafely(JSONObject().put("type", "status").put("requestId", requestId).put("status", event.text))
                is AiAgent.AiEvent.ToolStart -> {
                    onToolStart(event)
                    emitSafely(
                        JSONObject().put("type", "tool_start").put("requestId", requestId)
                            .put("callId", event.callId).put("name", event.name).put("arguments", event.arguments),
                    )
                }
                is AiAgent.AiEvent.ToolEnd -> {
                    onToolEnd(event)
                    emitSafely(
                        JSONObject().put("type", "tool_end").put("requestId", requestId)
                            .put("callId", event.callId).put("name", event.name).put("ok", event.ok)
                            .put("ms", event.ms).put("preview", event.preview),
                    )
                }
                is AiAgent.AiEvent.Delta ->
                    emitSafely(JSONObject().put("type", "delta").put("requestId", requestId).put("text", event.text))
                is AiAgent.AiEvent.Reasoning ->
                    emitSafely(JSONObject().put("type", "reasoning").put("requestId", requestId).put("text", event.text))
                is AiAgent.AiEvent.Finished -> onFinished(event.reasoning, event.usage)
                is AiAgent.AiEvent.Failed ->
                    emitSafely(JSONObject().put("type", "error").put("requestId", requestId).put("code", event.code).put("message", event.message))
            }
        }
        return agent.run(provider.baseUrl, key, provider.model, provider.preset, provider.thinking, messages, tools, token)
    }

    private fun buildInsightMessages(): JSONArray {
        val context = StringBuilder()
        val prefetch = listOf("get_health_overview" to JSONObject().put("days", 30), "get_pro_insights" to JSONObject())
        for ((name, arguments) in prefetch) {
            val text = runCatching { toolExecutor(name, arguments) }.getOrElse { "{\"error\":\"数据暂不可用\"}" }
            val capped = if (text.length > MAX_PREFETCH_CHARS) text.take(MAX_PREFETCH_CHARS) + "…" else text
            context.append("### ").append(name).append("\n").append(capped).append("\n\n")
        }
        val prompt = "今天是 ${LocalDate.now()}。下面是从本机健康数据库预取的近期数据（JSON），需要更多细节时可以调用工具查询。\n\n" +
            context + "请生成今日健康解读，并严格按约定的 JSON 结构输出。"
        return JSONArray()
            .put(JSONObject().put("role", "system").put("content", AiPrompts.INSIGHT))
            .put(JSONObject().put("role", "user").put("content", prompt))
    }

    private fun buildChatMessages(transcript: JSONArray): JSONArray {
        val messages = JSONArray().put(
            JSONObject().put("role", "system").put("content", "$todayPrefix${AiPrompts.CHAT}"),
        )
        val start = (transcript.length() - 20).coerceAtLeast(0)
        for (index in start until transcript.length()) {
            val item = transcript.optJSONObject(index) ?: continue
            val role = item.optString("role")
            val text = item.optString("text")
            if ((role != "user" && role != "assistant") || text.isEmpty()) continue
            messages.put(JSONObject().put("role", role).put("content", text))
        }
        return messages
    }

    private val todayPrefix: String get() = "今天是 ${LocalDate.now()}。\n"

    private fun emitDone(requestId: String, usage: JSONObject?, startedAt: Long) {
        emitSafely(
            JSONObject().put("type", "done").put("requestId", requestId)
                .put("usage", usageJson(usage)).put("durationMs", System.currentTimeMillis() - startedAt),
        )
    }

    private fun usageJson(raw: JSONObject?): JSONObject {
        val prompt = raw?.optInt("prompt_tokens", raw.optInt("input_tokens", 0)) ?: 0
        val completion = raw?.optInt("completion_tokens", raw.optInt("output_tokens", 0)) ?: 0
        return JSONObject().put("promptTokens", prompt).put("completionTokens", completion)
    }

    private fun emitSafely(event: JSONObject) {
        runCatching { emit(event) }
    }

    companion object {
        private const val MAX_PREFETCH_CHARS = 24_000
        private const val AUTO_UPDATE_MIN_INTERVAL_MS = 30 * 60 * 1000L
        private const val AUTO_PLAN_CHECK_MIN_INTERVAL_MS = 2 * 60 * 60 * 1000L
    }
}
