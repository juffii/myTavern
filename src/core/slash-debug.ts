export interface ScriptLocation { source: string; text: string; offset: number }
export interface ScriptFrame extends ScriptLocation {
  command: string;
  start: number;
  end: number;
  depth: number;
  pipe: string;
  variables: Record<string, unknown>;
  line: number;
}
export class ScriptStopped extends Error { constructor() { super('Script stopped'); } }

/** Execution control shared by nested closures, /run and loops. It never evaluates macros. */
export class ScriptExecutionController {
  readonly signal: AbortSignal;
  private abort = new AbortController();
  private listeners = new Set<() => void>();
  private release?: () => void;
  private pauseRequested = false;
  private stepDepth?: number;
  private stopAtNext = false;
  readonly breakpoints = new Set<number>();
  breakpointSource?: string;
  state: 'idle' | 'running' | 'paused' | 'stopped' | 'completed' | 'error' = 'idle';
  frame?: ScriptFrame;
  trace: Array<ScriptFrame & { result?: string; error?: string }> = [];
  result = '';
  error = '';
  constructor() { this.signal = this.abort.signal; }
  subscribe = (fn: () => void): (() => void) => { this.listeners.add(fn); return () => { this.listeners.delete(fn); }; };
  private changed(): void { this.listeners.forEach(fn => fn()); }
  check(): void { if (this.signal.aborted) throw new ScriptStopped(); }
  start(paused = false): void { this.check(); this.state = 'running'; this.pauseRequested = paused; this.changed(); }
  pause(): void { this.pauseRequested = true; }
  resume(): void {
    this.pauseRequested = false; this.stopAtNext = false; this.stepDepth = undefined;
    this.state = 'running'; this.release?.(); this.changed();
  }
  stepInto(): void { this.advance(Infinity); }
  stepOver(): void { this.advance(this.frame?.depth ?? 0); }
  stepOut(): void { this.advance((this.frame?.depth ?? 0) - 1); }
  private advance(depth: number): void {
    this.pauseRequested = false; this.stepDepth = depth; this.stopAtNext = true;
    this.state = 'running'; this.release?.(); this.changed();
  }
  stop(): void {
    this.abort.abort(); this.state = 'stopped'; this.release?.(); this.changed();
  }
  async before(frame: ScriptFrame): Promise<void> {
    this.check();
    this.frame = frame;
    const stepping = this.stopAtNext && frame.depth <= (this.stepDepth ?? Infinity);
    const hitBreakpoint = (!this.breakpointSource || this.breakpointSource === frame.source) && this.breakpoints.has(frame.line);
    if (this.pauseRequested || stepping || hitBreakpoint) {
      this.state = 'paused'; this.pauseRequested = false; this.stopAtNext = false;
      const gate = new Promise<void>(resolve => { this.release = resolve; });
      this.changed();
      await gate;
      this.release = undefined; this.check();
    }
    this.changed();
  }
  after(frame: ScriptFrame, result: string, error?: string): void {
    this.trace.push({ ...frame, result, error });
    if (this.trace.length > 500) this.trace.shift();
    this.result = result; this.changed();
  }
  finish(result: string, error = ''): void {
    this.result = result; this.error = error;
    if (this.state !== 'stopped') this.state = error ? 'error' : 'completed';
    this.changed();
  }
  async wait(ms: number): Promise<void> {
    this.check();
    await new Promise<void>((resolve, reject) => {
      const stopped = () => { clearTimeout(timer); reject(new ScriptStopped()); };
      const timer = setTimeout(() => { this.signal.removeEventListener('abort', stopped); resolve(); }, Math.max(0, ms));
      this.signal.addEventListener('abort', stopped, { once: true });
    });
  }
}
