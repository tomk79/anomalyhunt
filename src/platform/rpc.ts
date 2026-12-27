import type { Readable, Writable } from 'node:stream';

/** 操作役（native/）とのやり取り。1行の JSON で送り、1行の JSON を受け取ります。 */
export class Rpc {
  private next = 0; private waiting = new Map<number, { ok: (v: any) => void; ng: (e: Error) => void }>(); private rest = ''; private gone?: Error;
  constructor(input: Readable, private output: Writable, private token = '') {
    input.setEncoding('utf8');
    input.on('data', (d: string) => { const lines = (this.rest + d).split('\n'); this.rest = lines.pop()!; for (const l of lines) if (l.trim()) this.take(l); });
    for (const e of ['close', 'end', 'error']) input.on(e, () => this.lost());
    output.on('error', () => this.lost());
  }
  private take(line: string) {
    let r: any; try { r = JSON.parse(line); } catch { return; }
    const w = this.waiting.get(r.id); if (!w) return; this.waiting.delete(r.id);
    if (r.error) w.ng(new Error(r.error)); else w.ok(r.value);
  }
  private lost() { this.gone ??= new Error('画面の操作役との接続が切れました'); for (const w of this.waiting.values()) w.ng(this.gone); this.waiting.clear(); }
  get alive() { return !this.gone; }
  call<T = any>(op: string, args: object = {}, ms = 60_000): Promise<T> {
    if (this.gone) return Promise.reject(this.gone);
    const id = ++this.next;
    return new Promise<T>((resolve, reject) => {
      const timer = setTimeout(() => { this.waiting.delete(id); reject(new Error(`画面の操作役から、答えが返りませんでした（${op}）`)); }, ms);
      this.waiting.set(id, { ok: (v) => { clearTimeout(timer); resolve(v); }, ng: (e) => { clearTimeout(timer); reject(e); } });
      this.output.write(`${JSON.stringify({ ...args, id, op, token: this.token })}\n`);
    });
  }
}
