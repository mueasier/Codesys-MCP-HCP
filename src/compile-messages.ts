export interface CompileMessage {
  category?: string;
  severity: string;
  text: string;
  code?: string;
  object?: string;
  line?: number;
}

export interface CompileCategoryResult {
  guid: string;
  name: string;
  source: string;
  raw_count: number;
  severity_counts: Record<string, number>;
  error?: string;
}

export interface CompileMessagePayload {
  messages: CompileMessage[];
  raw_message_count: number;
  categories: CompileCategoryResult[];
}

export type CompileMessageParseResult =
  | { ok: true; data: CompileMessagePayload }
  | { ok: false; error: string };

const START_MARKER = '### COMPILE_MESSAGES_START ###';
const END_MARKER = '### COMPILE_MESSAGES_END ###';

export function parseCompileMessagePayload(output: string): CompileMessageParseResult {
  const start = output.lastIndexOf(START_MARKER);
  const end = output.indexOf(END_MARKER, start + START_MARKER.length);
  if (start === -1 || end === -1 || start >= end) {
    return { ok: false, error: 'Compile message markers were not found in script output.' };
  }

  const jsonText = output.slice(start + START_MARKER.length, end).trim();
  try {
    const parsed: unknown = JSON.parse(jsonText);

    // Accept the legacy array shape so clients can still parse output from an
    // older script bundle during a rolling MCP reconnect.
    if (Array.isArray(parsed)) {
      return {
        ok: true,
        data: {
          messages: parsed as CompileMessage[],
          raw_message_count: parsed.length,
          categories: [],
        },
      };
    }

    if (!parsed || typeof parsed !== 'object') {
      return { ok: false, error: 'Compile message payload is not an object.' };
    }
    const candidate = parsed as Partial<CompileMessagePayload>;
    if (!Array.isArray(candidate.messages)) {
      return { ok: false, error: 'Compile message payload has no messages array.' };
    }
    if (typeof candidate.raw_message_count !== 'number') {
      return { ok: false, error: 'Compile message payload has no raw_message_count.' };
    }
    if (!Array.isArray(candidate.categories)) {
      return { ok: false, error: 'Compile message payload has no categories array.' };
    }
    return { ok: true, data: candidate as CompileMessagePayload };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { ok: false, error: `Invalid compile message JSON: ${message}` };
  }
}
