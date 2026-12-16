# Choosing a model

Every piece that calls a model goes through one client factory (`createLlm` in `shared/ts`, and
`create_llm` in piece 11's Python). It speaks two protocols:

- **Anthropic** (the default): the Messages API. Nothing changes for existing setups:
  `ANTHROPIC_API_KEY` and `ANTHROPIC_MODEL` work as before.
- **OpenAI-compatible**: the Chat Completions API. One client covers OpenAI and every service or
  server that copies its API, such as Qwen (Alibaba Model Studio), Gemini, DeepSeek, OpenRouter,
  and local Ollama, vLLM or LM Studio servers.

Model calls stay opt-in. Every piece still runs offline, with recorded or deterministic output,
when no model is configured.

## Settings

| Variable | Meaning | Fallback |
| --- | --- | --- |
| `ROLLCAGE_LLM_PROVIDER` | `anthropic` (default) or `openai` | |
| `ROLLCAGE_LLM_API_KEY` | API key. Optional for a local server | `ANTHROPIC_API_KEY` or `OPENAI_API_KEY` |
| `ROLLCAGE_LLM_MODEL` | Model id. Required for `openai` | `ANTHROPIC_MODEL` or `OPENAI_MODEL`; Anthropic has a repo default |
| `ROLLCAGE_LLM_BASE_URL` | Base URL, without `/chat/completions` (`openai` only) | `OPENAI_BASE_URL`, then `https://api.openai.com/v1` |
| `ROLLCAGE_LLM_JSON_MODE` | `object` (default), `schema` or `off` (`openai` only; see below) | |

The GitHub Actions for pieces 07, 09 and 11 take the same settings as inputs: `llm-provider`,
`llm-base-url`, `llm-model` and `llm-api-key`. `anthropic-api-key` still works and is deprecated.
Piece 01's workflow reads the variables from the job environment, and the Azure DevOps template
passes them through from pipeline variables.

## Examples

OpenAI:

```bash
export ROLLCAGE_LLM_PROVIDER=openai ROLLCAGE_LLM_MODEL=<model id> ROLLCAGE_LLM_API_KEY=<key>
```

Qwen through Alibaba Model Studio (international endpoint):

```bash
export ROLLCAGE_LLM_PROVIDER=openai ROLLCAGE_LLM_MODEL=qwen-plus \
  ROLLCAGE_LLM_BASE_URL=https://dashscope-intl.aliyuncs.com/compatible-mode/v1 \
  ROLLCAGE_LLM_API_KEY=<DashScope key>
```

Gemini:

```bash
export ROLLCAGE_LLM_PROVIDER=openai ROLLCAGE_LLM_MODEL=<gemini model id> \
  ROLLCAGE_LLM_BASE_URL=https://generativelanguage.googleapis.com/v1beta/openai \
  ROLLCAGE_LLM_API_KEY=<Gemini API key>
```

A local Ollama server (no key, nothing leaves the machine):

```bash
export ROLLCAGE_LLM_PROVIDER=openai ROLLCAGE_LLM_MODEL=qwen3 \
  ROLLCAGE_LLM_BASE_URL=http://localhost:11434/v1
```

In a GitHub workflow:

```yaml
- uses: frankTurtle/rollcage/pieces/09-postmortem-drafter@<sha>
  with:
    llm: live
    llm-provider: openai
    llm-base-url: https://dashscope-intl.aliyuncs.com/compatible-mode/v1
    llm-model: qwen-plus
    llm-api-key: ${{ secrets.DASHSCOPE_API_KEY }}
```

## What differs between providers

- **Request fields.** OpenAI's own API gets `max_completion_tokens` and, where a piece asks for an
  effort level, `reasoning_effort` (`xhigh` and `max` map to `high`). Other endpoints get
  `max_tokens` and no effort field, because some refuse fields they do not know.
- **JSON mode.** When a piece parses the reply as JSON, OpenAI-compatible endpoints get
  `response_format: {"type": "json_object"}` (OpenAI, Ollama, vLLM, Qwen and Gemini support it).
  Small local models follow JSON formats far more reliably with it. Set
  `ROLLCAGE_LLM_JSON_MODE=schema` to send the reply's JSON Schema instead
  (`response_format: json_schema`), which Ollama, vLLM and OpenAI enforce; `off` sends neither.
- **Tool calls.** Pieces 13 and 15 drive an agent loop. With Anthropic, piece 13 uses native tool
  calls. With an OpenAI-compatible model, both use Escapement's JSON turn protocol, which works with
  any chat model, including small local ones. Three common slips are repaired before parsing (an
  object `say`, no `say` on a tool-call turn, a bare final answer); any other reply that breaks the
  format becomes a repair turn. On a free local `qwen3:8b`, piece 13 completed a full run with an
  approving reviewer and an identical replay (2026-12-16).
- **Output quality.** The prompts were written and tuned on Claude. Every piece validates model
  output against a schema and falls back to its deterministic result when the output does not
  validate, so a weaker model gives a plainer result, never a wrong one. Measure before you switch.
- **Recorded fixtures.** Fixtures are keyed by system prompt, prompt and model id, so recordings
  from one model never answer for another.

## Software factory (piece 15)

`factory.yaml` names the model:

```yaml
model:
  provider: openai
  model: qwen-plus
  baseUrl: https://dashscope-intl.aliyuncs.com/compatible-mode/v1
  secret: DASHSCOPE_API_KEY
sandbox:
  egressAllow: [dashscope-intl.aliyuncs.com, registry.npmjs.org]
```

The base URL must be https and its host must be in `sandbox.egressAllow`. The workflow template
passes the key in a file named after `model.secret`: rename `ANTHROPIC_API_KEY` (the secret and the
`ANTHROPIC_API_KEY_FILE` variables) in `.github/workflows/software-factory.yml` to match, and add
the host to the workflow's `allowed-endpoints`.

## Piece 08 on AWS Lambda

The Lambda reads the key from Secrets Manager (`LLM_KEY_SECRET_ARN`, or the older
`ANTHROPIC_KEY_SECRET_ARN`) and passes only `ROLLCAGE_LLM_PROVIDER`, `ROLLCAGE_LLM_MODEL`,
`ROLLCAGE_LLM_BASE_URL` and `ANTHROPIC_MODEL` from its environment to the client.

See [ADR 0018](decisions/0018-provider-neutral-model-client.md) for why it works this way.
