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
        val defaultModel: String,
        val requiresKey: Boolean = true,
        val hint: String = "",
    )

    val all: List<Preset> = listOf(
        Preset("deepseek", "DeepSeek", "https://api.deepseek.com/v1", "deepseek-chat"),
        Preset("qwen", "通义千问", "https://dashscope.aliyuncs.com/compatible-mode/v1", "qwen-plus"),
        Preset("zhipu", "智谱 GLM", "https://open.bigmodel.cn/api/paas/v4", "glm-4.5-air"),
        Preset("kimi", "Moonshot Kimi", "https://api.moonshot.cn/v1", "kimi-k2-turbo-preview"),
        Preset("doubao", "豆包", "https://ark.cn-beijing.volces.com/api/v3", "", hint = "填写方舟接入点 ID 或模型名称"),
        Preset("siliconflow", "硅基流动", "https://api.siliconflow.cn/v1", "", hint = "填写模型名称，例如 deepseek-ai/DeepSeek-V3"),
        Preset("openai", "OpenAI", "https://api.openai.com/v1", "gpt-4o-mini"),
        Preset("gemini", "Google Gemini", "https://generativelanguage.googleapis.com/v1beta/openai/", "gemini-2.5-flash"),
        Preset("ollama", "Ollama 本地", "http://127.0.0.1:11434/v1", "", requiresKey = false, hint = "本机或局域网内运行的 Ollama 模型名称"),
        Preset("custom", "自定义（OpenAI 兼容）", "", "", requiresKey = false, hint = "任意 OpenAI 兼容接口地址"),
    )

    fun find(id: String?): Preset? = all.firstOrNull { it.id == id }

    fun presetsJson(): JSONArray = JSONArray().also { array ->
        for (preset in all) {
            array.put(
                JSONObject().put("id", preset.id).put("name", preset.name).put("baseUrl", preset.baseUrl)
                    .put("defaultModel", preset.defaultModel).put("requiresKey", preset.requiresKey)
                    .put("hint", preset.hint),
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
}
