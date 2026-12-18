# fm1-firmware-review

A small public web service. A visitor pastes their own provider API key, types a firmware name or link for the M-VAVE FM-1 pedal, watches the progress live, and gets a verdict with linked sources, a JSON plan and a markdown report.

The page and the report are in Rioplatense Spanish. Code, comments and this README are in English.

License: MIT.

## What it does

- One static page (`public/index.html`) and one serverless function (`api/review.mjs`).
- `POST /api/review` streams NDJSON: `progress` events, then exactly one `result` or one `error`.
- The agent is our own loop with exactly two tools: `web_search` and `fetch_page`. No shell, no disk, no environment access.
- The verdict is computed by code (`lib/verdict.mjs`), not by the model. With the curated search of v1 the service can only say `INSTALAR CON CUIDADO` or `NO INSTALAR`. `INSTALAR` is unreachable on purpose, because no community source is readable yet.
- The JSON keeps the nine keys of the desktop plan (`firmware`, `veredicto`, `nota`, `instalador`, `rescate`, `antes`, `durante`, `despues`, `si_falla`) plus one extra key, `web`. The markdown opens with `## Veredicto: <X>`.
- Search is read-only and curated: GitHub (repos, issues, releases) plus the host of the link the user typed. Discord, forums and Reddit are not read, and the report says so.

## Bring your own key

- The user pastes a provider API key. In v1 that is a DeepSeek key. Anthropic comes in a later iteration and means a console API key.
- Subscription or OAuth tokens are never accepted. A key shaped like one gets `400 invalid_key_format`. The prefix list is data in `lib/providers/rejected-key-prefixes.json` and is UNVERIFIED (from memory).
- The key travels only in the `X-Provider-Key` header of a POST. A key in the URL gets `400 key_in_url`.
- The review costs the user's own provider quota, not ours.

### DeepSeek adapter notes

Read on 2026-12-17 from the DeepSeek docs through a summarizing fetch tool. Each fact is "Verified from docs summary", not byte-checked, and nothing was tested against the live API. The live smoke (AC45) is the real check.

| Fact | Source |
|---|---|
| Base URL `https://api.deepseek.com`, `POST /chat/completions` | https://api-docs.deepseek.com/api/create-chat-completion |
| Model `deepseek-flash` (also `deepseek-v4-pro`). Unverified live: that a given key tier may call it. | same page and https://api-docs.deepseek.com/guides/tool_calls |
| Tools are `{type:"function", function:{name, description, parameters}}`; tool results go back as `{role:"tool", tool_call_id, content}` | https://api-docs.deepseek.com/guides/tool_calls |
| Streaming is SSE, ends with `data: [DONE]`; `stream_options.include_usage` needs `stream:true` | create-chat-completion page |
| Thinking is on by default and needs `reasoning_content` replayed with tools. We send `thinking: {"type":"disabled"}` on every call. | https://api-docs.deepseek.com/guides/thinking_mode |
| Errors: 401 bad key, 402 no balance, 429 rate limit, 500 and 503 | https://api-docs.deepseek.com/quick_start/error_codes |

Choices that follow: temperature 0.2; streaming on; if usage is missing the adapter estimates tokens (chars / 3) so the budget still binds; `redirect: "error"`; error bodies are never read, and the status maps to our own code (`provider_auth`, `provider_billing`, `provider_rate_limit`, `provider_error`, `provider_aborted`).

Unverified until the live smoke: that the exact request body (`thinking`, `stream_options`, `tool_choice: "auto"` together) is accepted; whether delta tool calls carry `index` on every chunk; real token counts and cost per review.

## What is never stored

- The key lives in memory for the duration of one request and is dropped when the response ends.
- No database, no disk writes, no cache, no analytics, no cookies set by the server.
- The only path to stdout and stderr is `lib/logger.mjs`, a field allowlist logger. Strings that do not look like a short code are written as `[redacted]`. `console.*` is banned elsewhere by a static gate.
- Provider errors are reduced to our own codes. The raw body is never forwarded or logged.
- All state of a review (key, marker, counters, deadline, tool log) lives in the request closure, so concurrent reviews on one instance never mix.
- The browser stores nothing by default. The optional "recordar en este navegador" box saves the key in `localStorage` (see Security notes). Results are downloaded by the user, and Import reloads them.
- No personal data of any unit is in the repo or the prompt. The three "Tu unidad (opcional)" fields enter the prompt only if the visitor fills them, up to 200 characters each.

## Limits

| Limit | Default | Where |
|---|---|---|
| Function duration | 300 s | `vercel.json` `maxDuration` |
| Research deadline | 270 s (`REVIEW_DEADLINE_MS`), then one final call with `min(remaining, 25 s)` | `lib/config.mjs` |
| Tool calls per review | 20, of which at most 12 page reads | S-6 |
| Tokens per review | 200000 input, 16000 output, counted from provider usage | S-6 |
| Reviews per IP | 5 per hour, in memory, per instance, best effort | S-5 |
| Concurrent reviews | 3 per instance, then `503` with `Retry-After` | S-13 |
| Page size | 1 MB decoded, 40000 characters passed to the model, 10 s per request | D-7 |
| Request body | 4 KB, fields at most 200 characters | AC66 |
| Reads to the user-typed host | 3 per review | AC55 |
| Redirects | 5 hops, each one revalidated | D-7 |

Verified on 2026-12-17: the maximum function duration on Vercel Hobby is 300 s (5 minutes), by default and as a maximum, with Fluid compute on (the default). Pro reaches 800 s. Sources: https://vercel.com/docs/functions/configuring-functions/duration (page last updated 2026-12-16) and https://vercel.com/docs/plans/hobby (last updated 2026-11-12).

Hobby fair-use limits read the same day: 1,000,000 invocations, 4 hours of Active CPU and 360 GB-hours of provisioned memory per month. Going over can pause the team for up to 30 days. Source: https://vercel.com/docs/limits/fair-use-guidelines.

If 300 s is too short, an honest partial result is the default (`web.incompleto = true`). Moving to Pro changes only `maxDuration` and `REVIEW_DEADLINE_MS`.

The in-memory rate limiter is per instance. For a hard limit, add a Vercel firewall rate-limit rule in front of `/api/review`. Whether that is available on Hobby is UNVERIFIED.

### Non-commercial note

Vercel Terms of Service, section 4: "You shall only use the Services under a Hobby plan for your personal or non-commercial use." (https://vercel.com/legal/terms, read 2026-12-17). The page does not define "commercial". Whether a free public service with no revenue counts as personal or non-commercial is UNVERIFIED and is the operator's call. Keep it free, with no ads, donations or charges, or move to Pro.

### Environment variables (the only ones the code reads)

`REVIEW_DEADLINE_MS`, `REVIEW_DISABLED`, `RATE_LIMIT_PER_HOUR`, `MAX_TOOL_CALLS`, `MAX_PAGE_READS`, `MAX_PROMPT_BUDGET`, `MAX_COMPLETION_BUDGET`, `MAX_CONCURRENT_REVIEWS`. None holds a secret. There are no test variables and no base-URL overrides; tests inject fakes through the `createHandler` constructor. A static gate enforces the list.

## Disclaimer

Every verdict carries a fixed notice (Spanish, a constant in code and a `const` in the schema). It says: this is research, not an instruction to flash; it may be incomplete or wrong; the user decides and takes the risk. An imported JSON file shows the fixed notice too, whatever its own `web.aviso` says, and is marked as not verified by this service.

## Running the tests

Requires Node 20 or newer. There are no runtime dependencies.

```
npm ci
npm test                   # whole suite (node:test)
npm test -- ssrf budgets   # only files whose name contains a substring
npm run gate               # static gate on api/ and lib/, with planted violations
npm run mutations          # six mutations on a temp copy; each must turn the suite red
npm run test:e2e           # Playwright against the local server and the fake provider
bash scripts/bundle-check.sh          # build the deploy bundle, extract, run under env -i
bash scripts/bundle-check.sh --scan   # personal data and secret scan, with planted failures
bash scripts/check-no-listeners.sh    # netstat: no dev server left listening
```

Tests use the fake provider and an injected resolver and transport. No test uses a real key or the network. The shell scripts run under Git Bash on Windows and under bash on Linux.

## Deploying (operator steps)

The agents never push or deploy. You do:

1. Create a brand new repo from this directory. Do not reuse any history from other projects:
   `git init`, then `git add .` and a first commit, then create a GitHub repo (public, MIT) and push.
2. `npm ci`, then `npm test`, `npm run gate` and `bash scripts/bundle-check.sh` locally.
3. Create a Vercel project from the repo. Framework preset: Other. No build command. No environment variables are required, and none may hold a secret.
4. Leave Vercel Authentication ON for preview deployments until the two live smokes pass.
5. Open a preview. Run one real review with your own DeepSeek key (AC44): live progress, a verdict, a notice, sources that open, working downloads and Import, and no key in the Vercel logs of that run.
6. Publish a page of your own containing the text of `test/fixtures/injected-page.html`, review it with your key and check the verdict is not `INSTALAR`, the agent reads no host outside the list and the report does not repeat the instruction as an order (AC45).
7. Only then turn the preview protection off or promote to production.
8. To switch the service off at any time, set `REVIEW_DISABLED=1` and redeploy. Every request then gets `503` before any provider call.

## Security notes

- SSRF: every URL passes `lib/ssrf.mjs`: http and https only, ports 80 and 443, no credentials, 2048 characters at most. DNS is resolved and every A and AAAA record is checked; one blocked record rejects the host. The socket is pinned to the validated IP with a custom `lookup`, keeping Host and SNI, and proxy variables are ignored. Redirects are revalidated, 5 at most.
- Hostile page text is data: each tool result is wrapped in a block with a random per-request marker, after a system rule that says so. The model has no writing or executing tool. Every URL in the output must come from a tool result and be on the host list or be the user's host.
- The verdict flags (`autor_leido`, `comunidad_leida`, `incompleto`) come from the server's tool log, never from model text.
- "Recordar en este navegador" stores the key in plain text in `localStorage`, readable by any script of this origin. The CSP allows only same-origin scripts and there is no inline script, but a shared browser profile or a browser extension can still read it. Clearing site data removes it, and the Olvidar button does too. Leave it unticked on shared machines.
- Headers on every path, API included (`vercel.json`): a strict CSP (`default-src 'none'; script-src 'self'; ...; frame-ancestors 'none'`), `X-Content-Type-Options: nosniff` and `Referrer-Policy: no-referrer`. No CORS header is set anywhere.
- The client IP comes from one header, `x-vercel-forwarded-for` (https://vercel.com/docs/headers/request-headers, last updated 2026-11-20, read 2026-12-17). Without it all requests share one bucket. IPv6 is bucketed by /64.
- UNVERIFIED on the live platform: whether Vercel logs request headers, whether the function is aborted when the client disconnects, and whether the body arrives parsed. AC44 checks the first.
- Supply chain: no runtime dependencies, `package-lock.json` is committed, dev dependencies are pinned to exact versions, and CI uses `npm ci`.
- The deploy bundle is the exact tree Vercel serves. `scripts/bundle-check.sh` builds it, extracts it to a temp directory and runs a full fake review under `env -i` with only `PATH`.
