# DeepSeek API notes (README fragment, lane G folds this into README.md)

Read on 2026-12-17 from the current docs. The pages were fetched through a summarizing fetch tool, not a raw HTTP read, so each fact is "Verified from docs summary" and not byte-checked. Nothing here was tested against the live API; the live smoke (AC45) is the real check.

## Facts used by `lib/providers/deepseek.mjs`

| Fact | Status | Source |
|---|---|---|
| Base URL `https://api.deepseek.com`, path `POST /chat/completions` | Verified (docs) | https://api-docs.deepseek.com/api/create-chat-completion |
| Model names `deepseek-flash` and `deepseek-v4-pro`. We use `deepseek-flash`. | Verified (docs). Unverified live: that this key tier can call it. | https://api-docs.deepseek.com/api/create-chat-completion and https://api-docs.deepseek.com/guides/tool_calls |
| Tools are `{type:"function", function:{name, description, parameters}}`; `tool_choice` is `none`/`auto`/`required`/named, default `auto` with tools | Verified (docs) | create-chat-completion page |
| Response tool calls: `message.tool_calls[]` with `id`, `type:"function"`, `function.name`, `function.arguments` (a JSON string that may be invalid) | Verified (docs) | create-chat-completion page |
| Tool result goes back as `{role:"tool", tool_call_id, content}` after the assistant message that held the call | Verified (docs) | https://api-docs.deepseek.com/guides/tool_calls |
| Streaming: `stream:true`, SSE `data:` lines, ends with `data: [DONE]`; tool-call first chunk has `id`, `type`, `function.name`, later chunks only argument fragments (matched by `index`) | Verified (docs) for fields; `index` on delta tool calls follows the OpenAI shape and is Unverified in the DeepSeek text | create-chat-completion page |
| `stream_options:{include_usage:true}` requires `stream:true` (else 400). Usage arrives on the last chunk; no separate usage-only chunk | Verified (docs) | create-chat-completion page |
| Usage fields: `prompt_tokens`, `completion_tokens`, `total_tokens`, cache hit/miss fields | Verified (docs) | create-chat-completion page |
| `finish_reason`: `stop`, `length`, `content_filter`, `tool_calls`, `insufficient_system_resource`, `aborted` | Verified (docs) | create-chat-completion page |
| `max_tokens` 1..393216 | Verified (docs) | create-chat-completion page |
| Thinking is ON by default. With `tools`, `reasoning_content` must be passed back on every later request, or the API returns 400. `required` and named `tool_choice` return 400 in thinking mode | Verified (docs) | https://api-docs.deepseek.com/guides/thinking_mode |
| Thinking off: `thinking: {"type":"disabled"}` | Verified (docs) | thinking_mode and tool_calls pages |
| Errors: 400, 401 bad key, 402 no balance, 422, 429 rate limit, 500, 503 (408, 413, 504 are for uploads) | Verified (docs) | https://api-docs.deepseek.com/quick_start/error_codes |
| The tool-calling guide page `/guides/function_calling` (Atlas got 404) is now `/guides/tool_calls` | Verified | https://api-docs.deepseek.com/guides/tool_calls |
| API also offers its own `deepseek_web_search` and `deepseek_read_url` tools | Verified (docs, create-chat-completion `tools`). NOT used in v1: the plan allows exactly our two tools (D-6, AC13). Worth a look for M2 (D-10 native search). | create-chat-completion page |

## Choices that follow

- Thinking is disabled on every call, so we never store or replay `reasoning_content`. This keeps the loop provider-neutral. Cost: less reasoning per turn. Revisit only if the live smoke shows weak verdicts.
- Temperature 0.2 (applies only with thinking off).
- Streaming is on, so the adapter can abort mid-answer and read usage from the last chunk. If the provider omits usage the adapter estimates tokens (chars / 3, conservative) and flags `estimated: true`, so the budget still binds.
- Redirects: the adapter passes `redirect: "error"`. A 3xx becomes our `provider_error`. The base URL is a code constant; no env var or request field changes it.
- Error bodies are never read. Status maps to an own code: 401/403 `provider_auth`, 402 `provider_billing`, 429 `provider_rate_limit`, everything else `provider_error`. A caller abort is `provider_aborted`.
- Key shape: printable ASCII, 8 to 256 chars, no spaces or line breaks, and no prefix from `lib/providers/rejected-key-prefixes.json` (`sk-ant-oat`, UNVERIFIED, from memory). DeepSeek key prefix is not enforced (not verified).

## Unverified, for the live smoke (AC45)

- That `deepseek-flash` accepts the exact body in `test/fixtures/deepseek-request.json` (notably `thinking`, `stream_options`, `tool_choice:"auto"` together).
- Whether delta tool calls carry `index` on every chunk.
- Real token counts and cost per review.
- Rate limits and concurrency limits of a normal user key.
