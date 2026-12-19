package xyz.orachen.health.panel

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** Provider description exposed to the web layer. The API key itself never leaves the native side. */
internal data class AiProvider(
    val id: String,
    val name: String,
    val preset: String,
    val baseUrl: String,
    val model: String,
    val hasKey: Boolean,
    val thinking: Boolean = false,
) {
    fun toJson(): JSONObject = JSONObject().put("id", id).put("name", name).put("preset", preset)
        .put("baseUrl", baseUrl).put("model", model).put("hasKey", hasKey).put("thinking", thinking)
}

/** Encrypts provider API keys with an AndroidKeyStore key kept separate from the database key. */
internal class AiSecretBox {
    fun encrypt(plain: String): String {
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.ENCRYPT_MODE, getOrCreateKey())
        val encrypted = cipher.doFinal(plain.toByteArray(Charsets.UTF_8))
        return Base64.encodeToString(cipher.iv + encrypted, Base64.NO_WRAP)
    }

    fun decrypt(encoded: String): String? = runCatching {
        if (encoded.isBlank()) return null
        val blob = Base64.decode(encoded, Base64.NO_WRAP)
        if (blob.size <= IV_BYTES) return null
        val key = existingKey() ?: return null
        val cipher = Cipher.getInstance(TRANSFORMATION)
        cipher.init(Cipher.DECRYPT_MODE, key, GCMParameterSpec(TAG_BITS, blob.copyOfRange(0, IV_BYTES)))
        String(cipher.doFinal(blob.copyOfRange(IV_BYTES, blob.size)), Charsets.UTF_8)
    }.getOrNull()

    private fun existingKey(): SecretKey? {
        val ks = KeyStore.getInstance(KEYSTORE).apply { load(null) }
        return (ks.getEntry(ALIAS, null) as? KeyStore.SecretKeyEntry)?.secretKey
    }

    private fun getOrCreateKey(): SecretKey {
        existingKey()?.let { return it }
        val spec = KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
            .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
            .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
            .setKeySize(256)
            .build()
        return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, KEYSTORE).run {
            init(spec)
            generateKey()
        }
    }

    companion object {
        private const val KEYSTORE = "AndroidKeyStore"
        private const val ALIAS = "xyz.orachen.health.panel.aikey"
        private const val TRANSFORMATION = "AES/GCM/NoPadding"
        private const val TAG_BITS = 128
        private const val IV_BYTES = 12
    }
}

/** Persists AI provider settings, consent and the last insight/chat transcript in SharedPreferences. */
internal class AiProviderStore(context: Context) {
    private val prefs = context.applicationContext.getSharedPreferences("panel_ai", Context.MODE_PRIVATE)
    private val secrets = AiSecretBox()

    private data class Raw(
        val id: String,
        val name: String,
        val preset: String,
        val baseUrl: String,
        val model: String,
        val keyEnc: String,
        val thinking: Boolean,
    ) {
        fun toPublic() = AiProvider(id, name, preset, baseUrl, model, keyEnc.isNotEmpty(), thinking)
    }

    @Synchronized
    fun list(): List<AiProvider> = rawList().map { it.toPublic() }

    @Synchronized
    fun activeId(): String? {
        val stored = prefs.getString(KEY_ACTIVE, null)
        val items = rawList()
        return when {
            stored != null && items.any { it.id == stored } -> stored
            else -> items.firstOrNull()?.id
        }
    }

    @Synchronized
    fun active(): AiProvider? = rawList().firstOrNull { it.id == activeId() }?.toPublic()

    @Synchronized
    fun save(input: JSONObject): AiProvider {
        val items = rawList().toMutableList()
        val id = input.optString("id").trim().takeIf { it.isNotEmpty() && it != "null" }
        val index = if (id == null) -1 else items.indexOfFirst { it.id == id }
        val existing = if (index >= 0) items[index] else null
        val name = input.optString("name").trim().ifEmpty { "未命名服务商" }
        require(name.length <= 40) { "名称不能超过 40 个字符" }
        val preset = input.optString("preset").trim().takeIf { it.isNotEmpty() && it != "null" } ?: "custom"
        val baseUrl = input.optString("baseUrl").trim()
        val endpoint = AiPresets.endpoint(baseUrl)
        val model = input.optString("model").trim()
        require(model.isNotEmpty()) { "模型名称不能为空" }
        require(model.length <= 80) { "模型名称不能超过 80 个字符" }
        val offeredKey = input.optString("apiKey").trim()
        val thinking = if (input.has("thinking")) input.optBoolean("thinking", false) else existing?.thinking ?: false
        val keyEnc = when {
            offeredKey.isNotEmpty() && offeredKey != "null" -> secrets.encrypt(offeredKey)
            else -> existing?.keyEnc.orEmpty()
        }
        val raw = Raw(existing?.id ?: UUID.randomUUID().toString().replace("-", "").take(12), name, preset, endpoint, model, keyEnc, thinking)
        if (index >= 0) items[index] = raw else items.add(raw)
        writeList(items)
        if (prefs.getString(KEY_ACTIVE, null).isNullOrEmpty()) prefs.edit().putString(KEY_ACTIVE, raw.id).apply()
        return raw.toPublic()
    }

    @Synchronized
    fun delete(id: String) {
        val items = rawList().filterNot { it.id == id }
        writeList(items)
        if (prefs.getString(KEY_ACTIVE, null) == id) {
            prefs.edit().putString(KEY_ACTIVE, items.firstOrNull()?.id).apply()
        }
    }

    @Synchronized
    fun setActive(id: String) {
        require(rawList().any { it.id == id }) { "服务商不存在" }
        prefs.edit().putString(KEY_ACTIVE, id).apply()
    }

    @Synchronized
    fun keyFor(id: String): String? = rawList().firstOrNull { it.id == id }?.let { secrets.decrypt(it.keyEnc) }

    fun consent(): Boolean = prefs.getBoolean(KEY_CONSENT, false)
    fun setConsent(value: Boolean) = prefs.edit().putBoolean(KEY_CONSENT, value).apply()

    fun autoUpdate(): Boolean = prefs.getBoolean(KEY_AUTO_UPDATE, false)
    fun setAutoUpdate(value: Boolean) = prefs.edit().putBoolean(KEY_AUTO_UPDATE, value).apply()

    @Synchronized
    fun insight(): JSONObject? = prefs.getString(KEY_INSIGHT, null)?.let { runCatching { JSONObject(it) }.getOrNull() }

    @Synchronized
    fun saveInsight(insight: JSONObject?) {
        if (insight == null) prefs.edit().remove(KEY_INSIGHT).apply()
        else prefs.edit().putString(KEY_INSIGHT, insight.toString()).apply()
    }

    // ---- Chat sessions: conversations are grouped by local day. The first time the AI page is opened
    // on a new day a fresh conversation starts; older days stay available as read-only history. ----

    private fun loadSessions(): JSONArray {
        val stored = prefs.getString(KEY_SESSIONS, null)?.let { runCatching { JSONArray(it) }.getOrNull() }
        if (stored != null) return stored
        // One-time migration of the legacy single transcript into a dated session.
        val legacy = prefs.getString(KEY_TRANSCRIPT, null)?.let { runCatching { JSONArray(it) }.getOrNull() }
        val sessions = JSONArray()
        if (legacy != null) {
            val messages = JSONArray()
            var latest = System.currentTimeMillis()
            for (i in 0 until legacy.length()) {
                val item = legacy.optJSONObject(i) ?: continue
                messages.put(item)
                val ts = item.optLong("ts", 0L)
                if (ts > 0L) latest = ts
            }
            if (messages.length() > 0) {
                sessions.put(
                    JSONObject().put("id", newSessionId()).put("date", dateOf(latest)).put("createdAt", latest)
                        .put("updatedAt", latest).put("messages", messages),
                )
                prefs.edit().putString(KEY_SESSIONS, sessions.toString()).remove(KEY_TRANSCRIPT).apply()
            }
        }
        return sessions
    }

    private fun saveSessions(sessions: JSONArray) {
        val items = ArrayList<JSONObject>()
        for (i in 0 until sessions.length()) sessions.optJSONObject(i)?.let { items.add(it) }
        items.sortByDescending { it.optLong("updatedAt", 0L) }
        val kept = JSONArray()
        for ((index, session) in items.withIndex()) {
            if (index >= MAX_SESSIONS) break
            val messages = session.optJSONArray("messages") ?: JSONArray()
            if (messages.length() > MAX_SESSION_MESSAGES) {
                val trimmed = JSONArray()
                for (j in messages.length() - MAX_SESSION_MESSAGES until messages.length()) {
                    messages.opt(j)?.let { trimmed.put(it) }
                }
                session.put("messages", trimmed)
            }
            kept.put(session)
        }
        prefs.edit().putString(KEY_SESSIONS, kept.toString()).apply()
    }

    private fun createSession(sessions: JSONArray, today: String): JSONObject {
        val now = System.currentTimeMillis()
        val session = JSONObject().put("id", newSessionId()).put("date", today)
            .put("createdAt", now).put("updatedAt", now).put("messages", JSONArray())
        sessions.put(session)
        saveSessions(sessions)
        return session
    }

    private fun findSession(sessions: JSONArray, id: String?): JSONObject? {
        if (id.isNullOrEmpty()) return null
        for (i in 0 until sessions.length()) {
            val session = sessions.optJSONObject(i) ?: continue
            if (session.optString("id") == id) return session
        }
        return null
    }

    /** Selects today's most recent conversation, creating one when none exists for today. */
    @Synchronized
    fun ensureTodaySession(today: String): String {
        val sessions = loadSessions()
        val stored = prefs.getString(KEY_ACTIVE_SESSION, null)
        val current = findSession(sessions, stored)
        if (current != null && current.optString("date") == today) return current.optString("id")
        var latestToday: JSONObject? = null
        for (i in 0 until sessions.length()) {
            val session = sessions.optJSONObject(i) ?: continue
            if (session.optString("date") != today) continue
            if (latestToday == null || session.optLong("updatedAt", 0L) > latestToday.optLong("updatedAt", 0L)) {
                latestToday = session
            }
        }
        val target = latestToday ?: createSession(sessions, today)
        val id = target.optString("id")
        prefs.edit().putString(KEY_ACTIVE_SESSION, id).apply()
        return id
    }

    /** Starts a new conversation for today (reusing the active one only when it is today's and empty). */
    @Synchronized
    fun newSession(today: String): String {
        val sessions = loadSessions()
        val stored = prefs.getString(KEY_ACTIVE_SESSION, null)
        val current = findSession(sessions, stored)
        if (current != null && current.optString("date") == today) {
            val messages = current.optJSONArray("messages")
            if (messages == null || messages.length() == 0) return current.optString("id")
        }
        val created = createSession(sessions, today)
        val id = created.optString("id")
        prefs.edit().putString(KEY_ACTIVE_SESSION, id).apply()
        return id
    }

    @Synchronized
    fun selectSession(id: String) {
        val sessions = loadSessions()
        require(findSession(sessions, id) != null) { "对话不存在" }
        prefs.edit().putString(KEY_ACTIVE_SESSION, id).apply()
    }

    @Synchronized
    fun activeSessionId(): String? {
        val sessions = loadSessions()
        val stored = prefs.getString(KEY_ACTIVE_SESSION, null)
        if (findSession(sessions, stored) != null) return stored
        var best: String? = null
        var bestAt = -1L
        for (i in 0 until sessions.length()) {
            val session = sessions.optJSONObject(i) ?: continue
            val at = session.optLong("updatedAt", 0L)
            if (at > bestAt) {
                bestAt = at
                best = session.optString("id")
            }
        }
        return best
    }

    @Synchronized
    fun activeSession(): JSONObject? = findSession(loadSessions(), activeSessionId())

    @Synchronized
    fun sessionMessages(id: String): JSONArray {
        val messages = findSession(loadSessions(), id)?.optJSONArray("messages") ?: return JSONArray()
        return JSONArray(messages.toString())
    }

    @Synchronized
    fun saveSessionMessages(id: String, messages: JSONArray) {
        val sessions = loadSessions()
        val session = findSession(sessions, id) ?: return
        session.put("messages", JSONArray(messages.toString()))
        session.put("updatedAt", System.currentTimeMillis())
        saveSessions(sessions)
    }

    /** Summary rows for the history list / day picker, newest first. */
    @Synchronized
    fun sessionSummaries(): JSONArray {
        val sessions = loadSessions()
        val items = ArrayList<JSONObject>()
        for (i in 0 until sessions.length()) sessions.optJSONObject(i)?.let { items.add(it) }
        items.sortByDescending { it.optLong("updatedAt", 0L) }
        val out = JSONArray()
        for (session in items) {
            val messages = session.optJSONArray("messages") ?: JSONArray()
            out.put(
                JSONObject().put("id", session.optString("id")).put("date", session.optString("date"))
                    .put("createdAt", session.optLong("createdAt", 0L)).put("updatedAt", session.optLong("updatedAt", 0L))
                    .put("count", messages.length()).put("preview", previewOf(messages)),
            )
        }
        return out
    }

    private fun previewOf(messages: JSONArray): String {
        for (i in 0 until messages.length()) {
            val text = messages.optJSONObject(i)?.optString("text")?.trim().orEmpty()
            if (text.isNotEmpty()) return text.replace(Regex("\\s+"), " ").take(60)
        }
        return ""
    }

    private fun dateOf(ts: Long): String = SimpleDateFormat("yyyy-MM-dd", Locale.US).format(Date(ts))

    private fun newSessionId(): String = "s" + System.currentTimeMillis().toString(36) + UUID.randomUUID().toString().take(4)

    @Synchronized
    fun clearTranscript() {
        prefs.edit().remove(KEY_SESSIONS).remove(KEY_ACTIVE_SESSION).remove(KEY_TRANSCRIPT).apply()
    }

    fun clearInsight() = prefs.edit().remove(KEY_INSIGHT).apply()

    private fun rawList(): List<Raw> {
        val array = prefs.getString(KEY_PROVIDERS, null)?.let { runCatching { JSONArray(it) }.getOrNull() } ?: return emptyList()
        val items = ArrayList<Raw>(array.length())
        for (i in 0 until array.length()) {
            val item = array.optJSONObject(i) ?: continue
            val id = item.optString("id")
            if (id.isEmpty()) continue
            items.add(
                Raw(
                    id, item.optString("name"), item.optString("preset"), item.optString("baseUrl"),
                    item.optString("model"), item.optString("keyEnc"), item.optBoolean("thinking", false),
                ),
            )
        }
        return items
    }

    private fun writeList(items: List<Raw>) {
        val array = JSONArray()
        for (item in items) {
            array.put(
                JSONObject().put("id", item.id).put("name", item.name).put("preset", item.preset)
                    .put("baseUrl", item.baseUrl).put("model", item.model).put("keyEnc", item.keyEnc)
                    .put("thinking", item.thinking),
            )
        }
        prefs.edit().putString(KEY_PROVIDERS, array.toString()).apply()
    }

    companion object {
        private const val KEY_PROVIDERS = "providers"
        private const val KEY_ACTIVE = "active_id"
        private const val KEY_CONSENT = "consent"
        private const val KEY_AUTO_UPDATE = "auto_update"
        private const val KEY_INSIGHT = "insight"
        private const val KEY_TRANSCRIPT = "transcript"
        private const val KEY_SESSIONS = "sessions"
        private const val KEY_ACTIVE_SESSION = "active_session"
        private const val MAX_SESSIONS = 60
        private const val MAX_SESSION_MESSAGES = 100
    }
}
