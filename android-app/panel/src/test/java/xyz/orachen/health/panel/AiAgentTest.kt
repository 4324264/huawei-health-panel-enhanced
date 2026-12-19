package xyz.orachen.health.panel

import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class AiAgentTest {
    private class FakeTransport(private val turns: List<AiTurnResult>) : AiTransport {
        val requests = mutableListOf<JSONArray>()
        val toolCounts = mutableListOf<Int>()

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
            requests += JSONArray(messages.toString())
            toolCounts += tools.length()
            val turn = if (tools.length() == 0 && turns.last().toolCalls.isEmpty()) turns.last()
            else turns[(requests.size - 1).coerceAtMost(turns.size - 1)]
            if (turn.content.isNotEmpty()) onEvent(AiStreamEvent.Text(turn.content))
            return turn
        }
    }

    private val tools = JSONArray().put(JSONObject().put("type", "function"))
    private fun baseMessages() = JSONArray()
        .put(JSONObject().put("role", "system").put("content", "s"))
        .put(JSONObject().put("role", "user").put("content", "u"))

    @Test fun runsToolLoopThenFinalAnswer() {
        val transport = FakeTransport(
            listOf(
                AiTurnResult("", listOf(AiToolCall("call_1", "get_health_overview", "{\"days\":7}")), "tool_calls", null),
                AiTurnResult("最终解读", emptyList(), "stop", JSONObject().put("prompt_tokens", 5)),
            ),
        )
        val executed = mutableListOf<Pair<String, JSONObject>>()
        val events = mutableListOf<AiAgent.AiEvent>()
        val agent = AiAgent(transport, { name, args -> executed += name to args; """{"ok":true}""" }) { events += it }
        val result = agent.run("https://x/v1", "k", "m", "deepseek", true, baseMessages(), tools, AiCancelToken())
        assertEquals("最终解读", result)
        assertEquals(1, executed.size)
        assertEquals("get_health_overview", executed[0].first)
        assertEquals(7, executed[0].second.getInt("days"))
        assertEquals(2, transport.requests.size)
        val second = transport.requests[1]
        assertEquals(4, second.length())
        assertEquals("assistant", second.getJSONObject(2).getString("role"))
        assertEquals("get_health_overview", second.getJSONObject(2).getJSONArray("tool_calls").getJSONObject(0).getJSONObject("function").getString("name"))
        assertEquals("tool", second.getJSONObject(3).getString("role"))
        assertEquals("call_1", second.getJSONObject(3).getString("tool_call_id"))
        assertEquals("{\"ok\":true}", second.getJSONObject(3).getString("content"))
        assertTrue(events.any { it is AiAgent.AiEvent.ToolStart && it.name == "get_health_overview" })
        assertTrue(events.any { it is AiAgent.AiEvent.ToolEnd && it.ok && it.name == "get_health_overview" })
        assertTrue(events.any { it is AiAgent.AiEvent.Delta && it.text == "最终解读" })
        assertTrue(events.any { it is AiAgent.AiEvent.Finished && it.usage?.optInt("prompt_tokens") == 5 })
    }

    @Test fun failedToolCallIsReportedBackToModel() {
        val transport = FakeTransport(
            listOf(
                AiTurnResult("", listOf(AiToolCall("call_1", "broken", "{}")), "tool_calls", null),
                AiTurnResult("已根据错误调整", emptyList(), "stop", null),
            ),
        )
        val events = mutableListOf<AiAgent.AiEvent>()
        val agent = AiAgent(transport, { _, _ -> throw IllegalArgumentException("Unknown tool") }) { events += it }
        val result = agent.run("https://x/v1", null, "m", "custom", false, baseMessages(), tools, AiCancelToken())
        assertEquals("已根据错误调整", result)
        val toolMessage = transport.requests[1].getJSONObject(3).getString("content")
        assertTrue(toolMessage.contains("工具调用失败"))
        assertTrue(toolMessage.contains("Unknown tool"))
        assertTrue(events.any { it is AiAgent.AiEvent.ToolEnd && !it.ok })
    }

    @Test fun stopsOfferingToolsAfterMaxRounds() {
        val endless = (1..AiAgent.MAX_ROUNDS).map {
            AiTurnResult("", listOf(AiToolCall("call_$it", "get_pro_insights", "{}")), "tool_calls", null)
        } + AiTurnResult("停止后的回答", emptyList(), "stop", null)
        val transport = FakeTransport(endless)
        val agent = AiAgent(transport, { _, _ -> "{}" }) {}
        val result = agent.run("https://x/v1", null, "m", "custom", false, baseMessages(), tools, AiCancelToken())
        assertEquals("停止后的回答", result)
        assertEquals(AiAgent.MAX_ROUNDS + 1, transport.requests.size)
        assertEquals(1, transport.toolCounts.first())
        assertEquals(1, transport.toolCounts[1])
        assertEquals(0, transport.toolCounts.last())
    }

    @Test fun cancelledTokenFailsWithoutCallingTransport() {
        val token = AiCancelToken()
        token.cancel()
        val transport = FakeTransport(listOf(AiTurnResult("x", emptyList(), "stop", null)))
        val events = mutableListOf<AiAgent.AiEvent>()
        val agent = AiAgent(transport, { _, _ -> "{}" }) { events += it }
        assertNull(agent.run("https://x/v1", null, "m", "custom", false, baseMessages(), tools, token))
        assertTrue(transport.requests.isEmpty())
        assertTrue(events.any { it is AiAgent.AiEvent.Failed && it.code == "cancelled" })
    }

    @Test fun transportErrorsBecomeFailedEvents() {
        val transport = object : AiTransport {
            override fun complete(
                token: AiCancelToken, baseUrl: String, apiKey: String?, model: String, preset: String, thinking: Boolean,
                messages: JSONArray, tools: JSONArray, onEvent: (AiStreamEvent) -> Unit,
            ): AiTurnResult = throw AiException("http_401", "API Key 无效或没有权限")
        }
        val events = mutableListOf<AiAgent.AiEvent>()
        val agent = AiAgent(transport, { _, _ -> "{}" }) { events += it }
        assertNull(agent.run("https://x/v1", null, "m", "custom", false, baseMessages(), tools, AiCancelToken()))
        assertTrue(events.any { it is AiAgent.AiEvent.Failed && it.code == "http_401" })
    }

    @Test fun emptyAnswerBecomesFailedEvent() {
        val transport = FakeTransport(listOf(AiTurnResult("", emptyList(), "stop", null)))
        val events = mutableListOf<AiAgent.AiEvent>()
        val agent = AiAgent(transport, { _, _ -> "{}" }) { events += it }
        assertNull(agent.run("https://x/v1", null, "m", "custom", false, baseMessages(), tools, AiCancelToken()))
        assertTrue(events.any { it is AiAgent.AiEvent.Failed && it.code == "empty" })
    }

    @Test fun trimKeepsSystemAndCutsAtUserBoundary() {
        val conversation = JSONArray()
            .put(JSONObject().put("role", "system").put("content", "s"))
            .put(JSONObject().put("role", "user").put("content", "u1"))
            .put(JSONObject().put("role", "assistant").put("content", "a1"))
            .put(JSONObject().put("role", "tool").put("content", "t1"))
            .put(JSONObject().put("role", "assistant").put("content", "a2"))
            .put(JSONObject().put("role", "user").put("content", "u2"))
            .put(JSONObject().put("role", "assistant").put("content", "a3"))
        val trimmed = AiAgent.trimConversation(conversation, 4)
        assertEquals("system", trimmed.getJSONObject(0).getString("role"))
        assertEquals("user", trimmed.getJSONObject(1).getString("role"))
        assertEquals("u2", trimmed.getJSONObject(1).getString("content"))
        assertTrue(trimmed.length() <= 4)
        assertTrue(!trimmed.toString().contains("\"tool\""))
    }

    @Test fun trimsInsightOutputIntoStructuredStatuses() {
        val parsed = AiInsightParser.parse(
            """
            ```json
            {"summary":"睡眠不错，恢复良好。","statuses":[{"label":"睡眠","level":"GOOD"},{"label":"恢复","level":"weird"},{"label":""}],"detail":"- 深睡充足"}
            ```
            """.trimIndent(),
        )
        assertEquals("睡眠不错，恢复良好。", parsed.getString("summary"))
        assertEquals(2, parsed.getJSONArray("statuses").length())
        assertEquals("good", parsed.getJSONArray("statuses").getJSONObject(0).getString("level"))
        assertEquals("info", parsed.getJSONArray("statuses").getJSONObject(1).getString("level"))
        assertEquals("- 深睡充足", parsed.getString("detail"))
    }

    @Test fun insightParserFallsBackToPlainText() {
        val parsed = AiInsightParser.parse("这不是 JSON，只是一段普通解读。")
        assertEquals("这不是 JSON，只是一段普通解读。", parsed.getString("summary"))
        assertEquals(0, parsed.getJSONArray("statuses").length())
        assertEquals("这不是 JSON，只是一段普通解读。", parsed.getString("detail"))
        val trailing = AiInsightParser.parse("""{"summary":"概览","statuses":[]} 以上是结论。""")
        assertEquals("概览", trailing.getString("summary"))
        assertEquals("概览", trailing.getString("detail"))
    }

    @Test fun insightParserCapsStatuses() {
        val statuses = (1..9).joinToString(",") { """{"label":"指标$it","level":"warn"}""" }
        val parsed = AiInsightParser.parse("""{"summary":"s","statuses":[$statuses],"detail":"d"}""")
        assertEquals(6, parsed.getJSONArray("statuses").length())
        assertNotNull(parsed.getString("detail"))
    }
}
