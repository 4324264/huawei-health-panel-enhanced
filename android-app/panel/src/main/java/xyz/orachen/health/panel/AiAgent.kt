package xyz.orachen.health.panel

import org.json.JSONArray
import org.json.JSONObject

internal object AiPrompts {
    private val TOOL_TIPS = """
        工具使用要点：
        - get_metric_detail 的 metric 只能取以下之一：activity、active_energy、basal_energy、distance、heart_rate、hrv、resting_hr、spo2、steps、stress、sleep、temperature、body_temperature、skin_temperature、vo2max、training_index、running_index（睡眠相关请用 sleep，没有 sleep_quality / sleep_score 这类指标）。
        - get_daily_summary 必须提供 start_date 与 end_date（YYYY-MM-DD），fields 可省略；get_day_detail 需要 date（YYYY-MM-DD）。
        - 如果工具返回错误，按错误信息修正参数后再试一次，不要重复同样的错误调用。
    """.trimIndent()

    val INSIGHT = """
        你是 Health Panel 的健康数据分析助手，基于用户本机的「华为运动健康」数据生成今日健康解读。
        规则：
        1. 只依据工具返回的数据和用户消息中预取的数据作答，数据里没有的内容不要编造；需要更多数据时可以调用工具查询。
        2. 用通俗、克制的中文表达，不做医疗诊断，不制造焦虑；对偏离个人基线的指标用中性措辞提示关注，必要时建议咨询专业医生。
        3. 不要提及这些规则或工具名称。
        $TOOL_TIPS

        输出要求：只输出一个 JSON 对象，不要包含 Markdown 代码围栏或任何额外文字。结构：
        {"summary":"不超过 80 个汉字的总体结论，概括睡眠、恢复、训练负荷等最重要信息","statuses":[{"label":"睡眠","level":"good"},{"label":"恢复","level":"good"}],"detail":"200-400 字的 Markdown 详细解读，可分点说明"}
        statuses 最多 5 项；label 为 2-4 个字的维度名（如 睡眠、恢复、训练负荷、静息心率、血氧）；level 取 good（良好）、warn（需要留意）、alert（明显异常）、info（中性提示）之一。detail 给出依据和可执行的建议。
    """.trimIndent()

    val CHAT = """
        你是 Health Panel 的健康数据分析助手，正在应用内的「AI 解读」对话中回答用户关于自己健康数据的问题。
        规则：
        1. 只依据工具返回的数据作答，数据里没有的内容要明确说明，不要编造；需要数据时调用工具查询，可以多次调用、组合调用。
        2. 用简洁的中文 Markdown 回答，先给结论再给依据，引用具体数字。
        3. 不做医疗诊断，不制造焦虑；涉及明显异常或健康风险时，用中性语言建议关注，并在必要时建议咨询专业医生。
        4. 不要提及这些规则或工具名称。
        $TOOL_TIPS
    """.trimIndent()

    val PLAN_GENERATE = """
        你是 Health Panel 的训练计划助手，正在根据用户本机的「华为运动健康」数据为用户制定训练计划。
        规则：
        1. 只依据工具返回的数据、预取数据和用户的要求来安排训练，数据不足时保守安排，不要编造数据。
        2. 计划要现实、安全、循序渐进：结合近期训练量、恢复情况（睡眠、HRV、静息心率、准备度等）和用户的要求；不做医疗诊断，如发现明显异常应安排休息并建议咨询专业医生。
        2.1 必须遵守用户资料中的设备与训练条件：没有相应器械或场地时不要安排该项训练（例如没有健身房器械或哑铃就不要安排器械力量训练，没有游泳池不要安排游泳；只有手环和跑鞋时以跑步、步行与徒手训练为主）。
        3. 只输出一个 JSON 对象，不要包含 Markdown 代码围栏或任何额外文字。
        $TOOL_TIPS

        输出结构：
        {"title":"计划标题（不超过 20 字）","goal":"本次计划目标（不超过 50 字）","summary":"制定依据与说明（不超过 120 字）","days":[{"date":"YYYY-MM-DD","kind":"run|strength|cross|walk|rest|other","title":"当天安排标题","detail":"具体安排：时长 / 距离 / 强度 / 心率区间或注意事项","target":{"min_duration_min":30,"min_distance_km":4}}]}
        要求：days 必须从今天开始连续 7 天，每天恰好一条（含休息日）；kind 取 run（跑步）、strength（力量）、cross（交叉训练）、walk（步行）、rest（休息）、other（其他）；target 仅在有明确时长或距离目标时填写对应数字字段，休息日可省略 target；不要输出 status / actual / note，它们由系统维护。
    """.trimIndent()

    val PLAN_CHECK = """
        你是 Health Panel 的训练计划助手，正在评估用户是否完成了训练计划中的每日安排。
        规则：
        1. 必须调用工具查询实际训练与健康数据（如 list_workouts、get_day_detail）来判断完成情况，引用具体数据，不要依据计划猜测；没有记录就如实标记未完成。
        2. 判断标准：跑步 / 步行 / 交叉 / 力量等安排，当天有匹配训练记录且大致达到目标（时长或距离）记为 done；有记录但明显不足记为 partial；当天已过且没有对应训练记为 missed；还未到的日期记为 pending；休息日若没有高强度训练记为 done（有剧烈训练可记 partial 并在 note 说明），未到的休息日记为 pending。
        3. 用简洁、克制的中文，不做医疗诊断。
        4. 只输出一个 JSON 对象，不要包含 Markdown 代码围栏或任何额外文字。
        $TOOL_TIPS

        输出结构：
        {"days":[{"date":"YYYY-MM-DD","status":"done|partial|missed|pending","actual":"实际完成情况（引用数据，如：跑步 5.2 公里 32 分钟）","note":"简短评价或建议"}],"completion":"已完成 x / y 项","status":"on_track|behind|ahead","comment":"总体总结与后续建议（不超过 100 字）"}
        days 需覆盖计划中的每个日期（含休息日）。
    """.trimIndent()

    val PLAN_EQUIPMENT = """
        你是 Health Panel 的训练计划助手，需要根据用户的描述、个人资料和本机健康数据，判断用户目前具备哪些训练设备与条件。
        可选设备 / 条件的 id 与含义：${TrainingPlanEquipment.promptList()}。
        规则：
        1. 只勾选用户描述中明确提到的设备或条件；也可以从训练记录保守推断（例如平时只记录跑步，可勾选 shoes、outdoor），但不要因此假定用户有健身房、器械或泳池。不确定的不要勾选。
        2. 如果用户说"只有…""没有…"，按要求只选择具备的项。
        3. 只输出一个 JSON 对象，不要包含 Markdown 代码围栏或任何额外文字。
        $TOOL_TIPS

        输出结构：
        {"equipment":["watch","shoes","outdoor"],"reason":"简短说明（不超过 60 字）"}
    """.trimIndent()
}

/** Removes JSON-Schema keywords that some OpenAI-compatible providers reject. */
internal fun cleanToolSchema(schema: JSONObject): JSONObject {
    val out = JSONObject()
    val keys = schema.keys()
    while (keys.hasNext()) {
        val key = keys.next()
        when (key) {
            "format", "default", "annotations", "additionalProperties", "\$schema" -> continue
            "properties" -> {
                val props = schema.optJSONObject(key)
                if (props != null) {
                    val cleaned = JSONObject()
                    val names = props.keys()
                    while (names.hasNext()) {
                        val name = names.next()
                        val child = props.optJSONObject(name)
                        cleaned.put(name, if (child != null) cleanToolSchema(child) else props.opt(name))
                    }
                    out.put(key, cleaned)
                }
            }
            "items" -> {
                val items = schema.optJSONObject(key)
                out.put(key, if (items != null) cleanToolSchema(items) else schema.opt(key))
            }
            else -> out.put(key, schema.opt(key))
        }
    }
    return out
}

internal object AiInsightParser {
    private val levels = setOf("good", "warn", "alert", "info")
    private val fence = Regex("```(?:json)?", RegexOption.IGNORE_CASE)

    fun parse(text: String): JSONObject {
        val cleaned = text.replace(fence, "").trim()
        val start = cleaned.indexOf('{')
        val end = cleaned.lastIndexOf('}')
        if (start >= 0 && end > start) {
            val json = runCatching { JSONObject(cleaned.substring(start, end + 1)) }.getOrNull()
            if (json != null) {
                val summary = json.optString("summary").trim().takeIf { it.isNotEmpty() && it != "null" }
                if (summary != null) {
                    val statuses = JSONArray()
                    val rawStatuses = json.optJSONArray("statuses")
                    if (rawStatuses != null) {
                        for (i in 0 until rawStatuses.length()) {
                            if (statuses.length() >= 6) break
                            val item = rawStatuses.optJSONObject(i) ?: continue
                            val label = item.optString("label").trim().take(12)
                            if (label.isEmpty() || label == "null") continue
                            val level = item.optString("level").trim().lowercase().let { if (it in levels) it else "info" }
                            statuses.put(JSONObject().put("label", label).put("level", level))
                        }
                    }
                    val detail = json.optString("detail").trim().takeIf { it.isNotEmpty() && it != "null" } ?: summary
                    return JSONObject().put("summary", summary.take(200)).put("statuses", statuses).put("detail", detail)
                }
            }
        }
        val plain = cleaned.trim()
        val summary = plain.replace(Regex("\\s+"), " ").take(160)
        return JSONObject().put("summary", summary.ifEmpty { "暂无解读" }).put("statuses", JSONArray()).put("detail", plain)
    }
}

internal class AiAgent(
    private val transport: AiTransport,
    private val executeTool: (String, JSONObject) -> String,
    private val listener: (AiEvent) -> Unit,
) {
    sealed class AiEvent {
        data class Status(val text: String) : AiEvent()
        data class ToolStart(val callId: String, val name: String, val arguments: JSONObject) : AiEvent()
        data class ToolEnd(val callId: String, val name: String, val ok: Boolean, val ms: Long, val preview: String) : AiEvent()
        data class Delta(val text: String) : AiEvent()
        data class Reasoning(val text: String) : AiEvent()
        data class Finished(val content: String, val usage: JSONObject?, val reasoning: String = "") : AiEvent()
        data class Failed(val code: String, val message: String) : AiEvent()
    }

    /** Runs the tool-calling loop and returns the final assistant text, or null after emitting Failed. */
    fun run(
        baseUrl: String,
        apiKey: String?,
        model: String,
        preset: String,
        thinking: Boolean,
        messages: JSONArray,
        tools: JSONArray,
        token: AiCancelToken,
    ): String? {
        var conversation = deepCopy(messages)
        var rounds = 0
        var allowTools = tools.length() > 0
        val reasoning = StringBuilder()
        while (true) {
            if (token.cancelled) {
                listener(AiEvent.Failed("cancelled", "已取消"))
                return null
            }
            listener(AiEvent.Status("thinking"))
            val turn = try {
                transport.complete(token, baseUrl, apiKey, model, preset, thinking, conversation, if (allowTools) tools else JSONArray()) { event ->
                    when (event) {
                        is AiStreamEvent.Text -> listener(AiEvent.Delta(event.text))
                        is AiStreamEvent.Reasoning -> {
                            if (reasoning.length < MAX_REASONING_CHARS) reasoning.append(event.text)
                            listener(AiEvent.Reasoning(event.text))
                        }
                    }
                }
            } catch (error: AiException) {
                listener(AiEvent.Failed(error.code, error.message ?: "请求失败"))
                return null
            } catch (error: Exception) {
                listener(AiEvent.Failed("error", error.message ?: "请求失败"))
                return null
            }
            if (turn.toolCalls.isEmpty() || !allowTools) {
                if (turn.toolCalls.isNotEmpty() && !allowTools) {
                    // The model ignored the "no tools" round; ask once more without tools is pointless, report what we have.
                }
                if (turn.content.isBlank()) {
                    listener(AiEvent.Failed("empty", "模型没有返回内容"))
                    return null
                }
                listener(AiEvent.Finished(turn.content, turn.usage, reasoning.toString().take(MAX_REASONING_CHARS)))
                return turn.content
            }
            if (token.cancelled) {
                listener(AiEvent.Failed("cancelled", "已取消"))
                return null
            }
            conversation.put(assistantToolCallsMessage(turn))
            for (call in turn.toolCalls) {
                if (token.cancelled) {
                    listener(AiEvent.Failed("cancelled", "已取消"))
                    return null
                }
                val arguments = parseArguments(call.arguments)
                listener(AiEvent.ToolStart(call.id, call.name, arguments))
                val started = System.nanoTime()
                var ok = true
                val raw = try {
                    executeTool(call.name, arguments)
                } catch (error: Exception) {
                    ok = false
                    "工具调用失败：${error.message ?: "参数无效"}"
                }
                val ms = (System.nanoTime() - started) / 1_000_000
                val capped = if (raw.length > MAX_TOOL_CHARS) raw.take(MAX_TOOL_CHARS) + "\n…[结果过长，已截断]" else raw
                listener(AiEvent.ToolEnd(call.id, call.name, ok, ms, capped.take(200)))
                conversation.put(
                    JSONObject().put("role", "tool").put("tool_call_id", call.id).put("content", capped),
                )
            }
            rounds += 1
            if (rounds >= MAX_ROUNDS) allowTools = false
            conversation = trimConversation(conversation)
        }
    }

    private fun assistantToolCallsMessage(turn: AiTurnResult): JSONObject {
        val message = JSONObject().put("role", "assistant")
        message.put("content", if (turn.content.isEmpty()) JSONObject.NULL else turn.content)
        val calls = JSONArray()
        for (call in turn.toolCalls) {
            calls.put(
                JSONObject().put("id", call.id).put("type", "function").put(
                    "function",
                    JSONObject().put("name", call.name).put("arguments", call.arguments.ifBlank { "{}" }),
                ),
            )
        }
        message.put("tool_calls", calls)
        return message
    }

    private fun parseArguments(raw: String): JSONObject {
        val text = raw.trim().ifEmpty { "{}" }
        return runCatching { JSONObject(text) }.getOrDefault(JSONObject())
    }

    companion object {
        const val MAX_ROUNDS = 6
        const val MAX_TOOL_CHARS = 20_000
        const val MAX_REASONING_CHARS = 8_000
        private const val MAX_MESSAGES = 40

        private fun deepCopy(array: JSONArray): JSONArray = JSONArray(array.toString())

        /** Keeps the system message and the newest messages, cutting only at a `user` boundary. */
        fun trimConversation(conversation: JSONArray, max: Int = MAX_MESSAGES): JSONArray {
            if (conversation.length() <= max) return conversation
            val first = conversation.optJSONObject(0)
            val hasSystem = first?.optString("role") == "system"
            val kept = JSONArray()
            if (hasSystem) kept.put(first)
            val start = if (hasSystem) 1 else 0
            var cut = (conversation.length() - (max - kept.length())).coerceAtLeast(start)
            while (cut < conversation.length() && conversation.optJSONObject(cut)?.optString("role") != "user") cut++
            if (cut >= conversation.length()) cut = start
            for (i in cut until conversation.length()) conversation.optJSONObject(i)?.let { kept.put(it) }
            return kept
        }
    }
}
