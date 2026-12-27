// 情绪打分：把 MediaPipe 的 52 个 blendshape 分数映射成 8 类情绪概率与强度。
// 纯函数、无 DOM 依赖，可在 Node 中直接单测。

export const EMOTIONS = [
  { key: 'focus', zh: '专注', color: '#2fd6c8' },
  { key: 'calm', zh: '平静', color: '#5b9dff' },
  { key: 'curious', zh: '好奇', color: '#f7c948' },
  { key: 'confused', zh: '疑惑', color: '#9b8cff' },
  { key: 'surprised', zh: '惊讶', color: '#ff7a59' },
  { key: 'amused', zh: '笑意', color: '#ff5fa2' },
  { key: 'relaxed', zh: '放松', color: '#58d68d' },
  { key: 'tired', zh: '疲惫', color: '#93a1b5' },
];
export const EMO_KEYS = EMOTIONS.map(e => e.key);
export const EMO_ZH = Object.fromEntries(EMOTIONS.map(e => [e.key, e.zh]));
export const EMO_COLOR = Object.fromEntries(EMOTIONS.map(e => [e.key, e.color]));

const TEMP = 0.25;
const TAU_SEC = 0.8;

// 戴眼镜模式参数：基线扣除后，眼周 blendshape 降权、线索阈值抬高、平滑加强并需连续多帧一致
export const GLASSES = {
  tauSec: 1.25,          // 概率 / 强度的平滑时间常数（秒），默认 0.8
  featureTau: 0.45,      // 线索特征的额外 EMA 时间常数（秒）
  eyeWeight: 0.5,        // 眼周特征在情绪证据 / 强度中的权重
  cueEyeFactor: 1.35,    // 眼周线索的判定阈值与分档倍率（值越小越难出现）
  confirmFrames: 3,      // 线索需连续成立的帧数
};
export const EYE_FEATURES = ['eyeWide', 'eyeBlink', 'eyeSquint', 'eyeLookDown'];

const clamp = (v, lo, hi) => Math.min(hi, Math.max(lo, v));
const round = (v, n = 4) => Number(v.toFixed(n));

/** categories: [{categoryName, score}] 或 {name: score} 映射 */
export function toMap(categories) {
  if (Array.isArray(categories)) {
    const m = {};
    for (const c of categories) m[c.categoryName || c.name] = Number(c.score || 0);
    return m;
  }
  return categories || {};
}

export function featuresFromBlendshapes(categories) {
  const g = toMap(categories);
  const v = k => Number(g[k] || 0);
  const avg = (a, b) => (v(a) + v(b)) / 2;
  return {
    browDown: avg('browDownLeft', 'browDownRight'),
    browInnerUp: v('browInnerUp'),
    browOuterUp: avg('browOuterUpLeft', 'browOuterUpRight'),
    cheekSquint: avg('cheekSquintLeft', 'cheekSquintRight'),
    eyeSquint: avg('eyeSquintLeft', 'eyeSquintRight'),
    eyeWide: avg('eyeWideLeft', 'eyeWideRight'),
    eyeBlink: avg('eyeBlinkLeft', 'eyeBlinkRight'),
    eyeLookDown: avg('eyeLookDownLeft', 'eyeLookDownRight'),
    jawOpen: v('jawOpen'),
    mouthPress: avg('mouthPressLeft', 'mouthPressRight'),
    mouthPucker: v('mouthPucker'),
    mouthFrown: avg('mouthFrownLeft', 'mouthFrownRight'),
    mouthStretch: avg('mouthStretchLeft', 'mouthStretchRight'),
    smile: avg('mouthSmileLeft', 'mouthSmileRight'),
    sneer: avg('noseSneerLeft', 'noseSneerRight'),
    asym: Math.abs(v('mouthSmileLeft') - v('mouthSmileRight'))
      + Math.abs(v('mouthFrownLeft') - v('mouthFrownRight'))
      + Math.abs(v('browDownLeft') - v('browDownRight')),
  };
}

export function rawEvidence(f) {
  const c = v => Math.max(0.02, v);
  return {
    focus: c(0.22 + 1.50 * f.browDown + 1.15 * f.mouthPress + 0.75 * f.eyeSquint
      + 0.35 * Math.min(1, f.browDown + f.mouthPress)
      - 0.70 * f.smile - 1.20 * f.jawOpen - 0.60 * f.eyeWide),
    calm: c(0.95 - 1.40 * f.smile - 1.60 * f.jawOpen - 1.00 * f.browInnerUp
      - 1.00 * f.browOuterUp - 0.90 * f.browDown - 0.80 * f.mouthPress
      - 0.50 * f.mouthStretch - 0.60 * f.sneer - 0.60 * f.mouthFrown - 0.50 * f.mouthPucker),
    curious: c(0.20 + 1.25 * f.browOuterUp + 0.95 * f.browInnerUp + 0.95 * f.eyeWide
      - 1.70 * f.jawOpen - 1.10 * f.smile - 0.80 * f.browDown),
    confused: c(0.14 + 1.20 * f.browDown + 0.85 * f.browInnerUp + 1.00 * f.mouthPress
      + 0.55 * f.mouthPucker + 0.90 * f.asym + 0.50 * f.mouthFrown + 0.40 * f.eyeSquint
      - 1.00 * f.eyeWide - 0.80 * f.smile),
    // 惊讶必须伴随下颌张开，避免仅睁大眼时与“好奇”混淆
    surprised: c(0.08 + 2.00 * f.jawOpen + (1.20 * f.eyeWide + 0.90 * f.browInnerUp + 0.60 * f.browOuterUp)
      * (0.35 + 0.65 * Math.min(1, f.jawOpen / 0.25)) - 1.30 * f.smile),
    amused: c(0.12 + 2.30 * f.smile + 1.00 * f.cheekSquint + 0.50 * f.smile * f.cheekSquint
      - 1.20 * f.browDown - 0.60 * f.mouthPress),
    relaxed: c(0.32 + 0.90 * f.smile + 0.50 * f.cheekSquint + 0.25 * (1 - f.browDown)
      - 0.90 * f.browInnerUp - 0.90 * f.jawOpen - 0.90 * f.mouthPress
      - 0.60 * f.sneer - 0.50 * f.mouthFrown - 0.50 * f.eyeWide),
    tired: c(0.12 + 1.70 * f.eyeBlink + 0.90 * f.eyeLookDown + 0.28 * f.jawOpen
      + 0.50 * f.mouthFrown + 0.30 * f.browInnerUp
      - 0.90 * f.smile - 0.90 * f.eyeWide - 0.60 * f.browOuterUp),
  };
}

export function softmax(evidence, temp = TEMP) {
  const exps = {};
  let sum = 0;
  for (const k of EMO_KEYS) {
    exps[k] = Math.exp(evidence[k] / temp);
    sum += exps[k];
  }
  const out = {};
  for (const k of EMO_KEYS) out[k] = exps[k] / sum;
  return out;
}

/** 中性脸基线扣除：只保留相对基线的正向变化（每项不小于 0）；baseline 为空时原样返回 */
export function subtractBaseline(f, baseline) {
  if (!baseline) return f;
  const out = {};
  for (const k of Object.keys(f)) {
    const base = Number(baseline[k]) || 0;
    out[k] = Math.max(0, (Number(f[k]) || 0) - base);
  }
  return out;
}

/** 由若干帧的特征向量求平均，作为中性校准基线；空数组返回 null */
export function baselineFromFeatures(list) {
  const frames = (list || []).filter(Boolean);
  if (!frames.length) return null;
  const keys = Object.keys(frames[0]);
  const out = {};
  for (const k of keys) {
    let sum = 0;
    for (const f of frames) sum += Number(f[k]) || 0;
    out[k] = sum / frames.length;
  }
  return out;
}

/** 戴眼镜时把眼周特征按权重缩小后再算情绪证据与强度（返回浅拷贝） */
export function weightEyeFeatures(f, weight = GLASSES.eyeWeight) {
  const out = { ...f };
  for (const k of EYE_FEATURES) out[k] = (Number(out[k]) || 0) * weight;
  return out;
}

export function activation(f) {
  return 1.00 * f.jawOpen + 1.10 * f.eyeWide + 0.90 * f.browInnerUp + 0.70 * f.browOuterUp
    + 0.85 * f.browDown + 0.80 * f.smile + 0.70 * f.mouthPress + 0.80 * f.mouthPucker
    + 0.70 * f.mouthFrown + 0.70 * f.mouthStretch + 0.80 * f.sneer
    + 0.45 * f.cheekSquint + 0.50 * f.eyeSquint + 0.50 * f.eyeBlink;
}

// 面部线索词表：[特征键, 上/下庭分组, 权重, [轻微, 中等, 明显] 三档措辞]
const CUE_DEFS = [
  ['jawOpen', 'lower', 1.0, ['下颌微张', '下颌张开', '嘴巴明显张开']],
  ['eyeWide', 'upper', 1.1, ['眼睛微微睁大', '眼睛睁大', '双眼明显睁大']],
  ['browInnerUp', 'upper', 0.9, ['眉头轻轻上抬', '眉头上扬', '眉头明显上挑']],
  ['browOuterUp', 'upper', 0.7, ['眉梢略抬', '眉梢上挑', '眉梢高高扬起']],
  ['browDown', 'upper', 0.85, ['眉头微微下压', '眉头下压', '眉头明显紧压']],
  ['smile', 'lower', 0.8, ['嘴角微微上扬', '嘴角上扬', '嘴角明显翘起']],
  ['mouthPress', 'lower', 0.7, ['嘴唇微微抿紧', '嘴唇抿紧', '嘴唇紧紧抿住']],
  ['mouthPucker', 'lower', 0.8, ['嘴唇轻轻收拢', '嘴唇收拢', '嘴唇明显收紧']],
  ['mouthFrown', 'lower', 0.7, ['嘴角微微下压', '嘴角下压', '嘴角明显下垂']],
  ['mouthStretch', 'lower', 0.7, ['嘴角轻轻拉紧', '嘴角向两侧拉紧', '嘴角明显绷紧']],
  ['sneer', 'upper', 0.8, ['鼻翼轻皱', '鼻翼收紧', '鼻翼明显皱起']],
  ['eyeSquint', 'upper', 0.5, ['眼周微微收紧', '眼周收紧', '眼角明显眯起']],
  ['cheekSquint', 'lower', 0.45, ['脸颊轻轻上提', '脸颊上提', '脸颊明显鼓起']],
  ['eyeBlink', 'upper', 0.5, ['眼睑略微低垂', '眼睑低垂', '眼睛几乎眯成一条缝']],
  ['eyeLookDown', 'upper', 0.4, ['视线略垂', '视线向下', '目光明显低垂']],
  ['asym', 'lower', 0.35, ['两侧表情略不对称', '两侧表情不太对称', '左右脸动作明显不对称']],
];

const CUE_MIN = 0.12;      // 低于这个强度不描述该动作
const CUE_TIER_MID = 0.26; // 中档措辞阈值
const CUE_TIER_HIGH = 0.55; // 明显措辞阈值

/**
 * 把 blendshape 特征写成更自然的面部动作描述：
 * 按强度选「轻微 / 中等 / 明显」措辞，最多取 3 条，上庭（眉眼）在下庭（嘴与下颌）之前，用「；」分成两段。
 * 例：眉头微微下压、视线略垂；嘴唇微微抿紧
 */
// 语义互相打架的组合：同一句里不并列（例如眉头下压与眉头上扬、眼睛睁大与眼睑低垂）
const CUE_CONFLICT = {
  browDown: ['browInnerUp', 'browOuterUp'],
  browInnerUp: ['browDown'],
  browOuterUp: ['browDown'],
  eyeWide: ['eyeBlink', 'eyeSquint'],
  eyeBlink: ['eyeWide'],
  eyeSquint: ['eyeWide'],
  smile: ['mouthFrown'],
  mouthFrown: ['smile'],
  mouthPress: ['mouthPucker'],
  mouthPucker: ['mouthPress'],
};

export function describeCues(f, opts = {}) {
  // eyeFactor > 1：戴眼镜时眼周线索的数值按倍率缩小，等价于抬高进入各档的阈值
  const eyeFactor = Number(opts.eyeFactor) > 1 ? Number(opts.eyeFactor) : 1;
  const isEye = (k) => EYE_FEATURES.includes(k);
  const items = CUE_DEFS
    .map(([key, group, w, phrases]) => {
      const raw = Number(f[key]) || 0;
      const v = isEye(key) ? raw / eyeFactor : raw;
      const tier = v >= CUE_TIER_HIGH ? 2 : (v >= CUE_TIER_MID ? 1 : 0);
      return { key, score: v * w, value: v, group, txt: phrases[tier] };
    })
    .filter((c) => c.value >= CUE_MIN)
    .sort((a, b) => b.score - a.score);

  if (!items.length) return '面部放松，动作幅度很小';

  // 先取最明显的一条，再补另一侧（上庭 / 下庭）最明显的一条，最后补第三名，让描述更有层次
  const picked = [];
  const seen = new Set();
  const taken = new Set();
  const take = (it) => {
    if (!it || seen.has(it.txt) || taken.has(it.key)) return;
    if ((CUE_CONFLICT[it.key] || []).some((k) => taken.has(k))) return;
    seen.add(it.txt);
    taken.add(it.key);
    picked.push(it);
  };
  take(items[0]);
  take(items.find((it) => it.group !== items[0].group));
  for (const it of items) {
    if (picked.length >= 3) break;
    take(it);
  }

  const upper = picked.filter((it) => it.group === 'upper').map((it) => it.txt);
  const lower = picked.filter((it) => it.group === 'lower').map((it) => it.txt);
  const parts = [];
  if (upper.length) parts.push(upper.join('、'));
  if (lower.length) parts.push(lower.join('、'));
  return parts.join('；');
}

export function createSmoother() {
  return { probs: null, intensity: null, feat: null, cueCount: null };
}

/**
 * 对一帧 blendshape 打分并做时间平滑（EMA，默认时间常数 0.8s）。
 * smoother 可为 null（不做平滑）。
 * opts: { glasses:boolean, baseline:features|null }
 *  - glasses=true 且提供 baseline 时先做中性基线扣除；
 *  - glasses=true 时眼周特征在证据与强度中降权到 0.5，眼周线索阈值抬高 35%，
 *    平滑时间常数放宽到 1.25s，线索特征再做额外 EMA 并要求连续 3 帧成立。
 *  - glasses 关闭时结果与旧版完全一致。
 */
export function scoreBlendshapes(categories, smoother, dtSec = 0.07, opts = {}) {
  const glasses = !!opts.glasses;
  const baseFeat = featuresFromBlendshapes(categories);
  const f = glasses ? subtractBaseline(baseFeat, opts.baseline) : baseFeat;
  const evF = glasses ? weightEyeFeatures(f) : f;
  const ev = rawEvidence(evF);
  const probs = softmax(ev);
  const act = activation(evF);
  let intensity = clamp(100 * (0.04 + 1.05 * Math.max(0, act - 0.18)), 0, 100);

  let outProbs = probs;
  if (smoother && smoother.probs) {
    const tau = glasses ? GLASSES.tauSec : TAU_SEC;
    const a = 1 - Math.exp(-Math.max(dtSec, 0.016) / tau);
    const mixed = {};
    let s = 0;
    for (const k of EMO_KEYS) {
      mixed[k] = smoother.probs[k] * (1 - a) + probs[k] * a;
      s += mixed[k];
    }
    for (const k of EMO_KEYS) mixed[k] /= s;
    outProbs = mixed;
    intensity = smoother.intensity * (1 - a) + intensity * a;
  }
  if (smoother) {
    smoother.probs = outProbs;
    smoother.intensity = intensity;
  }
  let label = EMO_KEYS[0];
  for (const k of EMO_KEYS) if (outProbs[k] > outProbs[label]) label = k;

  let cues;
  if (glasses) {
    if (smoother) {
      // 线索特征额外 EMA + 连续帧确认：避免镜片反光造成的单帧跳变进入描述
      if (!smoother.feat) smoother.feat = { ...f };
      else {
        const fa = 1 - Math.exp(-Math.max(dtSec, 0.016) / GLASSES.featureTau);
        for (const k of Object.keys(f)) {
          const prev = Number.isFinite(smoother.feat[k]) ? smoother.feat[k] : f[k];
          smoother.feat[k] = prev * (1 - fa) + f[k] * fa;
        }
      }
      const counts = smoother.cueCount || (smoother.cueCount = {});
      const gate = {};
      for (const [key] of CUE_DEFS) {
        const raw = Number(smoother.feat[key]) || 0;
        const on = EYE_FEATURES.includes(key)
          ? raw >= CUE_MIN * GLASSES.cueEyeFactor
          : raw >= CUE_MIN;
        counts[key] = on ? (counts[key] || 0) + 1 : 0;
        gate[key] = counts[key] >= GLASSES.confirmFrames ? raw : 0;
      }
      cues = describeCues(gate, { eyeFactor: GLASSES.cueEyeFactor });
    } else {
      cues = describeCues(f, { eyeFactor: GLASSES.cueEyeFactor });
    }
  } else {
    cues = describeCues(f);
  }

  const rounded = {};
  for (const k of EMO_KEYS) rounded[k] = round(outProbs[k]);
  return {
    probs: rounded,
    label,
    intensity: round(intensity, 1),
    cues,
    features: f,
  };
}
