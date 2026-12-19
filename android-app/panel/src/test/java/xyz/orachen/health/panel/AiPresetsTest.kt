package xyz.orachen.health.panel

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class AiPresetsTest {
    @Test fun normalisesBaseUrlsToChatCompletionsEndpoint() {
        assertEquals("https://api.deepseek.com/v1/chat/completions", AiPresets.endpoint("https://api.deepseek.com/v1"))
        assertEquals("https://api.deepseek.com/v1/chat/completions", AiPresets.endpoint("https://api.deepseek.com/v1/"))
        assertEquals("https://api.deepseek.com/v1/chat/completions", AiPresets.endpoint("https://api.deepseek.com"))
        assertEquals("https://open.bigmodel.cn/api/paas/v4/chat/completions", AiPresets.endpoint("https://open.bigmodel.cn/api/paas/v4"))
        assertEquals(
            "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
            AiPresets.endpoint("https://generativelanguage.googleapis.com/v1beta/openai/"),
        )
        assertEquals(
            "http://127.0.0.1:11434/v1/chat/completions",
            AiPresets.endpoint("http://127.0.0.1:11434/v1/chat/completions"),
        )
        assertEquals("http://127.0.0.1:11434/v1/chat/completions", AiPresets.endpoint("http://127.0.0.1:11434"))
    }

    @Test fun rejectsUnsupportedUrls() {
        assertTrue(runCatching { AiPresets.endpoint("") }.exceptionOrNull() is IllegalArgumentException)
        assertTrue(runCatching { AiPresets.endpoint("ftp://example.com/v1") }.exceptionOrNull() is IllegalArgumentException)
        assertTrue(runCatching { AiPresets.endpoint("not a url") }.exceptionOrNull() is IllegalArgumentException)
        assertTrue(runCatching { AiPresets.endpoint("https://") }.exceptionOrNull() is IllegalArgumentException)
    }

    @Test fun presetsAreUniqueAndResolvable() {
        val ids = AiPresets.all.map { it.id }
        assertEquals(ids.size, ids.toSet().size)
        assertTrue(AiPresets.find("deepseek")?.name == "DeepSeek")
        assertTrue(AiPresets.find("missing") == null)
        for (preset in AiPresets.all) {
            if (preset.baseUrl.isNotEmpty()) {
                assertTrue(AiPresets.endpoint(preset.baseUrl).endsWith("/chat/completions"))
            }
        }
        val json = AiPresets.presetsJson()
        assertEquals(AiPresets.all.size, json.length())
        assertTrue(json.getJSONObject(0).has("baseUrl"))
        // Models are fetched from each provider's cloud /models endpoint; no preset ships model names.
        for (i in 0 until json.length()) {
            val row = json.getJSONObject(i)
            assertTrue(!row.has("models"))
            assertTrue(!row.has("defaultModel"))
        }
    }

    @Test fun mcpProtocolExposesCleanOpenAiToolDefinitions() {
        val protocol = PanelMcpProtocol { _, _ -> """{"ok":true}""" }
        val definitions = protocol.toolDefinitions()
        assertEquals(9, definitions.length())
        val text = definitions.toString()
        assertTrue(!text.contains("annotations"))
        assertTrue(!text.contains("\"format\""))
        assertTrue(!text.contains("\"default\""))
        val dayDetail = (0 until definitions.length()).map { definitions.getJSONObject(it).getJSONObject("function") }
            .first { it.getString("name") == "get_day_detail" }
        assertEquals("function", definitions.getJSONObject(0).getString("type"))
        assertEquals("object", dayDetail.getJSONObject("parameters").getString("type"))
        assertEquals("date", dayDetail.getJSONObject("parameters").getJSONArray("required").getString(0))
        assertEquals("string", dayDetail.getJSONObject("parameters").getJSONObject("properties").getJSONObject("date").getString("type"))

        val called = mutableListOf<Pair<String, JSONObject>>()
        val spy = PanelMcpProtocol { name, args -> called += name to args; JSONObject().put("tool", name).toString() }
        assertEquals("""{"tool":"list_workouts"}""", spy.callTool("list_workouts", JSONObject().put("limit", 3)))
        assertEquals("list_workouts", called[0].first)
        assertTrue(runCatching { spy.callTool("get_sqlcipher_key", JSONObject()) }.exceptionOrNull() is IllegalArgumentException)
    }
}
