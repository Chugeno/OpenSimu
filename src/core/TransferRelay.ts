import { chacha20poly1305 } from '@noble/ciphers/chacha.js';
import {
  base64ToBytes,
  base64UrlToBytes,
  bytesToBase64,
  bytesToBase64Url,
} from './CircuitCodec';

const NTFY_WS_BASE = 'wss://ntfy.sh';
const NTFY_HTTP_BASE = 'https://ntfy.sh';
const RELAY_SESSION_TIMEOUT_MS = 5 * 60 * 1000;
const RELAY_SEND_TIMEOUT_MS = 15 * 1000;

function randomBytes(length: number): Uint8Array {
  const buf = new Uint8Array(length);
  crypto.getRandomValues(buf);
  return buf;
}

export function encryptRelayPayload(plainBytes: Uint8Array, key: Uint8Array): string {
  if (key.length !== 32) {
    throw new Error('Relay encryption key must be 32 bytes');
  }
  const nonce = randomBytes(12);
  const cipher = chacha20poly1305(key, nonce);
  const encrypted = cipher.encrypt(plainBytes);
  const packed = new Uint8Array(12 + encrypted.length);
  packed.set(nonce, 0);
  packed.set(encrypted, 12);
  return bytesToBase64(packed);
}

export function decryptRelayPayload(b64: string, key: Uint8Array): Uint8Array {
  if (key.length !== 32) {
    throw new Error('Relay decryption key must be 32 bytes');
  }
  const raw = base64ToBytes(b64);
  if (raw.length <= 28) {
    throw new Error('Encrypted relay payload is too short');
  }
  const nonce = raw.subarray(0, 12);
  const ciphertext = raw.subarray(12);
  const cipher = chacha20poly1305(key, nonce);
  return cipher.decrypt(ciphertext);
}

export interface ReceiveRelayCallbacks {
  onReady: () => void;
  onPayload: (plainBytes: Uint8Array) => void;
  onError: (message: string) => void;
  onTimeout: () => void;
}

export interface ReceiveRelaySession {
  qrPayload: string;
  topicId: string;
  close: () => void;
}

export function openReceiveRelaySession(
  callbacks: ReceiveRelayCallbacks
): ReceiveRelaySession {
  const topicId = `os2_${bytesToBase64Url(randomBytes(18))}`;
  const key = randomBytes(32);
  const qrPayload = `OSR1:${topicId}:${bytesToBase64Url(key)}`;

  let closed = false;
  let received = false;
  let timeoutId: number | null = null;
  let ws: WebSocket | null = null;

  const cleanup = () => {
    if (timeoutId !== null) {
      window.clearTimeout(timeoutId);
      timeoutId = null;
    }
    if (ws) {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onerror = null;
      ws.onclose = null;
      if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
        try {
          ws.close();
        } catch {
          // Ignore close errors
        }
      }
      ws = null;
    }
  };

  try {
    ws = new WebSocket(`${NTFY_WS_BASE}/${encodeURIComponent(topicId)}/ws`);
  } catch (err) {
    const msg = err instanceof Error ? err.message : 'No se pudo abrir WebSocket';
    queueMicrotask(() => {
      if (!closed) callbacks.onError(msg);
    });
    return {
      qrPayload,
      topicId,
      close: () => {
        closed = true;
        cleanup();
      },
    };
  }

  timeoutId = window.setTimeout(() => {
    if (closed || received) return;
    closed = true;
    cleanup();
    callbacks.onTimeout();
  }, RELAY_SESSION_TIMEOUT_MS);

  ws.onopen = () => {
    if (closed) return;
    callbacks.onReady();
  };

  ws.onmessage = (event) => {
    if (closed || received) return;
    try {
      const msg = JSON.parse(String(event.data || ''));
      if (!msg || msg.event !== 'message' || typeof msg.message !== 'string') {
        return;
      }
      const plainBytes = decryptRelayPayload(msg.message, key);
      received = true;
      closed = true;
      cleanup();
      callbacks.onPayload(plainBytes);
    } catch {
      // Ignore malformed or undecryptable noise on the topic
    }
  };

  ws.onerror = () => {
    if (closed || received) return;
    closed = true;
    cleanup();
    callbacks.onError('No se pudo conectar al canal cifrado. Verificá tu conexión a internet.');
  };

  ws.onclose = () => {
    if (closed || received) return;
    closed = true;
    cleanup();
    callbacks.onError('Se cerró la conexión con el canal cifrado.');
  };

  return {
    qrPayload,
    topicId,
    close: () => {
      closed = true;
      cleanup();
    },
  };
}

export async function sendViaRelay(
  topicId: string,
  keyB64Url: string,
  plainBytes: Uint8Array
): Promise<void> {
  if (!/^[A-Za-z0-9_-]{8,64}$/.test(topicId)) {
    throw new Error('Identificador de canal inválido');
  }
  const key = base64UrlToBytes(keyB64Url);
  if (key.length !== 32) {
    throw new Error('Clave de canal inválida');
  }

  const encryptedB64 = encryptRelayPayload(plainBytes, key);
  const controller = new AbortController();
  const timeoutId = window.setTimeout(() => controller.abort(), RELAY_SEND_TIMEOUT_MS);

  try {
    const res = await fetch(`${NTFY_HTTP_BASE}/${encodeURIComponent(topicId)}`, {
      method: 'POST',
      headers: {
        'X-Cache': 'no',
      },
      body: encryptedB64,
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`El servidor respondió con estado ${res.status}`);
    }
  } catch (err) {
    if (err instanceof DOMException && err.name === 'AbortError') {
      throw new Error('Tiempo de espera agotado al enviar el circuito.');
    }
    throw err;
  } finally {
    window.clearTimeout(timeoutId);
  }
}
