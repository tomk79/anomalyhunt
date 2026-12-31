import { crc32, deflateSync } from 'node:zlib';
import type { Rect } from '../types.js';

export interface Bitmap { width: number; height: number; at(x: number, y: number): [number, number, number] }
export function parseBmp(b: Buffer): Bitmap {
  if (b.toString('latin1', 0, 2) !== 'BM') throw new Error('BMP ではありません');
  const offset = b.readUInt32LE(10); const width = b.readInt32LE(18); const h = b.readInt32LE(22); const bpp = b.readUInt16LE(28) / 8;
  if (bpp !== 3 && bpp !== 4) throw new Error(`未対応の BMP です（${bpp * 8}bit）`);
  const height = Math.abs(h); const stride = Math.ceil((width * bpp) / 4) * 4;
  return { width, height, at: (x, y) => { const i = offset + (h > 0 ? height - 1 - y : y) * stride + x * bpp; return [b[i + 2], b[i + 1], b[i]]; } };
}
/** 画面の写しを PNG にします。画像を扱う部品を足さずに済むように、圧縮だけを Node に任せます */
export function encodePng({ width, height, at }: Bitmap): Buffer {
  const raw = Buffer.alloc((width * 3 + 1) * height);
  for (let y = 0, i = 0; y < height; y++) { i++; for (let x = 0; x < width; x++) for (const v of at(x, y)) raw[i++] = v; }
  const chunk = (type: string, data: Buffer) => { const body = Buffer.concat([Buffer.from(type, 'latin1'), data]), size = Buffer.alloc(4), sum = Buffer.alloc(4); size.writeUInt32BE(data.length); sum.writeUInt32BE(crc32(body)); return Buffer.concat([size, body, sum]); };
  const head = Buffer.alloc(13); head.writeUInt32BE(width, 0); head.writeUInt32BE(height, 4); head.set([8, 2, 0, 0, 0], 8);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', head), chunk('IDAT', deflateSync(raw)), chunk('IEND', Buffer.alloc(0))]);
}

/** 1ポイントが何ピクセルか。横に付いた小さなウィンドウ（エミュレーターの操作ボタンなど）も一緒に写り、画像の幅が広がるので、幅では求めない */
export const pixelRatio = (img: { height: number }, bounds: Rect) => Math.max(1, Math.round(img.height / bounds.height));
/** 目印の色（赤紫）だけでできた長方形を探します。画面の色の設定で少しずれるので、幅を持たせます。 */
export function findMarker(img: Bitmap, aspect: number): Rect | null {
  const cols = new Uint32Array(img.width), rows = new Uint32Array(img.height);
  for (let y = 0; y < img.height; y++) for (let x = 0; x < img.width; x++) {
    const [r, g, b] = img.at(x, y);
    if (r > 180 && b > 180 && g < 110) { cols[x]++; rows[y]++; }
  }
  // 離れた場所にある似た色の点に引っ張られないように、最も多い行・列の半分以上ある範囲だけを見る
  const span = (counts: Uint32Array) => { const max = counts.reduce((a, b) => Math.max(a, b), 0); const on = (n: number) => max > 0 && n >= max / 2; const start = counts.findIndex(on); return [start, counts.findLastIndex(on) - start + 1, max]; };
  const [x, width, tall] = span(cols), [y, height, wide] = span(rows);
  if (width < 20 || height < 20 || wide < width * 0.97 || tall < height * 0.97 || Math.abs(width / height / aspect - 1) > 0.03) return null;
  return { x, y, width, height };
}
