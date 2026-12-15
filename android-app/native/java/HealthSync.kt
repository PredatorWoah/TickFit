package io.github.predatorwoah.tickfit

import android.content.Context
import android.util.AtomicFile
import androidx.activity.result.ActivityResult
import androidx.health.connect.client.HealthConnectClient
import androidx.health.connect.client.HealthConnectFeatures
import androidx.health.connect.client.PermissionController
import androidx.health.connect.client.aggregate.AggregateMetric
import androidx.health.connect.client.records.*
import androidx.health.connect.client.request.AggregateRequest
import androidx.health.connect.client.request.ReadRecordsRequest
import androidx.health.connect.client.time.TimeRangeFilter
import androidx.work.*
import com.getcapacitor.*
import com.getcapacitor.annotation.ActivityCallback
import com.getcapacitor.annotation.CapacitorPlugin
import kotlinx.coroutines.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.time.*
import java.util.concurrent.TimeUnit

private const val jobName = "tickfit.health"
private const val background = "HEALTH_DATA_IN_BACKGROUND"
private val types = setOf("STEPS", "EXERCISE", "ACTIVE_CALORIES_BURNED", "TOTAL_CALORIES_BURNED",
    "DISTANCE", "HEART_RATE", "SLEEP", "WEIGHT", "BODY_FAT", background)
private fun permission(key: String) = "android.permission.health.READ_$key"
private val lock = Mutex()

// Keep consent and the rolling snapshot out of Android backups and the web app's plan exports.
private class Snapshot(val context: Context) {
    private val file = AtomicFile(File(context.noBackupFilesDir, "activity.json"))
    private val saved = if (file.baseFile.exists()) JSONObject(String(file.readFully())) else JSONObject()
    val selected = saved.optJSONArray("enabled")?.let { list ->
        (0 until list.length()).map { list.optString(it) }.filter { it in types }.toSet()
    } ?: emptySet()
    val initialized = saved.has("enabled")
    val client by lazy { HealthConnectClient.getOrCreate(context) }
    val supportsBackground get() = client.features.getFeatureStatus(
        HealthConnectFeatures.FEATURE_READ_HEALTH_DATA_IN_BACKGROUND) == HealthConnectFeatures.FEATURE_STATUS_AVAILABLE

    suspend fun allowed(keys: Set<String>): Set<String> {
        val granted = client.permissionController.getGrantedPermissions()
        return keys.filter { permission(it) in granted && (it != background || supportsBackground) }.toSet()
    }

    fun save(keys: Set<String>, days: JSONObject = JSONObject(), at: Long = 0): JSObject {
        val result = JSObject()
        result.put("enabled", JSONArray(keys))
        result.put("days", days)
        result.put("at", at)
        val out = file.startWrite()
        try {
            out.write(result.toString().toByteArray())
            file.finishWrite(out)
        } catch (e: Exception) {
            file.failWrite(out)
            throw e
        }
        return result
    }

    fun cached() = JSObject(saved.toString())

    suspend fun sync(keys: Set<String>): JSObject {
        if ((keys - background).isEmpty()) return save(emptySet())
        val zone = ZoneId.systemDefault()
        val now = Instant.now()
        val today = now.atZone(zone).toLocalDate()
        val days = JSONObject()
        // Keep two months of already synced summaries. Permission changes purge old fields.
        if (keys == selected) {
            val history = saved.optJSONObject("days")
            for (offset in 7L..61L) {
                val date = today.minusDays(offset).toString()
                history?.optJSONObject(date)?.let { days.put(date, it) }
            }
        }
        for (offset in 0L..6L) {
            val day = today.minusDays(offset)
            val start = day.atStartOfDay(zone).toInstant()
            val end = minOf(now, day.plusDays(1).atStartOfDay(zone).toInstant())
            if (start >= end) continue
            val range = TimeRangeFilter.between(start, end)
            val data = metrics(keys, range, true)
            if ("BODY_FAT" in keys) {
                val last = client.readRecords(ReadRecordsRequest(BodyFatRecord::class, range,
                    ascendingOrder = false, pageSize = 1)).records.firstOrNull()
                data.put("fat", last?.percentage?.value)
            }
            if ("EXERCISE" in keys) {
                val sessions = JSONArray()
                var token: String? = null
                do {
                    val page = client.readRecords(ReadRecordsRequest(ExerciseSessionRecord::class, range, pageToken = token))
                    for (record in page.records) {
                        if (record.startTime < start || record.startTime >= end || record.endTime > now) continue
                        val details = metrics(keys, TimeRangeFilter.between(record.startTime, record.endTime), false)
                        if ("HEART_RATE" in keys && details.has("avg")) {
                            integratePulse(record, details)
                        }
                        details.put("start", record.startTime.toEpochMilli())
                        details.put("end", record.endTime.toEpochMilli())
                        details.put("type", record.exerciseType)
                        details.put("source", record.metadata.dataOrigin.packageName)
                        sessions.put(details)
                    }
                    token = page.pageToken
                } while (token != null)
                data.put("sessions", sessions)
            }
            days.put(day.toString(), data)
        }
        return save(keys, days, now.toEpochMilli())
    }

    // Integrate neighbouring samples from one source only. Skip gaps over a minute.
    // Store just the estimated count and observed duration, never raw heart-rate samples.
    private suspend fun integratePulse(session: ExerciseSessionRecord, details: JSONObject) {
        val range = TimeRangeFilter.between(session.startTime, session.endTime)
        val samples = mutableMapOf<String, java.util.TreeMap<Long, Long>>()
        var token: String? = null
        do {
            val page = client.readRecords(ReadRecordsRequest(HeartRateRecord::class, range, pageToken = token))
            for (record in page.records) {
                val series = samples.getOrPut(record.metadata.dataOrigin.packageName) { java.util.TreeMap() }
                for (sample in record.samples) {
                    if (sample.time >= session.startTime && sample.time <= session.endTime)
                        series[sample.time.toEpochMilli()] = sample.beatsPerMinute
                }
            }
            token = page.pageToken
        } while (token != null)
        var best = 0L
        for (series in samples.values) {
            var covered = 0L
            var beats = 0.0
            var lastTime = 0L
            var lastRate = 0L
            for ((time, rate) in series) {
                val gap = time - lastTime
                if (lastTime > 0 && gap in 1L..60000L) {
                    covered += gap
                    beats += (rate + lastRate) * gap / 120000.0
                }
                lastTime = time
                lastRate = rate
            }
            if (covered > best) {
                best = covered
                details.put("observedMs", covered)
                details.put("beats", beats)
            }
        }
    }

    private suspend fun metrics(keys: Set<String>, range: TimeRangeFilter, daily: Boolean): JSONObject {
        val metrics = mutableSetOf<AggregateMetric<*>>()
        if ("STEPS" in keys && daily) metrics.add(StepsRecord.COUNT_TOTAL)
        if ("ACTIVE_CALORIES_BURNED" in keys) metrics.add(ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL)
        if ("TOTAL_CALORIES_BURNED" in keys) metrics.add(TotalCaloriesBurnedRecord.ENERGY_TOTAL)
        if ("DISTANCE" in keys) metrics.add(DistanceRecord.DISTANCE_TOTAL)
        if ("HEART_RATE" in keys) {
            metrics.add(HeartRateRecord.BPM_AVG)
            metrics.add(HeartRateRecord.BPM_MAX)
        }
        if ("SLEEP" in keys && daily) metrics.add(SleepSessionRecord.SLEEP_DURATION_TOTAL)
        if ("WEIGHT" in keys && daily) metrics.add(WeightRecord.WEIGHT_AVG)
        val data = JSONObject()
        if (metrics.isEmpty()) return data
        val r = client.aggregate(AggregateRequest(metrics, range))
        data.put("steps", r[StepsRecord.COUNT_TOTAL])
        data.put("active", r[ActiveCaloriesBurnedRecord.ACTIVE_CALORIES_TOTAL]?.inKilocalories)
        data.put("total", r[TotalCaloriesBurnedRecord.ENERGY_TOTAL]?.inKilocalories)
        data.put("km", r[DistanceRecord.DISTANCE_TOTAL]?.inKilometers)
        data.put("avg", r[HeartRateRecord.BPM_AVG])
        data.put("peak", r[HeartRateRecord.BPM_MAX])
        data.put("sleep", r[SleepSessionRecord.SLEEP_DURATION_TOTAL]?.toMinutes())
        data.put("kg", r[WeightRecord.WEIGHT_AVG]?.inKilograms)
        return data
    }
}

class HealthWorker(context: Context, params: WorkerParameters) : CoroutineWorker(context, params) {
    override suspend fun doWork(): Result = withContext(Dispatchers.IO) {
        lock.withLock {
            try {
                val cache = Snapshot(applicationContext)
                if (background in cache.selected) {
                    val keys = cache.allowed(cache.selected)
                    if (background in keys) cache.sync(keys) else cache.save(keys)
                }
                Result.success()
            } catch (e: CancellationException) { throw e }
              catch (_: Exception) { Result.retry() }
        }
    }
}

@CapacitorPlugin(name = "ActivitySync")
class ActivitySync : Plugin() {
    private val scope = CoroutineScope(SupervisorJob() + Dispatchers.IO)
    override fun handleOnDestroy() { scope.cancel() }

    private fun requested(call: PluginCall): Set<String> {
        val list = call.getArray("keys") ?: return emptySet()
        return (0 until list.length()).map { list.optString(it) }.filter { it in types }.toSet()
    }

    @PluginMethod
    fun configure(call: PluginCall) {
        scope.launch {
            try {
                val keys = requested(call)
                if (keys.isNotEmpty()) {
                    val cache = Snapshot(context)
                    val missing = keys - cache.allowed(keys)
                    if (background in missing && !cache.supportsBackground) {
                        call.reject("This phone does not support background health access.")
                        return@launch
                    }
                    if (missing.isNotEmpty()) {
                        val contract = PermissionController.createRequestPermissionResultContract()
                        val intent = contract.createIntent(context, missing.map(::permission).toSet())
                        withContext(Dispatchers.Main) { startActivityForResult(call, intent, "onConsent") }
                        return@launch
                    }
                }
                runSync(call, keys)
            } catch (_: Exception) { call.reject("Check that Health Connect is installed and up to date.") }
        }
    }

    @ActivityCallback
    private fun onConsent(call: PluginCall, result: ActivityResult) { runSync(call, requested(call)) }

    @PluginMethod
    fun refresh(call: PluginCall) { runSync(call, null) }

    private fun runSync(call: PluginCall, requested: Set<String>?) {
        scope.launch {
            lock.withLock {
                try {
                    val cache = Snapshot(context)
                    val migrate = !cache.initialized && call.getBoolean("legacySteps", false) == true
                    val wanted = requested ?: if (migrate) setOf("STEPS") else cache.selected
                    var keys = if (wanted.isEmpty()) emptySet() else cache.allowed(wanted)
                    if ((keys - background).isEmpty()) keys = emptySet()
                    if (keys != cache.selected || migrate) cache.save(keys)
                    if (requested != null || keys != cache.selected) {
                        val work = WorkManager.getInstance(context)
                        if (background in keys) work.enqueueUniquePeriodicWork(jobName, ExistingPeriodicWorkPolicy.UPDATE,
                            PeriodicWorkRequestBuilder<HealthWorker>(1, TimeUnit.HOURS).build())
                        else work.cancelUniqueWork(jobName)
                    }
                    val data = if (call.getBoolean("cached", false) == true && keys == cache.selected && !migrate) cache.cached()
                        else cache.sync(keys)
                    data.put("partial", keys != wanted)
                    call.resolve(data)
                } catch (e: CancellationException) { throw e }
                  catch (_: Exception) { call.reject("Could not sync. Check Health Connect permissions and try again.") }
            }
        }
    }
}
