import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { startServer, makeNet, defaultRoutes, readCall, waitFor, KEY, REPO_URL } from './helpers/review-world.mjs';

const settle = () => new Promise((r) => setTimeout(r, 50));

describe('AC73 closing the connection aborts the provider call and the tools', () => {
  it('mid provider call: the fake records aborted and no read follows', async () => {
    const provider = createFakeProvider({ turns: [{ toolCalls: [readCall()] }, { hang: true }] });
    const srv = await startServer({ provider });
    const ac = new AbortController();
    try {
      const pending = fetch(srv.url, { method: 'POST', headers: { 'x-provider-key': KEY }, body: JSON.stringify({ firmware: 'shrub' }), signal: ac.signal }).then((r) => r.text()).catch(() => null);
      await waitFor(() => provider.requests.length === 2);
      const readsBefore = srv.net.transport.requests.length;
      assert.equal(provider.aborted, false);
      ac.abort();
      await pending;
      await waitFor(() => provider.aborted);
      await settle();
      assert.equal(provider.aborted, true);
      assert.equal(srv.net.transport.requests.length, readsBefore, 'no read after the disconnect');
      assert.equal(provider.requests.length, 2, 'no further provider call, no final call');
    } finally {
      await srv.close();
    }
  });

  it('mid tool read: the read is cut and the next tool call is never started', async () => {
    const routes = {
      ...defaultRoutes(),
      'github.com/o/slow': { stream: (async function* () { await new Promise(() => {}); yield Buffer.from('never'); })() },
    };
    const net = makeNet(routes);
    const provider = createFakeProvider({
      turns: [{ toolCalls: [readCall('https://github.com/o/slow'), readCall(REPO_URL)] }],
      repeatLast: true,
    });
    const srv = await startServer({ provider, net });
    const ac = new AbortController();
    try {
      const pending = fetch(srv.url, { method: 'POST', headers: { 'x-provider-key': KEY }, body: JSON.stringify({ firmware: 'shrub' }), signal: ac.signal }).then((r) => r.text()).catch(() => null);
      await waitFor(() => net.transport.requests.some((r) => r.path === '/o/slow'));
      ac.abort();
      await pending;
      await settle();
      assert.ok(!net.transport.requests.some((r) => r.path === '/o/r'), 'the second read never started');
      assert.equal(provider.requests.length, 1, 'no provider call after the disconnect');
    } finally {
      await srv.close();
    }
  });
});
