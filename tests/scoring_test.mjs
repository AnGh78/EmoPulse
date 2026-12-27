// 情绪打分回归测试：node --experimental-default-type=module tests/scoring_test.mjs
import assert from 'node:assert/strict';
import { scoreBlendshapes, EMO_KEYS, EMOTIONS, featuresFromBlendshapes, baselineFromFeatures, GLASSES } from '../static/js/scoring.js';

const run = (name, feats, expect) => {
  const r = scoreBlendshapes(feats, null, 0.1);
  const total = EMO_KEYS.reduce((s, k) => s + r.probs[k], 0);
  assert.ok(Math.abs(total - 1) < 0.02, `${name}: 概率和应≈1，实际 ${total}`);
  assert.equal(r.label, expect, `${name}: 期望 ${expect}，实际 ${r.label} (${JSON.stringify(r.probs)})`);
  assert.ok(r.intensity >= 0 && r.intensity <= 100, `${name}: 强度越界`);
  console.log(`ok  ${name.padEnd(22)} -> ${r.label} ${Math.round(r.probs[r.label] * 100)}% 强度 ${r.intensity}   cues: ${r.cues}`);
  return r;
};

assert.equal(EMOTIONS.length, 8);

run('neutral', {}, 'calm');
run('focus', { browDownLeft: .5, browDownRight: .5, mouthPressLeft: .4, mouthPressRight: .4, eyeSquintLeft: .3, eyeSquintRight: .3 }, 'focus');
run('focused+furrowed', { browDownLeft: .45, browDownRight: .45, browInnerUp: .3, mouthPressLeft: .35, mouthPressRight: .35, mouthPucker: .2 }, 'focus');
run('big smile', { mouthSmileLeft: .5, mouthSmileRight: .5, cheekSquintLeft: .4, cheekSquintRight: .4 }, 'amused');
run('gentle smile', { mouthSmileLeft: .15, mouthSmileRight: .15, cheekSquintLeft: .1, cheekSquintRight: .1 }, 'relaxed');
run('surprise', { jawOpen: .55, eyeWideLeft: .6, eyeWideRight: .6, browInnerUp: .45, browOuterUpLeft: .4, browOuterUpRight: .4 }, 'surprised');
run('curious (no jaw)', { browOuterUpLeft: .45, browOuterUpRight: .45, browInnerUp: .35, eyeWideLeft: .4, eyeWideRight: .4 }, 'curious');
run('confused', { browDownLeft: .35, browDownRight: .2, browInnerUp: .3, mouthPressLeft: .35, mouthPressRight: .3, mouthPucker: .3, mouthFrownLeft: .2, eyeSquintLeft: .2 }, 'confused');
run('tired', { eyeBlinkLeft: .55, eyeBlinkRight: .55, eyeLookDownLeft: .4, eyeLookDownRight: .4, mouthFrownLeft: .15, mouthFrownRight: .15 }, 'tired');

// 平滑：连续多帧同一输入应稳定，且强度/概率保持合法
const sm = { probs: null, intensity: null };
let last = null;
const strong = { browDownLeft: .5, browDownRight: .5, mouthPressLeft: .45, mouthPressRight: .45, eyeSquintLeft: .3, eyeSquintRight: .3 };
for (let i = 0; i < 20; i++) last = scoreBlendshapes(strong, sm, 0.07);
assert.equal(last.label, 'focus');
assert.ok(last.intensity > 60, '持续专注动作的强度应较高');
// 线索文案不能与高强度矛盾
assert.ok(!last.cues.includes('面部放松'), '高强度时不应显示“面部放松”');
const high = scoreBlendShapesWithOpenMouth();
function scoreBlendShapesWithOpenMouth() {
  return scoreBlendshapes({ jawOpen: .4, mouthPucker: .3, browInnerUp: .25 }, null, 0.1);
}
assert.ok(!high.cues.includes('面部放松'), `张嘴时线索应描述具体动作，实际: ${high.cues}`);
assert.ok(high.intensity > 50);

// 线索文案：按力度分档、上下庭分组，读起来像自然描述
const gentle = scoreBlendshapes(
  { browDownLeft: .2, browDownRight: .2, eyeLookDownLeft: .2, eyeLookDownRight: .2, mouthPressLeft: .2, mouthPressRight: .2 },
  null, 0.1,
);
assert.equal(gentle.cues, '眉头微微下压、视线略垂；嘴唇微微抿紧', `轻微组合的线索不符: ${gentle.cues}`);
assert.ok(last.cues.split(/[；、]/).length >= 2, `专注线索应包含多个动作: ${last.cues}`);
const bigSurprise = scoreBlendshapes(
  { jawOpen: .6, eyeWideLeft: .6, eyeWideRight: .6, browInnerUp: .6, browOuterUpLeft: .5, browOuterUpRight: .5 },
  null, 0.1,
);
assert.ok(bigSurprise.cues.includes('；') && bigSurprise.cues.includes('明显'), `惊讶线索应分档描述: ${bigSurprise.cues}`);
assert.ok(!/眉头下压.*眉头.*上扬/.test(bigSurprise.cues), '不应把语义冲突的眉头动作并列');
console.log('\nscoring tests all passed');


// ===== 戴眼镜模式（v0.10.6）=====
const cats = (o) => Object.entries(o).map(([categoryName, score]) => ({ categoryName, score }));
const neutralCats = cats({ eyeSquintLeft: .25, eyeSquintRight: .25, browDownLeft: .12, browDownRight: .12, eyeBlinkLeft: .1, eyeBlinkRight: .1 });
const neutralFeat = featuresFromBlendshapes(neutralCats);
assert.ok(Math.abs(neutralFeat.eyeSquint - .25) < 1e-9 && Math.abs(neutralFeat.browDown - .12) < 1e-9);
const base = baselineFromFeatures([neutralFeat, neutralFeat]);
assert.ok(Math.abs(base.eyeSquint - .25) < 1e-9 && Math.abs(base.eyeBlink - .1) < 1e-9, 'baseline 应等于各帧特征均值');
assert.equal(baselineFromFeatures([]), null);

// 基线扣除：同一个人戴着眼镜的中性脸，扣除基线后应回到“放松、低强度”
const neutralG = scoreBlendshapes(neutralCats, null, 0.2, { glasses: true, baseline: base });
assert.equal(neutralG.cues, '面部放松，动作幅度很小', `中性脸扣除基线后应无动作线索，实际 ${neutralG.cues}`);
assert.ok(neutralG.intensity < 15, `中性脸扣除基线后强度应很低，实际 ${neutralG.intensity}`);
assert.ok(Math.abs(EMO_KEYS.reduce((s, k) => s + neutralG.probs[k], 0) - 1) < 0.02);

// 基线扣除只影响 offset，不压掉真实表情：基线下的大笑仍应明显
const smileCats = cats({ mouthSmileLeft: .55, mouthSmileRight: .55, cheekSquintLeft: .25, cheekSquintRight: .25 });
const smileG = scoreBlendshapes(smileCats, null, 0.2, { glasses: true, baseline: base });
assert.ok(['amused', 'relaxed'].includes(smileG.label), `基线下微笑应判为笑意/放松，实际 ${smileG.label}`);
assert.ok(smileG.probs[smileG.label] > 0.6 && smileG.intensity > 30, `微笑概率/强度异常: ${JSON.stringify(smileG.probs)} / ${smileG.intensity}`);
assert.ok(smileG.cues.includes('嘴角'), `微笑线索应保留，实际 ${smileG.cues}`);

// 眼周线索判定阈值抬高 35%：0.3 的 eyeWide 从“睁大”降一档为“微微睁大”
const wide03 = cats({ eyeWideLeft: .3, eyeWideRight: .3 });
assert.equal(scoreBlendshapes(wide03, null, 0.1).cues, '眼睛睁大');
assert.equal(scoreBlendshapes(wide03, null, 0.1, { glasses: true }).cues, '眼睛微微睁大');
assert.equal(scoreBlendshapes(cats({ eyeWideLeft: .13, eyeWideRight: .13 }), null, 0.1).cues, '眼睛微微睁大');
assert.equal(scoreBlendshapes(cats({ eyeWideLeft: .13, eyeWideRight: .13 }), null, 0.1, { glasses: true }).cues, '面部放松，动作幅度很小');

// 眼周特征在情绪证据 / 强度中降权：仅靠眯眼 / 垂眼的疲惫特征不再一家独大
const tiredEye = cats({ eyeBlinkLeft: .7, eyeBlinkRight: .7, eyeLookDownLeft: .5, eyeLookDownRight: .5 });
const tiredPlain = scoreBlendshapes(tiredEye, null, 0.1);
const tiredG = scoreBlendshapes(tiredEye, null, 0.1, { glasses: true });
assert.ok(tiredPlain.probs.tired > 0.85 && tiredPlain.label === 'tired');
assert.ok(tiredG.probs.tired < tiredPlain.probs.tired - 0.3, `眼周降权后疲惫概率应明显下降：${tiredPlain.probs.tired} → ${tiredG.probs.tired}`);
assert.equal(GLASSES.eyeWeight, 0.5);

// 连续多帧确认：前 2 帧不显示线索，第 3 帧起才稳定出现
const smG = { probs: null, intensity: null };
const g1 = scoreBlendshapes(smileCats, smG, 0.2, { glasses: true, baseline: base });
const g2 = scoreBlendshapes(smileCats, smG, 0.2, { glasses: true, baseline: base });
const g3 = scoreBlendshapes(smileCats, smG, 0.2, { glasses: true, baseline: base });
assert.equal(g1.cues, '面部放松，动作幅度很小');
assert.equal(g2.cues, '面部放松，动作幅度很小');
assert.ok(g3.cues.includes('嘴角'), `第 3 帧起应出现线索: ${g3.cues}`);
assert.ok(smG.feat && smG.cueCount && smG.cueCount.smile >= 3, 'smoother 应记录线索特征与连续帧计数');

// 关闭眼镜模式时与旧版完全一致（smile 线索与概率不被改动）
const plainSmile = scoreBlendshapes(smileCats, null, 0.2);
assert.equal(plainSmile.cues, smileG.cues);
console.log('ok  glasses mode (baseline / eye downweight / cue gate)');
