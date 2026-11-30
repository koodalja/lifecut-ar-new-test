/* 고영희씨 AR: 8개 얼굴 필터와 별도 뽀샤시 보정
 * 기존 FaceLandmarker 1개로 카메라 미리보기와 저장 사진에 같은 효과를 적용합니다.
 * 주의: 이 버전은 얼굴 영역의 밝기/대비/채도를 부드럽게 조절하며
 *       피부 질감 리터칭이나 얼굴형 변경 기능은 아닙니다.
 */
(() => {
  'use strict';

  const MEDIAPIPE_VERSION = '1.2.3'; // 기존 프로젝트에서 작동한 버전 유지
  const CDN = `https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@${MEDIAPIPE_VERSION}`;
  const MODEL = 'https://storage.googleapis.com/mediapipe-models/face_landmarker/face_landmarker/float16/1/face_landmarker.task';
  const DEBUG_LANDMARKS = new URLSearchParams(window.location.search).get('ar-debug') === '1';

  const SETTINGS = Object.freeze({
    earsScale: 1.38,      // 얼굴 윤곽 너비에 대한 '귀 두 개 전체' 폭
    earsBaseDrop: 0.08,  // 귀 밑변 위치: 이마 지점에서 얼굴 폭의 8% 아래
    toneBrightness: 1.06,
    toneContrast: 1.03,
    toneSaturation: 1.04,
    faceFeatherRatio: 0.035, // 얼굴 마스크 경계 부드럽게
    detectionInterval: 33   // 얼굴 위치가 늦게 따라오지 않도록 최대 약 30fps로 추적
  });

  const AR_FILTERS = [
    { key: 'heartPop', label: '고영희씨 하트뿅', asset: 'images/filters/heart-pop.png' },
    { key: 'catEars', label: '고영희씨 팔랑귀', asset: 'images/filters/cat-ears.png' },
    { key: 'whiskers', label: '고영희씨 냥수염', asset: 'images/filters/cat-whiskers.png' },
    { key: 'blush', label: '고영희씨 발그레', asset: 'images/filters/pink-blush.png' },
    { key: 'nose', label: '고영희씨 코찡긋', asset: 'images/filters/cat-nose.png' },
    { key: 'sparkle', label: '고영희씨 별난냥', asset: 'images/filters/sparkle.png' },
    { key: 'bubblegum', label: '고영희씨 껌씹냥', asset: 'images/filters/bubblegum.png' },
    { key: 'party', label: '고영희씨 흥폭발', asset: 'images/filters/party-headphones.png' }
  ];

  // MediaPipe 얼굴 윤곽선: 이마 -> 오른쪽 턱 -> 턱끝 -> 왼쪽 턱 -> 이마
  const FACE_OVAL = [
    10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288,
    397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136,
    172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109
  ];

  // 촬영 화면에 AR 필터 도구를 만들고 기존 카메라 흐름에 연결합니다.
  function init() {
    const screen = document.getElementById('capture-screen');
    const stage = document.getElementById('camera-stage');
    const video = document.getElementById('camera-video');
    const progress = document.getElementById('capture-progress');
    if (!screen || !stage || !video || !progress || document.getElementById('cat-ar-toolbar')) return;

    if (typeof window.startCamera !== 'function' ||
        typeof window.stopCamera !== 'function' ||
        typeof window.captureShot !== 'function') {
      console.warn('[고영희 AR] 기존 카메라 함수를 찾지 못했습니다.');
      return;
    }

    if (!document.getElementById('cat-glasses-ar-css')) {
      const style = document.createElement('link');
      style.rel = 'stylesheet';
      style.href = 'cat-glasses-ar.css';
      style.id = 'cat-glasses-ar-css';
      document.head.appendChild(style);
    }

    const toolbar = document.createElement('div');
    toolbar.id = 'cat-ar-toolbar';
    toolbar.className = 'cat-ar-toolbar';
    const filterButtons = Object.create(null);
    const filterGraphics = Object.create(null);
    AR_FILTERS.forEach(filter => {
      const button = document.createElement('button');
      button.type = 'button';
      button.id = 'cat-filter-' + filter.key + '-toggle';
      button.className = 'cat-ar-toggle cat-filter-toggle';
      button.dataset.filter = filter.key;
      button.setAttribute('aria-pressed', 'false');
      button.setAttribute('aria-label', filter.label + ' OFF');

      const thumbnail = document.createElement('img');
      thumbnail.className = 'cat-ar-thumb';
      thumbnail.src = filter.asset;
      thumbnail.alt = '';
      thumbnail.setAttribute('aria-hidden', 'true');
      thumbnail.decoding = 'async';

      const label = document.createElement('span');
      label.className = 'cat-ar-label';
      label.textContent = filter.label + ' OFF';
      button.append(thumbnail, label);
      toolbar.appendChild(button);
      filterButtons[filter.key] = button;
      filterGraphics[filter.key] = thumbnail;
    });

    const toneButton = document.createElement('button');
    toneButton.type = 'button';
    toneButton.id = 'cat-tone-toggle';
    toneButton.className = 'cat-ar-toggle cat-tone-toggle';
    toneButton.setAttribute('aria-pressed', 'false');
    toneButton.setAttribute('aria-label', '고영희씨 뽀샤시 OFF');
    toneButton.textContent = '고영희씨 뽀샤시 OFF';

    const status = document.createElement('span');
    status.id = 'cat-ar-status';
    status.className = 'cat-ar-status';
    status.setAttribute('role', 'status');
    status.setAttribute('aria-live', 'polite');
    status.textContent = '기본 촬영';
    toolbar.append(toneButton, status);
    progress.insertAdjacentElement('afterend', toolbar);

    const overlay = document.createElement('canvas');
    overlay.id = 'cat-ar-overlay';
    overlay.className = 'cat-ar-overlay';
    overlay.setAttribute('aria-hidden', 'true');
    stage.appendChild(overlay);

    const enabledFilters = Object.create(null);
    AR_FILTERS.forEach(filter => {
      enabledFilters[filter.key] = false;
    });
    let toneEnabled = false;
    let detector = null;
    let loadPromise = null;
    let raf = null;
    let lastDetectionAt = -Infinity;
    let latestFace = null;
    let lastTimestamp = 0;

    // 재사용하는 작업 캔버스: 촬영 미리보기에서 반복 생성 방지
    const toneCanvas = document.createElement('canvas');
    const faceMaskCanvas = document.createElement('canvas');
    const toneContext = toneCanvas.getContext('2d');
    const maskContext = faceMaskCanvas.getContext('2d');

    // 추적을 계속할 AR 효과나 보정이 하나라도 켜져 있는지 확인합니다.
    const anyEnabled = () => toneEnabled
      || AR_FILTERS.some(filter => enabledFilters[filter.key]);

    // 얼굴 추적 상태를 화면 안내에 표시합니다.
    function updateStatus(message) {
      status.textContent = message;
    }

    // AR 필터와 뽀샤시 버튼의 접근성 상태와 ON/OFF 문구를 맞춥니다.
    function updateButtons() {
      AR_FILTERS.forEach(filter => {
        const isEnabled = enabledFilters[filter.key];
        const label = filter.label + (isEnabled ? ' ON' : ' OFF');
        filterButtons[filter.key].setAttribute('aria-pressed', String(isEnabled));
        filterButtons[filter.key].setAttribute('aria-label', label);
        filterButtons[filter.key].querySelector('.cat-ar-label').textContent = label;
      });
      toneButton.setAttribute('aria-pressed', String(toneEnabled));
      toneButton.setAttribute('aria-label', '고영희씨 뽀샤시 ' + (toneEnabled ? 'ON' : 'OFF'));
      toneButton.textContent = '고영희씨 뽀샤시 ' + (toneEnabled ? 'ON' : 'OFF');
    }

    // 첫 필터 사용 때만 MediaPipe 얼굴 추적 모델을 불러옵니다.
    async function loadDetector() {
      if (detector) return detector;
      if (!loadPromise) {
        loadPromise = (async () => {
          const mediapipe = await import(`${CDN}/vision_bundle.mjs`);
          const { FilesetResolver, FaceLandmarker } = mediapipe;
          if (!FilesetResolver || !FaceLandmarker) throw new Error('얼굴 추적 모듈을 불러오지 못했습니다.');
          const fileset = await FilesetResolver.forVisionTasks(`${CDN}/wasm`);
          const options = {
            baseOptions: { modelAssetPath: MODEL, delegate: 'GPU' },
            runningMode: 'VIDEO',
            numFaces: 1,
            outputFaceBlendshapes: false
          };
          try {
            return await FaceLandmarker.createFromOptions(fileset, options);
          } catch (gpuError) {
            console.warn('[고영희 AR] GPU 불가, CPU로 재시도:', gpuError);
            options.baseOptions.delegate = 'CPU';
            return FaceLandmarker.createFromOptions(fileset, options);
          }
        })().then(value => {
          detector = value;
          return value;
        }).catch(error => {
          loadPromise = null;
          throw error;
        });
      }
      return loadPromise;
    }

    // 미리보기 위에 그린 AR 장식을 지웁니다.
    function clearOverlay() {
      const context = overlay.getContext('2d');
      if (context) context.clearRect(0, 0, overlay.width, overlay.height);
    }

    // 예약된 얼굴 추적을 멈추고 미리보기 장식을 정리합니다.
    function stopTracking() {
      if (raf !== null) cancelAnimationFrame(raf);
      raf = null;
      latestFace = null;
      lastDetectionAt = -Infinity;
      clearOverlay();
    }

    // 카메라 영상이 실제 프레임을 내보내고 있는지 확인합니다.
    function videoActive() {
      return Boolean(video.srcObject && video.videoWidth && video.videoHeight && video.readyState >= 2);
    }

    // 현재 카메라 프레임에서 얼굴 특징점을 추적합니다.
    function detectFace() {
      if (!detector || !videoActive()) return null;
      const now = performance.now();
      lastTimestamp = Math.max(now, lastTimestamp + 1);
      const results = detector.detectForVideo(video, lastTimestamp);
      return results?.faceLandmarks?.[0] ?? null;
    }

    // 얼굴 특징점에서 얼굴 폭·눈·볼·코·입 위치와 기울기를 계산합니다.
    function getFaceMetrics(face, width, height) {
      if (!face) return null;
      const forehead = face[10], chin = face[152];
      const leftSide = face[234], rightSide = face[454];
      const leftEye = face[33], rightEye = face[263];
      const leftCheek = face[117], rightCheek = face[346];
      const nose = face[1], mouthTop = face[13], mouthBottom = face[14];
      if (!forehead || !chin || !leftSide || !rightSide
          || !leftEye || !rightEye || !leftCheek || !rightCheek
          || !nose || !mouthTop || !mouthBottom) return null;

      const leftX = leftSide.x * width, leftY = leftSide.y * height;
      const rightX = rightSide.x * width, rightY = rightSide.y * height;
      const eyeLeftX = leftEye.x * width, eyeLeftY = leftEye.y * height;
      const eyeRightX = rightEye.x * width, eyeRightY = rightEye.y * height;
      const cheekLeftX = leftCheek.x * width, cheekLeftY = leftCheek.y * height;
      const cheekRightX = rightCheek.x * width, cheekRightY = rightCheek.y * height;
      const faceWidth = Math.hypot(rightX - leftX, rightY - leftY);
      const cheekSpan = Math.hypot(cheekRightX - cheekLeftX, cheekRightY - cheekLeftY);
      if (!Number.isFinite(faceWidth) || faceWidth < 25
          || !Number.isFinite(cheekSpan) || cheekSpan <= 0) return null;

      return {
        faceWidth: faceWidth,
        cheekSpan: cheekSpan,
        centerX: (leftX + rightX) / 2,
        foreheadX: forehead.x * width,
        foreheadY: forehead.y * height,
        chinY: chin.y * height,
        eyeCenterX: (eyeLeftX + eyeRightX) / 2,
        eyeCenterY: (eyeLeftY + eyeRightY) / 2,
        eyeSpan: Math.hypot(eyeRightX - eyeLeftX, eyeRightY - eyeLeftY),
        cheekCenterX: (cheekLeftX + cheekRightX) / 2,
        cheekCenterY: (cheekLeftY + cheekRightY) / 2,
        noseX: nose.x * width,
        noseY: nose.y * height,
        mouthX: ((mouthTop.x + mouthBottom.x) / 2) * width,
        mouthY: ((mouthTop.y + mouthBottom.y) / 2) * height,
        roll: Math.atan2(eyeRightY - eyeLeftY, eyeRightX - eyeLeftX)
      };
    }

    // PNG 안의 기준점을 얼굴 특징점에 맞춰 회전·배치합니다.
    function drawFaceGraphic(context, graphic, x, y, drawWidth, roll, scale, anchorX, anchorY) {
      if (!graphic || !graphic.complete || !graphic.naturalWidth || drawWidth <= 0) return false;
      const size = drawWidth * (scale || 1);
      const drawHeight = size * graphic.naturalHeight / graphic.naturalWidth;
      const imageAnchorX = Number.isFinite(anchorX) ? anchorX : 0.5;
      const imageAnchorY = Number.isFinite(anchorY) ? anchorY : 0.5;
      context.save();
      context.translate(x, y);
      context.rotate(roll);
      context.drawImage(
        graphic, -size * imageAnchorX, -drawHeight * imageAnchorY, size, drawHeight
      );
      context.restore();
      return true;
    }

    // 하트 선글라스를 눈 사이 간격에 맞춰 놓습니다.
    function drawHeartPop(context, face, width, height) {
      const metrics = getFaceMetrics(face, width, height);
      if (!metrics || metrics.eyeSpan < 12) return false;
      return drawFaceGraphic(
        context, filterGraphics.heartPop, metrics.eyeCenterX, metrics.eyeCenterY,
        metrics.eyeSpan * 2.15, metrics.roll
      );
    }

    // 귀 PNG의 밑변이 이마 바로 위에 닿도록 배치합니다.
    function drawEars(context, face, width, height) {
      const metrics = getFaceMetrics(face, width, height);
      if (!metrics) return false;
      const graphic = filterGraphics.catEars;
      const drawWidth = metrics.faceWidth * SETTINGS.earsScale;
      const drawHeight = graphic.naturalWidth
        ? drawWidth * graphic.naturalHeight / graphic.naturalWidth
        : 0;
      const centerY = metrics.foreheadY + metrics.faceWidth * SETTINGS.earsBaseDrop - drawHeight / 2;
      return drawFaceGraphic(
        context, graphic, metrics.foreheadX, centerY, drawWidth, metrics.roll
      );
    }

    // 수염 스티커를 코와 입 중심에 맞춥니다.
    function drawWhiskers(context, face, width, height) {
      const metrics = getFaceMetrics(face, width, height);
      if (!metrics) return false;
      return drawFaceGraphic(
        context, filterGraphics.whiskers, metrics.noseX,
        metrics.noseY + metrics.faceWidth * 0.16,
        metrics.faceWidth * 1.28, metrics.roll
      );
    }

    // 양쪽 볼 랜드마크의 중간에 두 볼터치를 함께 배치합니다.
    function drawBlush(context, face, width, height) {
      const metrics = getFaceMetrics(face, width, height);
      if (!metrics) return false;
      return drawFaceGraphic(
        context, filterGraphics.blush, metrics.cheekCenterX,
        metrics.cheekCenterY,
        metrics.faceWidth * 1.18, metrics.roll
      );
    }

    // PNG 안의 코 그림 기준점을 실제 코 랜드마크에 맞춥니다.
    function drawNose(context, face, width, height) {
      const metrics = getFaceMetrics(face, width, height);
      if (!metrics) return false;
      return drawFaceGraphic(
        context, filterGraphics.nose, metrics.noseX,
        metrics.noseY,
        metrics.faceWidth * 0.9, metrics.roll, 1, 0.5, 0.45
      );
    }

    // PNG 안의 양쪽 큰 별을 두 볼 랜드마크 간격과 높이에 맞춥니다.
    function drawSparkle(context, face, width, height) {
      const metrics = getFaceMetrics(face, width, height);
      if (!metrics || metrics.cheekSpan <= 0) return false;
      return drawFaceGraphic(
        context, filterGraphics.sparkle, metrics.cheekCenterX,
        metrics.cheekCenterY,
        metrics.cheekSpan / 0.6, metrics.roll, 1, 0.5, 0.36
      );
    }

    // 풍선껌 PNG의 코를 얼굴 코에 맞춰 입 부분까지 자연스럽게 덮습니다.
    function drawBubblegum(context, face, width, height, timestamp) {
      const metrics = getFaceMetrics(face, width, height);
      if (!metrics) return false;
      const pulse = 1 + Math.sin(timestamp / 180) * 0.035;
      const drawWidth = metrics.faceWidth * 1.05;
      return drawFaceGraphic(
        context, filterGraphics.bubblegum, metrics.noseX,
        metrics.noseY,
        drawWidth, metrics.roll, pulse, 0.5, 0.25
      );
    }

    // 핑크·하늘색·노랑 조명을 얼굴 주변에 부드럽게 비춥니다.
    function drawPartyLights(context, metrics, timestamp) {
      const pulse = 0.24 + (Math.sin(timestamp / 260) + 1) * 0.07;
      const radius = metrics.faceWidth * 0.42;
      const lights = [
        { x: metrics.centerX - metrics.faceWidth * 0.52, y: metrics.foreheadY + metrics.faceWidth * 0.34, color: '255, 55, 153' },
        { x: metrics.centerX + metrics.faceWidth * 0.52, y: metrics.foreheadY + metrics.faceWidth * 0.34, color: '48, 203, 255' },
        { x: metrics.centerX, y: metrics.foreheadY - metrics.faceWidth * 0.16, color: '255, 220, 55' }
      ];

      context.save();
      context.globalCompositeOperation = 'screen';
      lights.forEach(light => {
        const gradient = context.createRadialGradient(light.x, light.y, 0, light.x, light.y, radius);
        gradient.addColorStop(0, 'rgba(' + light.color + ', ' + pulse + ')');
        gradient.addColorStop(1, 'rgba(' + light.color + ', 0)');
        context.fillStyle = gradient;
        context.fillRect(light.x - radius, light.y - radius, radius * 2, radius * 2);
      });
      context.restore();
    }

    // PNG의 머리띠 기준점을 이마 위에 두고 이어컵이 양쪽 귀를 감싸게 합니다.
    function drawPartyHeadphones(context, face, width, height, timestamp) {
      const metrics = getFaceMetrics(face, width, height);
      if (!metrics) return false;
      drawPartyLights(context, metrics, timestamp);
      return drawFaceGraphic(
        context, filterGraphics.party, metrics.centerX,
        metrics.foreheadY - metrics.faceWidth * 0.08,
        metrics.faceWidth * 1.9, metrics.roll, 1, 0.5, 0.26
      );
    }

    // 얼굴 윤곽을 부드럽게 마스킹해 톤 보정이 주변 배경에 적용되지 않게 합니다.
    // 이마, 눈, 코, 입까지 포함하는 얼굴 영역이며 정밀 피부 분할은 아닙니다.
    function applyFaceTone(context, source, face, imageWidth, imageHeight) {
      if (!toneEnabled || !toneContext || !maskContext || !face || !source) return false;
      const vertices = FACE_OVAL.map(index => face[index]).filter(Boolean);
      if (vertices.length !== FACE_OVAL.length) return false;

      const pts = vertices.map(p => ({ x: p.x * imageWidth, y: p.y * imageHeight }));
      const xs = pts.map(p => p.x);
      const ys = pts.map(p => p.y);
      const minX = Math.min(...xs), maxX = Math.max(...xs);
      const minY = Math.min(...ys), maxY = Math.max(...ys);
      const fw = maxX - minX;
      if (!Number.isFinite(fw) || fw < 25) return false;
      const feather = Math.max(3, Math.round(fw * SETTINGS.faceFeatherRatio));
      const x0 = Math.max(0, Math.floor(minX - feather * 3));
      const y0 = Math.max(0, Math.floor(minY - feather * 3));
      const x1 = Math.min(imageWidth, Math.ceil(maxX + feather * 3));
      const y1 = Math.min(imageHeight, Math.ceil(maxY + feather * 3));
      const rw = Math.max(1, x1 - x0);
      const rh = Math.max(1, y1 - y0);
      if (rw < 2 || rh < 2) return false;

      toneCanvas.width = rw;
      toneCanvas.height = rh;
      faceMaskCanvas.width = rw;
      faceMaskCanvas.height = rh;
      toneContext.clearRect(0, 0, rw, rh);
      toneContext.filter = `brightness(${SETTINGS.toneBrightness}) contrast(${SETTINGS.toneContrast}) saturate(${SETTINGS.toneSaturation})`;
      toneContext.drawImage(source, x0, y0, rw, rh, 0, 0, rw, rh);
      toneContext.filter = 'none';

      maskContext.clearRect(0, 0, rw, rh);
      maskContext.fillStyle = '#fff';
      maskContext.filter = `blur(${feather}px)`;
      maskContext.beginPath();
      maskContext.moveTo(pts[0].x - x0, pts[0].y - y0);
      for (let i = 1; i < pts.length; i++) {
        maskContext.lineTo(pts[i].x - x0, pts[i].y - y0);
      }
      maskContext.closePath();
      maskContext.fill();
      maskContext.filter = 'none';

      toneContext.save();
      toneContext.globalCompositeOperation = 'destination-in';
      toneContext.drawImage(faceMaskCanvas, 0, 0);
      toneContext.restore();
      context.drawImage(toneCanvas, x0, y0);
      return true;
    }

    // 선택된 효과를 같은 순서와 좌표로 카메라 미리보기와 저장 사진에 적용합니다.
    function drawSelected(context, face, width, height, source, timestamp) {
      const animationTime = Number.isFinite(timestamp) ? timestamp : performance.now();
      if (toneEnabled) applyFaceTone(context, source, face, width, height);
      if (enabledFilters.blush) drawBlush(context, face, width, height);
      if (enabledFilters.sparkle) drawSparkle(context, face, width, height);
      if (enabledFilters.whiskers) drawWhiskers(context, face, width, height);
      if (enabledFilters.nose) drawNose(context, face, width, height);
      if (enabledFilters.heartPop) drawHeartPop(context, face, width, height);
      if (enabledFilters.catEars) drawEars(context, face, width, height);
      if (enabledFilters.bubblegum) {
        drawBubblegum(context, face, width, height, animationTime);
      }
      if (enabledFilters.party) {
        drawPartyHeadphones(context, face, width, height, animationTime);
      }
    }

    // object-fit: cover와 셀카 좌우 반전을 영상 요소의 실제 크기에 맞춰 계산합니다.
    function getPreviewTransform(stageBounds, videoBounds, imageWidth, imageHeight) {
      if (videoBounds.width <= 0 || videoBounds.height <= 0
          || imageWidth <= 0 || imageHeight <= 0) return null;
      const scale = Math.max(videoBounds.width / imageWidth, videoBounds.height / imageHeight);
      const cropX = (videoBounds.width - imageWidth * scale) / 2;
      const cropY = (videoBounds.height - imageHeight * scale) / 2;
      return {
        scale: scale,
        offsetX: videoBounds.left - stageBounds.left + videoBounds.width - cropX,
        offsetY: videoBounds.top - stageBounds.top + cropY
      };
    }

    // 지정한 영상 좌표에 화면 크기가 일정한 테두리 점을 그립니다.
    function drawLandmarkPoint(context, x, y, color, radius, scale) {
      if (!Number.isFinite(x) || !Number.isFinite(y)) return;
      context.beginPath();
      context.arc(x, y, radius / scale, 0, Math.PI * 2);
      context.fillStyle = color;
      context.fill();
      context.lineWidth = 2 / scale;
      context.strokeStyle = '#fff';
      context.stroke();
    }

    // 눈·코·입 랜드마크와 안경 중심을 미리보기 전용 점으로 표시합니다.
    function drawLandmarkDiagnostics(context, face, imageWidth, imageHeight, scale) {
      const outerLeftEye = face[33], innerLeftEye = face[133];
      const innerRightEye = face[362], outerRightEye = face[263];
      const nose = face[1], mouthTop = face[13], mouthBottom = face[14];
      const cornerRadius = 3.5, pointRadius = 5.5;

      context.save();
      [outerLeftEye, innerLeftEye, innerRightEye, outerRightEye].forEach(point => {
        if (point) {
          drawLandmarkPoint(
            context, point.x * imageWidth, point.y * imageHeight,
            '#76d7ff', cornerRadius, scale
          );
        }
      });

      if (outerLeftEye && innerLeftEye) {
        drawLandmarkPoint(
          context,
          (outerLeftEye.x + innerLeftEye.x) * imageWidth / 2,
          (outerLeftEye.y + innerLeftEye.y) * imageHeight / 2,
          '#ffd740', pointRadius, scale
        );
      }
      if (innerRightEye && outerRightEye) {
        drawLandmarkPoint(
          context,
          (innerRightEye.x + outerRightEye.x) * imageWidth / 2,
          (innerRightEye.y + outerRightEye.y) * imageHeight / 2,
          '#ffd740', pointRadius, scale
        );
      }
      if (outerLeftEye && outerRightEye) {
        drawLandmarkPoint(
          context,
          (outerLeftEye.x + outerRightEye.x) * imageWidth / 2,
          (outerLeftEye.y + outerRightEye.y) * imageHeight / 2,
          '#fff', 3.5, scale
        );
      }
      if (nose) {
        drawLandmarkPoint(
          context, nose.x * imageWidth, nose.y * imageHeight,
          '#00e5ff', pointRadius, scale
        );
      }
      if (mouthTop && mouthBottom) {
        drawLandmarkPoint(
          context,
          (mouthTop.x + mouthBottom.x) * imageWidth / 2,
          (mouthTop.y + mouthBottom.y) * imageHeight / 2,
          '#ff4081', pointRadius, scale
        );
      }
      context.restore();
    }

    // 추적한 얼굴 위치에 맞춰 미리보기 AR 장식을 다시 그립니다.
    function paintPreview() {
      if (!videoActive()) return;
      const stageBounds = stage.getBoundingClientRect();
      const videoBounds = video.getBoundingClientRect();
      const width = stageBounds.width;
      const height = stageBounds.height;
      if (width <= 0 || height <= 0) return;
      const dpr = Math.min(window.devicePixelRatio || 1, 2);
      const w = Math.round(width * dpr);
      const h = Math.round(height * dpr);
      if (overlay.width !== w || overlay.height !== h) {
        overlay.width = w;
        overlay.height = h;
      }
      const context = overlay.getContext('2d');
      if (!context) return;
      context.setTransform(dpr, 0, 0, dpr, 0, 0);
      context.clearRect(0, 0, width, height);
      if (!latestFace) return;
      const imageW = video.videoWidth;
      const imageH = video.videoHeight;
      const transform = getPreviewTransform(stageBounds, videoBounds, imageW, imageH);
      if (!transform) return;
      context.save();
      context.translate(transform.offsetX, transform.offsetY);
      context.scale(-transform.scale, transform.scale);
      drawSelected(context, latestFace, imageW, imageH, video, performance.now());
      if (DEBUG_LANDMARKS) {
        drawLandmarkDiagnostics(context, latestFace, imageW, imageH, transform.scale);
      }
      context.restore();
    }

    // 일정한 간격으로 얼굴을 추적하고 화면 효과를 갱신합니다.
    function trackingLoop(timestamp) {
      if (!anyEnabled() || !video.srcObject) {
        stopTracking();
        return;
      }
      if (videoActive() && timestamp - lastDetectionAt >= SETTINGS.detectionInterval) {
        lastDetectionAt = timestamp;
        try {
          latestFace = detectFace();
        } catch (error) {
          console.error('[고영희 AR] 얼굴 추적 오류:', error);
          latestFace = null;
          AR_FILTERS.forEach(filter => {
            enabledFilters[filter.key] = false;
          });
          toneEnabled = false;
          updateButtons();
          updateStatus('얼굴 추적 오류 · OFF 후 다시 시도');
          stopTracking();
          return;
        }
        const trackingMessage = latestFace
          ? '얼굴 추적 중'
          : '얼굴을 카메라 중앙에 맞춰 주세요';
        updateStatus(DEBUG_LANDMARKS
          ? trackingMessage + ' · 눈 중심 노랑 / 안경 중심 흰색 / 코 하늘색 / 입 분홍'
          : trackingMessage);
        paintPreview(); // 얼굴 위치와 장식을 같은 추적 주기로 갱신합니다.
      }
      raf = requestAnimationFrame(trackingLoop);
    }

    // 카메라와 모델이 준비됐을 때 얼굴 추적 반복을 시작합니다.
    function startTracking() {
      if (!anyEnabled() || !detector || !video.srcObject || raf !== null) return;
      raf = requestAnimationFrame(trackingLoop);
    }

    // 선택한 AR 스티커나 뽀샤시 보정을 켜거나 끕니다.
    async function toggleFilter(which) {
      const isTone = which === 'tone';
      const current = isTone ? toneEnabled : enabledFilters[which];
      if (current) {
        if (isTone) toneEnabled = false;
        else enabledFilters[which] = false;
        updateButtons();
        if (!anyEnabled()) {
          stopTracking();
          updateStatus('기본 촬영');
        } else {
          paintPreview();
        }
        return;
      }

      const selectedButton = isTone ? toneButton : filterButtons[which];
      selectedButton.disabled = true;
      updateStatus('얼굴 추적 모델 불러오는 중…');
      try {
        if (!isTone) await filterGraphics[which].decode();
        await loadDetector();
        if (isTone) toneEnabled = true;
        else enabledFilters[which] = true;
        updateButtons();
        updateStatus(videoActive() ? '얼굴 추적 중' : '준비 완료 · 촬영 시작을 눌러 주세요');
        startTracking();
        paintPreview();
      } catch (error) {
        console.error('[고영희 AR] 초기화 실패:', error);
        updateButtons();
        const filter = AR_FILTERS.find(item => item.key === which);
        updateStatus((filter ? filter.label : '고영희씨 뽀샤시')
          + ' 준비 실패 · 이미지와 인터넷 연결을 확인해 주세요');
      } finally {
        selectedButton.disabled = false;
      }
    }

    AR_FILTERS.forEach(filter => {
      filterButtons[filter.key].addEventListener('click', () => toggleFilter(filter.key));
    });
    toneButton.addEventListener('click', () => toggleFilter('tone'));

    const originalStartCamera = window.startCamera;
    const originalStopCamera = window.stopCamera;
    const originalCaptureShot = window.captureShot;

    // 기존 카메라 및 저장 흐름을 그대로 사용합니다.
    window.startCamera = async function (...args) {
      const stream = await originalStartCamera.apply(this, args);
      startTracking();
      return stream;
    };
    window.stopCamera = function (...args) {
      stopTracking();
      return originalStopCamera.apply(this, args);
    };
    window.captureShot = async function (...args) {
      const shot = await originalCaptureShot.apply(this, args);
      if (!anyEnabled() || !shot || typeof shot.getContext !== 'function') return shot;
      if (!detector) {
        throw new Error('얼굴 추적기가 준비되지 않아 AR 사진을 만들지 못했어요.');
      }
      try {
        const freshFace = detectFace();
        latestFace = freshFace;
        if (freshFace) {
          const context = shot.getContext('2d');
          if (context) {
            drawSelected(context, freshFace, shot.width, shot.height, shot, performance.now());
          } else {
            throw new Error('촬영 사진에 AR 필터를 그릴 수 없습니다.');
          }
        }
      } catch (error) {
        console.error('[고영희 AR] 촬영 사진 AR 적용 실패:', error);
        throw new Error('촬영 사진에 AR 필터를 적용하지 못했어요. 다시 촬영해 주세요.');
      }
      return shot;
    };

    window.addEventListener('pagehide', stopTracking);
    updateButtons();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }
})();
