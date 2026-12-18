// Minimal stand-in for the agent loop, used ONLY by lane B tests (AC12, AC13, AC14).
// The real loop (budgets, deadline, verdict) is lane E's. This one just alternates a scripted
// fake provider and the real toolbox dispatcher, wrapping tool output like the real loop must.

/**
 * @param {object} o
 * @param {{definitions: object[], dispatch: Function}} o.toolbox
 * @param {{systemRule: string}} o.wrapper
 * @param {(turn: number) => {toolCalls?: {name: string, args: object}[], text?: string}} o.script
 */
export async function runMiniLoop({ toolbox, wrapper, script, userText = 'Review SHRUB 1.07' }) {
  const providerRequests = [];
  const messages = [
    { role: 'system', content: `You review firmware. ${wrapper.systemRule}` },
    { role: 'user', content: userText },
  ];
  for (let turn = 0; turn < 10; turn++) {
    providerRequests.push({ tools: toolbox.definitions.map((d) => d.name), messages: structuredClone(messages) });
    const reply = script(turn);
    messages.push({ role: 'assistant', content: reply.text ?? '', toolCalls: reply.toolCalls ?? [] });
    if (!reply.toolCalls?.length) break;
    for (const call of reply.toolCalls) {
      const out = await toolbox.dispatch(call.name, call.args);
      messages.push({ role: 'tool', name: call.name, content: out.content });
    }
  }
  return { providerRequests, messages };
}
