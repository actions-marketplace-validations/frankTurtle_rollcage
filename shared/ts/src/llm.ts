import { createHash } from 'node:crypto';

export interface LlmRequest {
  system?: string;
  prompt: string;
  maxTokens?: number;
  model?: string;
  /** Thinking depth and token spend (Messages API `output_config.effort`). Omit for the model default. */
  effort?: LlmEffort;
  /** The caller parses the reply as one JSON object. OpenAI-compatible endpoints get JSON mode
   * (`response_format: json_object`); Anthropic has no such switch and ignores it. Not part of the
   * fixture key. */
  json?: boolean;
  /** JSON Schema of the expected reply, for endpoints that enforce one (see ROLLCAGE_LLM_JSON_MODE).
   * Not part of the fixture key. */
  jsonSchema?: Record<string, unknown>;
}

export type LlmEffort = 'low' | 'medium' | 'high' | 'xhigh' | 'max';

export interface LlmResponse {
  text: string;
  model: string;
  /** Why the model stopped, as the API reported it (`end_turn`, `max_tokens`, ...). Live client only. */
  stopReason?: string;
  /** Tokens the API counted for this call. Live client only. */
  usage?: { inputTokens: number; outputTokens: number };
}

/** Every LLM call in the library goes through this interface. */
export interface LlmClient {
  complete(request: LlmRequest): Promise<LlmResponse>;
}

/** Stable JSON: object keys sorted, so equal requests hash equally. */
export function canonicalJson(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) => {
    if (v && typeof v === 'object' && !Array.isArray(v)) {
      return Object.fromEntries(
        Object.entries(v as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)),
      );
    }
    return v;
  });
}

export function sha256Hex(input: string): string {
  return createHash('sha256').update(input).digest('hex');
}

/** Hash of the fields that determine a response. Used as the fixture key. */
export function requestKey(request: LlmRequest): string {
  return sha256Hex(
    canonicalJson({
      system: request.system ?? null,
      prompt: request.prompt,
      model: request.model ?? null,
    }),
  );
}
