// MediaPipe FaceLandmarker 封装：本地加载 wasm 与模型，逐帧输出 blendshapes + 478 点关键点。
// 多人画面时按「面积最大且靠近画面中心」选出主体，并用框重叠度（IoU）持续锁定；
// 原主体短暂丢失约 1 秒内只等待不切换，超过宽限期才改锁其他人脸；切换时通知调用方重置平滑器。
let visionPromise = null;

function loadVision() {
  if (!visionPromise) {
    visionPromise = import('/static/vendor/mediapipe/vision_bundle.mjs');
  }
  return visionPromise;
}

export const FACE_LOCK_IOU = 0.25;       // 与上一帧主体框的最小重叠度，超过即认为仍是同一人
export const FACE_LOCK_GRACE_MS = 1000;  // 主体暂时丢失时的等待时长（毫秒），避免目标转头/遮挡时立刻切人

/** 把 478 个归一化关键点围成外接框 */
export function boxFromLandmarks(landmarks) {
  if (!landmarks || !landmarks.length) return null;
  let minX = 1, maxX = 0, minY = 1, maxY = 0;
  for (const p of landmarks) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  return { minX, maxX, minY, maxY, w: maxX - minX, h: maxY - minY };
}

/** 两个归一化人脸框的交并比（0–1） */
export function iouBox(a, b) {
  if (!a || !b) return 0;
  const ix1 = Math.max(a.minX, b.minX), iy1 = Math.max(a.minY, b.minY);
  const ix2 = Math.min(a.maxX, b.maxX), iy2 = Math.min(a.maxY, b.maxY);
  const iw = Math.max(0, ix2 - ix1), ih = Math.max(0, iy2 - iy1);
  const inter = iw * ih;
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/** 候选人脸优先级：面积为主，越靠近画面中心略微加分（最大约 20%） */
export function faceSalience(box) {
  if (!box) return 0;
  const cx = (box.minX + box.maxX) / 2;
  const cy = (box.minY + box.maxY) / 2;
  const d = Math.min(1, Math.hypot(cx - 0.48, cy - 0.45) / 0.55);
  return Math.max(0, box.w) * Math.max(0, box.h) * (1.2 - 0.2 * d);
}

/**
 * 在候选脸中决定当前分析的主体（纯函数，便于单测）。
 * faces: [{ box }]；prevBox 为上一帧锁定的主体框（没有则 null）；ts / lastSeenTs 使用同一单调时间基准（毫秒）。
 * 返回 { index, waiting, switched, iou, bestIndex, bestIou }
 * - index >= 0：选中的候选下标
 * - waiting=true：原主体暂时没出现（IoU 不足）但仍在宽限期内，应等待而不切到其他人
 * - switched=true：宽限期已过，改锁到新的主体
 */
export function resolveSubject(faces, prevBox, ts, lastSeenTs, opts = {}) {
  const list = faces || [];
  const iouMin = opts.iouMin ?? FACE_LOCK_IOU;
  const graceMs = opts.graceMs ?? FACE_LOCK_GRACE_MS;
  let bestIndex = -1, bestScore = -Infinity;
  for (let i = 0; i < list.length; i++) {
    const s = faceSalience(list[i].box);
    if (s > bestScore) { bestScore = s; bestIndex = i; }
  }
  if (!list.length) {
    return { index: -1, waiting: false, switched: false, iou: 0, bestIndex: -1, bestIou: 0 };
  }
  if (!prevBox) {
    return { index: bestIndex, waiting: false, switched: false, iou: 0, bestIndex, bestIou: 0 };
  }
  let lockIndex = -1, maxIou = 0;
  for (let i = 0; i < list.length; i++) {
    const v = iouBox(prevBox, list[i].box);
    if (v > maxIou) { maxIou = v; lockIndex = i; }
  }
  if (maxIou >= iouMin) {
    return { index: lockIndex, waiting: false, switched: false, iou: maxIou, bestIndex, bestIou: maxIou };
  }
  if (ts - lastSeenTs <= graceMs) {
    return { index: -1, waiting: true, switched: false, iou: maxIou, bestIndex, bestIou: maxIou };
  }
  return { index: bestIndex, waiting: false, switched: true, iou: maxIou, bestIndex, bestIou: maxIou };
}

export class FaceEngine {
  constructor() {
    this.landmarker = null;
    this.ready = false;
    this.delegate = null;
    this.prefer = null;   // 'auto' | 'gpu' | 'cpu'
    this.maxFaces = 1;
    this._lastTs = 0;
    this._track = { box: null, lastSeenTs: 0, ever: false };
  }

  /** 清空主体锁定（重新开始监测 / 换视频 / 校准完成时调用）；不动 MediaPipe 的单调时间戳 */
  resetSubject() {
    this._track = { box: null, lastSeenTs: 0, ever: false };
  }

  /**
   * prefer: 'auto'（默认：先 GPU，失败自动回退 CPU）| 'gpu'（优先 GPU，失败仍回退 CPU）| 'cpu'（只用 CPU）
   * maxFaces: 同帧最多检测的人脸数（桌面 2、手机 1）；1 时行为与旧版一致
   */
  async init(prefer = 'auto', maxFaces = 1) {
    const pref = (prefer === 'gpu' || prefer === 'cpu') ? prefer : 'auto';
    const faces = Math.max(1, Math.min(4, Math.round(Number(maxFaces) || 1)));
    if (this.ready && this.prefer === pref && this.maxFaces === faces) return;
    if (this.landmarker && typeof this.landmarker.close === 'function') {
      try { this.landmarker.close(); } catch { /* ignore */ }
    }
    this.landmarker = null;
    this.ready = false;
    this.prefer = pref;
    this.maxFaces = faces;
    this.resetSubject();
    const mod = await loadVision();
    const fileset = await mod.FilesetResolver.forVisionTasks('/static/vendor/mediapipe/wasm');
    const base = { modelAssetPath: '/static/models/face_landmarker.task' };
    const options = (delegate) => ({
      baseOptions: { ...base, delegate },
      runningMode: 'VIDEO',
      numFaces: faces,
      outputFaceBlendshapes: true,
      outputFacialTransformationMatrixes: false,
      minFaceDetectionConfidence: 0.5,
      minFacePresenceConfidence: 0.5,
      minTrackingConfidence: 0.5,
    });
    const makeCpu = async () => {
      this.landmarker = await mod.FaceLandmarker.createFromOptions(fileset, options('CPU'));
      this.delegate = 'CPU';
    };
    if (pref === 'cpu') {
      await makeCpu();
    } else {
      try {
        this.landmarker = await mod.FaceLandmarker.createFromOptions(fileset, options('GPU'));
        this.delegate = 'GPU';
      } catch (err) {
        console.warn('GPU 推理不可用，回退 CPU:', err);
        await makeCpu();
      }
    }
    this.ready = true;
  }

  /**
   * 对视频当前帧做检测。tsMs 必须是单调递增的毫秒时间戳。
   * 返回：
   *   { face:false, faceCount, boxes, waiting, faceLost? } 或
   *   { face:true, cats, landmarks, box, boxes, faceCount, waiting:false, targetIndex, subjectChanged }
   * boxes: [{ box, target }] 归一化坐标，供叠加层给其他脸画淡框；faceCount 为本帧检出的人脸总数。
   */
  detect(video, tsMs) {
    if (!this.ready) return null;
    const ts = Math.max(this._lastTs + 1, Math.round(tsMs));
    this._lastTs = ts;
    let res;
    try {
      res = this.landmarker.detectForVideo(video, ts);
    } catch (err) {
      console.warn('detectForVideo failed', err);
      return { face: false, faceCount: 0, boxes: [], waiting: false };
    }
    const lmsList = (res && res.faceLandmarks) || [];
    const bsList = (res && res.faceBlendshapes) || [];
    const faces = [];
    for (let i = 0; i < lmsList.length; i++) {
      const landmarks = lmsList[i];
      const cats = bsList[i] && bsList[i].categories;
      if (!landmarks || !landmarks.length || !cats) continue;
      faces.push({ landmarks, cats, box: boxFromLandmarks(landmarks) });
    }

    const track = this._track;
    if (!faces.length) {
      // 画面里完全没有脸：宽限期过后释放主体框，但保留 ever 以便重新出现时通知调用方重置平滑
      if (track.ever && track.box && ts - track.lastSeenTs > FACE_LOCK_GRACE_MS) track.box = null;
      return { face: false, faceCount: 0, boxes: [], waiting: false, faceLost: true };
    }

    const hadSubject = track.ever;
    const hadBox = !!track.box;
    const pick = resolveSubject(faces, track.box, ts, track.lastSeenTs);
    const boxes = faces.map((f, i) => ({ box: f.box, target: i === pick.index }));

    if (pick.waiting) {
      // 原主体还在宽限期内：不切人、不打分，但继续上报其他人脸位置
      return { face: false, faceCount: faces.length, boxes, waiting: true, subjectChanged: false };
    }
    if (pick.index < 0) {
      return { face: false, faceCount: faces.length, boxes, waiting: false };
    }

    const target = faces[pick.index];
    const switched = hadSubject && (pick.switched || !hadBox);
    track.box = target.box;
    track.lastSeenTs = ts;
    track.ever = true;
    return {
      face: true,
      cats: target.cats,
      landmarks: target.landmarks,
      box: target.box,
      faceCount: faces.length,
      boxes,
      waiting: false,
      targetIndex: pick.index,
      subjectChanged: !!switched,
    };
  }
}
