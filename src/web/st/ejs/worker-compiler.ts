type CompiledTemplate = (...args: any[]) => any;
const SERIALIZABLE_OPTIONS = ['async', 'client', 'compileDebug', 'debug', 'filename', 'openDelimiter', 'closeDelimiter', 'delimiter', 'strict', '_with', 'rmWhitespace', 'outputFunctionName', 'localsName', 'destructuredLocals', 'legacyInclude'];

export class TemplateWorkerCompiler {
  private worker: Worker | null = null;
  private nextId = 0;
  private pending = new Map<number, { resolve: (fn: CompiledTemplate) => void; reject: (error: Error) => void }>();

  private start(): Worker {
    if (this.worker) return this.worker;
    const worker = new Worker(new URL('./compiler.worker.ts', import.meta.url), { type: 'module', name: 'Prompt Template compiler' });
    worker.onmessage = (event: MessageEvent<{ id: number; source?: string; error?: { name: string; message: string } }>) => {
      const task = this.pending.get(event.data.id);
      if (!task) return;
      this.pending.delete(event.data.id);
      try {
        if (event.data.error) {
          const error = event.data.error.name === 'SyntaxError' ? new SyntaxError(event.data.error.message) : new Error(event.data.error.message);
          task.reject(error);
        } else task.resolve(new Function(`return (${event.data.source})`)() as CompiledTemplate);
      } catch (error) { task.reject(error as Error); }
    };
    worker.onerror = event => { event.preventDefault(); this.dispose(new Error(`Template compiler: ${event.message}`)); };
    worker.onmessageerror = () => this.dispose(new Error('Template compiler returned an unreadable message'));
    this.worker = worker;
    return worker;
  }

  compile(content: string, options: Record<string, unknown>): Promise<CompiledTemplate> {
    return new Promise((resolve, reject) => {
      const worker = this.start();
      const id = ++this.nextId;
      this.pending.set(id, { resolve, reject });
      try { worker.postMessage({ id, content, options: Object.fromEntries(SERIALIZABLE_OPTIONS.filter(key => options[key] !== undefined).map(key => [key, options[key]])) }); }
      catch (error) { this.pending.delete(id); reject(error); }
    });
  }

  dispose(error = new Error('Template compiler stopped')): void {
    this.worker?.terminate(); this.worker = null;
    for (const task of this.pending.values()) task.reject(error);
    this.pending.clear();
  }
}
