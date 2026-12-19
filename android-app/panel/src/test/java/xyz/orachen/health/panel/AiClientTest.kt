package xyz.orachen.health.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.BufferedReader
import java.io.StringReader

class AiClientTest {
    @Test fun parsesTextReasoningAndFragmentedToolCalls() {
        val events = mutableListOf<AiStreamEvent>()
        val body = listOf(
            """data: {"choices":[{"delta":{"reasoning_content":"先查"},"index":0}]}""",
            """data: {"choices":[{"delta":{"content":"好的"},"index":0}]}""",
            """data: {"choices":[{"delta":{"tool_calls":[{"index":0,"id":"call_a","type":"function","function":{"name":"get_health_overview","arguments":"{\"da"}}]},"index":0}]}""",
            """data: {"choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"ys\":7}"}}]},"index":0}]}""",
            """data: {"choices":[{"delta":{"tool_calls":[{"index":1,"id":"call_b","type":"function","function":{"name":"get_pro_insights","arguments":"{}"}}]},"index":0}]}""",
            """data: {"choices":[{"delta":{},"finish_reason":"tool_calls","index":0}],"usage":{"prompt_tokens":12,"completion_tokens":3}}""",
            "data: [DONE]",
            "",
        ).joinToString("\n")
        val result = AiSse.parseStream(BufferedReader(StringReader(body))) { events += it }
        assertEquals("好的", result.content)
        assertEquals("tool_calls", result.finishReason)
        assertEquals(2, result.toolCalls.size)
        assertEquals("call_a", result.toolCalls[0].id)
        assertEquals("get_health_overview", result.toolCalls[0].name)
        assertEquals("{\"days\":7}", result.toolCalls[0].arguments)
        assertEquals("call_b", result.toolCalls[1].id)
        assertEquals("get_pro_insights", result.toolCalls[1].name)
        assertEquals(3, result.usage?.optInt("completion_tokens"))
        assertTrue(events.any { it is AiStreamEvent.Reasoning && it.text == "先查" })
        assertTrue(events.any { it is AiStreamEvent.Text && it.text == "好的" })
    }

    @Test fun ignoresNullContentAndNullFinishReason() {
        val body = listOf(
            """data: {"choices":[{"delta":{"content":null,"reasoning_content":null},"finish_reason":null}]}""",
            """data: {"choices":[{"delta":{"content":"答案"},"finish_reason":"stop"}]}""",
            "data: [DONE]",
        ).joinToString("\n")
        val result = AiSse.parseStream(BufferedReader(StringReader(body)))
        assertEquals("答案", result.content)
        assertEquals("stop", result.finishReason)
    }

    @Test fun parsesNonStreamingCompletion() {
        val body = """{"choices":[{"finish_reason":"stop","message":{"role":"assistant","content":"你好","tool_calls":[{"id":"c1","type":"function","function":{"name":"list_workouts","arguments":"{\"limit\":5}"}}]}}],"usage":{"prompt_tokens":9,"completion_tokens":2}}"""
        val result = AiSse.parseCompletion(body)
        assertEquals("你好", result.content)
        assertEquals(1, result.toolCalls.size)
        assertEquals("list_workouts", result.toolCalls[0].name)
        assertEquals("{\"limit\":5}", result.toolCalls[0].arguments)
        assertEquals("stop", result.finishReason)
    }

    @Test fun providerErrorInsideStreamIsReported() {
        val body = """data: {"error":{"message":"model not found"}}""" + "\n"
        val error = runCatching { AiSse.parseStream(BufferedReader(StringReader(body))) }.exceptionOrNull()
        assertTrue(error is AiException)
        assertEquals("provider", (error as AiException).code)
        assertEquals("model not found", error.message)
    }

    @Test fun cancelledStreamThrowsCancelled() {
        val token = AiCancelToken()
        token.cancel()
        val error = runCatching {
            AiSse.parseStream(BufferedReader(StringReader("data: [DONE]\n")), token)
        }.exceptionOrNull()
        assertTrue(error is AiException)
        assertEquals("cancelled", (error as AiException).code)
    }

    @Test fun describesHttpErrorsWithProviderDetail() {
        assertEquals("API Key 无效或没有权限", AiSse.describeError(401, ""))
        assertTrue(AiSse.describeError(429, """{"error":{"message":"quota exceeded"}}""").startsWith("请求过于频繁或额度不足"))
        assertTrue(AiSse.describeError(500, "oops").startsWith("服务商暂时不可用"))
        assertTrue(AiSse.describeError(400, """{"error":{"message":"bad model"}}""").contains("bad model"))
    }

    @Test fun buildsStreamingRequestWithToolsOnlyWhenPresent() {
        val messages = org.json.JSONArray()
        val tools = org.json.JSONArray().put(org.json.JSONObject().put("type", "function"))
        val withTools = HttpAiTransport.buildRequest("m", messages, tools)
        assertTrue(withTools.getBoolean("stream"))
        assertEquals("auto", withTools.getString("tool_choice"))
        val without = HttpAiTransport.buildRequest("m", messages, org.json.JSONArray())
        assertTrue(!without.has("tools"))
    }
}
