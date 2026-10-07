import { describe, expect, it } from 'vitest';
import { ScriptExecutionController, ScriptStopped, type ScriptFrame } from '../src/core/slash-debug';

const frame = (line: number, depth = 0, source = 'Test'): ScriptFrame => ({ source, text: '/pass one\n| /pass two', offset: 0,
  start: line === 1 ? 0 : 12, end: line === 1 ? 9 : 21, command: 'pass', line, depth, pipe: '', variables: {} });

describe('STscript execution control', () => {
  it('pauses before execution, steps into nested commands and resumes', async () => {
    const control = new ScriptExecutionController(); control.start(true);
    const first = control.before(frame(1)); expect(control.state).toBe('paused');
    control.stepInto(); await first;
    const child = control.before(frame(1, 1)); expect(control.state).toBe('paused');
    control.resume(); await child; await control.before(frame(2));
    control.finish('done'); expect(control.state).toBe('completed'); expect(control.result).toBe('done');
  });
  it('steps over a closure and steps out to its caller', async () => {
    const control = new ScriptExecutionController(); control.start(true);
    const first = control.before(frame(1)); control.stepOver(); await first;
    await control.before(frame(1, 1));
    await control.before(frame(2, 1)); expect(control.state).toBe('running');
    const next = control.before(frame(2)); expect(control.state).toBe('paused'); control.stepInto(); await next;
    const nested = control.before(frame(1, 1)); control.stepOut(); await nested;
    await control.before(frame(2, 1));
    const parent = control.before(frame(2)); expect(control.state).toBe('paused'); control.resume(); await parent;
  });
  it('uses breakpoints in the selected source and handles synchronous resume subscribers', async () => {
    const control = new ScriptExecutionController(); control.breakpoints.add(2); control.breakpointSource = 'Test'; control.start();
    await control.before(frame(2, 1, 'Imported')); expect(control.state).toBe('running');
    let paused = false;
    control.subscribe(() => { if (control.state === 'paused') { paused = true; control.resume(); } });
    await control.before(frame(2)); expect(paused).toBe(true);
  });
  it('stops a paused command and interrupts waits without completing pending work', async () => {
    const paused = new ScriptExecutionController(); paused.start(true);
    const pending = paused.before(frame(1)); paused.stop(); await expect(pending).rejects.toBeInstanceOf(ScriptStopped);
    paused.finish(''); expect(paused.state).toBe('stopped');
    const waiting = new ScriptExecutionController(); waiting.start();
    const delay = waiting.wait(60000); waiting.stop(); await expect(delay).rejects.toBeInstanceOf(ScriptStopped);
  });
  it('limits trace retention and reports execution errors', () => {
    const control = new ScriptExecutionController(); control.start();
    for (let i = 0; i < 550; i++) control.after(frame(1), String(i));
    expect(control.trace).toHaveLength(500); expect(control.trace[0].result).toBe('50');
    control.finish('', 'failure'); expect(control.state).toBe('error'); expect(control.error).toBe('failure');
  });
});
