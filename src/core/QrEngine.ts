import qrcode from 'qrcode-generator';
import jsQR from 'jsqr';

export type QrErrorCorrectionLevel = 'L' | 'M' | 'Q' | 'H';

export type CameraAvailability = 'available' | 'no_secure_context' | 'unsupported';

export type CameraErrorCode =
  | 'NO_SECURE_CONTEXT'
  | 'NO_CAMERA'
  | 'PERMISSION_DENIED'
  | 'UNKNOWN';

const QR_ALPHANUMERIC_RE = /^[0-9A-Z $%*+\-./:]+$/;

export interface QrMatrix {
  moduleCount: number;
  isDark: (row: number, col: number) => boolean;
}

export function createQrMatrix(
  text: string,
  ecLevel: QrErrorCorrectionLevel = 'L'
): QrMatrix {
  const qr = qrcode(0, ecLevel);
  const mode = QR_ALPHANUMERIC_RE.test(text) ? 'Alphanumeric' : 'Byte';
  qr.addData(text, mode);
  qr.make();
  const count = qr.getModuleCount();
  return {
    moduleCount: count,
    isDark: (r: number, c: number) => qr.isDark(r, c),
  };
}

export function renderQrToCanvas(
  canvas: HTMLCanvasElement,
  text: string,
  opts?: { size?: number; ecLevel?: QrErrorCorrectionLevel }
): void {
  const targetCssSize = opts?.size ?? 260;
  const ecLevel = opts?.ecLevel ?? 'L';
  const matrix = createQrMatrix(text, ecLevel);
  const quietModules = 4;
  const totalModules = matrix.moduleCount + quietModules * 2;

  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 1, 2) : 1;
  const targetPx = Math.round(targetCssSize * dpr);
  const modulePx = Math.max(2, Math.floor(targetPx / totalModules));
  const canvasPx = totalModules * modulePx;

  canvas.width = canvasPx;
  canvas.height = canvasPx;
  canvas.style.width = `${targetCssSize}px`;
  canvas.style.height = `${targetCssSize}px`;

  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  ctx.imageSmoothingEnabled = false;
  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, canvasPx, canvasPx);

  ctx.fillStyle = '#000000';
  for (let r = 0; r < matrix.moduleCount; r++) {
    for (let c = 0; c < matrix.moduleCount; c++) {
      if (matrix.isDark(r, c)) {
        ctx.fillRect(
          (c + quietModules) * modulePx,
          (r + quietModules) * modulePx,
          modulePx,
          modulePx
        );
      }
    }
  }
}

export function decodeQrFromImageData(
  data: Uint8ClampedArray,
  width: number,
  height: number,
  tryInverted: boolean = false
): string | null {
  const result = jsQR(data, width, height, {
    inversionAttempts: tryInverted ? 'attemptBoth' : 'dontInvert',
  });
  return result?.data ?? null;
}

function drawRegionAndDecode(
  img: HTMLImageElement,
  sx: number,
  sy: number,
  sw: number,
  sh: number,
  maxSide: number
): string | null {
  const scale = Math.min(1, maxSide / Math.max(sw, sh));
  const dw = Math.max(1, Math.round(sw * scale));
  const dh = Math.max(1, Math.round(sh * scale));

  const canvas = document.createElement('canvas');
  canvas.width = dw;
  canvas.height = dh;
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (!ctx) return null;

  ctx.fillStyle = '#ffffff';
  ctx.fillRect(0, 0, dw, dh);
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, dw, dh);

  const imageData = ctx.getImageData(0, 0, dw, dh);
  return decodeQrFromImageData(imageData.data, dw, dh, true);
}

export async function decodeQrFromImageFile(file: Blob): Promise<string | null> {
  const url = URL.createObjectURL(file);
  try {
    const img = await new Promise<HTMLImageElement>((resolve, reject) => {
      const image = new Image();
      image.onload = () => resolve(image);
      image.onerror = () => reject(new Error('No se pudo cargar la imagen'));
      image.src = url;
    });

    const w = img.naturalWidth || img.width;
    const h = img.naturalHeight || img.height;
    if (!w || !h) return null;

    // Pass 1: up to 1200px
    const pass1 = drawRegionAndDecode(img, 0, 0, w, h, 1200);
    if (pass1) return pass1;

    // Pass 2: downscaled to 700px (helps noisy high-res phone photos)
    if (Math.max(w, h) > 800) {
      const pass2 = drawRegionAndDecode(img, 0, 0, w, h, 700);
      if (pass2) return pass2;
    }

    // Pass 3: center 70% crop
    const cw = Math.round(w * 0.7);
    const ch = Math.round(h * 0.7);
    const cx = Math.round((w - cw) / 2);
    const cy = Math.round((h - ch) / 2);
    const pass3 = drawRegionAndDecode(img, cx, cy, cw, ch, 900);
    if (pass3) return pass3;

    return null;
  } finally {
    URL.revokeObjectURL(url);
  }
}

interface NativeBarcodeDetector {
  detect(source: ImageBitmapSource): Promise<Array<{ rawValue?: string }>>;
}

let cachedBarcodeDetectorPromise: Promise<NativeBarcodeDetector | null> | null = null;

function getNativeQrDetector(): Promise<NativeBarcodeDetector | null> {
  if (cachedBarcodeDetectorPromise) return cachedBarcodeDetectorPromise;
  const DetectorCtor = (window as unknown as {
    BarcodeDetector?: {
      new (opts?: { formats?: string[] }): NativeBarcodeDetector;
      getSupportedFormats?: () => Promise<string[]>;
    };
  }).BarcodeDetector;

  if (!DetectorCtor) {
    cachedBarcodeDetectorPromise = Promise.resolve(null);
    return cachedBarcodeDetectorPromise;
  }

  cachedBarcodeDetectorPromise = (async () => {
    try {
      if (typeof DetectorCtor.getSupportedFormats === 'function') {
        const formats = await DetectorCtor.getSupportedFormats();
        if (!formats.includes('qr_code')) return null;
      }
      return new DetectorCtor({ formats: ['qr_code'] });
    } catch {
      return null;
    }
  })();
  return cachedBarcodeDetectorPromise;
}

export class QrCameraScanner {
  private stream: MediaStream | null = null;
  private videoEl: HTMLVideoElement | null = null;
  private rafId: number | null = null;
  private running = false;
  private facingMode: 'environment' | 'user' = 'environment';
  private offscreenCanvas: HTMLCanvasElement | null = null;
  private offscreenCtx: CanvasRenderingContext2D | null = null;
  private lastScanTime = 0;
  private scanningFrame = false;
  private onCodeCb: ((text: string) => void) | null = null;
  private onErrorCb: ((code: CameraErrorCode, detail?: string) => void) | null = null;

  public static getCameraAvailability(): CameraAvailability {
    if (typeof window === 'undefined' || typeof navigator === 'undefined') {
      return 'unsupported';
    }
    if (!navigator.mediaDevices || typeof navigator.mediaDevices.getUserMedia !== 'function') {
      return window.isSecureContext ? 'unsupported' : 'no_secure_context';
    }
    return 'available';
  }

  public getFacingMode(): 'environment' | 'user' {
    return this.facingMode;
  }

  public async start(
    videoEl: HTMLVideoElement,
    onCode: (text: string) => void,
    onError: (code: CameraErrorCode, detail?: string) => void
  ): Promise<void> {
    this.stop();
    this.videoEl = videoEl;
    this.onCodeCb = onCode;
    this.onErrorCb = onError;

    const availability = QrCameraScanner.getCameraAvailability();
    if (availability === 'no_secure_context') {
      onError('NO_SECURE_CONTEXT');
      return;
    }
    if (availability === 'unsupported') {
      onError('NO_CAMERA');
      return;
    }

    this.running = true;

    try {
      const stream = await navigator.mediaDevices.getUserMedia({
        video: {
          facingMode: { ideal: this.facingMode },
          width: { ideal: 1280 },
          height: { ideal: 720 },
        },
        audio: false,
      });

      if (!this.running) {
        stream.getTracks().forEach((t) => t.stop());
        return;
      }

      this.stream = stream;
      videoEl.srcObject = stream;
      videoEl.setAttribute('playsinline', 'true');
      videoEl.muted = true;
      await videoEl.play();

      if (!this.running) {
        this.stop();
        return;
      }

      this.scheduleNextTick();
    } catch (err) {
      this.running = false;
      const name = err instanceof Error ? err.name : '';
      const message = err instanceof Error ? err.message : String(err);
      if (name === 'NotAllowedError' || name === 'PermissionDeniedError' || name === 'SecurityError') {
        onError('PERMISSION_DENIED', message);
      } else if (
        name === 'NotFoundError' ||
        name === 'DevicesNotFoundError' ||
        name === 'OverconstrainedError'
      ) {
        onError('NO_CAMERA', message);
      } else {
        onError('UNKNOWN', message);
      }
    }
  }

  public async toggleFacingMode(): Promise<void> {
    this.facingMode = this.facingMode === 'environment' ? 'user' : 'environment';
    if (this.videoEl && this.onCodeCb && this.onErrorCb) {
      await this.start(this.videoEl, this.onCodeCb, this.onErrorCb);
    }
  }

  public stop(): void {
    this.running = false;
    this.scanningFrame = false;
    if (this.rafId !== null) {
      cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    if (this.videoEl) {
      try {
        this.videoEl.pause();
      } catch {
        // Ignore pause error
      }
      this.videoEl.srcObject = null;
    }
  }

  private scheduleNextTick(): void {
    if (!this.running) return;
    this.rafId = requestAnimationFrame((ts) => {
      void this.tick(ts);
    });
  }

  private async tick(ts: number): Promise<void> {
    if (!this.running || !this.videoEl) return;

    if (!this.scanningFrame && ts - this.lastScanTime >= 80) {
      this.lastScanTime = ts;
      const video = this.videoEl;
      if (video.readyState >= HTMLMediaElement.HAVE_CURRENT_DATA && video.videoWidth > 0 && video.videoHeight > 0) {
        this.scanningFrame = true;
        try {
          const decoded = await this.scanVideoFrame(video);
          if (decoded && this.running && this.onCodeCb) {
            this.onCodeCb(decoded);
          }
        } catch {
          // Ignore single-frame decode error
        } finally {
          this.scanningFrame = false;
        }
      }
    }

    this.scheduleNextTick();
  }

  private async scanVideoFrame(video: HTMLVideoElement): Promise<string | null> {
    const vw = video.videoWidth;
    const vh = video.videoHeight;
    const scale = Math.min(1, 720 / Math.max(vw, vh));
    const dw = Math.max(1, Math.round(vw * scale));
    const dh = Math.max(1, Math.round(vh * scale));

    if (!this.offscreenCanvas) {
      this.offscreenCanvas = document.createElement('canvas');
      this.offscreenCtx = this.offscreenCanvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.offscreenCanvas || !this.offscreenCtx) return null;

    if (this.offscreenCanvas.width !== dw || this.offscreenCanvas.height !== dh) {
      this.offscreenCanvas.width = dw;
      this.offscreenCanvas.height = dh;
    }

    this.offscreenCtx.drawImage(video, 0, 0, dw, dh);

    const nativeDetector = await getNativeQrDetector();
    if (nativeDetector && this.running) {
      try {
        const barcodes = await nativeDetector.detect(this.offscreenCanvas);
        if (barcodes.length > 0 && barcodes[0].rawValue) {
          return barcodes[0].rawValue;
        }
      } catch {
        // Fall through to jsQR
      }
    }

    const imageData = this.offscreenCtx.getImageData(0, 0, dw, dh);
    return decodeQrFromImageData(imageData.data, dw, dh, false);
  }
}
