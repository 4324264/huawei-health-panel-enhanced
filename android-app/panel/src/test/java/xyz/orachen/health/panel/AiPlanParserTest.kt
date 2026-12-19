package xyz.orachen.health.panel

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.time.LocalDate

class AiPlanParserTest {
    private val today = LocalDate.of(2026, 12, 19)

    @Test fun parsesPlanDaysFromTodayAndNormalisesFields() {
        val text = """
            ```json
            {"title":"恢复周计划","goal":"逐步恢复跑量","summary":"结合睡眠与负荷",
             "days":[
               {"date":"2026-12-18","kind":"run","title":"昨天的训练","detail":"不应保留"},
               {"date":"2026-12-20","kind":"RUN","title":"轻松跑","detail":"30 分钟","target":{"min_duration_min":30,"min_distance_km":"bad"}},
               {"date":"2026-12-19","kind":"rest","title":"休息","detail":"拉伸","status":"done","actual":"忽略"},
               {"date":"bad-date","kind":"run"},
               {"date":"2026-12-21","kind":"unknown-kind","title":"","detail":"","target":{}}
             ]}
            ```
        """.trimIndent()
        val plan = AiPlanParser.parsePlan(text, today)!!
        assertEquals("恢复周计划", plan.getString("title"))
        assertEquals("2026-12-19", plan.getString("start_date"))
        assertEquals("2026-12-21", plan.getString("end_date"))
        val days = plan.getJSONArray("days")
        assertEquals(3, days.length())
        assertEquals("2026-12-19", days.getJSONObject(0).getString("date"))
        assertEquals("rest", days.getJSONObject(0).getString("kind"))
        assertEquals("pending", days.getJSONObject(0).getString("status"))
        assertEquals("", days.getJSONObject(0).getString("actual"))
        assertEquals("2026-12-20", days.getJSONObject(1).getString("date"))
        assertEquals("run", days.getJSONObject(1).getString("kind"))
        assertEquals(30.0, days.getJSONObject(1).getJSONObject("target").getDouble("min_duration_min"), 0.001)
        assertTrue(!days.getJSONObject(1).getJSONObject("target").has("min_distance_km"))
        assertEquals("2026-12-21", days.getJSONObject(2).getString("date"))
        assertEquals("other", days.getJSONObject(2).getString("kind"))
        assertEquals("训练", days.getJSONObject(2).getString("title"))
        assertTrue(!days.getJSONObject(2).has("target"))
    }

    @Test fun rejectsPlanWithoutFutureDays() {
        val text = """{"title":"旧计划","days":[{"date":"2026-12-18","kind":"run"}]}"""
        assertNull(AiPlanParser.parsePlan(text, today))
        assertNull(AiPlanParser.parsePlan("not json", today))
        assertNull(AiPlanParser.parsePlan("""{"title":"空"}""", today))
    }

    @Test fun parsesEquipmentSuggestionAndFiltersUnknownIds() {
        val parsed = AiPlanParser.parseEquipment(
            """{"equipment":["watch","shoes","gym","shoes","spaceship"],"reason":"只有手环和跑鞋，平时户外跑步"}""",
        )!!
        val ids = parsed.getJSONArray("equipment")
        assertEquals(3, ids.length())
        assertEquals("watch", ids.getString(0))
        assertEquals("shoes", ids.getString(1))
        assertEquals("gym", ids.getString(2))
        assertEquals("只有手环和跑鞋，平时户外跑步", parsed.getString("reason"))
        assertEquals(0, AiPlanParser.parseEquipment("""{"equipment":[],"reason":"没有提到任何设备"}""")!!.getJSONArray("equipment").length())
        assertNull(AiPlanParser.parseEquipment("not json"))
    }

    @Test fun parsesReviewStatusesAndFallbacks() {
        val review = AiPlanParser.parseReview(
            """
            {"days":[
              {"date":"2026-12-18","status":"done","actual":"跑步 5.2 公里 32 分钟","note":"按计划完成"},
              {"date":"2026-12-19","status":"weird","actual":"","note":""},
              {"date":"nope","status":"done"}
            ],"completion":"已完成 1 / 2 项","status":"behind","comment":"今天尚未训练"}
            """.trimIndent(),
        )!!
        val days = review.getJSONArray("days")
        assertEquals(2, days.length())
        assertEquals("done", days.getJSONObject(0).getString("status"))
        assertEquals("跑步 5.2 公里 32 分钟", days.getJSONObject(0).getString("actual"))
        assertEquals("pending", days.getJSONObject(1).getString("status"))
        assertEquals("已完成 1 / 2 项", review.getString("completion"))
        assertEquals("behind", review.getString("status"))
        assertEquals("今天尚未训练", review.getString("comment"))
        assertNull(AiPlanParser.parseReview("{}"))
    }
}
