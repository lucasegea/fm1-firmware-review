// DeepSeek adapter (D-14, D-15). OpenAI-compatible chat completions, streamed.
// Facts and Verified/Unverified status: docs/deepseek-notes.md.
//
// Safety rules enforced here:
//  - BASE_URL is a constant. Nothing from a request, env or option can change it.
//  - redirect is "error": a 3xx must never carry the Authorization header elsewhere.
//  - Provider error bodies are never read into our errors. Status maps to an own code.
//  - Every thrown error is a ProviderError built from a code; transport errors are dropped
//    (no `cause`), since a lower layer could echo the header.

import { ProviderError, codeForStatus } from './errors.mjs';
import { fetchTransport } from './transport.mjs';
import { validateKeyFormat } from './key-format.mjs';

export const BASE_URL = 'https://api.deepseek.com';
export const CHAT_PATH = '/chat/completions';
export const MODEL = 'deepseek-flash';
export const MAX_RESPONSE_BYTES = 4 * 1024 * 1024;
const TEMPERATURE = 0.2;

/** Neutral tool definition {name, description, parameters} -> DeepSeek function tool. */
function toWireTool(t) {
  return {
    type: 'function',
    function: { name: t.name, description: t.description ?? '', parameters: t.parameters ?? { type: 'object', properties: {} } },
  };
}

/** Neutral message list is already OpenAI-shaped; copy only the fields the wire accepts. */
function toWireMessage(m) {
  const out = { role: m.role, content: m.content ?? '' };
  if (m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length) out.tool_calls = m.tool_calls;
  if (m.role === 'tool') out.tool_call_id = m.tool_call_id;
  return out;
}

export function buildRequestBody({ messages, tools, maxTokens }) {
  const body = {
    model: MODEL,
    messages: messages.map(toWireMessage),
    max_tokens: maxTokens,
    stream: true,
    stream_options: { include_usage: true },
    // Thinking is off: with tools, thinking mode requires passing reasoning_content back on every turn.
    thinking: { type: 'disabled' },
    temperature: TEMPERATURE,
  };
  if (tools && tools.length) {
    body.tools = tools.map(toWireTool);
    body.tool_choice = 'auto';
  }
  return body;
}

function abortPromise(signal) {
  return new Promise((_, reject) => {
    if (!signal) return;
    const fire = () => reject(new ProviderError('provider_aborted'));
    if (signal.aborted) fire();
    else signal.addEventListener('abort', fire, { once: true });
  });
}

/** Parse an SSE byte stream into chat.completion.chunk objects. */
async function* sseEvents(body, signal) {
  const decoder = new TextDecoder();
  let buf = '';
  let total = 0;
  for await (const part of body) {
    if (signal?.aborted) throw new ProviderError('provider_aborted');
    const text = typeof part === 'string' ? part : decoder.decode(part, { stream: true });
    total += text.length;
    if (total > MAX_RESPONSE_BYTES) throw new ProviderError('provider_error');
    buf += text;
    let nl;
    while ((nl = buf.indexOf('\n')) >= 0) {
      const line = buf.slice(0, nl).replace(/\r$/, '');
      buf = buf.slice(nl + 1);
      if (!line.startsWith('data:')) continue; // comments, keep-alives, other fields
      const data = line.slice(5).trim();
      if (data === '[DONE]') return;
      let obj;
      try { obj = JSON.parse(data); } catch { throw new ProviderError('provider_error'); }
      yield obj;
    }
  }
  // Stream ended without [DONE]; a trailing unterminated data line is still honoured.
  const tail = buf.trim();
  if (tail.startsWith('data:') && tail.slice(5).trim() !== '[DONE]') {
    try { yield JSON.parse(tail.slice(5).trim()); } catch { throw new ProviderError('provider_error'); }
  }
}

function estimateTokens(chars) { return Math.ceil(chars / 3); }

async function readCompletion(body, signal, requestChars) {
  let content = '';
  let finishReason = null;
  let usage = null;
  const calls = []; // by index
  for await (const chunk of sseEvents(body, signal)) {
    if (chunk && chunk.usage && typeof chunk.usage === 'object') usage = chunk.usage;
    const choice = Array.isArray(chunk?.choices) ? chunk.choices[0] : undefined;
    if (!choice) continue;
    if (choice.finish_reason) finishReason = choice.finish_reason;
    const delta = choice.delta;
    if (!delta) continue;
    if (typeof delta.content === 'string') content += delta.content;
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const i = Number.isInteger(tc.index) ? tc.index : calls.length;
        if (i < 0 || i > 63) throw new ProviderError('provider_error');
        const slot = (calls[i] ??= { id: '', name: '', args: '' });
        if (typeof tc.id === 'string' && tc.id) slot.id = tc.id;
        if (typeof tc.function?.name === 'string') slot.name += tc.function.name;
        if (typeof tc.function?.arguments === 'string') slot.args += tc.function.arguments;
      }
    }
  }
  if (!finishReason) throw new ProviderError('provider_error'); // truncated stream
  if (finishReason === 'insufficient_system_resource' || finishReason === 'aborted' || finishReason === 'content_filter') {
    throw new ProviderError('provider_error');
  }

  const toolCalls = calls.filter(Boolean).map((c, n) => {
    let args = null;
    let argumentsError = false;
    try {
      const parsed = c.args.trim() === '' ? {} : JSON.parse(c.args);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) args = parsed;
      else argumentsError = true;
    } catch { argumentsError = true; }
    return { id: c.id || `call_${n}`, name: c.name, arguments: args, argumentsError, rawArguments: c.args };
  });

  let normUsage;
  if (usage && Number.isFinite(usage.prompt_tokens) && Number.isFinite(usage.completion_tokens)) {
    normUsage = { inputTokens: usage.prompt_tokens, outputTokens: usage.completion_tokens, estimated: false };
  } else {
    // The provider did not report usage: count conservatively so budgets still bind (D-9).
    const outChars = content.length + toolCalls.reduce((s, c) => s + c.rawArguments.length + c.name.length, 0);
    normUsage = { inputTokens: estimateTokens(requestChars), outputTokens: estimateTokens(outChars), estimated: true };
  }

  const message = { role: 'assistant', content };
  if (toolCalls.length) {
    message.tool_calls = toolCalls.map((c) => ({ id: c.id, type: 'function', function: { name: c.name, arguments: c.rawArguments || '{}' } }));
  }
  return { message, toolCalls, usage: normUsage, finishReason };
}

/**
 * @param {{ transport?: Function }} [opts]
 */
export function createDeepSeekProvider({ transport = fetchTransport } = {}) {
  return {
    id: 'deepseek',

    validateKey(key) {
      return validateKeyFormat(key);
    },

    /**
     * @param {{ apiKey: string, messages: object[], tools?: object[], maxTokens: number, signal?: AbortSignal }} args
     * @returns {Promise<{message: object, toolCalls: object[], usage: {inputTokens:number, outputTokens:number, estimated:boolean}, finishReason: string}>}
     */
    async complete({ apiKey, messages, tools = [], maxTokens, signal }) {
      if (!Number.isInteger(maxTokens) || maxTokens < 1) throw new ProviderError('provider_error');
      if (signal?.aborted) throw new ProviderError('provider_aborted');
      const payload = JSON.stringify(buildRequestBody({ messages, tools, maxTokens }));
      let res;
      try {
        res = await Promise.race([
          transport({
            url: BASE_URL + CHAT_PATH,
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              accept: 'text/event-stream',
              authorization: `Bearer ${apiKey}`,
            },
            body: payload,
            signal,
            redirect: 'error',
          }),
          abortPromise(signal),
        ]);
      } catch (e) {
        throw e instanceof ProviderError ? e : new ProviderError(signal?.aborted ? 'provider_aborted' : 'provider_error');
      }
      if (!res || !Number.isInteger(res.status)) throw new ProviderError('provider_error');
      if (res.status !== 200) {
        // Never read the body: it may echo the credential.
        try { res.body?.cancel?.(); } catch { /* ignore */ }
        throw new ProviderError(codeForStatus(res.status), { status: res.status });
      }
      if (!res.body) throw new ProviderError('provider_error');
      try {
        return await Promise.race([readCompletion(res.body, signal, payload.length), abortPromise(signal)]);
      } catch (e) {
        throw e instanceof ProviderError ? e : new ProviderError(signal?.aborted ? 'provider_aborted' : 'provider_error');
      }
    },
  };
}

