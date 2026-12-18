// The review loop (T5, D-6, D-9, D-18). Two tools, hard budgets counted by the server,
// one AbortController per review (owned by the caller), a final no-tools call, and a
// model-free NO INSTALAR when that call cannot be made or fails.
//
// Everything a review needs is created inside runReview() or passed in by the handler's request
// closure. There is no module-level state (AC72).

import { deadlineSignal } from '../clock.mjs';
import { DEADLINE_MARGIN_MS } from '../config.mjs';
import { finalizeResult } from '../verdict.mjs';
import { buildInitialMessages, FINAL_INSTRUCTION } from './prompt.mjs';

export const MAX_TOKENS_PER_CALL = 4000; // S-6, AC58
export const MIN_CALL_TOKENS = 256; // below this a call is not worth making
const FINAL_OUTPUT_RESERVE = MAX_TOKENS_PER_CALL; // research stops early enough for the final call to fit

/** A review that ends in an error event instead of a result (bad key, billing, rate limit). */
export class ReviewError extends Error {
  constructor(code) {
    super(`review error: ${code}`);
    this.name = 'ReviewError';
    this.code = code;
  }
}

/** The client went away. The handler stops without writing anything more. */
export class ClientGone extends Error {
  constructor() {
    super('client disconnected');
    this.name = 'ClientGone';
  }
}

const USER_ACTIONABLE = new Set(['provider_auth', 'provider_billing', 'provider_rate_limit']);

/** Conservative token estimate: 3 characters per token over everything we are about to send. */
export function estimateTokens(messages, tools) {
  return Math.ceil((JSON.stringify(messages).length + (tools?.length ? JSON.stringify(tools).length : 0)) / 3);
}

function hostOf(raw) {
  try {
    return new URL(String(raw)).hostname.slice(0, 100);
  } catch {
    return null;
  }
}

/**
 * @param {object} o
 * @param {{id: string, complete: Function}} o.provider
 * @param {string} o.apiKey                       only ever handed to provider.complete
 * @param {{firmware: string, unit?: object}} o.input
 * @param {{dispatch: Function, definitions: object[], counters: object, log: object}} o.toolbox
 * @param {{marker: string, systemRule: string, wrap: Function}} o.wrapper
 * @param {object} o.config                       lib/config.mjs shape
 * @param {{now: Function, setTimeout: Function, clearTimeout: Function}} o.clock
 * @param {AbortSignal} o.signal                  the single per-review signal; aborts when the client leaves
 * @param {(event: object) => void} [o.emit]
 * @returns {Promise<{result: object, stop: string|null, stats: object}>}
 */
export async function runReview({ provider, apiKey, input, toolbox, wrapper, config, clock, signal, emit = () => {} }) {
  const startedAt = clock.now();
  const deadlineAt = startedAt + config.deadlineMs;
  const hardEndAt = deadlineAt + DEADLINE_MARGIN_MS; // final call must end before the platform limit
  const state = { usedIn: 0, usedOut: 0, stop: null, incomplete: false };
  const messages = buildInitialMessages(wrapper, input);

  const stop = (reason) => {
    state.stop ??= reason;
    state.incomplete = true;
  };
  const stats = () => ({ calls: toolbox.counters.calls, pages: toolbox.counters.pageReads, tokens_in: state.usedIn, tokens_out: state.usedOut });
  const checkClient = () => {
    if (signal.aborted) throw new ClientGone();
  };

  /** Budget check for the next provider call. Returns max_tokens, or null when it must not be made. */
  function budgetFor(kind, tools) {
    const outLeft = config.maxOutputTokens - state.usedOut - (kind === 'research' ? FINAL_OUTPUT_RESERVE : 0);
    const maxTokens = Math.min(MAX_TOKENS_PER_CALL, outLeft);
    if (maxTokens < MIN_CALL_TOKENS) return null;
    const est = estimateTokens(messages, tools);
    // A research call also leaves room for a final call of about the same input size.
    const need = kind === 'research' ? est * 2 : est;
    if (state.usedIn + need > config.maxInputTokens) return null; // guard:token-cap
    return maxTokens;
  }

  async function callProvider({ tools, maxTokens, sig }) {
    try {
      const res = await provider.complete({ apiKey, messages, tools, maxTokens, signal: sig });
      state.usedIn += res.usage?.inputTokens ?? 0;
      state.usedOut += res.usage?.outputTokens ?? 0;
      return res;
    } catch (err) {
      checkClient();
      if (err?.code === 'provider_aborted') return { aborted: true };
      if (USER_ACTIONABLE.has(err?.code)) throw new ReviewError(err.code);
      return { failed: true };
    }
  }

  // ---- research phase -------------------------------------------------------------------
  const research = deadlineSignal(signal, deadlineAt - clock.now(), clock);
  let finalText = null;
  try {
    for (;;) {
      checkClient();
      if (clock.now() >= deadlineAt) { stop('deadline'); break; }
      if (toolbox.counters.calls >= config.maxToolCalls) { stop('tool_budget'); break; } // guard:tool-cap
      const maxTokens = budgetFor('research', toolbox.definitions);
      if (maxTokens === null) { stop('token_budget'); break; }

      emit({ type: 'progress', stage: 'thinking', calls: toolbox.counters.calls });
      const res = await callProvider({ tools: toolbox.definitions, maxTokens, sig: research.signal });
      if (res.aborted) { stop('deadline'); break; }
      if (res.failed) { stop('provider_error'); break; }

      messages.push(res.message);
      if (state.usedIn >= config.maxInputTokens || state.usedOut >= config.maxOutputTokens) { stop('token_budget'); } // guard:token-cap
      if (res.toolCalls.length === 0) {
        finalText = typeof res.message.content === 'string' ? res.message.content : '';
        break;
      }
      await runToolCalls(res.toolCalls);
      if (state.stop) break;
    }
  } finally {
    research.dispose();
  }

  async function runToolCalls(calls) {
    for (const call of calls) {
      checkClient();
      let out;
      if (state.stop || clock.now() >= deadlineAt) {
        stop(state.stop ?? 'deadline');
        out = { content: 'tool_error: review_budget_reached' };
      } else if (toolbox.counters.calls >= config.maxToolCalls) {
        stop('tool_budget');
        out = { content: 'tool_error: tool_call_limit' };
      } else if (call.name === 'fetch_page' && toolbox.counters.pageReads >= config.maxPageReads) {
        toolbox.counters.calls += 1; // a refused call still counts (AC14)
        state.incomplete = true;
        out = { content: 'tool_error: page_read_limit' };
      } else {
        const host = call.name === 'fetch_page' ? hostOf(call.arguments?.url) : null;
        emit({ type: 'progress', stage: call.name === 'fetch_page' ? 'reading' : 'searching', ...(host ? { host } : {}), calls: toolbox.counters.calls + 1 });
        out = await toolbox.dispatch(call.name, call.arguments ?? call.rawArguments, { signal: research.signal });
        checkClient();
      }
      messages.push({ role: 'tool', tool_call_id: call.id, content: out.content });
    }
  }

  // ---- final call -----------------------------------------------------------------------
  if (finalText === null || !looksLikeJson(finalText)) {
    finalText = null;
    const remaining = hardEndAt - clock.now();
    const maxTokens = state.stop === 'provider_error' ? null : remaining > 0 ? budgetFor('final', []) : null;
    if (maxTokens === null) {
      if (!state.stop) stop('final_skipped');
      else state.incomplete = true;
    } else {
      emit({ type: 'progress', stage: 'concluding', calls: toolbox.counters.calls });
      messages.push({ role: 'user', content: FINAL_INSTRUCTION });
      const fin = deadlineSignal(signal, Math.min(remaining, config.finalCallMs), clock);
      try {
        const res = await callProvider({ tools: [], maxTokens, sig: fin.signal });
        if (res.aborted || res.failed) stop(res.aborted ? 'final_timeout' : 'provider_error');
        else finalText = typeof res.message.content === 'string' ? res.message.content : '';
      } finally {
        fin.dispose();
      }
    }
  }

  checkClient();
  emit({ type: 'progress', stage: 'verifying' });
  const result = finalizeResult({
    modelText: finalText,
    log: toolbox.log,
    userInput: input.firmware,
    loopIncomplete: state.incomplete,
    providerId: provider.id,
    revisado: new Date(clock.now()).toISOString(),
  });
  return { result, stop: state.stop, stats: stats() };
}

function looksLikeJson(text) {
  const a = text.indexOf('{');
  return a >= 0 && text.lastIndexOf('}') > a;
}
