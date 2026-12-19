package xyz.orachen.health.panel

import org.json.JSONArray
import org.json.JSONObject
import java.io.BufferedReader
import java.io.IOException
import java.io.InputStreamReader
import java.net.HttpURLConnection
import java.net.URL

internal data class AiToolCall(val id: String, val name: String, val arguments: String)

internal data class AiTurnResult(
    val content: String,
    val toolCalls: List<AiToolCall>,
    val finishReason: String?,
    val usage: JSONObject?,
)

internal sealed class AiStreamEvent {
    data class Text(val text: String) : AiStreamEvent()
    data class Reasoning(val text: String) : AiStreamEvent()
}

internal class AiException(val code: String, message: String) : Exception(message)

/** Cancellation handle shared between the controller and a running request. */
internal class AiCancelToken {
    @Volatile
    var cancelled: Boolean = false
        private set

    private var action: (() -> Unit)? = null

    @Synchronized
    fun onCancel(block: () -> Unit) {
        if (cancelled) runCatching(block) else action = block
    }

    @Synchronized
    fun clear() {
        action = null
    }

    @Synchronized
    fun cancel() {
        if (cancelled) return
        cancelled = true
        val pending = action
        action = null
        runCatching { pending?.invoke() }
    }
}

internal interface AiTransport {
    fun complete(
        token: AiCancelToken,
        baseUrl: String,
        apiKey: String?,
        model: String,
        preset: String,
        thinking: Boolean,
        messages: JSONArray,
        tools: JSONArray,
        onEvent: (AiStreamEvent) -> Unit,
    ): AiTurnResult
}

/** OpenAI-compatible streaming client. Only Kotlin/Java stdlib is used (no extra dependencies). */
internal class HttpAiTransport : AiTransport {
    override fun complete(
        token: AiCancelToken,
        baseUrl: String,
        apiKey: String?,
        model: String,
        preset: String,
        thinking: Boolean,
        messages: JSONArray,
        tools: JSONArray,
        onEvent: (AiStreamEvent) -> Unit,
    ): AiTurnResult {
        val endpoint = runCatching { AiPresets.endpoint(baseUrl) }
            .getOrElse { throw AiException("config", it.message ?: "接口地址不正确") }
        val payload = buildRequest(model, messages, tools, preset, thinking)
        val connection = try {
            (URL(endpoint).openConnection() as HttpURLConnection).apply {
                requestMethod = "POST"
                connectTimeout = 20_000
                readTimeout = 180_000
                doOutput = true
                useCaches = false
                setRequestProperty("Content-Type", "application/json")
                setRequestProperty("Accept", "text/event-stream, application/json")
                if (!apiKey.isNullOrEmpty()) setRequestProperty("Authorization", "Bearer $apiKey")
            }
        } catch (error: Exception) {
            throw AiException("config", "接口地址不正确：${error.message ?: endpoint}")
        }
        token.onCancel { connection.disconnect() }
        try {
            try {
                connection.outputStream.use { it.write(payload.toString().toByteArray(Charsets.UTF_8)) }
            } catch (error: IOException) {
                if (token.cancelled) throw AiException("cancelled", "已取消")
                throw AiException("network", "无法连接 AI 服务：${error.message ?: "网络错误"}")
            }
            val status = try {
                connection.responseCode
            } catch (error: IOException) {
                if (token.cancelled) throw AiException("cancelled", "已取消")
                throw AiException("network", "无法连接 AI 服务：${error.message ?: "网络错误"}")
            }
            if (status !in 200..299) {
                val body = runCatching {
                    connection.errorStream?.bufferedReader(Charsets.UTF_8)?.use { it.readText() }
                }.getOrNull().orEmpty()
                throw AiException("http_$status", AiSse.describeError(status, body))
            }
            val contentType = connection.contentType.orEmpty().lowercase()
            return try {
                if (contentType.contains("text/event-stream")) {
                    BufferedReader(InputStreamReader(connection.inputStream, Charsets.UTF_8)).use { reader ->
                        AiSse.parseStream(reader, token) { onEvent(it) }
                    }
                } else {
                    val body = connection.inputStream.use { it.readBytes().toString(Charsets.UTF_8) }
                    AiSse.parseCompletion(body) { onEvent(it) }
                }
            } catch (error: AiException) {
                throw error
            } catch (error: IOException) {
                if (token.cancelled) throw AiException("cancelled", "已取消")
                throw AiException("network", "读取 AI 响应失败：${error.message ?: "连接中断"}")
            }
        } finally {
            token.clear()
            connection.disconnect()
        }
    }

    companion object {
        fun buildRequest(
            model: String,
            messages: JSONArray,
            tools: JSONArray,
            preset: String = "custom",
            thinking: Boolean = false,
        ): JSONObject {
            val body = JSONObject().put("model", model).put("messages", messages).put("stream", true)
            if (tools.length() > 0) {
                body.put("tools", tools).put("tool_choice", "auto")
            }
            AiPresets.applyThinking(body, preset, thinking)
            return body
        }
    }
}

/** Pure parsing helpers for OpenAI-compatible responses (kept separate so they are unit-testable). */
internal object AiSse {
    fun parseStream(
        reader: BufferedReader,
        token: AiCancelToken? = null,
        onEvent: (AiStreamEvent) -> Unit = {},
    ): AiTurnResult {
        val content = StringBuilder()
        val reasoning = StringBuilder()
        val calls = sortedMapOf<Int, CallBuilder>()
        var finishReason: String? = null
        var usage: JSONObject? = null
        var done = false
        while (!done) {
            if (token?.cancelled == true) throw AiException("cancelled", "已取消")
            val line = reader.readLine() ?: break
            if (line.isEmpty() || line.startsWith(":")) continue
            if (!line.startsWith("data:")) continue
            val data = line.substring(5).trim()
            if (data == "[DONE]") break
            if (data.startsWith("{") && data.endsWith("}")) {
                val chunk = runCatching { JSONObject(data) }.getOrNull() ?: continue
                chunk.optJSONObject("error")?.let { error ->
                    throw AiException("provider", error.optString("message").ifBlank { "服务商返回错误" })
                }
                chunk.optJSONObject("usage")?.let { usage = it }
                val choice = chunk.optJSONArray("choices")?.optJSONObject(0) ?: continue
                finishReason = clean(choice.optString("finish_reason")) ?: finishReason
                val delta = choice.optJSONObject("delta") ?: choice.optJSONObject("message") ?: continue
                appendText(delta, content, reasoning, onEvent, cap = MAX_CONTENT_CHARS)
                accumulateToolCalls(delta.optJSONArray("tool_calls"), calls)
                if (clean(delta.optString("finish_reason")) != null) done = true
            }
        }
        return AiTurnResult(content.toString(), finishCalls(calls), finishReason, usage)
    }

    fun parseCompletion(body: String, onEvent: (AiStreamEvent) -> Unit = {}): AiTurnResult {
        val root = runCatching { JSONObject(body) }.getOrElse { throw AiException("provider", "服务商返回了无法解析的响应") }
        root.optJSONObject("error")?.let { error ->
            throw AiException("provider", error.optString("message").ifBlank { "服务商返回错误" })
        }
        val choice = root.optJSONArray("choices")?.optJSONObject(0)
            ?: throw AiException("provider", "服务商返回的响应中没有结果")
        val message = choice.optJSONObject("message") ?: JSONObject()
        val content = StringBuilder()
        val reasoning = StringBuilder()
        appendText(message, content, reasoning, onEvent, cap = MAX_CONTENT_CHARS)
        val calls = sortedMapOf<Int, CallBuilder>()
        val toolCalls = message.optJSONArray("tool_calls")
        if (toolCalls != null) {
            for (index in 0 until toolCalls.length()) {
                val item = toolCalls.optJSONObject(index) ?: continue
                val fn = item.optJSONObject("function") ?: continue
                val builder = CallBuilder()
                builder.id = clean(item.optString("id")).orEmpty()
                builder.name = clean(fn.optString("name")).orEmpty()
                builder.arguments.append(fn.opt("arguments")?.toString().orEmpty())
                calls[index] = builder
            }
        }
        return AiTurnResult(content.toString(), finishCalls(calls), clean(choice.optString("finish_reason")), root.optJSONObject("usage"))
    }

    fun describeError(status: Int, body: String): String {
        val detail = runCatching {
            val json = JSONObject(body)
            val error = json.optJSONObject("error")
            clean(error?.optString("message").orEmpty()) ?: clean(json.optString("message").orEmpty())
        }.getOrNull().orEmpty()
        val hint = when (status) {
            401, 403 -> "API Key 无效或没有权限"
            404 -> "接口地址或模型名称不正确"
            429 -> "请求过于频繁或额度不足"
            in 500..599 -> "服务商暂时不可用"
            else -> "请求失败（HTTP $status）"
        }
        return if (detail.isEmpty()) hint else "$hint：${detail.take(200)}"
    }

    private fun appendText(
        source: JSONObject,
        content: StringBuilder,
        reasoning: StringBuilder,
        onEvent: (AiStreamEvent) -> Unit,
        cap: Int,
    ) {
        val reasoningPiece = clean(source.optString("reasoning_content")) ?: clean(source.optString("reasoning"))
        if (reasoningPiece != null) {
            if (reasoning.length + reasoningPiece.length <= cap) reasoning.append(reasoningPiece)
            onEvent(AiStreamEvent.Reasoning(reasoningPiece))
        }
        val piece = clean(source.optString("content"))
        if (piece != null) {
            if (content.length + piece.length <= cap) content.append(piece)
            onEvent(AiStreamEvent.Text(piece))
        }
    }

    private fun accumulateToolCalls(array: JSONArray?, calls: MutableMap<Int, CallBuilder>) {
        if (array == null) return
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index) ?: continue
            val position = if (item.has("index")) item.optInt("index") else calls.size
            val builder = calls.getOrPut(position) { CallBuilder() }
            clean(item.optString("id"))?.let { builder.id = it }
            val fn = item.optJSONObject("function") ?: continue
            clean(fn.optString("name"))?.let { builder.name = it }
            val args = fn.opt("arguments")
            if (args != null && args != JSONObject.NULL) {
                if (builder.arguments.length < MAX_CONTENT_CHARS) builder.arguments.append(args.toString())
            }
        }
    }

    private fun finishCalls(calls: Map<Int, CallBuilder>): List<AiToolCall> =
        calls.toSortedMap().values.filter { it.name.isNotEmpty() }.mapIndexed { position, builder ->
            val id = builder.id.ifEmpty { "call_${position}_${builder.name}" }
            val arguments = builder.arguments.toString().trim().ifEmpty { "{}" }
            AiToolCall(id, builder.name, arguments)
        }

    private fun clean(value: String?): String? = value?.takeIf { it.isNotEmpty() && it != "null" }

    private const val MAX_CONTENT_CHARS = 200_000

    private class CallBuilder {
        var id: String = ""
        var name: String = ""
        val arguments = StringBuilder()
    }
}
