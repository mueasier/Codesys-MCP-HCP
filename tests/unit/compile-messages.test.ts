import { describe, expect, it } from 'vitest';
import { parseCompileMessagePayload } from '../../src/compile-messages';

const START = '### COMPILE_MESSAGES_START ###';
const END = '### COMPILE_MESSAGES_END ###';

describe('parseCompileMessagePayload', () => {
  it('preserves a valid empty diagnostic result', () => {
    const output = `${START}\n${JSON.stringify({
      messages: [],
      raw_message_count: 12,
      categories: [],
    })}\n${END}`;

    const parsed = parseCompileMessagePayload(output);
    expect(parsed).toEqual({
      ok: true,
      data: { messages: [], raw_message_count: 12, categories: [] },
    });
  });

  it('accepts the legacy message array shape', () => {
    const output = `${START}\n[{"severity":"warning","text":"legacy"}]\n${END}`;
    const parsed = parseCompileMessagePayload(output);
    expect(parsed.ok).toBe(true);
    if (parsed.ok) {
      expect(parsed.data.messages).toHaveLength(1);
      expect(parsed.data.raw_message_count).toBe(1);
    }
  });

  it('uses the last start marker when debug output contains a marker copy', () => {
    const output = `${START}\ndebug only\n${START}\n${JSON.stringify({
      messages: [], raw_message_count: 0, categories: [],
    })}\n${END}`;
    expect(parseCompileMessagePayload(output).ok).toBe(true);
  });

  it('reports missing markers', () => {
    expect(parseCompileMessagePayload('SCRIPT_SUCCESS')).toEqual({
      ok: false,
      error: 'Compile message markers were not found in script output.',
    });
  });

  it('reports malformed JSON instead of treating it as no messages', () => {
    const parsed = parseCompileMessagePayload(`${START}\n{broken\n${END}`);
    expect(parsed.ok).toBe(false);
    if (!parsed.ok) expect(parsed.error).toContain('Invalid compile message JSON');
  });
});
