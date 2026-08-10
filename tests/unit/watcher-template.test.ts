import { readFileSync } from 'fs';
import * as path from 'path';
import { describe, expect, it } from 'vitest';

const WATCHER_PATH = path.join(
  __dirname,
  '..',
  '..',
  'src',
  'scripts',
  'watcher.py'
);

describe('persistent watcher template', () => {
  const source = readFileSync(WATCHER_PATH, 'utf8');

  it('polls through a UI DispatcherTimer after the startup script returns', () => {
    expect(source).toContain('from System.Windows.Threading import DispatcherTimer');
    expect(source).toContain('timer.Tick += on_timer_tick');
    expect(source).toContain('process_command(command_files[0])');
    expect(source).not.toContain('se.system.execute_on_primary_thread');
    expect(source).not.toMatch(/from System\.Threading import/);
    expect(source).not.toContain('se.system.delay(');
    expect(source).not.toContain('while True:');
  });

  it('publishes readiness only after the timer callback is installed', () => {
    const dispatcherImport = source.indexOf(
      'from System.Windows.Threading import DispatcherTimer'
    );
    const tickDefinition = source.indexOf('def on_timer_tick(sender, event_args):');
    const timerStart = source.indexOf('timer.Start()');
    const readyWrite = source.indexOf('atomic_write(ready_path');

    expect(dispatcherImport).toBeGreaterThan(-1);
    expect(tickDefinition).toBeGreaterThan(dispatcherImport);
    expect(timerStart).toBeGreaterThan(tickDefinition);
    expect(readyWrite).toBeGreaterThan(timerStart);
  });

  it('contains cancellation guards for commands and timer callbacks', () => {
    const guards = source.match(/except KeyboardInterrupt:/g) ?? [];
    expect(guards.length).toBeGreaterThanOrEqual(3);
    expect(source).toContain('Aborted by user (Cancel pressed in HCP)');
  });

  it('serializes unicode command output without the IronPython ASCII path', () => {
    expect(source).toContain('def _capture_text(value):');
    expect(source).toContain("text.encode('latin-1').decode('utf-8')");
    expect(source).toContain('self._buffer.append(_capture_text(s))');
    expect(source).toContain('def _result_json(result):');
    expect(source).toContain('json.dumps(result, ensure_ascii=False)');
    expect(source).toContain('atomic_write(result_path, _result_json(result))');
    expect(source).not.toContain('atomic_write(result_path, json.dumps(result))');
  });
});
