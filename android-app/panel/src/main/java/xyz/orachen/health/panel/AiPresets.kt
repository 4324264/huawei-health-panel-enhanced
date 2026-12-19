package xyz.orachen.health.panel

import org.json.JSONArray
import org.json.JSONObject
import java.net.URI

/** Built-in OpenAI-compatible provider presets. All of them speak /chat/completions. */
internal object AiPresets {
    data class Preset(
        val id: String,
        val name: String,
        val baseUrl: String,
        val requiresKey: Boolean = true,
        val hint: String = "",
    )

    // Model names are never bundled: every provider's supported models are fetched from its /models endpoint.
    val all: List<Preset> = listOf(
        Preset("deepseek", "DeepSeek", "https://api.deepseek.com/v1"),
        Preset("qwen", "通义千问", "https://dashscope.aliyuncs.com/compatible-mode/v1"),
        Preset("zhipu", "智谱 GLM", "https://open.bigmodel.cn/api/paas/v4"),
        Preset("kimi", "Moonshot Kimi", "https://api.moonshot.cn/v1"),
        Preset("doubao", "豆包", "https://ark.cn-beijing.volces.com/api/v3", hint = "填写方舟接入点 ID 或模型名称"),
        Preset("siliconflow", "硅基流动", "https://api.siliconflow.cn/v1", hint = "在控制台复制模型名称"),
        Preset("openai", "OpenAI", "https://api.openai.com/v1"),
        Preset("gemini", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai/"),
        Preset("ollama", "Ollama 本地", "http://127.0.0.1:11434/v1", requiresKey = false, hint = "本机或局域网内运行的 Ollama 服务"),
        Preset("custom", "自定义（OpenAI 兼容）", "", requiresKey = false, hint = "任意 OpenAI 兼容接口地址"),
    )

    fun find(id: String?): Preset? = all.firstOrNull { it.id == id }

    fun presetsJson(): JSONArray = JSONArray().also { array ->
        for (preset in all) {
            array.put(
                JSONObject().put("id", preset.id).put("name", preset.name).put("baseUrl", preset.baseUrl)
                    .put("requiresKey", preset.requiresKey).put("hint", preset.hint),
            )
        }
    }

    private val versionSegment = Regex("^v\\d+[a-z0-9.]*$", RegexOption.IGNORE_CASE)

    /**
     * Normalises a user-supplied base URL to the chat-completions endpoint.
     * `.../v1` → `.../v1/chat/completions`; a bare host → `.../v1/chat/completions`;
     * an already complete endpoint is kept as is.
     */
    fun endpoint(baseUrl: String): String {
        val trimmed = baseUrl.trim().trimEnd('/')
        require(trimmed.isNotEmpty()) { "接口地址不能为空" }
        val uri = runCatching { URI(trimmed) }.getOrNull() ?: throw IllegalArgumentException("接口地址格式不正确")
        val scheme = uri.scheme?.lowercase()
        require(scheme == "http" || scheme == "https") { "接口地址必须以 http:// 或 https:// 开头" }
        require(!uri.host.isNullOrBlank()) { "接口地址缺少主机名" }
        if (trimmed.endsWith("/chat/completions")) return trimmed
        val last = trimmed.substringAfterLast('/')
        return if (versionSegment.matches(last) || last.equals("openai", ignoreCase = true)) "$trimmed/chat/completions"
        else "$trimmed/v1/chat/completions"
    }

    /** The OpenAI-compatible `GET .../models` URL derived from a chat-completions endpoint. */
    fun modelsUrl(baseUrl: String): String {
        val endpoint = endpoint(baseUrl)
        return endpoint.removeSuffix("/chat/completions") + "/models"
    }

    /**
     * Adds the thinking-mode switch for the given provider preset. The built-in presets use
     * the vendor-specific switch their APIs document; custom endpoints get no extra fields.
     */
    fun applyThinking(body: JSONObject, preset: String, thinking: Boolean) {
        when (preset) {
            "deepseek", "zhipu", "kimi", "doubao" ->
                body.put("thinking", JSONObject().put("type", if (thinking) "enabled" else "disabled"))
            "qwen", "siliconflow" -> body.put("enable_thinking", thinking)
            "openai" -> if (thinking) body.put("reasoning_effort", "medium")
            "gemini", "ollama" -> body.put("reasoning_effort", if (thinking) "medium" else "none")
        }
    }
}
