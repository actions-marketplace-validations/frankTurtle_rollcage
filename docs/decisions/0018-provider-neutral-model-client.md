# 0018. Provider-neutral model client

Status: accepted. Extends 0002.

Every live model call used to go to the Anthropic Messages API. Adopters asked whether Rollcage
works with other models, and some teams can only use a model their company already approved, or
one that runs on their own hardware.

Decision: add a second fetch-based client, `OpenAiCompatibleLlm`, for the Chat Completions API,
and build every live client through one factory, `createLlm(env)`. The provider is chosen by
`ROLLCAGE_LLM_PROVIDER` and defaults to `anthropic`, so existing setups are unchanged.

Why Chat Completions and not one client per vendor: OpenAI, Qwen (Alibaba Model Studio), Gemini,
DeepSeek, OpenRouter, Ollama and vLLM all serve it. One small client covers all of them, with the
same rules as 0002: no SDK, the key only from the environment, and errors that carry the HTTP
status, never the response body. OpenAI's newer Responses API is not used, because most compatible
servers do not serve it.

Rules:

- `ROLLCAGE_LLM_*` names work for every provider; `ANTHROPIC_*` and `OPENAI_*` are fallbacks.
- Only portable request fields go to non-OpenAI hosts (`max_tokens`, no `reasoning_effort`).
- A reply cut off at the token limit is reported as stop reason `max_tokens` by both clients, so
  Escapement's repair path works the same way.
- Agent loops (pieces 13 and 15) use native tool calls only with Anthropic. With an
  OpenAI-compatible model they use Escapement's JSON turn protocol, which needs no tool-call support
  from the model or server. Native OpenAI tool calls can come later without changing callers.
- The factory's egress allowlist must name the base URL's host; config validation enforces it.

Cost: two request shapes to maintain, and prompts tuned on Claude may validate less often on other
models. Schema validation with deterministic fallbacks keeps the output safe either way.
