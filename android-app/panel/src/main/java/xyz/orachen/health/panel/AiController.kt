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
    private val transport: AiTransport,
    private val toolExecutor: (String, JSONObject) -> String,
    private val emit: (JSONObject) -> Unit,
) {
    constructor(context: Context, toolExecutor: (String, JSONObject) -> String, emit: (JSONObject) -> Unit) :
        this(AiProviderStore(context), HttpAiTransport(), toolExecutor, emit)

    private val protocol = PanelMcpProtocol { name, arguments -> toolExecutor(name, arguments) }
    private val tools: JSONArray = protocol.toolDefinitions()
    private val agentExecutor: ExecutorService = Executors.newSingleThreadExecutor()
    private val testExecutor: ExecutorService = Executors.newSingleThreadExecutor()

    @Volatile private var currentToken: AiCancelToken? = null
    @Volatile private var currentRequest: String? = null
    @Volatile private var running = false
    @Volatile private var lastAutoUpdate = 0L
    private var sequence = 0

    fun state(): JSONObject {
        val providers = JSONArray()
        for (provider in store.list()) providers.put(provider.toJson())
        return JSONObject()
            .put("providers", providers)
            .put("activeId", store.activeId() ?: JSONObject.NULL)
            .put("consent", store.consent())
            .put("autoUpdate", store.autoUpdate())
            .put("busy", running)
            .put("insight", store.insight() ?: JSONObject.NULL)
            .put("transcript", store.transcript())
            .put("presets", AiPresets.presetsJson())
    }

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
        val key = store.keyFor(provider.id)
        val requestId = launch()
        agentExecutor.execute {
            val startedAt = System.currentTimeMillis()
            emitSafely(JSONObject().put("type", "started").put("requestId", requestId).put("mode", mode))
            if (mode == "insight") runInsight(requestId, provider, key, startedAt)
            else runChat(requestId, provider, key, text, startedAt)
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

    private fun runChat(requestId: String, provider: AiProvider, key: String?, text: String, startedAt: Long) {
        val token = currentToken ?: return
        var usage: JSONObject? = null
        var reasoning = ""
        var content: String? = null
        val usedTools = JSONArray()
        val pendingTools = HashMap<String, JSONObject>()
        try {
            val transcript = store.transcript()
            transcript.put(
                JSONObject().put("role", "user").put("text", text).put("tools", JSONArray()).put("ts", System.currentTimeMillis()),
            )
            store.saveTranscript(transcript)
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
                val updated = store.transcript()
                val message = JSONObject().put("role", "assistant").put("text", content).put("tools", usedTools)
                    .put("ts", System.currentTimeMillis())
                if (reasoning.isNotEmpty()) message.put("reasoning", reasoning.take(4000))
                updated.put(message)
                store.saveTranscript(updated)
                emitSafely(JSONObject().put("type", "message").put("requestId", requestId).put("message", message))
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
    }
}
