import { StopError } from './errors.js';

export const SPEEDS = [0.5, 1, 2, 4] as const;
/** 眺めない実行の速度。人のための待ち時間を、ほとんどなくします */
export const MAX_SPEED = 100;
export type GateMode = 'run' | 'pause' | 'step';

/** 一時停止・1ステップ送り・速度を受け持ちます。人のための待ち時間は、すべてここを通します。 */
export class Gate {
  mode: GateMode = 'run';
  speed = 1;
  private stopped = false;
  private waiters: (() => void)[] = [];
  private stops: (() => void)[] = [];
  constructor(private onChange: () => void = () => {}) {}

  private changed() { const w = this.waiters; this.waiters = []; w.forEach((f) => f()); this.onChange(); }
  pause() { this.mode = 'pause'; this.changed(); }
  resume() { this.mode = 'run'; this.changed(); }
  /** いまのステップの終わりまで進めて、止まります */
  stepOnce() { this.mode = 'step'; this.changed(); }
  setSpeed(speed: number) { if (speed === MAX_SPEED || (SPEEDS as readonly number[]).includes(speed)) { this.speed = speed; this.changed(); } }
  stop() { this.stopped = true; const s = this.stops; this.stops = []; s.forEach((f) => f()); this.changed(); }
  /** 中身が応答しなくても、停止の命令が届いたら StopError で抜けます */
  async orStop<T>(work: Promise<T>): Promise<T> {
    if (this.stopped) { work.catch(() => {}); throw new StopError(); }
    let off = () => {};
    const stop = new Promise<never>((_, reject) => { const f = () => reject(new StopError()); this.stops.push(f); off = () => { this.stops = this.stops.filter((x) => x !== f); }; });
    try { return await Promise.race([work, stop]); } finally { off(); work.catch(() => {}); }
  }
  reset() { this.stopped = false; }
  stepEnded() { if (this.mode === 'step') this.pause(); }

  private wait(ms?: number) {
    return new Promise<void>((resolve) => {
      const timer = ms === undefined ? undefined : setTimeout(resolve, ms);
      this.waiters.push(() => { clearTimeout(timer); resolve(); });
    });
  }
  /** 一時停止中なら、再開まで待ちます。待ったかどうかを返します */
  async pass(): Promise<boolean> {
    let waited = false; while (this.mode === 'pause' && !this.stopped) { waited = true; await this.wait(); }
    if (this.stopped) throw new StopError();
    return waited;
  }
  /** 速度に応じた待ち。途中の一時停止や速度の変更が、すぐに効きます。 */
  async sleep(ms: number) {
    let left = ms;
    while (left > 0) {
      await this.pass();
      const started = performance.now(); const speed = this.speed;
      await this.wait(left / speed);
      left -= (performance.now() - started) * speed;
      if (left < 2) break;
    }
    await this.pass();
  }
}
