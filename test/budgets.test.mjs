import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { loadConfig } from '../lib/config.mjs';
import { assertPlan } from '../lib/schema.mjs';
import { createFakeClock } from './helpers/fake-clock.mjs';
import { runDirect, goodTurns, modelAnswer, searchCall, readCall, waitFor } from './helpers/review-world.mjs';

const CFG = loadConfig({});
const researchRequests = (p) => p.requests.filter((r) => r.tools.length > 0);
const finalRequests = (p) => p.requests.filter((r) => r.tools.length === 0);

describe('AC18 tool-call cap', () => {
  it('a runaway model stops at the cap; the provider sees exactly cap research requests', async () => {
    const provider = createFakeProvider({ turns: [{ toolCalls: [searchCall] }], repeatLast: true });
    const out = await runDirect({ provider });
    assert.equal(out.stop, 'tool_budget');
    assert.equal(researchRequests(provider).length, CFG.maxToolCalls);
    assert.equal(out.toolbox.counters.calls, CFG.maxToolCalls);
    assert.equal(finalRequests(provider).length, 1, 'plus the single final call without tools');
    assert.equal(out.result.web.incompleto, true);
    assert.notEqual(out.result.veredicto, 'INSTALAR');
    assertPlan(out.result);
  });

  it('page reads are capped separately and mark the review incomplete', async () => {
    const provider = createFakeProvider({
      turns: [{ toolCalls: [readCall()] }, { toolCalls: [readCall()] }, { toolCalls: [readCall()] }, { content: modelAnswer() }],
    });
    const out = await runDirect({ provider, config: { maxPageReads: 2 } });
    assert.equal(out.transport.requests.filter((r) => r.host === 'github.com').length, 2);
    assert.equal(out.result.web.incompleto, true);
  });
});

describe('AC19 token cap', () => {
  it('usage that crosses the input cap stops the loop in that turn', async () => {
    const provider = createFakeProvider({
      turns: [{ toolCalls: [searchCall], usage: { inputTokens: CFG.maxInputTokens + 1, outputTokens: 10 } }],
      repeatLast: true,
    });
    const out = await runDirect({ provider });
    assert.equal(out.stop, 'token_budget');
    assert.equal(provider.requests.length, 1, 'no further provider call once the cap is crossed');
    assert.equal(out.toolbox.counters.calls, 0, 'tools of the crossing turn are not run');
    assert.equal(out.result.web.incompleto, true);
    assertPlan(out.result);
  });

  it('usage that crosses the output cap also stops', async () => {
    const provider = createFakeProvider({
      turns: [{ toolCalls: [searchCall], usage: { inputTokens: 100, outputTokens: CFG.maxOutputTokens } }],
      repeatLast: true,
    });
    const out = await runDirect({ provider });
    assert.equal(out.stop, 'token_budget');
    assert.equal(provider.requests.length, 1);
  });
});

describe('AC20 deadline', () => {
  it('past the deadline: one final call without tools, a valid incomplete result, no tool call after', async () => {
    const clock = createFakeClock();
    const provider = createFakeProvider({
      turns: [
        { toolCalls: [readCall()] },
        () => {
          clock.advance(CFG.deadlineMs + 1000); // the deadline passes during this call
          return { toolCalls: [readCall()] };
        },
        { content: modelAnswer() },
      ],
    });
    const out = await runDirect({ provider, clock });
    assert.equal(out.stop, 'deadline');
    assert.equal(finalRequests(provider).length, 1);
    assert.equal(provider.requests.at(-1).tools.length, 0);
    assert.equal(out.transport.requests.filter((r) => r.host === 'github.com').length, 1, 'no read after the deadline');
    assert.equal(out.result.web.incompleto, true);
    assert.notEqual(out.result.veredicto, 'INSTALAR');
    assertPlan(out.result);
  });

  it('tools requested after the deadline are not dispatched', async () => {
    const clock = createFakeClock();
    const provider = createFakeProvider({
      turns: [
        () => {
          clock.advance(CFG.deadlineMs - 1); // just before: the call completes normally
          return { toolCalls: [readCall(), readCall()] };
        },
      ],
    });
    // advance past the deadline between the two tool calls, via the transport
    const net = (await import('./helpers/review-world.mjs')).makeNet({
      'github.com/o/r': () => {
        clock.advance(5);
        return { body: '<p>page</p>' };
      },
    });
    const out = await runDirect({ provider, clock, net });
    assert.equal(net.transport.requests.length, 1, 'second read is refused after the deadline');
    assert.equal(out.stop, 'deadline');
  });
});

describe('AC58 max_tokens on every request', () => {
  it('is defined and never above the remaining output cap', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    await runDirect({ provider });
    let used = 0;
    for (const r of provider.requests) {
      assert.ok(Number.isInteger(r.maxTokens) && r.maxTokens > 0);
      assert.ok(r.maxTokens <= CFG.maxOutputTokens - used);
      used += 20; // the fake reports 20 output tokens per call
    }
  });
});

describe('AC59 worst case does not fit', () => {
  it('input budget too small for the next call: the provider receives nothing', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const out = await runDirect({ provider, config: { maxInputTokens: 500 } });
    assert.equal(provider.requests.length, 0);
    assert.equal(out.result.web.incompleto, true);
    assert.equal(out.result.veredicto, 'NO INSTALAR');
  });

  it('output budget too small: no call either', async () => {
    const provider = createFakeProvider({ turns: goodTurns() });
    const out = await runDirect({ provider, config: { maxOutputTokens: 200 } });
    assert.equal(provider.requests.length, 0);
    assert.equal(out.result.web.incompleto, true);
  });
});

describe('AC60 final call has its own deadline', () => {
  async function finalHang({ maxToolCalls, expectMs, advanceFirst }) {
    const clock = createFakeClock();
    const provider = createFakeProvider({
      turns: [
        () => {
          if (advanceFirst) clock.advance(advanceFirst);
          return { toolCalls: [readCall()] };
        },
        { hang: true },
      ],
    });
    const run = runDirect({ provider, clock, config: { maxToolCalls } });
    await waitFor(() => provider.requests.length === 2);
    const finalTimers = clock.pending().filter((t) => t.ms === expectMs);
    assert.equal(finalTimers.length, 1, `a pending timer of ${expectMs} ms exists for the final call`);
    clock.advance(expectMs);
    const out = await run;
    assert.equal(out.result.veredicto, 'NO INSTALAR');
    assert.equal(out.result.web.incompleto, true);
    assertPlan(out.result);
    return out;
  }

  it('min(remaining, 25 s) is 25 s when the budget ended early', async () => {
    const out = await finalHang({ maxToolCalls: 1, expectMs: 25000 });
    assert.equal(out.stop, 'tool_budget');
  });

  it('min(remaining, 25 s) is the remaining margin when the deadline already passed', async () => {
    await finalHang({ maxToolCalls: 20, expectMs: 15000, advanceFirst: CFG.deadlineMs });
  });
});
