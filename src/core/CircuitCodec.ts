import { COMPONENT_DEFINITIONS, updateComponentTerminals } from './ComponentRegistry';
import { SymbolRenderer } from './SymbolRenderer';
import type { CircuitComponent, Point, Terminal, Wire, WireType } from './types';

export interface CircuitPayloadData {
  components: CircuitComponent[];
  wires: Wire[];
  manualNodes: Point[];
  suppressedNodes: Point[];
}

export type ParsedTransferPayload =
  | { kind: 'circuit'; data: CircuitPayloadData }
  | { kind: 'frame'; sid: string; index: number; total: number; chunk: string }
  | { kind: 'relay'; topicId: string; keyB64Url: string };

export interface EncodedTransferBundle {
  compressedBytes: Uint8Array;
  rawJsonBytesLength: number;
  shareUrl: string;
  directCode: string;
  qrMode: 'url' | 'static' | 'animated';
  qrFrames: string[];
}

const WIRE_TYPES: WireType[] = [
  'phase',
  'phase_l1',
  'phase_l2',
  'phase_l3',
  'neutral',
  'pe',
  'dc_pos',
  'dc_neg',
];

const PERSISTENT_STATE_KEYS = [
  'color',
  'latching',
  'protectionType',
  'svgUrl',
  'caption',
  'subCaption',
  'library',
  'width',
  'height',
  'fontSize',
  'textBorder',
  'accentColor',
  'timeValue',
  'timeUnit',
  'timerDays',
  'timerOnTime',
  'timerOffTime',
  'timerManualTest',
  'position',
  'switchStep',
] as const;

const BASE45_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ $%*+-./:';
const BASE45_LOOKUP = new Map<string, number>();
for (let i = 0; i < BASE45_ALPHABET.length; i++) {
  BASE45_LOOKUP.set(BASE45_ALPHABET[i], i);
}

const MAX_COMPONENTS = 2000;
const MAX_WIRES = 5000;
const MAX_NODES = 2000;
const FALLBACK_PUBLIC_ORIGIN = 'https://chugeno.github.io/OpenSimu/';

export function isNormallyClosedType(type: string): boolean {
  return (
    (type.endsWith('_nc') && !type.includes('_no_nc') && type !== 'contact_no_nc') ||
    type.startsWith('fuse_')
  );
}

function randomShortId(len: number = 4): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  const buf = new Uint8Array(len);
  if (typeof crypto !== 'undefined' && crypto.getRandomValues) {
    crypto.getRandomValues(buf);
  } else {
    for (let i = 0; i < len; i++) buf[i] = Math.floor(Math.random() * 256);
  }
  for (let i = 0; i < len; i++) {
    out += chars[buf[i] % chars.length];
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunkSize = 0x8000;
  for (let i = 0; i < bytes.length; i += chunkSize) {
    const slice = bytes.subarray(i, i + chunkSize);
    let part = '';
    for (let j = 0; j < slice.length; j++) {
      part += String.fromCharCode(slice[j]);
    }
    binary += part;
  }
  return btoa(binary);
}

export function base64ToBytes(b64: string): Uint8Array {
  const binary = atob(b64.trim());
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    out[i] = binary.charCodeAt(i);
  }
  return out;
}

export function bytesToBase64Url(bytes: Uint8Array): string {
  return bytesToBase64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlToBytes(str: string): Uint8Array {
  let s = str.trim().replace(/-/g, '+').replace(/_/g, '/');
  const pad = s.length % 4;
  if (pad === 2) s += '==';
  else if (pad === 3) s += '=';
  else if (pad === 1) throw new Error('Invalid base64url string');
  return base64ToBytes(s);
}

export function encodeBase45(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 2) {
    if (i + 1 < bytes.length) {
      const n = (bytes[i] << 8) | bytes[i + 1];
      const c = n % 45;
      const d = Math.floor(n / 45) % 45;
      const e = Math.floor(n / 2025);
      out += BASE45_ALPHABET[c] + BASE45_ALPHABET[d] + BASE45_ALPHABET[e];
    } else {
      const n = bytes[i];
      const c = n % 45;
      const d = Math.floor(n / 45);
      out += BASE45_ALPHABET[c] + BASE45_ALPHABET[d];
    }
  }
  return out;
}

export function decodeBase45(str: string): Uint8Array {
  const s = str.trim();
  if (s.length % 3 === 1) {
    throw new Error('Invalid Base45 length');
  }
  const out: number[] = [];
  for (let i = 0; i < s.length; i += 3) {
    if (i + 2 < s.length) {
      const c = BASE45_LOOKUP.get(s[i]);
      const d = BASE45_LOOKUP.get(s[i + 1]);
      const e = BASE45_LOOKUP.get(s[i + 2]);
      if (c === undefined || d === undefined || e === undefined) {
        throw new Error('Invalid Base45 character');
      }
      const n = c + d * 45 + e * 2025;
      if (n > 0xffff) throw new Error('Base45 value overflow');
      out.push((n >> 8) & 0xff, n & 0xff);
    } else {
      const c = BASE45_LOOKUP.get(s[i]);
      const d = BASE45_LOOKUP.get(s[i + 1]);
      if (c === undefined || d === undefined) {
        throw new Error('Invalid Base45 character');
      }
      const n = c + d * 45;
      if (n > 0xff) throw new Error('Base45 value overflow');
      out.push(n);
    }
  }
  return new Uint8Array(out);
}

type CompactComp = [string, string, number, number, number, Record<string, unknown>?];
type CompactWire = [number | string, ...number[]];

interface CompactCircuitV1 {
  v: 1;
  c: CompactComp[];
  w: CompactWire[];
  m?: number[];
  s?: number[];
}

export function packCircuit(data: CircuitPayloadData): string {
  const compactComps: CompactComp[] = (data.components || []).map((comp) => {
    const rotIdx = ((((comp.rotation || 0) % 360) + 360) % 360) / 90;
    const flags =
      (Math.round(rotIdx) & 3) | (comp.mirrorH ? 4 : 0) | (comp.mirrorV ? 8 : 0);

    const extra: Record<string, unknown> = {};
    const st = comp.state || {};
    for (const key of PERSISTENT_STATE_KEYS) {
      const val = (st as Record<string, unknown>)[key];
      if (val !== undefined && val !== null) {
        extra[key] = val;
      }
    }

    const def = COMPONENT_DEFINITIONS[comp.type];
    const defaultPoles = def?.poles ?? 1;
    if (st.poles !== undefined && st.poles !== null && st.poles !== defaultPoles) {
      extra.poles = st.poles;
    }

    if (def && Array.isArray(def.terminals) && Array.isArray(comp.terminals)) {
      if (
        comp.terminals.length === def.terminals.length &&
        comp.terminals.some((t, idx) => t.name !== def.terminals[idx].name)
      ) {
        extra.tn = comp.terminals.map((t) => t.name);
      }
    } else if (!def && Array.isArray(comp.terminals) && comp.terminals.length > 0) {
      extra.t = comp.terminals.map((t) => [t.id, t.name, t.relX, t.relY]);
    }

    const tuple: CompactComp = [
      comp.type,
      comp.tag ?? '',
      comp.x,
      comp.y,
      flags,
    ];
    if (Object.keys(extra).length > 0) {
      tuple.push(extra);
    }
    return tuple;
  });

  const compactWires: CompactWire[] = (data.wires || []).map((wire) => {
    const idx = WIRE_TYPES.indexOf(wire.type);
    const typeKey: number | string = idx >= 0 ? idx : wire.type;
    const coords: number[] = [];
    for (const pt of wire.points || []) {
      coords.push(pt.x, pt.y);
    }
    return [typeKey, ...coords];
  });

  const payload: CompactCircuitV1 = {
    v: 1,
    c: compactComps,
    w: compactWires,
  };

  if (data.manualNodes && data.manualNodes.length > 0) {
    const flat: number[] = [];
    for (const p of data.manualNodes) flat.push(p.x, p.y);
    payload.m = flat;
  }

  if (data.suppressedNodes && data.suppressedNodes.length > 0) {
    const flat: number[] = [];
    for (const p of data.suppressedNodes) flat.push(p.x, p.y);
    payload.s = flat;
  }

  return JSON.stringify(payload);
}

export function unpackCircuit(compactJson: string): CircuitPayloadData {
  const parsed = JSON.parse(compactJson) as CompactCircuitV1;
  if (!parsed || parsed.v !== 1 || !Array.isArray(parsed.c) || !Array.isArray(parsed.w)) {
    throw new Error('Invalid compact circuit format');
  }
  if (parsed.c.length > MAX_COMPONENTS || parsed.w.length > MAX_WIRES) {
    throw new Error('Circuit exceeds size limits');
  }

  const batchId = randomShortId(5);

  const components: CircuitComponent[] = parsed.c.map((tuple, idx) => {
    if (!Array.isArray(tuple) || tuple.length < 5) {
      throw new Error('Invalid component tuple');
    }
    const [type, tag, x, y, flags, extra] = tuple;
    if (
      typeof type !== 'string' ||
      typeof x !== 'number' ||
      typeof y !== 'number' ||
      typeof flags !== 'number'
    ) {
      throw new Error('Invalid component fields');
    }

    const def = COMPONENT_DEFINITIONS[type];
    const rotation = ((flags & 3) * 90) % 360;
    const mirrorH = Boolean(flags & 4);
    const mirrorV = Boolean(flags & 8);
    const extraObj = extra && typeof extra === 'object' ? extra : {};

    let terminals: Terminal[] = [];
    if (def && Array.isArray(def.terminals)) {
      const customNames = Array.isArray(extraObj.tn) ? (extraObj.tn as unknown[]) : null;
      terminals = def.terminals.map((dt, tIdx) => ({
        id: dt.id,
        name:
          customNames && typeof customNames[tIdx] === 'string'
            ? (customNames[tIdx] as string)
            : dt.name,
        relX: dt.relX,
        relY: dt.relY,
        potential: 'NONE' as const,
      }));
    } else if (Array.isArray(extraObj.t)) {
      terminals = (extraObj.t as unknown[]).map((rawT) => {
        const arr = Array.isArray(rawT) ? rawT : [];
        return {
          id: String(arr[0] ?? ''),
          name: String(arr[1] ?? ''),
          relX: Number(arr[2] ?? 0),
          relY: Number(arr[3] ?? 0),
          potential: 'NONE' as const,
        };
      });
    }

    const state: CircuitComponent['state'] = {
      pressed: false,
      energized: false,
      tripped: false,
      prevEnergized: false,
      bistableSet: false,
      stepRelayActive: false,
      fuseBlown: false,
      timerActive: false,
      timeElapsed: 0,
      closed: isNormallyClosedType(type),
      poles: typeof extraObj.poles === 'number' ? extraObj.poles : def?.poles ?? 1,
    };

    for (const key of PERSISTENT_STATE_KEYS) {
      if (extraObj[key] !== undefined && extraObj[key] !== null) {
        (state as Record<string, unknown>)[key] = extraObj[key];
      }
    }

    if (type === 'pilot_light') {
      state.color = SymbolRenderer.normalizePilotLightColor(state.color);
    }

    const comp: CircuitComponent = {
      id: `c_rx_${batchId}_${idx}`,
      type,
      tag: typeof tag === 'string' ? tag : '',
      x,
      y,
      rotation,
      mirrorH,
      mirrorV,
      terminals,
      state,
    };

    updateComponentTerminals(comp);
    return comp;
  });

  const wires: Wire[] = parsed.w.map((tuple, idx) => {
    if (!Array.isArray(tuple) || tuple.length < 3 || (tuple.length - 1) % 2 !== 0) {
      throw new Error('Invalid wire tuple');
    }
    const rawType = tuple[0];
    const wireType: WireType =
      typeof rawType === 'number'
        ? WIRE_TYPES[rawType] ?? 'phase'
        : WIRE_TYPES.includes(rawType as WireType)
          ? (rawType as WireType)
          : 'phase';

    const points: Point[] = [];
    for (let i = 1; i < tuple.length; i += 2) {
      const px = Number(tuple[i]);
      const py = Number(tuple[i + 1]);
      if (!Number.isFinite(px) || !Number.isFinite(py)) {
        throw new Error('Invalid wire coordinates');
      }
      points.push({ x: px, y: py });
    }

    return {
      id: `w_rx_${batchId}_${idx}`,
      type: wireType,
      points,
      potential: 'NONE' as const,
    };
  });

  const parsePointsFlat = (arr?: number[]): Point[] => {
    if (!Array.isArray(arr)) return [];
    if (arr.length > MAX_NODES * 2) throw new Error('Too many nodes');
    const out: Point[] = [];
    for (let i = 0; i + 1 < arr.length; i += 2) {
      const px = Number(arr[i]);
      const py = Number(arr[i + 1]);
      if (Number.isFinite(px) && Number.isFinite(py)) {
        out.push({ x: px, y: py });
      }
    }
    return out;
  };

  return {
    components,
    wires,
    manualNodes: parsePointsFlat(parsed.m),
    suppressedNodes: parsePointsFlat(parsed.s),
  };
}

async function runWebStream(
  stream: CompressionStream | DecompressionStream,
  input: Uint8Array
): Promise<Uint8Array> {
  const writer = stream.writable.getWriter();
  const safeInput = new Uint8Array(input);
  const writePromise = writer.write(safeInput).then(() => writer.close());
  const reader = stream.readable.getReader();
  const chunks: Uint8Array[] = [];
  let totalLen = 0;

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    if (value) {
      chunks.push(value);
      totalLen += value.byteLength;
    }
  }
  await writePromise;

  const merged = new Uint8Array(totalLen);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return merged;
}

export async function compressBytes(rawUtf8: Uint8Array): Promise<Uint8Array> {
  if (typeof CompressionStream !== 'undefined') {
    try {
      const deflated = await runWebStream(new CompressionStream('deflate-raw'), rawUtf8);
      if (deflated.length < rawUtf8.length) {
        const out = new Uint8Array(1 + deflated.length);
        out[0] = 0x01;
        out.set(deflated, 1);
        return out;
      }
    } catch {
      // Fallback to uncompressed prefix 0x00 if deflate-raw is unsupported
    }
  }
  const out = new Uint8Array(1 + rawUtf8.length);
  out[0] = 0x00;
  out.set(rawUtf8, 1);
  return out;
}

export async function decompressBytes(payload: Uint8Array): Promise<Uint8Array> {
  if (payload.length < 2) {
    throw new Error('Compressed payload too short');
  }
  const flag = payload[0];
  const body = payload.subarray(1);
  if (flag === 0x00) {
    return body;
  }
  if (flag === 0x01) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('DecompressionStream is not supported in this browser');
    }
    return runWebStream(new DecompressionStream('deflate-raw'), body);
  }
  throw new Error(`Unsupported compression header: ${flag}`);
}

export function getShareBaseUrl(): string {
  if (typeof window !== 'undefined' && window.location) {
    const { protocol, origin, pathname } = window.location;
    if (protocol === 'http:' || protocol === 'https:') {
      return `${origin}${pathname}`;
    }
  }
  return FALLBACK_PUBLIC_ORIGIN;
}

export async function encodeCircuitForTransfer(
  data: CircuitPayloadData
): Promise<EncodedTransferBundle> {
  const compactJson = packCircuit(data);
  const rawUtf8 = new TextEncoder().encode(compactJson);
  const compressedBytes = await compressBytes(rawUtf8);

  const b64Url = bytesToBase64Url(compressedBytes);
  const shareUrl = `${getShareBaseUrl()}#c=${b64Url}`;
  const b45 = encodeBase45(compressedBytes);
  const directCode = `OS1:${b45}`;

  let qrMode: EncodedTransferBundle['qrMode'];
  let qrFrames: string[];

  if (compressedBytes.length <= 550) {
    qrMode = 'url';
    qrFrames = [shareUrl];
  } else if (compressedBytes.length <= 1200) {
    qrMode = 'static';
    qrFrames = [directCode];
  } else {
    qrMode = 'animated';
    const chunkLen = 420;
    const parts: string[] = [];
    for (let i = 0; i < b45.length; i += chunkLen) {
      parts.push(b45.slice(i, i + chunkLen));
    }
    const sid = randomShortId(4);
    const total = parts.length;
    qrFrames = parts.map((part, idx) => `OS1F:${idx + 1}/${total}/${sid}:${part}`);
  }

  return {
    compressedBytes,
    rawJsonBytesLength: rawUtf8.length,
    shareUrl,
    directCode,
    qrMode,
    qrFrames,
  };
}

export async function decodeCircuitFromCompressedBytes(
  bytes: Uint8Array
): Promise<CircuitPayloadData> {
  const rawUtf8 = await decompressBytes(bytes);
  const jsonText = new TextDecoder().decode(rawUtf8);
  return unpackCircuit(jsonText);
}

export async function assembleAnimatedFrames(
  frames: Map<number, string>,
  total: number
): Promise<CircuitPayloadData> {
  if (total <= 0 || frames.size < total) {
    throw new Error('Incomplete animated QR frames');
  }
  let combined = '';
  for (let i = 1; i <= total; i++) {
    const part = frames.get(i);
    if (part === undefined) {
      throw new Error(`Missing QR frame ${i}/${total}`);
    }
    combined += part;
  }
  const compressed = decodeBase45(combined);
  return decodeCircuitFromCompressedBytes(compressed);
}

function normalizeFullJsonCircuit(rawObj: unknown): CircuitPayloadData | null {
  if (!rawObj || typeof rawObj !== 'object') return null;
  const data = rawObj as Record<string, unknown>;
  if (!Array.isArray(data.components) || !Array.isArray(data.wires)) return null;

  const batchId = randomShortId(5);
  const components: CircuitComponent[] = data.components.map((rawComp: unknown, idx: number) => {
    const c = (rawComp && typeof rawComp === 'object' ? rawComp : {}) as Record<string, unknown>;
    const type = String(c.type || '');
    const def = COMPONENT_DEFINITIONS[type];
    const rawState = (c.state && typeof c.state === 'object' ? c.state : {}) as Record<string, unknown>;
    const rawTerminals = Array.isArray(c.terminals) ? c.terminals : def?.terminals || [];

    const comp: CircuitComponent = {
      id: `c_rx_${batchId}_${idx}`,
      type,
      tag: String(c.tag ?? ''),
      x: Number(c.x ?? 0),
      y: Number(c.y ?? 0),
      rotation: Number(c.rotation ?? 0),
      mirrorH: Boolean(c.mirrorH),
      mirrorV: Boolean(c.mirrorV),
      terminals: rawTerminals.map((rawT: unknown) => {
        const t = (rawT && typeof rawT === 'object' ? rawT : {}) as Record<string, unknown>;
        return {
          id: String(t.id ?? ''),
          name: String(t.name ?? ''),
          relX: Number(t.relX ?? 0),
          relY: Number(t.relY ?? 0),
          potential: 'NONE' as const,
        };
      }),
      state: {
        ...rawState,
        pressed: false,
        energized: false,
        tripped: false,
        prevEnergized: false,
        bistableSet: false,
        stepRelayActive: false,
        fuseBlown: false,
        timerActive: false,
        timeElapsed: 0,
        motorConnection: undefined,
        motorSpeed: undefined,
        closed: isNormallyClosedType(type),
      },
    };

    updateComponentTerminals(comp);
    if (comp.type === 'pilot_light' && comp.state) {
      comp.state.color = SymbolRenderer.normalizePilotLightColor(comp.state.color);
    }
    return comp;
  });

  const wires: Wire[] = data.wires.map((rawW: unknown, idx: number) => {
    const w = (rawW && typeof rawW === 'object' ? rawW : {}) as Record<string, unknown>;
    const rawPoints = Array.isArray(w.points) ? w.points : [];
    return {
      id: `w_rx_${batchId}_${idx}`,
      type: (typeof w.type === 'string' ? w.type : 'phase') as WireType,
      points: rawPoints.map((rawP: unknown) => {
        const p = (rawP && typeof rawP === 'object' ? rawP : {}) as Record<string, unknown>;
        return { x: Number(p.x ?? 0), y: Number(p.y ?? 0) };
      }),
      potential: 'NONE' as const,
    };
  });

  const manualNodes: Point[] = Array.isArray(data.manualNodes)
    ? data.manualNodes.map((p: unknown) => {
        const pt = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
        return { x: Number(pt.x ?? 0), y: Number(pt.y ?? 0) };
      })
    : [];

  const suppressedNodes: Point[] = Array.isArray(data.suppressedNodes)
    ? data.suppressedNodes.map((p: unknown) => {
        const pt = (p && typeof p === 'object' ? p : {}) as Record<string, unknown>;
        return { x: Number(pt.x ?? 0), y: Number(pt.y ?? 0) };
      })
    : [];

  return { components, wires, manualNodes, suppressedNodes };
}

export async function parseTransferText(raw: string): Promise<ParsedTransferPayload | null> {
  const trimmed = (raw || '').trim();
  if (!trimmed) return null;

  // 1. Relay invite: OSR1:<topicId>:<keyB64Url>
  if (trimmed.startsWith('OSR1:')) {
    const parts = trimmed.split(':');
    if (parts.length !== 3) return null;
    const topicId = parts[1];
    const keyB64Url = parts[2];
    if (!/^[A-Za-z0-9_-]{8,64}$/.test(topicId)) return null;
    try {
      const keyBytes = base64UrlToBytes(keyB64Url);
      if (keyBytes.length !== 32) return null;
      return { kind: 'relay', topicId, keyB64Url };
    } catch {
      return null;
    }
  }

  // 2. Animated QR frame: OS1F:<index>/<total>/<sid>:<chunk>
  const frameMatch = trimmed.match(/^OS1F:(\d+)\/(\d+)\/([A-Z0-9]{2,8}):(.+)$/);
  if (frameMatch) {
    const index = Number(frameMatch[1]);
    const total = Number(frameMatch[2]);
    const sid = frameMatch[3];
    const chunk = frameMatch[4];
    if (index >= 1 && total >= 1 && index <= total && total <= 100) {
      return { kind: 'frame', sid, index, total, chunk };
    }
    return null;
  }

  // 3. Direct Base45 QR: OS1:<base45>
  if (trimmed.startsWith('OS1:')) {
    try {
      const compressed = decodeBase45(trimmed.slice(4));
      const data = await decodeCircuitFromCompressedBytes(compressed);
      return { kind: 'circuit', data };
    } catch {
      return null;
    }
  }

  // 4. Share URL or hash containing #c=<base64url>
  const hashIdx = trimmed.indexOf('#c=');
  if (hashIdx >= 0) {
    try {
      let encoded = trimmed.slice(hashIdx + 3);
      const ampIdx = encoded.indexOf('&');
      if (ampIdx >= 0) encoded = encoded.slice(0, ampIdx);
      encoded = decodeURIComponent(encoded);
      const compressed = base64UrlToBytes(encoded);
      const data = await decodeCircuitFromCompressedBytes(compressed);
      return { kind: 'circuit', data };
    } catch {
      return null;
    }
  }

  // 5. Raw OpenSimu JSON (full or compact v1)
  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed);
      if (parsed && parsed.v === 1 && Array.isArray(parsed.c) && Array.isArray(parsed.w)) {
        return { kind: 'circuit', data: unpackCircuit(trimmed) };
      }
      const full = normalizeFullJsonCircuit(parsed);
      if (full) return { kind: 'circuit', data: full };
    } catch {
      return null;
    }
  }

  return null;
}
