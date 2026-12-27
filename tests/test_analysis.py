"""分析模块与存储层的单元测试：在 emopulse 目录下运行 `python -m unittest discover -s tests -v`"""
from __future__ import annotations

import math
import os
import sys
import tempfile
import unittest

sys.path.insert(0, os.path.dirname(os.path.dirname(os.path.abspath(__file__))))

from server import analysis, db  # noqa: E402


def make_emotions(seconds: int, probs_fn, intensity_fn, face_fn=lambda t: True):
    out = []
    for i in range(seconds * 5):
        t = i * 0.2
        if not face_fn(t):
            out.append({"t": t, "label": None, "intensity": 0.0, "probs": {}, "face": 0})
            continue
        p = probs_fn(t)
        lab = max(p, key=p.get)
        out.append({"t": t, "label": lab, "intensity": intensity_fn(t), "probs": p, "face": 1})
    return out


def make_hr(seconds: int, bpm_fn):
    return [{"t": float(t), "bpm": bpm_fn(t), "rr": [60000.0 / bpm_fn(t)]} for t in range(seconds)]


class AnalysisTest(unittest.TestCase):
    def test_empty(self):
        res = analysis.analyze([], [], [])
        self.assertEqual(res["duration"], 0)
        self.assertIsNone(res["emotion"]["dominant"])
        self.assertIsNone(res["hr"])
        self.assertIn("没有采集到有效", res["summary"])

    def test_focus_dominant_with_hr_coupling(self):
        # 0-20s 专注+平静，20-30s 惊讶；强度在 20-25s 抬高，同时心率同步抬高
        emo = make_emotions(
            30,
            lambda t: ({"focus": 0.8, "calm": 0.1, "surprised": 0.1} if t < 20
                       else {"surprised": 0.7, "focus": 0.2, "calm": 0.1}),
            lambda t: 30.0 if t < 20 else 80.0,
        )
        hr = make_hr(30, lambda t: 70.0 if t < 20 else 95.0)
        notes = [{"t": 3.0, "text": "开始任务"}]
        res = analysis.analyze(emo, hr, notes)

        em = res["emotion"]
        self.assertEqual(em["dominant"], "focus")
        self.assertAlmostEqual(sum(em["distribution"].values()), 100.0, places=1)
        self.assertGreater(em["intensity"]["max"], 70)
        self.assertGreaterEqual(em["switches"], 1)
        self.assertTrue(any(p["label"] == "surprised" for p in em["peaks"]))

        self.assertEqual(res["hr"]["samples"], 30)
        self.assertAlmostEqual(res["hr"]["mean"], (20 * 70 + 10 * 95) / 30, delta=2)
        cp = res["coupling"]
        self.assertIsNotNone(cp)
        self.assertGreater(cp["corr"], 0.5)
        self.assertGreater(cp["delta"], 5)

        kinds = {e["kind"] for e in res["events"]}
        self.assertIn("note", kinds)
        self.assertIn("peak", kinds)
        self.assertIn("hr_rise", kinds)
        self.assertIn("情绪强度与心率最佳相关", res["summary"])
        self.assertIn("情绪与心率同步上升", {e["text"].split("：")[0] for e in res["events"]})

        timeline = res["timeline"]
        self.assertGreater(len(timeline), 10)
        pt = timeline[0]
        self.assertIn("probs", pt)
        self.assertAlmostEqual(sum(pt["probs"].values()), 1.0, places=2)

    def test_face_gap_becomes_gap_in_timeline(self):
        emo = make_emotions(
            10,
            lambda t: {"calm": 0.9, "focus": 0.1},
            lambda t: 10.0,
            face_fn=lambda t: not (4 <= t < 6),
        )
        res = analysis.analyze(emo, [], [])
        self.assertLess(res["emotion"]["samples"], 50)
        gaps = [p for p in res["timeline"] if p["probs"] is None]
        self.assertGreaterEqual(len(gaps), 1)

    def test_hr_only(self):
        res = analysis.analyze([], make_hr(8, lambda t: 75 + (t % 3)), [])
        self.assertIsNone(res["emotion"]["dominant"])
        self.assertIsNotNone(res["hr"])
        self.assertEqual(res["emotion"]["samples"], 0)
        self.assertIn("仅记录心率", res["summary"])

    def test_fixed_window_segmentation(self):
        # 0–10s 专注，10–20s 惊讶，20–30s 专注
        emo = make_emotions(
            30,
            lambda t: ({"focus": 0.8, "calm": 0.1, "surprised": 0.1} if not (10 <= t < 20)
                       else {"surprised": 0.8, "focus": 0.1, "calm": 0.1}),
            lambda t: 30.0 if not (10 <= t < 20) else 75.0,
        )
        res = analysis.analyze(emo, [], [], segment_sec=10)
        seg = res["emotion"]["segments"]
        self.assertEqual(res["segmentation"]["mode"], "fixed")
        self.assertEqual(res["segmentation"]["window_sec"], 10.0)
        self.assertEqual([s["label"] for s in seg], ["focus", "surprised", "focus"])
        self.assertEqual([(s["t0"], s["t1"]) for s in seg], [(0.0, 10.0), (10.0, 20.0), (20.0, 30.0)])
        self.assertEqual(res["emotion"]["switches"], 2)
        self.assertTrue(all(s["intensity"] is not None and s["samples"] > 0 for s in seg))
        self.assertAlmostEqual(seg[1]["intensity"], 75.0, delta=1.0)
        self.assertGreater(seg[1]["p"], 0.6)
        self.assertIn("每 10 秒固定窗口分段", res["summary"])
        self.assertIn("共 3 段", res["summary"])
        self.assertIn("相邻窗口主导情绪变化 2 次", res["summary"])

        # 最后一窗不足一个窗口时，截止到实际时长（25s、窗口 10s → 第 3 段到 ~25s）
        res2 = analysis.analyze(emo[:125], [], [], segment_sec=10)
        seg2 = res2["emotion"]["segments"]
        self.assertEqual(len(seg2), 3)
        self.assertAlmostEqual(seg2[-1]["t1"], 25.0, delta=0.6)

        # 文案
        self.assertEqual(analysis.fmt_window(60), "1 分钟")
        self.assertEqual(analysis.fmt_window(90), "90 秒")
        self.assertEqual(analysis.fmt_window(120), "2 分钟")

        # 自动模式不受影响：同样数据不传 segment_sec 仍是“按情绪变化”
        auto = analysis.analyze(emo, [], [])
        self.assertEqual(auto["segmentation"]["mode"], "auto")
        self.assertEqual(auto["emotion"]["switches"], 2)
        self.assertNotIn("固定窗口", auto["summary"])


    def test_simple_summary_style_and_focus(self):
        samples = [
            {"t": i * 0.2, "label": "surprised", "intensity": 90 if i < 12 else 30,
             "probs": {"surprised": 0.6 if i < 12 else 0.1, "tired": 0.25 if i < 12 else 0.5, "confused": 0.15}, "face": 1}
            for i in range(20)
        ]
        hr = [{"t": i * 0.5, "bpm": 70 + i, "rr": None, "source": "模拟"} for i in range(9)]
        detailed = analysis.analyze(samples, hr, duration=4.0)
        simple = analysis.analyze(samples, hr, duration=4.0, summary_style="simple", focus=["tired"])
        self.assertEqual(detailed["summary_style"], "detailed")
        self.assertEqual(simple["summary_style"], "simple")
        self.assertEqual(simple["focus"], ["tired"])
        self.assertIn("采样点", detailed["summary"])
        for term in ("采样点", "固定窗口", "RMSSD", "r =", "峰值"):
            self.assertNotIn(term, simple["summary"])
        self.assertIn("疲惫", simple["summary"])
        self.assertIn("这 00:04 里", simple["summary"])
        self.assertEqual(simple["disclaimer"], analysis.DISCLAIMER)


class StorageTest(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        db.init_db(os.path.join(self.tmp.name, "test.db"))

    def tearDown(self):
        self.tmp.cleanup()

    def test_session_roundtrip(self):
        s = db.create_session("单元测试", "live")
        self.assertIsNotNone(db.get_active_session())
        n = db.add_emotion_samples(s["id"], [
            {"t": 0.2, "label": "calm", "intensity": 12.5, "probs": {"calm": 1.0}, "face": 1},
            {"t": 0.4, "label": None, "intensity": 0, "probs": None, "face": 0},
        ])
        self.assertEqual(n, 2)
        db.add_hr_sample(s["id"], 0.5, 72, [833.3], "模拟")
        ev = db.add_event(s["id"], 0.6, "note", "备注一")
        self.assertIsNotNone(ev["id"])
        db.finish_session(s["id"])
        self.assertIsNone(db.get_active_session())

        emo = db.get_emotion_samples(s["id"])
        self.assertEqual(emo[0]["probs"]["calm"], 1.0)
        self.assertEqual(emo[1]["face"], 0)
        hr = db.get_hr_samples(s["id"])
        self.assertEqual(hr[0]["bpm"], 72)
        self.assertEqual(hr[0]["rr"], [833.3])

        listed = db.list_sessions()
        self.assertEqual(listed[0]["top_label"], "calm")
        self.assertEqual(listed[0]["hr_count"], 1)

        res = analysis.analyze(emo, hr, [{"t": 0.6, "text": "备注一"}], duration=1.0)
        self.assertEqual(res["emotion"]["dominant"], "calm")
        self.assertTrue(db.delete_session(s["id"]))
        self.assertIsNone(db.get_session(s["id"]))

    def test_segment_sec_storage(self):
        s = db.create_session("分段测试", "live", segment_sec=60)
        self.assertEqual(s["segment_sec"], 60.0)
        self.assertEqual(db.update_session(s["id"], segment_sec=None)["segment_sec"], None)  # 恢复自动
        self.assertEqual(db.update_session(s["id"], segment_sec=30.0)["segment_sec"], 30.0)
        self.assertEqual(db.update_session(s["id"], notes="只改笔记")["segment_sec"], 30.0)  # 不传不改
        self.assertEqual(db.get_session(s["id"])["segment_sec"], 30.0)


if __name__ == "__main__":
    unittest.main()
