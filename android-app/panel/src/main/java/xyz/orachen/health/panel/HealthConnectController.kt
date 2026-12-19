package xyz.orachen.health.panel

import android.content.Context
import android.util.Log
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.permission.HealthPermission
import androidx.health.connect.client.records.ActiveCaloriesBurnedRecord
import androidx.health.connect.client.records.BasalMetabolicRateRecord
import androidx.health.connect.client.records.BodyFatRecord
import androidx.health.connect.client.records.BodyTemperatureRecord
import androidx.health.connect.client.records.BodyWaterMassRecord
import androidx.health.connect.client.records.BoneMassRecord
import androidx.health.connect.client.records.DistanceRecord
import androidx.health.connect.client.records.ExerciseSessionRecord
import androidx.health.connect.client.records.HeartRateRecord
import androidx.health.connect.client.records.HeartRateVariabilityRmssdRecord
import androidx.health.connect.client.records.HeightRecord
import androidx.health.connect.client.records.LeanBodyMassRecord
import androidx.health.connect.client.records.OxygenSaturationRecord
import androidx.health.connect.client.records.Record
import androidx.health.connect.client.records.RestingHeartRateRecord
import androidx.health.connect.client.records.RespiratoryRateRecord
import androidx.health.connect.client.records.SleepSessionRecord
import androidx.health.connect.client.records.StepsRecord
import androidx.health.connect.client.records.WeightRecord
import androidx.health.connect.client.records.metadata.Metadata
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.health.connect.client.units.Energy
import androidx.health.connect.client.units.Length
import androidx.health.connect.client.units.Mass
import androidx.health.connect.client.units.Percentage
import androidx.health.connect.client.units.Power
import androidx.health.connect.client.units.Temperature
import kotlinx.coroutines.runBlocking
import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.ZoneId
import java.time.ZoneOffset
import java.util.concurrent.Executors
import kotlin.reflect.KClass

/** One switchable group of Health Connect record types shown in the "更多 → Health Connect" panel. */
internal data class HcType(
    val id: String,
    val title: String,
    val keys: List<String>,
    val recordClasses: List<KClass<out Record>>,
) {
    val permissions: List<String> get() = recordClasses.map { HealthPermission.getWritePermission(it) }
}

internal object HcTypes {
    val all: List<HcType> = listOf(
        HcType("steps", "步数", listOf("steps"), listOf(StepsRecord::class)),
        HcType("distance", "距离", listOf("distance"), listOf(DistanceRecord::class)),
        HcType("active_calories", "活动热量", listOf("active_calories"), listOf(ActiveCaloriesBurnedRecord::class)),
        HcType("basal_metabolic_rate", "基础代谢", listOf("basal_metabolic_rate"), listOf(BasalMetabolicRateRecord::class)),
        HcType("heart_rate", "心率", listOf("heart_rate"), listOf(HeartRateRecord::class)),
        HcType("resting_heart_rate", "静息心率", listOf("resting_heart_rate"), listOf(RestingHeartRateRecord::class)),
        HcType("hrv", "心率变异性 (HRV)", listOf("hrv"), listOf(HeartRateVariabilityRmssdRecord::class)),
        HcType("oxygen_saturation", "血氧饱和度", listOf("oxygen_saturation"), listOf(OxygenSaturationRecord::class)),
        HcType("respiratory_rate", "呼吸频率", listOf("respiratory_rate"), listOf(RespiratoryRateRecord::class)),
        HcType("sleep", "睡眠", listOf("sleep"), listOf(SleepSessionRecord::class)),
        HcType("exercise", "运动训练", listOf("exercise"), listOf(ExerciseSessionRecord::class)),
        HcType(
            "body_composition", "体重与身体成分",
            listOf("weight", "body_fat", "body_water", "bone_mass", "lean_body_mass", "height"),
            listOf(WeightRecord::class, BodyFatRecord::class, BodyWaterMassRecord::class, BoneMassRecord::class, LeanBodyMassRecord::class, HeightRecord::class),
        ),
        HcType("body_temperature", "体温", listOf("body_temperature"), listOf(BodyTemperatureRecord::class)),
    )
    val ids: List<String> = all.map { it.id }
}

/** Maps the JSON produced by health_connect.py onto Health Connect record objects. */
internal object HcMapper {
    private fun offsetAt(ms: Long): ZoneOffset = ZoneId.systemDefault().rules.getOffset(Instant.ofEpochMilli(ms))

    private fun meta(id: String, version: Long) = Metadata.manualEntry(clientRecordId = id, clientRecordVersion = version)

    private val exerciseTypes: Map<String, Int> = mapOf(
        "other" to ExerciseSessionRecord.EXERCISE_TYPE_OTHER_WORKOUT,
        "running" to ExerciseSessionRecord.EXERCISE_TYPE_RUNNING,
        "running_treadmill" to ExerciseSessionRecord.EXERCISE_TYPE_RUNNING_TREADMILL,
        "biking" to ExerciseSessionRecord.EXERCISE_TYPE_BIKING,
        "biking_stationary" to ExerciseSessionRecord.EXERCISE_TYPE_BIKING_STATIONARY,
        "swimming_pool" to ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_POOL,
        "swimming_open_water" to ExerciseSessionRecord.EXERCISE_TYPE_SWIMMING_OPEN_WATER,
        "walking" to ExerciseSessionRecord.EXERCISE_TYPE_WALKING,
        "hiking" to ExerciseSessionRecord.EXERCISE_TYPE_HIKING,
        "strength_training" to ExerciseSessionRecord.EXERCISE_TYPE_STRENGTH_TRAINING,
        "yoga" to ExerciseSessionRecord.EXERCISE_TYPE_YOGA,
        "elliptical" to ExerciseSessionRecord.EXERCISE_TYPE_ELLIPTICAL,
        "rowing_machine" to ExerciseSessionRecord.EXERCISE_TYPE_ROWING_MACHINE,
        "hiit" to ExerciseSessionRecord.EXERCISE_TYPE_HIGH_INTENSITY_INTERVAL_TRAINING,
        "basketball" to ExerciseSessionRecord.EXERCISE_TYPE_BASKETBALL,
        "badminton" to ExerciseSessionRecord.EXERCISE_TYPE_BADMINTON,
        "soccer" to ExerciseSessionRecord.EXERCISE_TYPE_SOCCER,
        "tennis" to ExerciseSessionRecord.EXERCISE_TYPE_TENNIS,
        "table_tennis" to ExerciseSessionRecord.EXERCISE_TYPE_TABLE_TENNIS,
        "skiing" to ExerciseSessionRecord.EXERCISE_TYPE_SKIING,
    )

    private val sleepStages: Map<String, Int> = mapOf(
        "awake" to SleepSessionRecord.STAGE_TYPE_AWAKE,
        "light" to SleepSessionRecord.STAGE_TYPE_LIGHT,
        "deep" to SleepSessionRecord.STAGE_TYPE_DEEP,
        "rem" to SleepSessionRecord.STAGE_TYPE_REM,
    )

    fun count(key: String, array: JSONArray?): Int = array?.length() ?: 0

    fun map(key: String, array: JSONArray?, version: Long): List<Record> {
        if (array == null) return emptyList()
        val out = ArrayList<Record>(array.length())
        for (index in 0 until array.length()) {
            val item = array.optJSONObject(index) ?: continue
            val id = item.optString("id")
            if (id.isEmpty()) continue
            val record = runCatching { record(key, id, item, version) }.getOrNull()
            if (record != null) out.add(record)
        }
        return out
    }

    private fun record(key: String, id: String, o: JSONObject, version: Long): Record? {
        val m = meta(id, version)
        return when (key) {
            "steps" -> {
                val start = o.optLong("start_ms")
                val end = o.optLong("end_ms")
                val count = o.optLong("count")
                if (end <= start || count <= 0) null else StepsRecord(
                    startTime = Instant.ofEpochMilli(start), startZoneOffset = offsetAt(start),
                    endTime = Instant.ofEpochMilli(end), endZoneOffset = offsetAt(end),
                    count = count, metadata = m,
                )
            }
            "distance" -> {
                val start = o.optLong("start_ms")
                val end = o.optLong("end_ms")
                val meters = o.optDouble("meters", 0.0)
                if (end <= start || !(meters > 0)) null else DistanceRecord(
                    startTime = Instant.ofEpochMilli(start), startZoneOffset = offsetAt(start),
                    endTime = Instant.ofEpochMilli(end), endZoneOffset = offsetAt(end),
                    distance = Length.meters(meters), metadata = m,
                )
            }
            "active_calories" -> {
                val start = o.optLong("start_ms")
                val end = o.optLong("end_ms")
                val kcal = o.optDouble("kcal", 0.0)
                if (end <= start || !(kcal > 0)) null else ActiveCaloriesBurnedRecord(
                    startTime = Instant.ofEpochMilli(start), startZoneOffset = offsetAt(start),
                    endTime = Instant.ofEpochMilli(end), endZoneOffset = offsetAt(end),
                    energy = Energy.kilocalories(kcal), metadata = m,
                )
            }
            "basal_metabolic_rate" -> {
                val at = o.optLong("time_ms")
                val value = o.optDouble("kcal_per_day", 0.0)
                if (!(value > 0)) null else BasalMetabolicRateRecord(
                    time = Instant.ofEpochMilli(at), zoneOffset = offsetAt(at),
                    basalMetabolicRate = Power.kilocaloriesPerDay(value), metadata = m,
                )
            }
            "heart_rate" -> {
                val start = o.optLong("start_ms")
                val end = o.optLong("end_ms")
                val samples = ArrayList<HeartRateRecord.Sample>()
                o.optJSONArray("samples")?.let { arr ->
                    for (i in 0 until arr.length()) {
                        val s = arr.optJSONObject(i) ?: continue
                        val bpm = s.optLong("bpm")
                        val ts = s.optLong("ts_ms")
                        if (bpm in 25..260 && ts in start..end) {
                            samples.add(HeartRateRecord.Sample(beatsPerMinute = bpm, time = Instant.ofEpochMilli(ts)))
                        }
                    }
                }
                if (end <= start || samples.isEmpty()) null else HeartRateRecord(
                    startTime = Instant.ofEpochMilli(start), startZoneOffset = offsetAt(start),
                    endTime = Instant.ofEpochMilli(end), endZoneOffset = offsetAt(end),
                    samples = samples, metadata = m,
                )
            }
            "resting_heart_rate" -> {
                val at = o.optLong("time_ms")
                val bpm = o.optLong("bpm")
                if (bpm !in 25..220) null else RestingHeartRateRecord(
                    time = Instant.ofEpochMilli(at), zoneOffset = offsetAt(at), beatsPerMinute = bpm, metadata = m,
                )
            }
            "hrv" -> {
                val at = o.optLong("time_ms")
                val ms = o.optDouble("ms", 0.0)
                if (!(ms > 0)) null else HeartRateVariabilityRmssdRecord(
                    time = Instant.ofEpochMilli(at), zoneOffset = offsetAt(at), heartRateVariabilityMillis = ms, metadata = m,
                )
            }
            "oxygen_saturation" -> {
                val at = o.optLong("time_ms")
                val pct = o.optDouble("pct", 0.0)
                if (!(pct in 50.0..100.0)) null else OxygenSaturationRecord(
                    time = Instant.ofEpochMilli(at), zoneOffset = offsetAt(at), percentage = Percentage(pct), metadata = m,
                )
            }
            "respiratory_rate" -> {
                val at = o.optLong("time_ms")
                val rate = o.optDouble("rpm", 0.0)
                if (!(rate > 0)) null else RespiratoryRateRecord(
                    time = Instant.ofEpochMilli(at), zoneOffset = offsetAt(at), rate = rate, metadata = m,
                )
            }
            "sleep" -> {
                val start = o.optLong("start_ms")
                val end = o.optLong("end_ms")
                if (end <= start) return null
                val stages = ArrayList<SleepSessionRecord.Stage>()
                o.optJSONArray("stages")?.let { arr ->
                    for (i in 0 until arr.length()) {
                        val s = arr.optJSONObject(i) ?: continue
                        val type = sleepStages[s.optString("type")] ?: continue
                        val from = s.optLong("start_ms")
                        val to = s.optLong("end_ms")
                        if (to > from && from >= start && to <= end) {
                            stages.add(SleepSessionRecord.Stage(startTime = Instant.ofEpochMilli(from), endTime = Instant.ofEpochMilli(to), stage = type))
                        }
                    }
                }
                SleepSessionRecord(
                    startTime = Instant.ofEpochMilli(start), startZoneOffset = offsetAt(start),
                    endTime = Instant.ofEpochMilli(end), endZoneOffset = offsetAt(end),
                    stages = stages, title = o.optString("title").ifEmpty { null }, metadata = m,
                )
            }
            "exercise" -> {
                val start = o.optLong("start_ms")
                val end = o.optLong("end_ms")
                if (end <= start) return null
                ExerciseSessionRecord(
                    startTime = Instant.ofEpochMilli(start), startZoneOffset = offsetAt(start),
                    endTime = Instant.ofEpochMilli(end), endZoneOffset = offsetAt(end),
                    exerciseType = exerciseTypes[o.optString("type")] ?: ExerciseSessionRecord.EXERCISE_TYPE_OTHER_WORKOUT,
                    title = o.optString("title").ifEmpty { null }, metadata = m,
                )
            }
            "weight" -> instantRecord(o) { at, offset ->
                WeightRecord(time = at, zoneOffset = offset, weight = Mass.kilograms(o.optDouble("kg")), metadata = m)
            }
            "body_fat" -> instantRecord(o) { at, offset ->
                BodyFatRecord(time = at, zoneOffset = offset, percentage = Percentage(o.optDouble("pct")), metadata = m)
            }
            "body_water" -> instantRecord(o) { at, offset ->
                BodyWaterMassRecord(time = at, zoneOffset = offset, mass = Mass.kilograms(o.optDouble("kg")), metadata = m)
            }
            "bone_mass" -> instantRecord(o) { at, offset ->
                BoneMassRecord(time = at, zoneOffset = offset, mass = Mass.kilograms(o.optDouble("kg")), metadata = m)
            }
            "lean_body_mass" -> instantRecord(o) { at, offset ->
                LeanBodyMassRecord(time = at, zoneOffset = offset, mass = Mass.kilograms(o.optDouble("kg")), metadata = m)
            }
            "height" -> instantRecord(o) { at, offset ->
                HeightRecord(time = at, zoneOffset = offset, height = Length.meters(o.optDouble("cm") / 100.0), metadata = m)
            }
            "body_temperature" -> instantRecord(o) { at, offset ->
                BodyTemperatureRecord(time = at, zoneOffset = offset, temperature = Temperature.celsius(o.optDouble("celsius")), metadata = m)
            }
            else -> null
        }
    }

    private inline fun instantRecord(o: JSONObject, build: (Instant, ZoneOffset) -> Record): Record {
        val at = o.optLong("time_ms")
        return build(Instant.ofEpochMilli(at), offsetAt(at))
    }
}

/**
 * Writes the normalized panel data into Android Health Connect (one-way, this app → Health Connect).
 * Records carry a stable clientRecordId and a monotonically increasing clientRecordVersion, so
 * re-writing overlapping windows updates the existing rows instead of duplicating them.
 */
internal class HealthConnectController(
    private val context: Context,
    private val exportJson: (sinceMs: Long) -> String,
    private val launchPermissions: (Set<String>) -> Unit,
    private val emit: (JSONObject) -> Unit,
) {
    private val prefs = context.applicationContext.getSharedPreferences("panel_hc", Context.MODE_PRIVATE)
    private val executor = Executors.newSingleThreadExecutor()
    @Volatile private var busy = false
    @Volatile private var grantedCache: Set<String> = emptySet()
    @Volatile private var lastError: String? = null

    private fun enabledTypes(): Set<String> {
        val raw = prefs.getString("enabled", null) ?: return HcTypes.ids.toSet()
        val parsed = runCatching { JSONArray(raw) }.getOrNull() ?: return HcTypes.ids.toSet()
        val known = HcTypes.ids.toSet()
        return (0 until parsed.length()).mapNotNull { parsed.optString(it).takeIf { id -> id in known } }.toSet()
    }

    private fun autoWrite(): Boolean = prefs.getBoolean("auto", true)

    private fun sdkStatus(): Int =
        runCatching { HealthConnectClient.getSdkStatus(context) }.getOrDefault(HealthConnectClient.SDK_UNAVAILABLE)

    private fun statusLabel(status: Int): String = when (status) {
        HealthConnectClient.SDK_AVAILABLE -> "available"
        HealthConnectClient.SDK_UNAVAILABLE_PROVIDER_UPDATE_REQUIRED -> "update_required"
        else -> "unavailable"
    }

    private fun grantedTypeIds(granted: Set<String>): List<String> =
        HcTypes.all.filter { type -> type.permissions.all { it in granted } }.map { it.id }

    private fun stateJson(): JSONObject {
        val granted = grantedCache
        return JSONObject()
            .put("status", statusLabel(sdkStatus()))
            .put("enabled", JSONArray(enabledTypes()))
            .put("granted", JSONArray(grantedTypeIds(granted)))
            .put("auto", autoWrite())
            .put("busy", busy)
            .put("lastWriteAt", prefs.getLong("last_write_at", 0L))
            .put("lastSummary", prefs.getString("last_summary", "") ?: "")
            .put("lastError", lastError ?: JSONObject.NULL)
            .put("types", JSONArray().also { arr ->
                HcTypes.all.forEach { type -> arr.put(JSONObject().put("id", type.id).put("title", type.title)) }
            })
    }

    private fun emitSafely(event: JSONObject) {
        runCatching { emit(event) }
    }

    private fun permissionsFor(ids: Set<String>): Set<String> =
        HcTypes.all.filter { it.id in ids }.flatMap { it.permissions }.toSet()

    private fun refreshGrants(): Set<String> {
        if (sdkStatus() != HealthConnectClient.SDK_AVAILABLE) {
            grantedCache = emptySet()
            return emptySet()
        }
        val granted = runCatching {
            runBlocking { HealthConnectClient.getOrCreate(context).permissionController.getGrantedPermissions() }
        }.getOrDefault(emptySet())
        grantedCache = granted
        return granted
    }

    /** Synchronous snapshot for the web layer; also refreshes the permission cache in the background. */
    fun state(): JSONObject {
        executor.execute {
            refreshGrants()
            emitSafely(JSONObject().put("type", "state").put("state", stateJson()))
        }
        return stateJson()
    }

    fun saveConfig(input: JSONObject): JSONObject {
        if (input.has("enabled")) {
            val known = HcTypes.ids.toSet()
            val arr = input.optJSONArray("enabled") ?: JSONArray()
            val list = (0 until arr.length()).mapNotNull { arr.optString(it).takeIf { id -> id in known } }
            prefs.edit().putString("enabled", JSONArray(list).toString()).apply()
        }
        if (input.has("auto")) prefs.edit().putBoolean("auto", input.optBoolean("auto", true)).apply()
        return JSONObject().put("ok", true).put("state", stateJson())
    }

    fun requestPermissions(): JSONObject {
        if (sdkStatus() != HealthConnectClient.SDK_AVAILABLE) {
            return JSONObject().put("ok", false).put("error", "Health Connect 不可用，请先安装或更新 Health Connect")
        }
        val perms = permissionsFor(enabledTypes().ifEmpty { HcTypes.ids.toSet() })
        if (perms.isEmpty()) return JSONObject().put("ok", false).put("error", "没有需要授权的数据类型")
        launchPermissions(perms)
        return JSONObject().put("ok", true)
    }

    fun onPermissionsResult() {
        executor.execute {
            refreshGrants()
            emitSafely(JSONObject().put("type", "state").put("state", stateJson()))
        }
    }

    fun write(mode: String): JSONObject {
        if (sdkStatus() != HealthConnectClient.SDK_AVAILABLE) {
            return JSONObject().put("ok", false).put("error", "Health Connect 不可用")
        }
        if (busy) return JSONObject().put("ok", false).put("error", "正在写入，请稍候")
        busy = true
        val requestId = "w" + System.currentTimeMillis()
        val full = mode == "all"
        executor.execute { performWrite(requestId, full) }
        return JSONObject().put("ok", true).put("requestId", requestId)
    }

    /** Called after new health data was synced: writes incrementally when enabled and permitted. */
    fun maybeAutoWrite() {
        if (busy || !autoWrite()) return
        if (sdkStatus() != HealthConnectClient.SDK_AVAILABLE) return
        executor.execute {
            if (busy) return@execute
            val granted = refreshGrants()
            val writable = HcTypes.all.any { it.id in enabledTypes() && it.permissions.all { p -> p in granted } }
            if (!writable) return@execute
            busy = true
            performWrite("w" + System.currentTimeMillis(), false)
        }
    }

    private fun performWrite(requestId: String, full: Boolean) {
        emitSafely(JSONObject().put("type", "started").put("requestId", requestId).put("mode", if (full) "all" else "incremental"))
        var ok = false
        var summary = ""
        var error: String? = null
        val counts = JSONObject()
        var total = 0
        try {
            val client = HealthConnectClient.getOrCreate(context)
            val granted = runBlocking { client.permissionController.getGrantedPermissions() }
            grantedCache = granted
            val enabled = enabledTypes()
            val writable = HcTypes.all.filter { it.id in enabled && it.permissions.all { p -> p in granted } }
            if (writable.isEmpty()) throw IllegalStateException("尚未授权 Health Connect 写入权限")
            val now = System.currentTimeMillis()
            val since = if (full) 0L else {
                val last = prefs.getLong("last_success_at", 0L)
                if (last <= 0L) 0L else (last - OVERLAP_MS).coerceAtLeast(0L)
            }
            val exported = JSONObject(exportJson(since))
            if (full) {
                // Full rewrite: first remove the rows this app wrote earlier, then insert everything again.
                writable.forEach { type ->
                    type.recordClasses.forEach { recordClass ->
                        runCatching {
                            runBlocking { client.deleteRecords(recordClass, TimeRangeFilter.after(Instant.EPOCH)) }
                        }.onFailure { Log.w(TAG, "delete ${recordClass.simpleName} skipped: ${it.message}") }
                    }
                }
            }
            val version = now
            for (type in writable) {
                var typeCount = 0
                for (key in type.keys) {
                    val records = HcMapper.map(key, exported.optJSONArray(key), version)
                    if (records.isEmpty()) continue
                    records.chunked(BATCH_SIZE).forEach { batch ->
                        runBlocking { client.insertRecords(batch) }
                        typeCount += batch.size
                    }
                }
                if (typeCount > 0) {
                    counts.put(type.id, typeCount)
                    total += typeCount
                }
            }
            prefs.edit().putLong("last_success_at", now).putLong("last_write_at", now).apply()
            summary = if (total > 0) "已写入 $total 条记录（${counts.length()} 类）" else "没有需要写入的新记录"
            ok = true
            Log.i(TAG, "write ok: $summary")
        } catch (e: Exception) {
            error = e.message ?: e.javaClass.simpleName
            Log.w(TAG, "write failed", e)
        }
        lastError = if (ok) null else error
        if (ok) prefs.edit().putString("last_summary", summary).apply()
        busy = false
        val event = JSONObject().put("type", "done").put("requestId", requestId).put("ok", ok)
            .put("summary", summary).put("counts", counts).put("error", error ?: JSONObject.NULL)
            .put("state", stateJson())
        emitSafely(event)
    }

    fun shutdown() {
        executor.shutdownNow()
    }

    companion object {
        private const val TAG = "HcSync"
        private const val BATCH_SIZE = 250
        private const val OVERLAP_MS = 3 * 24 * 3600_000L
    }
}
