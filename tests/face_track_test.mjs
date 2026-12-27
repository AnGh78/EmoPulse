// 多人脸主体锁定纯函数测试：node --experimental-default-type=module tests/face_track_test.mjs
import assert from 'node:assert/strict';
import {
  boxFromLandmarks, iouBox, faceSalience, resolveSubject,
  FACE_LOCK_IOU, FACE_LOCK_GRACE_MS,
} from '../static/js/emotion.js';

// 1) 归一化关键点 → 外接框
const box = boxFromLandmarks([{ x: .2, y: .1 }, { x: .4, y: .5 }, { x: .6, y: .3 }]);
assert.equal(box.minX, .2); assert.equal(box.maxX, .6); assert.equal(box.minY, .1); assert.equal(box.maxY, .5);
assert.ok(Math.abs(box.w - .4) < 1e-9 && Math.abs(box.h - .4) < 1e-9);
console.log('ok  boxFromLandmarks');

// 2) IoU：相同框 = 1，分离框 = 0，半重叠框 = 1/3
const a = { minX: 0.1, maxX: 0.4, minY: 0.1, maxY: 0.5, w: 0.3, h: 0.4 };
const b = { minX: 0.1, maxX: 0.4, minY: 0.1, maxY: 0.5, w: 0.3, h: 0.4 };
const far = { minX: 0.6, maxX: 0.9, minY: 0.1, maxY: 0.5, w: 0.3, h: 0.4 };
const half = { minX: 0.25, maxX: 0.55, minY: 0.1, maxY: 0.5, w: 0.3, h: 0.4 };
assert.ok(Math.abs(iouBox(a, b) - 1) < 1e-9);
assert.equal(iouBox(a, far), 0);
assert.ok(Math.abs(iouBox(a, half) - 1 / 3) < 1e-6);
assert.equal(iouBox(a, null), 0);
console.log('ok  iouBox');

// 3) 候选打分：面积为主，居中略加分（面积只小约 12% 的居中脸可以赢过靠边的大脸）
const edgeBig = { minX: 0.0, maxX: 0.36, minY: 0.1, maxY: 0.56, w: 0.36, h: 0.46 };  // area .1656
const centerMid = { minX: 0.34, maxX: 0.68, minY: 0.16, maxY: 0.62, w: 0.34, h: 0.46 }; // area .1564
assert.ok(faceSalience(centerMid) > faceSalience(edgeBig), `${faceSalience(centerMid)} vs ${faceSalience(edgeBig)}`);
console.log('ok  faceSalience');

// 4) 初次选择：无锁定框时选最大且靠中心的一张
const faces = [
  { box: { minX: 0.02, maxX: 0.30, minY: 0.1, maxY: 0.45, w: 0.28, h: 0.35 } },
  { box: { minX: 0.38, maxX: 0.62, minY: 0.12, maxY: 0.40, w: 0.24, h: 0.28 } },
];
const p0 = resolveSubject(faces, null, 1000, 0);
assert.equal(p0.index, 0);
assert.equal(p0.waiting, false);
assert.equal(p0.switched, false);
console.log('ok  initial pick by area');

// 5) 已锁定后，即使另一张脸变得更大，只要重叠度够就保持原主体
const before = faces[0].box;
const nextFaces = [
  { box: { minX: 0.03, maxX: 0.31, minY: 0.11, maxY: 0.46, w: 0.28, h: 0.35 } }, // 原主体略移动
  { box: { minX: 0.30, maxX: 0.95, minY: 0.02, maxY: 0.95, w: 0.65, h: 0.93 } }, // 新来一个更大的脸
];
const p1 = resolveSubject(nextFaces, before, 1500, 1000);
assert.equal(p1.index, 0);
assert.equal(p1.switched, false);
assert.ok(p1.iou >= FACE_LOCK_IOU);
console.log('ok  subject lock keeps original despite bigger newcomer');

// 6) 原主体暂时不在画面：宽限期内等待，超过 1 秒才切换
const onlyOther = [{ box: nextFaces[1].box }];
const wait1 = resolveSubject(onlyOther, before, 1000 + FACE_LOCK_GRACE_MS - 50, 1000);
assert.equal(wait1.index, -1);
assert.equal(wait1.waiting, true);
assert.equal(wait1.switched, false);
const switched = resolveSubject(onlyOther, before, 1000 + FACE_LOCK_GRACE_MS + 1, 1000);
assert.equal(switched.index, 0);
assert.equal(switched.waiting, false);
assert.equal(switched.switched, true);
console.log('ok  grace period waits then switches');

// 7) 空列表不报错
const empty = resolveSubject([], before, 2000, 1000);
assert.equal(empty.index, -1);
console.log('ok  empty list handled');

console.log('\nface_track tests all passed');
