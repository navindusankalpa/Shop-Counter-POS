import type { ReceiptDocument } from '../../shared/receipt';

const ESC = 0x1b;
const GS = 0x1d;
const LF = 0x0a;

export interface TextOptions {
  readonly bold: boolean;
  readonly align: 'left' | 'center';
}

export interface DrawerPulse {
  /** Drawer connector pin: 0 is pin 2, 1 is pin 5. */
  readonly pin: 0 | 1;
  /** Pulse on time, in units of 2 ms (0 to 255). */
  readonly pulseOn: number;
  /** Pulse off time, in units of 2 ms (0 to 255). */
  readonly pulseOff: number;
}

function asciiBytes(text: string): number[] {
  const bytes: number[] = [];
  for (const character of text) {
    const code = character.codePointAt(0) ?? 0;
    bytes.push(code >= 0x20 && code <= 0x7e ? code : 0x3f);
  }
  return bytes;
}

export function initBytes(): Uint8Array {
  return Uint8Array.from([ESC, 0x40]);
}

export function textBytes(text: string, options: TextOptions): Uint8Array {
  const bytes: number[] = [ESC, 0x61, options.align === 'center' ? 1 : 0];
  if (options.bold) {
    bytes.push(ESC, 0x45, 1);
  }
  bytes.push(...asciiBytes(text), LF);
  if (options.bold) {
    bytes.push(ESC, 0x45, 0);
  }
  if (options.align === 'center') {
    bytes.push(ESC, 0x61, 0);
  }
  return Uint8Array.from(bytes);
}

/** Code 128, set B, with the readable text printed separately by the layout. */
export function barcodeBytes(data: string): Uint8Array {
  const payload = [0x7b, 0x42, ...asciiBytes(data)];
  return Uint8Array.from([
    GS, 0x68, 80,
    GS, 0x77, 2,
    GS, 0x48, 0,
    GS, 0x6b, 73, payload.length,
    ...payload,
  ]);
}

/** Feeds four lines and cuts the paper. */
export function cutBytes(): Uint8Array {
  return Uint8Array.from([ESC, 0x64, 4, GS, 0x56, 66, 0]);
}

export function drawerPulseBytes(pulse: DrawerPulse): Uint8Array {
  for (const value of [pulse.pulseOn, pulse.pulseOff]) {
    if (!Number.isInteger(value) || value < 0 || value > 255) {
      throw new RangeError('Drawer pulse timing must be a whole number from 0 to 255.');
    }
  }
  return Uint8Array.from([ESC, 0x70, pulse.pin, pulse.pulseOn, pulse.pulseOff]);
}

export function encodeReceiptBytes(document: ReceiptDocument): Uint8Array {
  const parts: Uint8Array[] = [initBytes()];
  for (const element of document.elements) {
    switch (element.kind) {
      case 'text':
        parts.push(textBytes(element.text, { bold: element.bold, align: element.align }));
        break;
      case 'rule':
        parts.push(textBytes('-'.repeat(document.width), { bold: false, align: 'left' }));
        break;
      case 'barcode':
        parts.push(Uint8Array.from([ESC, 0x61, 1]), barcodeBytes(element.data), Uint8Array.from([LF, ESC, 0x61, 0]));
        break;
    }
  }
  parts.push(cutBytes());
  return concat(parts);
}

function concat(parts: readonly Uint8Array[]): Uint8Array {
  const total = parts.reduce((sum, part) => sum + part.length, 0);
  const out = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    out.set(part, offset);
    offset += part.length;
  }
  return out;
}
