import json
import tempfile
import time
import unittest
from pathlib import Path

from db import open_health_db
from health_connect import export_records


class HealthConnectExportTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.db = Path(self.tmp.name) / "panel.sqlite"
        con = open_health_db(self.db)
        now = int(time.time() * 1000)
        day = time.strftime("%Y-%m-%d", time.localtime(now / 1000))
        con.execute(
            "INSERT INTO daily_summary (date, steps, calories_kcal, distance_m, basal_metabolism_kcal, hr_rest, updated_at_ms) "
            "VALUES (?, ?, ?, ?, ?, ?, ?)",
            (day, 8200, 380.5, 6100.0, 1500.0, 56.0, now),
        )
        con.executemany(
            "INSERT INTO vitals_points (metric, ts_ms, date, ts_iso, value, unit, updated_at_ms) VALUES (?,?,?,?,?,?,?)",
            [
                ("heart_rate", now - 30_000, day, "t", 72.0, "次/分", now),
                ("heart_rate", now - 20_000, day, "t", 75.0, "次/分", now),
                ("spo2", now - 10_000, day, "t", 97.0, "%", now),
                ("hrv_rmssd", now - 10_000, day, "t", 42.5, "毫秒", now),
                ("body_temperature", now - 10_000, day, "t", 36.5, "°C", now),
            ],
        )
        stages = json.dumps([
            {"stage": "light", "start_ms": now - 3600_000, "end_ms": now - 1800_000},
            {"stage": "deep", "start_ms": now - 1800_000, "end_ms": now - 600_000},
            {"stage": "awake", "start_ms": now - 600_000, "end_ms": now - 300_000},
        ])
        con.execute(
            "INSERT INTO sleep_sessions (start_ms, end_ms, date, start_iso, end_iso, session_type, total_sleep_min, deep_min, light_min, rem_min, awake_min, nap_min, stages_json, avg_breath_rate, updated_at_ms) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (now - 3600_000, now, day, "s", "e", "night", 60.0, 20.0, 30.0, 0.0, 5.0, 0.0, stages, 15.0, now),
        )
        con.execute(
            "INSERT INTO workouts (start_ms, end_ms, date, start_iso, end_iso, duration_s, sport_name, updated_at_ms) VALUES (?,?,?,?,?,?,?,?)",
            (now - 7200_000, now - 5400_000, day, "s", "e", 1800.0, "户外跑步", now),
        )
        con.execute(
            "INSERT INTO body_composition (start_ms, date, ts_iso, weight_kg, body_fat_pct, water_mass_kg, bone_salt_kg, height_cm, updated_at_ms) VALUES (?,?,?,?,?,?,?,?,?)",
            (now - 1000, day, "t", 70.0, 20.0, 40.0, 3.0, 176.0, now),
        )
        con.commit()
        con.close()

    def tearDown(self):
        self.tmp.cleanup()

    def test_export_maps_normalized_tables(self):
        data = json.loads(export_records(self.db, 0))
        self.assertEqual(1, len(data["steps"]))
        self.assertEqual(8200, data["steps"][0]["count"])
        self.assertEqual(1, len(data["distance"]))
        self.assertAlmostEqual(6100.0, data["distance"][0]["meters"])
        self.assertEqual(1, len(data["active_calories"]))
        self.assertEqual(1, len(data["heart_rate"]))
        self.assertEqual(2, len(data["heart_rate"][0]["samples"]))
        self.assertEqual(1, len(data["resting_heart_rate"]))
        self.assertEqual(56, data["resting_heart_rate"][0]["bpm"])
        self.assertEqual(42.5, data["hrv"][0]["ms"])
        self.assertEqual(97.0, data["oxygen_saturation"][0]["pct"])
        self.assertEqual(36.5, data["body_temperature"][0]["celsius"])
        self.assertEqual(1, len(data["sleep"]))
        self.assertEqual(3, len(data["sleep"][0]["stages"]))
        self.assertEqual(["light", "deep", "awake"], [s["type"] for s in data["sleep"][0]["stages"]])
        self.assertEqual("夜间睡眠", data["sleep"][0]["title"])
        self.assertEqual(1, len(data["respiratory_rate"]))
        self.assertEqual(15.0, data["respiratory_rate"][0]["rpm"])
        self.assertEqual(1, len(data["exercise"]))
        self.assertEqual("running", data["exercise"][0]["type"])
        self.assertEqual("户外跑步", data["exercise"][0]["title"])
        self.assertEqual(70.0, data["weight"][0]["kg"])
        self.assertEqual(20.0, data["body_fat"][0]["pct"])
        self.assertEqual(56.0, data["lean_body_mass"][0]["kg"])
        self.assertEqual(40.0, data["body_water"][0]["kg"])
        self.assertEqual(3.0, data["bone_mass"][0]["kg"])
        self.assertEqual(176.0, data["height"][0]["cm"])
        self.assertTrue(any(r["id"].startswith("hp-bmr-") for r in data["basal_metabolic_rate"]))
        ids = [r["id"] for r in data["steps"]] + [r["id"] for r in data["sleep"]]
        self.assertTrue(all(isinstance(i, str) and i for i in ids))

    def test_since_filter_and_hourly_steps(self):
        now = int(time.time() * 1000)
        day = time.strftime("%Y-%m-%d", time.localtime(now / 1000))
        hour = (now // 3600_000) * 3600_000 - 2 * 3600_000
        con = open_health_db(self.db)
        con.executemany(
            "INSERT INTO vitals_points (metric, ts_ms, date, ts_iso, value, unit, updated_at_ms) VALUES (?,?,?,?,?,?,?)",
            [
                ("steps_hourly", hour, day, "t", 120.0, "步", now),
                ("steps_hourly", hour + 3600_000, day, "t", 80.0, "步", now),
                ("calories_hourly", hour, day, "t", 12.5, "千卡", now),
            ],
        )
        con.commit()
        con.close()
        full = json.loads(export_records(self.db, 0))
        steps = [r for r in full["steps"] if r["id"].startswith("hp-steps-") and "-" in r["id"][9:] and r["id"].count("-") >= 4]
        hourly_ids = [r["id"] for r in full["steps"] if r["id"] == f"hp-steps-{hour}" or r["id"] == f"hp-steps-{hour + 3600_000}"]
        self.assertEqual(2, len(hourly_ids))
        self.assertEqual(120, next(r["count"] for r in full["steps"] if r["id"] == f"hp-steps-{hour}"))
        self.assertEqual(12.5, next(r["kcal"] for r in full["active_calories"] if r["id"] == f"hp-active-{hour}"))
        # daily fallback record for the same day is replaced by hourly records
        self.assertFalse(any(r["id"] == f"hp-steps-{day}" for r in full["steps"]))
        # records ending before the cutoff are skipped
        future_cut = now + 3600_000
        empty = json.loads(export_records(self.db, future_cut))
        self.assertEqual({}, empty)


if __name__ == "__main__":
    unittest.main()
