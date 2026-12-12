import {
  assembleAnimatedFrames,
  decodeCircuitFromCompressedBytes,
  encodeCircuitForTransfer,
  parseTransferText,
  type CircuitPayloadData,
  type EncodedTransferBundle,
} from '../core/CircuitCodec';
import {
  decodeQrFromImageFile,
  QrCameraScanner,
  renderQrToCanvas,
  type CameraErrorCode,
} from '../core/QrEngine';
import {
  openReceiveRelaySession,
  sendViaRelay,
  type ReceiveRelaySession,
} from '../core/TransferRelay';
import { t } from '../core/i18n';

export interface TransferControllerCallbacks {
  getCircuitData: () => CircuitPayloadData;
  applyReceivedCircuit: (data: CircuitPayloadData) => void;
  undoLastReceive: () => boolean;
}

type ReceiveTab = 'camera' | 'relay' | 'manual';

export class TransferModalController {
  private callbacks: TransferControllerCallbacks;

  // Send modal elements
  private sendModal: HTMLElement | null = null;
  private btnSendClose: HTMLButtonElement | null = null;
  private sendQrView: HTMLElement | null = null;
  private sendScanView: HTMLElement | null = null;
  private sendMeta: HTMLElement | null = null;
  private sendEmpty: HTMLElement | null = null;
  private sendQrWrap: HTMLElement | null = null;
  private sendCanvas: HTMLCanvasElement | null = null;
  private sendAnimControls: HTMLElement | null = null;
  private sendAnimBar: HTMLElement | null = null;
  private sendAnimLabel: HTMLElement | null = null;
  private btnSendAnimToggle: HTMLButtonElement | null = null;
  private sendHint: HTMLElement | null = null;
  private btnSendScanRelay: HTMLButtonElement | null = null;
  private btnSendCopyLink: HTMLButtonElement | null = null;
  private sendVideo: HTMLVideoElement | null = null;
  private btnSendSwitchCam: HTMLButtonElement | null = null;
  private sendScanStatus: HTMLElement | null = null;
  private btnSendBackQr: HTMLButtonElement | null = null;

  // Receive modal elements
  private rxModal: HTMLElement | null = null;
  private btnRxClose: HTMLButtonElement | null = null;
  private tabRxCamera: HTMLButtonElement | null = null;
  private tabRxRelay: HTMLButtonElement | null = null;
  private tabRxManual: HTMLButtonElement | null = null;
  private panelRxCamera: HTMLElement | null = null;
  private panelRxRelay: HTMLElement | null = null;
  private panelRxManual: HTMLElement | null = null;
  private rxCamWrap: HTMLElement | null = null;
  private rxVideo: HTMLVideoElement | null = null;
  private btnRxSwitchCam: HTMLButtonElement | null = null;
  private rxFrameProgress: HTMLElement | null = null;
  private rxFrameBar: HTMLElement | null = null;
  private rxFrameLabel: HTMLElement | null = null;
  private rxCamStatus: HTMLElement | null = null;
  private rxCamFallback: HTMLElement | null = null;
  private btnRxJumpRelay: HTMLButtonElement | null = null;
  private btnRxJumpManual: HTMLButtonElement | null = null;
  private rxRelayStatus: HTMLElement | null = null;
  private rxRelayCanvas: HTMLCanvasElement | null = null;
  private rxRelayActions: HTMLElement | null = null;
  private btnRxRelayRetry: HTMLButtonElement | null = null;
  private rxDropzone: HTMLElement | null = null;
  private rxImageInput: HTMLInputElement | null = null;
  private rxCodeInput: HTMLTextAreaElement | null = null;
  private rxManualStatus: HTMLElement | null = null;
  private btnRxCodeLoad: HTMLButtonElement | null = null;

  // Toast elements
  private toastEl: HTMLElement | null = null;
  private toastMsgEl: HTMLElement | null = null;
  private toastUndoBtn: HTMLButtonElement | null = null;
  private toastCloseBtn: HTMLButtonElement | null = null;
  private toastTimer: number | null = null;

  // Active runtime state
  private currentBundle: EncodedTransferBundle | null = null;
  private animIntervalId: number | null = null;
  private animIndex = 0;
  private animPaused = false;
  private isSendingRelay = false;
  private sendOpenSeq = 0;

  private sendScanner = new QrCameraScanner();
  private rxScanner = new QrCameraScanner();
  private relaySession: ReceiveRelaySession | null = null;
  private activeRxTab: ReceiveTab = 'camera';

  // Animated QR receive buffer
  private rxFrameSid: string | null = null;
  private rxFrameTotal = 0;
  private rxFrames = new Map<number, string>();
  private isAssemblingFrames = false;

  private boundKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') {
      this.closeAll();
    }
  };

  private boundPaste = (e: ClipboardEvent) => {
    void this.handleDocumentPaste(e);
  };

  constructor(callbacks: TransferControllerCallbacks) {
    this.callbacks = callbacks;
    this.initDomElements();
    this.setupEvents();
  }

  private initDomElements() {
    this.sendModal = document.getElementById('transfer-send-modal');
    this.btnSendClose = document.getElementById('btn-transfer-send-close') as HTMLButtonElement | null;
    this.sendQrView = document.getElementById('transfer-send-qr-view');
    this.sendScanView = document.getElementById('transfer-send-scan-view');
    this.sendMeta = document.getElementById('transfer-send-meta');
    this.sendEmpty = document.getElementById('transfer-send-empty');
    this.sendQrWrap = document.getElementById('transfer-send-qr-wrap');
    this.sendCanvas = document.getElementById('transfer-send-canvas') as HTMLCanvasElement | null;
    this.sendAnimControls = document.getElementById('transfer-send-anim-controls');
    this.sendAnimBar = document.getElementById('transfer-send-anim-bar');
    this.sendAnimLabel = document.getElementById('transfer-send-anim-label');
    this.btnSendAnimToggle = document.getElementById('btn-send-anim-toggle') as HTMLButtonElement | null;
    this.sendHint = document.getElementById('transfer-send-hint');
    this.btnSendScanRelay = document.getElementById('btn-send-scan-relay') as HTMLButtonElement | null;
    this.btnSendCopyLink = document.getElementById('btn-send-copy-link') as HTMLButtonElement | null;
    this.sendVideo = document.getElementById('transfer-send-video') as HTMLVideoElement | null;
    this.btnSendSwitchCam = document.getElementById('btn-send-switch-cam') as HTMLButtonElement | null;
    this.sendScanStatus = document.getElementById('transfer-send-scan-status');
    this.btnSendBackQr = document.getElementById('btn-send-back-qr') as HTMLButtonElement | null;

    this.rxModal = document.getElementById('transfer-receive-modal');
    this.btnRxClose = document.getElementById('btn-transfer-rx-close') as HTMLButtonElement | null;
    this.tabRxCamera = document.getElementById('tab-rx-camera') as HTMLButtonElement | null;
    this.tabRxRelay = document.getElementById('tab-rx-relay') as HTMLButtonElement | null;
    this.tabRxManual = document.getElementById('tab-rx-manual') as HTMLButtonElement | null;
    this.panelRxCamera = document.getElementById('panel-rx-camera');
    this.panelRxRelay = document.getElementById('panel-rx-relay');
    this.panelRxManual = document.getElementById('panel-rx-manual');
    this.rxCamWrap = document.getElementById('transfer-rx-cam-wrap');
    this.rxVideo = document.getElementById('transfer-rx-video') as HTMLVideoElement | null;
    this.btnRxSwitchCam = document.getElementById('btn-rx-switch-cam') as HTMLButtonElement | null;
    this.rxFrameProgress = document.getElementById('transfer-rx-frame-progress');
    this.rxFrameBar = document.getElementById('transfer-rx-frame-bar');
    this.rxFrameLabel = document.getElementById('transfer-rx-frame-label');
    this.rxCamStatus = document.getElementById('transfer-rx-cam-status');
    this.rxCamFallback = document.getElementById('transfer-rx-cam-fallback');
    this.btnRxJumpRelay = document.getElementById('btn-rx-jump-relay') as HTMLButtonElement | null;
    this.btnRxJumpManual = document.getElementById('btn-rx-jump-manual') as HTMLButtonElement | null;
    this.rxRelayStatus = document.getElementById('transfer-rx-relay-status');
    this.rxRelayCanvas = document.getElementById('transfer-rx-relay-canvas') as HTMLCanvasElement | null;
    this.rxRelayActions = document.getElementById('transfer-rx-relay-actions');
    this.btnRxRelayRetry = document.getElementById('btn-rx-relay-retry') as HTMLButtonElement | null;
    this.rxDropzone = document.getElementById('transfer-rx-dropzone');
    this.rxImageInput = document.getElementById('transfer-rx-image-input') as HTMLInputElement | null;
    this.rxCodeInput = document.getElementById('transfer-rx-code-input') as HTMLTextAreaElement | null;
    this.rxManualStatus = document.getElementById('transfer-rx-manual-status');
    this.btnRxCodeLoad = document.getElementById('btn-rx-code-load') as HTMLButtonElement | null;

    this.toastEl = document.getElementById('opensimu-toast');
    this.toastMsgEl = document.getElementById('opensimu-toast-msg');
    this.toastUndoBtn = document.getElementById('opensimu-toast-undo') as HTMLButtonElement | null;
    this.toastCloseBtn = document.getElementById('opensimu-toast-close') as HTMLButtonElement | null;
  }

  private setupEvents() {
    this.btnSendClose?.addEventListener('click', () => this.closeAll());
    this.sendModal?.addEventListener('click', (e) => {
      if (e.target === this.sendModal) this.closeAll();
    });

    this.btnRxClose?.addEventListener('click', () => this.closeAll());
    this.rxModal?.addEventListener('click', (e) => {
      if (e.target === this.rxModal) this.closeAll();
    });

    this.btnSendAnimToggle?.addEventListener('click', () => {
      this.animPaused = !this.animPaused;
      if (this.btnSendAnimToggle) {
        this.btnSendAnimToggle.textContent = this.animPaused
          ? t('transfer.resume', undefined, '▶ Reanudar')
          : t('transfer.pause', undefined, '⏸ Pausar');
      }
    });

    this.btnSendCopyLink?.addEventListener('click', () => {
      void this.copyShareLink();
    });

    this.btnSendScanRelay?.addEventListener('click', () => {
      this.enterSendRelayScanner();
    });

    this.btnSendBackQr?.addEventListener('click', () => {
      this.sendScanner.stop();
      this.isSendingRelay = false;
      if (this.sendScanView) this.sendScanView.style.display = 'none';
      if (this.sendQrView) this.sendQrView.style.display = 'flex';
    });

    this.btnSendSwitchCam?.addEventListener('click', () => {
      void this.sendScanner.toggleFacingMode();
    });

    // Receive tabs
    this.tabRxCamera?.addEventListener('click', () => this.activateReceiveTab('camera'));
    this.tabRxRelay?.addEventListener('click', () => this.activateReceiveTab('relay'));
    this.tabRxManual?.addEventListener('click', () => this.activateReceiveTab('manual'));

    this.btnRxSwitchCam?.addEventListener('click', () => {
      void this.rxScanner.toggleFacingMode();
    });

    this.btnRxJumpRelay?.addEventListener('click', () => this.activateReceiveTab('relay'));
    this.btnRxJumpManual?.addEventListener('click', () => this.activateReceiveTab('manual'));
    this.btnRxRelayRetry?.addEventListener('click', () => this.startReceiveRelay());

    // Image upload + drag-and-drop
    this.rxDropzone?.addEventListener('click', () => {
      this.rxImageInput?.click();
    });
    this.rxDropzone?.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' || e.key === ' ') {
        e.preventDefault();
        this.rxImageInput?.click();
      }
    });
    this.rxDropzone?.addEventListener('dragover', (e) => {
      e.preventDefault();
      this.rxDropzone?.classList.add('dragover');
    });
    this.rxDropzone?.addEventListener('dragleave', () => {
      this.rxDropzone?.classList.remove('dragover');
    });
    this.rxDropzone?.addEventListener('drop', (e) => {
      e.preventDefault();
      this.rxDropzone?.classList.remove('dragover');
      const file = e.dataTransfer?.files?.[0];
      if (file) void this.handleImageFile(file);
    });
    this.rxImageInput?.addEventListener('change', () => {
      const file = this.rxImageInput?.files?.[0];
      if (file) void this.handleImageFile(file);
      if (this.rxImageInput) this.rxImageInput.value = '';
    });

    // Manual text load
    this.btnRxCodeLoad?.addEventListener('click', () => {
      void this.handleManualCodeSubmit();
    });

    // Toast actions
    this.toastUndoBtn?.addEventListener('click', () => {
      this.hideToast();
      this.callbacks.undoLastReceive();
    });
    this.toastCloseBtn?.addEventListener('click', () => this.hideToast());
  }

  public isModalOpen(): boolean {
    return (
      (this.sendModal !== null && this.sendModal.style.display !== 'none') ||
      (this.rxModal !== null && this.rxModal.style.display !== 'none')
    );
  }

  public closeAll(): void {
    this.sendOpenSeq++;
    this.stopAnimatedQr();
    this.sendScanner.stop();
    this.rxScanner.stop();
    this.closeRelaySession();
    this.isSendingRelay = false;
    this.isAssemblingFrames = false;
    this.resetFrameBuffer();

    if (this.sendModal) this.sendModal.style.display = 'none';
    if (this.rxModal) this.rxModal.style.display = 'none';

    document.removeEventListener('keydown', this.boundKeyDown);
    document.removeEventListener('paste', this.boundPaste);
  }

  public async openSend(): Promise<void> {
    this.closeAll();
    const seq = ++this.sendOpenSeq;

    if (!this.sendModal) return;
    this.sendModal.style.display = 'flex';
    document.addEventListener('keydown', this.boundKeyDown);

    if (this.sendQrView) this.sendQrView.style.display = 'flex';
    if (this.sendScanView) this.sendScanView.style.display = 'none';

    const data = this.callbacks.getCircuitData();
    const isEmpty = data.components.length === 0 && data.wires.length === 0;

    if (isEmpty) {
      if (this.sendMeta) {
        this.sendMeta.textContent = '0 componentes';
        this.sendMeta.className = 'transfer-meta-pill';
      }
      if (this.sendEmpty) this.sendEmpty.style.display = 'block';
      if (this.sendQrWrap) this.sendQrWrap.style.display = 'none';
      if (this.sendAnimControls) this.sendAnimControls.style.display = 'none';
      if (this.sendHint) this.sendHint.style.display = 'none';
      if (this.btnSendScanRelay) this.btnSendScanRelay.disabled = true;
      if (this.btnSendCopyLink) this.btnSendCopyLink.disabled = true;
      this.currentBundle = null;
      return;
    }

    if (this.sendEmpty) this.sendEmpty.style.display = 'none';
    if (this.sendQrWrap) this.sendQrWrap.style.display = 'flex';
    if (this.sendHint) this.sendHint.style.display = 'block';
    if (this.btnSendScanRelay) this.btnSendScanRelay.disabled = false;
    if (this.btnSendCopyLink) {
      this.btnSendCopyLink.disabled = false;
      this.btnSendCopyLink.textContent = t('transfer.copy_link', undefined, '🔗 Copiar enlace');
    }
    if (this.sendMeta) {
      this.sendMeta.textContent = 'Generando QR...';
      this.sendMeta.className = 'transfer-meta-pill';
    }

    const bundle = await encodeCircuitForTransfer(data);
    if (seq !== this.sendOpenSeq || !this.sendModal || this.sendModal.style.display === 'none') {
      return;
    }
    this.currentBundle = bundle;

    const sizeBytes = bundle.compressedBytes.length;
    if (bundle.qrMode === 'animated') {
      if (this.sendMeta) {
        this.sendMeta.textContent = `QR animado (${bundle.qrFrames.length} partes) · Offline · ${sizeBytes} B`;
      }
      if (this.sendHint) {
        this.sendHint.textContent =
          'Circuito grande: apuntá con "Recibir" en el otro dispositivo hasta completar todas las partes.';
      }
      this.startAnimatedQr(bundle.qrFrames);
    } else {
      if (this.sendAnimControls) this.sendAnimControls.style.display = 'none';
      if (this.sendMeta) {
        this.sendMeta.textContent = `1 QR · Offline · ${sizeBytes} B`;
      }
      if (this.sendHint) {
        this.sendHint.textContent =
          bundle.qrMode === 'url'
            ? 'Escaneá este QR desde OpenSimu (Recibir) o con la cámara del celular.'
            : 'Escaneá este QR desde OpenSimu (Recibir) en el otro dispositivo.';
      }
      if (this.sendCanvas) {
        renderQrToCanvas(this.sendCanvas, bundle.qrFrames[0], { size: 260, ecLevel: 'L' });
      }
    }
  }

  private startAnimatedQr(frames: string[]) {
    this.stopAnimatedQr();
    this.animIndex = 0;
    this.animPaused = false;
    if (this.btnSendAnimToggle) {
      this.btnSendAnimToggle.textContent = t('transfer.pause', undefined, '⏸ Pausar');
    }
    if (this.sendAnimControls) this.sendAnimControls.style.display = 'flex';

    const drawFrame = () => {
      if (!this.sendCanvas || frames.length === 0) return;
      renderQrToCanvas(this.sendCanvas, frames[this.animIndex], { size: 260, ecLevel: 'L' });
      const pct = Math.round(((this.animIndex + 1) / frames.length) * 100);
      if (this.sendAnimBar) this.sendAnimBar.style.width = `${pct}%`;
      if (this.sendAnimLabel) {
        this.sendAnimLabel.textContent = `Parte ${this.animIndex + 1} / ${frames.length}`;
      }
    };

    drawFrame();
    this.animIntervalId = window.setInterval(() => {
      if (this.animPaused) return;
      this.animIndex = (this.animIndex + 1) % frames.length;
      drawFrame();
    }, 420);
  }

  private stopAnimatedQr() {
    if (this.animIntervalId !== null) {
      window.clearInterval(this.animIntervalId);
      this.animIntervalId = null;
    }
  }

  private async copyShareLink(): Promise<void> {
    if (!this.currentBundle || !this.btnSendCopyLink) return;
    const text = this.currentBundle.shareUrl;
    let copied = false;
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        copied = true;
      }
    } catch {
      copied = false;
    }
    if (!copied) {
      try {
        const ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        copied = document.execCommand('copy');
        document.body.removeChild(ta);
      } catch {
        copied = false;
      }
    }
    if (copied) {
      this.btnSendCopyLink.textContent = '✓ ¡Enlace copiado!';
      window.setTimeout(() => {
        if (this.btnSendCopyLink) {
          this.btnSendCopyLink.textContent = t('transfer.copy_link', undefined, '🔗 Copiar enlace');
        }
      }, 2000);
    }
  }

  private enterSendRelayScanner() {
    if (!this.currentBundle || !this.sendVideo) return;
    this.isSendingRelay = false;
    if (this.sendQrView) this.sendQrView.style.display = 'none';
    if (this.sendScanView) this.sendScanView.style.display = 'flex';
    this.setBoxStatus(
      this.sendScanStatus,
      'Apuntá al QR de "Recibir → Sin cámara" en la PC...',
      'neutral'
    );

    void this.sendScanner.start(
      this.sendVideo,
      (code) => {
        void this.handleSendScannerCode(code);
      },
      (errCode) => {
        this.setBoxStatus(this.sendScanStatus, this.describeCameraError(errCode), 'error');
      }
    );
  }

  private async handleSendScannerCode(rawCode: string): Promise<void> {
    if (this.isSendingRelay || !this.currentBundle) return;
    const parsed = await parseTransferText(rawCode);
    if (!parsed) return;

    if (parsed.kind !== 'relay') {
      this.setBoxStatus(
        this.sendScanStatus,
        'Ese QR contiene un circuito. Escaneá el QR generado por "Recibir → Sin cámara" en la PC.',
        'error'
      );
      return;
    }

    this.isSendingRelay = true;
    this.sendScanner.stop();
    this.setBoxStatus(this.sendScanStatus, '🔒 Cifrando y enviando circuito a la PC...', 'neutral');

    try {
      await sendViaRelay(parsed.topicId, parsed.keyB64Url, this.currentBundle.compressedBytes);
      this.setBoxStatus(this.sendScanStatus, '✅ ¡Circuito enviado a la PC!', 'success');
      window.setTimeout(() => {
        this.closeAll();
        this.showToast('Circuito enviado a la PC');
      }, 900);
    } catch (err) {
      const msg = err instanceof Error ? err.message : 'Error al enviar el circuito.';
      this.setBoxStatus(this.sendScanStatus, `❌ ${msg}`, 'error');
      this.isSendingRelay = false;
    }
  }

  public openReceive(): void {
    this.closeAll();
    if (!this.rxModal) return;

    this.rxModal.style.display = 'flex';
    document.addEventListener('keydown', this.boundKeyDown);
    document.addEventListener('paste', this.boundPaste);

    this.resetFrameBuffer();
    if (this.rxCodeInput) this.rxCodeInput.value = '';
    if (this.rxManualStatus) this.rxManualStatus.style.display = 'none';

    const avail = QrCameraScanner.getCameraAvailability();
    if (avail === 'available') {
      this.activateReceiveTab('camera');
    } else if (typeof navigator !== 'undefined' && navigator.onLine) {
      this.activateReceiveTab('relay');
    } else {
      this.activateReceiveTab('manual');
    }
  }

  private activateReceiveTab(tab: ReceiveTab) {
    this.activeRxTab = tab;
    this.tabRxCamera?.classList.toggle('active', tab === 'camera');
    this.tabRxRelay?.classList.toggle('active', tab === 'relay');
    this.tabRxManual?.classList.toggle('active', tab === 'manual');

    if (this.panelRxCamera) this.panelRxCamera.style.display = tab === 'camera' ? 'flex' : 'none';
    if (this.panelRxRelay) this.panelRxRelay.style.display = tab === 'relay' ? 'flex' : 'none';
    if (this.panelRxManual) this.panelRxManual.style.display = tab === 'manual' ? 'flex' : 'none';

    if (tab !== 'camera') {
      this.rxScanner.stop();
    }
    if (tab !== 'relay') {
      this.closeRelaySession();
    }

    if (tab === 'camera') {
      this.startReceiveCamera();
    } else if (tab === 'relay') {
      this.startReceiveRelay();
    }
  }

  private startReceiveCamera() {
    if (!this.rxVideo) return;
    if (this.rxCamWrap) this.rxCamWrap.style.display = 'block';
    if (this.rxCamFallback) this.rxCamFallback.style.display = 'none';
    this.setBoxStatus(
      this.rxCamStatus,
      'Apuntá al QR del otro dispositivo. Reemplazará el circuito actual (podrás deshacer).',
      'neutral'
    );

    void this.rxScanner.start(
      this.rxVideo,
      (code) => {
        void this.handleReceiveCameraCode(code);
      },
      (errCode) => {
        if (this.activeRxTab !== 'camera') return;
        if (errCode === 'NO_CAMERA') {
          if (typeof navigator !== 'undefined' && navigator.onLine) {
            this.activateReceiveTab('relay');
            return;
          }
          this.activateReceiveTab('manual');
          this.setBoxStatus(
            this.rxManualStatus,
            'No se detectó cámara. Podés soltar una foto del QR o pegar el enlace.',
            'neutral'
          );
          if (this.rxManualStatus) this.rxManualStatus.style.display = 'block';
          return;
        }
        if (this.rxCamWrap) this.rxCamWrap.style.display = 'none';
        if (this.rxCamFallback) this.rxCamFallback.style.display = 'flex';
        this.setBoxStatus(this.rxCamStatus, this.describeCameraError(errCode), 'error');
      }
    );
  }

  private async handleReceiveCameraCode(rawCode: string): Promise<void> {
    if (this.isAssemblingFrames) return;
    const parsed = await parseTransferText(rawCode);
    if (!parsed) return;

    if (parsed.kind === 'relay') {
      this.setBoxStatus(
        this.rxCamStatus,
        'Ese QR es para recibir en una PC sin cámara. Escanealo desde "Enviar → Escanear PC sin cámara".',
        'error'
      );
      return;
    }

    if (parsed.kind === 'circuit') {
      this.finishCircuitReceive(parsed.data);
      return;
    }

    if (parsed.kind === 'frame') {
      if (this.rxFrameSid !== parsed.sid || this.rxFrameTotal !== parsed.total) {
        this.rxFrameSid = parsed.sid;
        this.rxFrameTotal = parsed.total;
        this.rxFrames.clear();
      }
      if (!this.rxFrames.has(parsed.index)) {
        this.rxFrames.set(parsed.index, parsed.chunk);
      }

      const collected = this.rxFrames.size;
      const total = this.rxFrameTotal;
      if (this.rxFrameProgress) this.rxFrameProgress.style.display = 'flex';
      const pct = Math.round((collected / total) * 100);
      if (this.rxFrameBar) this.rxFrameBar.style.width = `${pct}%`;
      if (this.rxFrameLabel) {
        this.rxFrameLabel.textContent = `Recibiendo partes: ${collected} / ${total}`;
      }

      if (collected >= total) {
        this.isAssemblingFrames = true;
        try {
          const assembled = await assembleAnimatedFrames(this.rxFrames, total);
          this.finishCircuitReceive(assembled);
        } catch {
          this.resetFrameBuffer();
          this.setBoxStatus(
            this.rxCamStatus,
            'Error al reconstruir el QR animado. Intentá nuevamente.',
            'error'
          );
        } finally {
          this.isAssemblingFrames = false;
        }
      }
    }
  }

  private resetFrameBuffer() {
    this.rxFrameSid = null;
    this.rxFrameTotal = 0;
    this.rxFrames.clear();
    if (this.rxFrameProgress) this.rxFrameProgress.style.display = 'none';
    if (this.rxFrameBar) this.rxFrameBar.style.width = '0%';
  }

  private startReceiveRelay() {
    this.closeRelaySession();
    if (this.rxRelayActions) this.rxRelayActions.style.display = 'none';
    if (this.rxRelayStatus) {
      this.rxRelayStatus.textContent = 'Conectando canal cifrado...';
      this.rxRelayStatus.className = 'transfer-meta-pill';
    }

    const session = openReceiveRelaySession({
      onReady: () => {
        if (this.relaySession !== session) return;
        if (this.rxRelayStatus) {
          this.rxRelayStatus.textContent = '🟢 Esperando circuito...';
          this.rxRelayStatus.className = 'transfer-meta-pill success';
        }
      },
      onPayload: async (plainBytes) => {
        if (this.relaySession !== session) return;
        try {
          const data = await decodeCircuitFromCompressedBytes(plainBytes);
          this.finishCircuitReceive(data);
        } catch {
          if (this.rxRelayStatus) {
            this.rxRelayStatus.textContent = '❌ El circuito recibido está dañado.';
            this.rxRelayStatus.className = 'transfer-meta-pill error';
          }
          if (this.rxRelayActions) this.rxRelayActions.style.display = 'flex';
        }
      },
      onError: (msg) => {
        if (this.relaySession !== session) return;
        if (this.rxRelayStatus) {
          this.rxRelayStatus.textContent = `⚠️ ${msg}`;
          this.rxRelayStatus.className = 'transfer-meta-pill error';
        }
        if (this.rxRelayActions) this.rxRelayActions.style.display = 'flex';
      },
      onTimeout: () => {
        if (this.relaySession !== session) return;
        if (this.rxRelayStatus) {
          this.rxRelayStatus.textContent = '⏱️ Sesión expirada. Generá un nuevo QR.';
          this.rxRelayStatus.className = 'transfer-meta-pill error';
        }
        if (this.rxRelayActions) this.rxRelayActions.style.display = 'flex';
      },
    });

    this.relaySession = session;
    if (this.rxRelayCanvas) {
      renderQrToCanvas(this.rxRelayCanvas, session.qrPayload, { size: 240, ecLevel: 'M' });
    }
  }

  private closeRelaySession() {
    if (this.relaySession) {
      this.relaySession.close();
      this.relaySession = null;
    }
  }

  private async handleImageFile(file: Blob): Promise<void> {
    if (this.rxManualStatus) {
      this.rxManualStatus.style.display = 'block';
    }
    this.setBoxStatus(this.rxManualStatus, '🔍 Analizando imagen del QR...', 'neutral');

    try {
      const decodedText = await decodeQrFromImageFile(file);
      if (!decodedText) {
        this.setBoxStatus(
          this.rxManualStatus,
          'No se encontró un QR legible en esa imagen. Probá recortar o enfocar mejor el QR.',
          'error'
        );
        return;
      }
      await this.loadFromTextOrReport(decodedText);
    } catch {
      this.setBoxStatus(this.rxManualStatus, 'No se pudo leer ese archivo de imagen.', 'error');
    }
  }

  private async handleManualCodeSubmit(): Promise<void> {
    const raw = this.rxCodeInput?.value || '';
    if (!raw.trim()) {
      if (this.rxManualStatus) this.rxManualStatus.style.display = 'block';
      this.setBoxStatus(this.rxManualStatus, 'Pegá un enlace (#c=...), código OS1: o JSON primero.', 'error');
      return;
    }
    await this.loadFromTextOrReport(raw);
  }

  private async loadFromTextOrReport(rawText: string): Promise<void> {
    if (this.rxManualStatus) this.rxManualStatus.style.display = 'block';
    const parsed = await parseTransferText(rawText);
    if (!parsed) {
      this.setBoxStatus(
        this.rxManualStatus,
        'Formato no reconocido. Verificá que sea un QR, enlace o código de OpenSimu.',
        'error'
      );
      return;
    }
    if (parsed.kind === 'relay') {
      this.setBoxStatus(
        this.rxManualStatus,
        'Ese QR es para recibir en otra PC. Escanealo desde "Enviar → Escanear PC sin cámara".',
        'error'
      );
      return;
    }
    if (parsed.kind === 'frame') {
      this.setBoxStatus(
        this.rxManualStatus,
        `Este QR es solo una parte (${parsed.index}/${parsed.total}) de un QR animado; usá la cámara en vivo.`,
        'error'
      );
      return;
    }
    this.finishCircuitReceive(parsed.data);
  }

  private async handleDocumentPaste(e: ClipboardEvent): Promise<void> {
    if (!this.rxModal || this.rxModal.style.display === 'none') return;

    const items = e.clipboardData?.items;
    if (items) {
      for (const item of Array.from(items)) {
        if (item.type.startsWith('image/')) {
          const blob = item.getAsFile();
          if (blob) {
            e.preventDefault();
            this.activateReceiveTab('manual');
            await this.handleImageFile(blob);
            return;
          }
        }
      }
    }

    const activeEl = document.activeElement;
    if (activeEl === this.rxCodeInput) return;

    const text = e.clipboardData?.getData('text/plain');
    if (text && text.trim()) {
      const parsed = await parseTransferText(text);
      if (parsed && parsed.kind === 'circuit') {
        e.preventDefault();
        this.finishCircuitReceive(parsed.data);
      }
    }
  }

  private finishCircuitReceive(data: CircuitPayloadData): void {
    this.closeAll();
    this.callbacks.applyReceivedCircuit(data);
    this.showReceivedToast(data.components.length, data.wires.length);
  }

  public showReceivedToast(compCount: number, wireCount: number): void {
    this.showToast(
      `Circuito recibido (${compCount} elem., ${wireCount} cables)`,
      true
    );
  }

  public showToast(message: string, allowUndo: boolean = false): void {
    if (!this.toastEl || !this.toastMsgEl) return;
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastMsgEl.textContent = message;
    if (this.toastUndoBtn) {
      this.toastUndoBtn.style.display = allowUndo ? 'inline-flex' : 'none';
    }
    this.toastEl.classList.remove('hidden');

    this.toastTimer = window.setTimeout(() => {
      this.hideToast();
    }, 7000);
  }

  public hideToast(): void {
    if (this.toastTimer !== null) {
      window.clearTimeout(this.toastTimer);
      this.toastTimer = null;
    }
    this.toastEl?.classList.add('hidden');
  }

  private setBoxStatus(
    el: HTMLElement | null,
    message: string,
    tone: 'neutral' | 'success' | 'error'
  ) {
    if (!el) return;
    el.textContent = message;
    el.className =
      tone === 'success'
        ? 'transfer-status-box success'
        : tone === 'error'
          ? 'transfer-status-box error'
          : 'transfer-status-box';
  }

  private describeCameraError(code: CameraErrorCode): string {
    switch (code) {
      case 'NO_SECURE_CONTEXT':
        return 'La cámara en vivo está bloqueada en archivos locales (file://). Usá "Sin cámara (Red)" o cargá una foto del QR.';
      case 'NO_CAMERA':
        return 'No se detectó una cámara disponible en este dispositivo.';
      case 'PERMISSION_DENIED':
        return 'Permiso de cámara denegado. Habilitalo en el navegador o usá "Sin cámara (Red)" / "Foto".';
      default:
        return 'No se pudo iniciar la cámara. Probá con "Sin cámara (Red)" o cargando una foto del QR.';
    }
  }
}
