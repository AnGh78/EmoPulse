// 安卓本地后端（static/js/local-backend.js + local-analysis.js）纯逻辑测试：
// 在 Node 下用 MemoryStore 走一遍会话创建 → 实时情绪/心率 → 结束 → 分析 → 导出 → 删除。
import assert from 'node:assert/strict';
import { LocalBackend, MemoryStore } from '../static/js/local-backend.js';
import { analyze, fmtT, KEYS, ZH } from '../static/js/local-analysis.js';

let passed = 0;
function ok(name, cond, detail = '') {
  if (!cond) { console.error('FAIL', name, detail); process.exitCode = 1; throw new Error(`FAIL: ${name} ${detail}`); }
  passed++;
  console.log('PASS', name);
}

// ---------- 1. 会话与实时数据 ----------
let clock = 1766550000; // 固定时钟（秒）
const store = new MemoryStore();
const be = new LocalBackend({ store, now: () => clock, version: '0.10.15' });
const health = await be.request('GET', '/api/health');
ok('health reports version', health.ok && health.version === '0.10.15', JSON.stringify(health));
const meta = await be.request('GET', '/api/meta');
ok('meta exposes 8 emotions with disclaimer', meta.emotions.length === 8 && /自我观察与娱乐/.test(meta.disclaimer), JSON.stringify(meta).slice(0,120));

const sess = await be.request('POST', '/api/sessions', { mode: 'live', name: '', segment_sec: 30 });
ok('create session: 12-hex id, default name, active', /^[0-9a-f]{12}$/.test(sess.id) && sess.name.startsWith('实时监测 ') && sess.ended_at == null && sess.segment_sec === 30, JSON.stringify(sess));
let list = await be.request('GET', '/api/sessions');
ok('list sessions active + counts 0', list.sessions.length === 1 && list.active.id === sess.id && list.sessions[0].emotion_count === 0, JSON.stringify(list));

// 第二个 live 会话会自动结束上一个
clock += 10;
const sess2 = await be.request('POST', '/api/sessions', { mode: 'live', name: '第二次', segment_sec: 30 });
let old = await be.request('GET', `/api/sessions/${sess.id}`);
ok('new live session finishes previous active', old.session.ended_at === clock && old.active.id === sess2.id, JSON.stringify(old));
// 回到 sess2 记录
const sid = sess2.id;

// 模拟实时通道：emotion_batch + hr（会话开始于 1766550010）
const emitted = [];
be.setSocket((m) => emitted.push(m));
const startAt = sess2.started_at;
for (let i = 0; i < 100; i++) { // 20 秒，5Hz
  clock = startAt + i * 0.2;
  const t = i * 0.2;
  const probs = { surprised: 0.7, amused: 0.2, calm: 0.1 };
  await be.socketSend({ type: 'emotion_batch', session_id: sid, samples: [{ t, probs, label: 'surprised', intensity: 60 + (i % 10), face: 1 }] });
  if (i % 10 === 9) await be.socketSend({ type: 'hr', bpm: 75 + i / 10, rr: [800 + i], source: '模拟' });
  if (i % 25 === 24) {
    await be.socketSend({ type: 'emotion_batch', session_id: sid, samples: [{ t: t + 0.05, probs: null, label: null, intensity: 0, face: 0 }] });
  }
}
ok('socket echoes hr messages with session and t', emitted.filter((m) => m.type === 'hr').length === 10 && emitted.every((m) => m.type === 'hr' && m.session_id === sid && m.t >= 0 && m.t <= 20), JSON.stringify(emitted[0]));
const samples = await store.getEmotions(sid);
const hrs = await store.getHr(sid);
ok('emotion batches stored (100 face + 4 no-face)', samples.length === 104 && samples.filter((x) => x.face === 0).length === 4, `n=${samples.length}`);
ok('hr samples stored (10)', hrs.length === 10, `n=${hrs.length}`);

// 备注（HTTP）
clock = startAt + 31.5;
const note = await be.request('POST', `/api/sessions/${sid}/notes`, { text: '问到难点时明显紧张' });
ok('note event created with elapsed t', note.kind === 'note' && note.id > 0 && Math.abs(note.t - 31.5) < 1e-6, JSON.stringify(note));

// 结束会话
clock = startAt + 40;
const fin = await be.request('POST', `/api/sessions/${sid}/finish`);
ok('finish sets ended_at', fin.ended_at === clock, JSON.stringify(fin));

// ---------- 2. 分析 ----------
const an = await be.request('GET', `/api/sessions/${sid}/analysis?summary_style=detailed`);
ok('analysis dominant surprised + 100 face samples', an.emotion.dominant === 'surprised' && an.emotion.samples === 100 && Math.abs(an.emotion.distribution.surprised - 70) < 0.2, JSON.stringify(an.emotion.distribution));
ok('analysis duration from live ended_at - started_at (40s)', Math.abs(an.duration - 40) < 0.01, String(an.duration));
ok('analysis fixed segmentation 30s windows', an.segmentation.mode === 'fixed' && an.segmentation.window_sec === 30 && an.segmentation.window_label === '30 秒' && an.emotion.segments.length === 1, JSON.stringify(an.segmentation));
ok('analysis includes summary + disclaimer', an.summary.includes('惊讶') && an.disclaimer.includes('自我观察') && an.disclaimer.includes('医学诊断'), JSON.stringify({ summary: an.summary, disclaimer: an.disclaimer }));
ok('analysis has hr + coupling + note event + timeline', an.hr && an.hr.samples === 10 && an.events.some((e) => e.kind === 'note') && an.timeline.length > 0 && an.session.id === sid);
ok('analysis includes saved events list', Array.isArray(an.events_saved) && an.events_saved.length === 1);

const anSimple = await be.request('GET', `/api/sessions/${sid}/analysis?summary_style=simple&focus=surprised`);
ok('simple summary + focus > refers to surprised and avoids stats jargon', anSimple.summary_style === 'simple' && anSimple.focus[0] === 'surprised' && anSimple.summary.includes('你关注的') && !anSimple.summary.includes('采样点') && !anSimple.summary.includes('RMSSD'), anSimple.summary);

const anAuto = await be.request('GET', `/api/sessions/${sid}/analysis?segment_sec=auto`);
ok('segment_sec=auto overrides to adaptive mode', anAuto.segmentation.mode === 'auto' && anAuto.segmentation.window_sec === null, JSON.stringify(anAuto.segmentation));
const anSeg10 = await be.request('GET', `/api/sessions/${sid}/analysis?segment_sec=10`);
ok('segment_sec=10 override', anSeg10.segmentation.mode === 'fixed' && anSeg10.segmentation.window_sec === 10 && anSeg10.emotion.segments.length === 2, JSON.stringify(anSeg10.segmentation));
let badSeg = null;
try { await be.request('GET', `/api/sessions/${sid}/analysis?segment_sec=2`); } catch (e) { badSeg = e; }
ok('invalid segment window rejected', badSeg && /5–86400/.test(badSeg.message), String(badSeg));

// PATCH: 笔记 + 改分段
const patched = await be.request('PATCH', `/api/sessions/${sid}`, { notes: '复盘：开场有点紧', segment_sec: 60 });
ok('patch notes + segment_sec', patched.notes.includes('开场') && patched.segment_sec === 60, JSON.stringify(patched));
const an2 = await be.request('GET', `/api/sessions/${sid}/analysis`);
ok('analysis reflects patched segment', an2.segmentation.window_sec === 60 && an2.segmentation.mode === 'fixed', JSON.stringify(an2.segmentation));

// ---------- 3. 摘要统计 / 导出 ----------
const list2 = await be.request('GET', '/api/sessions');
const row = list2.sessions.find((s) => s.id === sid);
ok('session list aggregates counts and top label', row.emotion_count === 100 && row.top_label === 'surprised' && row.hr_count === 10 && row.avg_bpm > 75 && row.max_intensity > 60, JSON.stringify(row));
const csv = await be.request('GET', `/api/sessions/${sid}/export?format=csv&summary_style=simple`);
ok('csv export has header, rows and filename', csv.mime === 'text/csv' && csv.content.startsWith('\ufefft_sec,time,label') && csv.filename.endsWith('.csv') && csv.content.includes('surprised'), csv.filename);
const json = await be.request('GET', `/api/sessions/${sid}/export?format=json`);
const parsed = JSON.parse(json.content);
ok('json export valid with session + timeline', json.filename.endsWith('.json') && parsed.session.id === sid && parsed.timeline.length > 0 && parsed.summary);

// ---------- 4. HR HTTP + 视频会话 + 删除 ----------
const v = await be.request('POST', '/api/sessions', { mode: 'video', name: '视频A', segment_sec: 5 });
ok('video session does not end active live', (await be.request('GET', `/api/sessions/${v.id}`)).active === null || (await be.request('GET', `/api/sessions/${v.id}`)).active.id === sid, 'active check');
const emoPost = await be.request('POST', `/api/sessions/${v.id}/emotion`, { samples: [{ t: 0.2, probs: { amused: 1 }, label: 'amused', intensity: 55, face: 1 }, { t: 1.2, probs: { amused: 0.8, calm: 0.2 }, label: 'amused', intensity: 40, face: 1 }] });
ok('http emotion post stored 2', emoPost.stored === 2);
await be.request('POST', `/api/sessions/${v.id}/finish`);
const hrPost = await be.request('POST', '/api/hr', { bpm: 88, rr: [700], session_id: v.id });
ok('http hr ingest for ended session reports not stored', hrPost.stored === false && hrPost.session_id === v.id, JSON.stringify(hrPost));
const del = await be.request('DELETE', `/api/sessions/${v.id}`);
ok('delete removes session', del.deleted === true && !(await store.getSession(v.id)) && (await store.getEmotions(v.id)).length === 0);
let notFound = null;
try { await be.request('GET', `/api/sessions/${v.id}/analysis`); } catch (e) { notFound = e; }
ok('deleted session analysis returns 404 error', notFound && notFound.status === 404 && /会话不存在/.test(notFound.message));

// ---------- 5. 纯函数分析（分段/短段合并/无数据） ----------
const empty = analyze([], [], [], {});
ok('empty analysis returns neutral disclaimer + no dominant', empty.emotion.dominant === null && empty.summary.includes('没有采集到有效') && empty.timeline.length === 0);
const autoRes = analyze(
  Array.from({ length: 20 }, (_, i) => ({ t: i * 0.5, probs: { calm: 1 }, label: 'calm', intensity: 30, face: 1 })),
  [], [], { duration: 10, segment_sec: null },
);
ok('auto segment merges continuous same-label run', autoRes.segmentation.mode === 'auto' && autoRes.emotion.segments.length === 1 && autoRes.emotion.segments[0].label === 'calm' && autoRes.emotion.switches === 0, JSON.stringify(autoRes.emotion.segments));
// 短段合并：前 1 秒 calm + 5 秒 surprised + 后 1 秒 calm → 中间应主导
const mixed = [];
for (let i = 0; i < 14; i++) {
  const t = i * 0.5;
  const lab = t < 1 ? 'calm' : t < 6 ? 'surprised' : 'calm';
  mixed.push({ t, probs: { [lab]: 1 }, label: lab, intensity: 70, face: 1 });
}
const merged = analyze(mixed, [], [], { duration: 7, segment_sec: null });
ok('short runs merge into long neighbor', merged.emotion.segments.length === 1 && merged.emotion.segments[0].label === 'surprised', JSON.stringify(merged.emotion.segments));
ok('fmtT formats mm:ss', fmtT(0) === '00:00' && fmtT(65) === '01:05' && fmtT(null) === '--:--');
ok('exposed key/zh tables are 8 emotions', KEYS.length === 8 && Object.keys(ZH).length === 8);

console.log(`\nLOCAL BACKEND TEST RESULT: PASS (${passed})`);
