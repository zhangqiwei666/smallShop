/**
 * 手机 / 电脑摄像头扫码
 *
 * - 后置摄像头连续取帧 → 画到离屏 canvas → ZXing 解码一维条码（EAN-13 / Code128 等）与二维码
 * - 识别成功交给调用方 onDetect(text)；返回 false 表示不是本场景需要的码，继续扫描
 * - 需要 HTTPS 或 localhost（浏览器安全上下文限制），不满足时给出明确指引
 * - ZXing 浏览器构建（/vendor/zxing.min.js，Apache-2.0）按需懒加载，不扫码不下载
 */
import { openModal, escapeHtml } from './utils.js';
import { icon } from './icons.js';

const ZXING_SRC = '/vendor/zxing.min.js';
const JSR_SRC = '/vendor/jsqr.js';
let zxingPromise = null;
let jsqrPromise = null;

/**
 * 二维码兜底解码（jsQR）：ZXing 对极少数图案的二维码会检测失败，
 * 双解码器互为补充，保证顾客付款码 / 收款码都能稳定识别。
 */
function loadJsQR() {
  if (window.jsQR) return Promise.resolve(window.jsQR);
  if (!jsqrPromise) {
    jsqrPromise = new Promise((resolve) => {
      const script = document.createElement('script');
      script.src = JSR_SRC;
      script.async = true;
      script.onload = () => resolve(window.jsQR || null);
      script.onerror = () => { jsqrPromise = null; resolve(null); };
      document.head.appendChild(script);
    });
  }
  return jsqrPromise;
}

function loadZXing() {
  if (window.ZXing) return Promise.resolve(window.ZXing);
  if (!zxingPromise) {
    zxingPromise = new Promise((resolve, reject) => {
      const script = document.createElement('script');
      script.src = ZXING_SRC;
      script.async = true;
      script.onload = () => {
        if (window.ZXing) resolve(window.ZXing);
        else { zxingPromise = null; reject(new Error('扫码组件初始化失败')); }
      };
      script.onerror = () => {
        zxingPromise = null;
        reject(new Error('扫码组件加载失败，请检查网络后重试'));
      };
      document.head.appendChild(script);
    });
  }
  return zxingPromise;
}

// 商品条码以常见一维码为主，同时兼容二维码；付款码以 Code128 一维码为主
const PRODUCT_FORMATS = ['EAN_13', 'EAN_8', 'UPC_A', 'UPC_E', 'CODE_128', 'CODE_39', 'ITF', 'CODABAR', 'QR_CODE'];
const PAYCODE_FORMATS = ['CODE_128', 'CODE_39', 'EAN_13', 'QR_CODE', 'ITF'];

export function openCameraScanner(options = {}) {
  const settings = {
    title: '相机扫码',
    subtitle: '',
    mode: 'product',
    tip: '将条码 / 二维码放入取景框内，识别后自动完成操作，无需按键',
    onDetect: () => true,
    ...options,
  };

  let media = null;
  let stopped = false;
  let loopTimer = null;
  let facing = 'environment';
  let reader = null;
  let zxRef = null;
  let els = {};

  function stopStream() {
    if (media) {
      try { media.getTracks().forEach((track) => track.stop()); } catch (err) { /* ignore */ }
      media = null;
    }
    if (els.video) {
      try { els.video.srcObject = null; } catch (err) { /* ignore */ }
    }
  }

  function cleanup() {
    stopped = true;
    if (loopTimer) { clearTimeout(loopTimer); loopTimer = null; }
    stopStream();
  }

  function setBadge(text) {
    if (els.badge) els.badge.innerHTML = `${icon('camera', 13)}<span>${escapeHtml(text)}</span>`;
  }

  function showFatal(title, message, hintHtml = '') {
    stopStream();
    if (loopTimer) { clearTimeout(loopTimer); loopTimer = null; }
    if (els.flip) els.flip.hidden = true;
    if (!els.stage || !els.state) return;
    els.stage.hidden = true;
    els.state.hidden = false;
    els.state.innerHTML = `
      <div class="cam__state-icon">${icon('alert', 24)}</div>
      <b>${escapeHtml(title)}</b>
      <p>${escapeHtml(message)}</p>
      ${hintHtml ? `<p class="cam__state-hint">${hintHtml}</p>` : ''}`;
  }

  async function openCamera(overlay, close) {
    stopStream();
    setBadge('正在启动相机…');
    try {
      media = await navigator.mediaDevices.getUserMedia({
        audio: false,
        video: { facingMode: { ideal: facing }, width: { ideal: 1280 }, height: { ideal: 720 } },
      });
    } catch (err) {
      const name = err && err.name;
      let message = '无法打开摄像头，请重试';
      if (name === 'NotAllowedError' || name === 'SecurityError') {
        message = '未获得相机权限。请在浏览器地址栏旁的权限设置中允许使用相机后重试。';
      } else if (name === 'NotFoundError' || name === 'OverconstrainedError') {
        message = '没有检测到可用的摄像头。';
      } else if (name === 'NotReadableError') {
        message = '摄像头被其他应用占用，请关闭占用后重试。';
      }
      showFatal('无法打开相机', message);
      return;
    }
    if (stopped) { stopStream(); return; }

    const video = els.video;
    video.srcObject = media;
    try { await video.play(); } catch (err) { /* 部分浏览器需要用户手势，muted + autoplay 一般可直接播放 */ }
    els.stage.hidden = false;
    els.state.hidden = true;
    if (els.flip) els.flip.hidden = false;
    setBadge('请将条码对准取景框');

    const canvas = document.createElement('canvas');
    const ctx2d = canvas.getContext('2d', { willReadFrequently: true });

    const tick = () => {
      if (stopped) return;
      if (video.readyState >= 2 && video.videoWidth > 0) {
        const maxWidth = 760; // 限制解码分辨率，兼顾速度与识别率
        const scale = Math.min(1, maxWidth / video.videoWidth);
        const w = Math.round(video.videoWidth * scale);
        const h = Math.round(video.videoHeight * scale);
        if (canvas.width !== w || canvas.height !== h) {
          canvas.width = w;
          canvas.height = h;
        }
        ctx2d.drawImage(video, 0, 0, w, h);
        let text = '';
        let format = 0;
        try {
          const source = new zxRef.HTMLCanvasElementLuminanceSource(canvas);
          const bitmap = new zxRef.BinaryBitmap(new zxRef.HybridBinarizer(source));
          const result = reader.decodeWithState(bitmap);
          text = String(result.getText() || '').trim();
          format = result.getBarcodeFormat();
        } catch (err) {
          text = ''; // 未识别到码属于正常情况，继续下一帧
        } finally {
          try { reader.reset(); } catch (err) { /* ignore */ }
        }
        // ZXing 没识别到：用 jsQR 兜底再试一次（仅二维码）
        if (!text && window.jsQR) {
          try {
            const imageData = ctx2d.getImageData(0, 0, w, h);
            const hit = window.jsQR(imageData.data, w, h, { inversionAttempts: 'dontInvert' });
            if (hit && hit.data) {
              text = String(hit.data).trim();
              format = -1;
            }
          } catch (err) { /* ignore */ }
        }
        if (text) {
          let accepted = false;
          try { accepted = settings.onDetect(text, format) !== false; } catch (err) { accepted = false; }
          if (accepted) {
            try { if (navigator.vibrate) navigator.vibrate(40); } catch (err) { /* ignore */ }
            cleanup();
            close();
            return;
          }
          if (els.tip) els.tip.textContent = '识别到其他码，请对准商品条码 / 顾客付款码后重试';
        }
      }
      loopTimer = setTimeout(tick, 160);
    };
    tick();
  }

  function flipCamera(overlay, close) {
    if (!zxRef || stopped) return;
    facing = facing === 'environment' ? 'user' : 'environment';
    if (loopTimer) { clearTimeout(loopTimer); loopTimer = null; }
    stopStream();
    openCamera(overlay, close);
  }

  const bodyHtml = `
    <div class="cam">
      <div class="cam__stage" id="cam-stage">
        <video class="cam__video" id="cam-video" playsinline webkit-playsinline muted autoplay aria-label="相机取景"></video>
        <div class="cam__mask" aria-hidden="true">
          <div class="cam__frame">
            <i class="cam__corner cam__corner--tl"></i><i class="cam__corner cam__corner--tr"></i>
            <i class="cam__corner cam__corner--bl"></i><i class="cam__corner cam__corner--br"></i>
            <span class="cam__laser"></span>
          </div>
        </div>
        <div class="cam__badge" id="cam-badge">${icon('camera', 13)}<span>正在启动相机…</span></div>
        <button type="button" class="cam__flip" id="cam-flip" hidden>${icon('refresh', 14)}切换镜头</button>
      </div>
      <div class="cam__state" id="cam-state" hidden></div>
      <p class="cam__tip">${icon('info', 13)}<span id="cam-tip">${escapeHtml(settings.tip)}</span></p>
    </div>`;

  const modal = openModal({
    title: settings.title,
    subtitle: settings.subtitle,
    size: 'sm',
    className: 'camera-modal',
    content: bodyHtml,
    onClose: cleanup,
    onMount: ({ overlay, close }) => {
      els = {
        video: overlay.querySelector('#cam-video'),
        stage: overlay.querySelector('#cam-stage'),
        state: overlay.querySelector('#cam-state'),
        badge: overlay.querySelector('#cam-badge'),
        tip: overlay.querySelector('#cam-tip'),
        flip: overlay.querySelector('#cam-flip'),
      };
      overlay.addEventListener('click', (event) => {
        if (event.target.closest('#cam-flip')) flipCamera(overlay, close);
      });

      if (!window.isSecureContext || !navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) {
        showFatal(
          '需要 HTTPS 才能使用相机扫码',
          '当前页面不是安全环境（HTTPS 或 localhost），手机浏览器会禁止网页调用摄像头。',
          '解决办法：① 通过 <code>https://</code> 域名访问本系统（反向代理或 HTTPS_KEY / HTTPS_CERT，见 README 部署说明）；② 先返回用「手动输入条码」或连接蓝牙扫码枪。'
        );
        return;
      }

      setBadge('正在加载识别组件…');
      loadJsQR().catch(() => null); // 后台预加载二维码兜底解码器，不阻塞相机启动
      loadZXing().then((zx) => {
        if (stopped || !overlay.isConnected) return;
        zxRef = zx;
        const formatNames = settings.mode === 'paycode' ? PAYCODE_FORMATS : PRODUCT_FORMATS;
        const formats = formatNames.map((name) => zx.BarcodeFormat[name]).filter((v) => typeof v === 'number');
        reader = new zx.MultiFormatReader();
        const hints = new Map();
        hints.set(zx.DecodeHintType.POSSIBLE_FORMATS, formats);
        hints.set(zx.DecodeHintType.TRY_HARDER, true);
        reader.setHints(hints);
        openCamera(overlay, close);
      }).catch((err) => {
        if (stopped) return;
        showFatal('扫码组件加载失败', err.message || '请检查网络后重试');
      });
    },
  });
  return modal;
}
