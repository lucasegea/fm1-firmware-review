import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { createFakeProvider } from '../lib/providers/fake.mjs';
import { loadConfig, CLIENT_IP_HEADER } from '../lib/config.mjs';
import { clientBucket, bucketForIp, createLimiter, SHARED_BUCKET } from '../lib/limiter.mjs';
import { createFakeClock } from './helpers/fake-clock.mjs';
import { startServer, postReview, goodTurns, waitFor, KEY } from './helpers/review-world.mjs';

const ipHeader = (ip) => ({ [CLIENT_IP_HEADER]: ip });

describe('AC26 per-IP limit before any provider call', () => {
  it('the request over the limit gets 429 with Retry-After and the provider is not called', async () => {
    const provider = createFakeProvider({ turns: goodTurns(), repeatLast: true });
    const srv = await startServer({ provider, config: loadConfig({ RATE_LIMIT_PER_HOUR: '2' }) });
    try {
      for (let i = 0; i < 2; i++) assert.equal((await postReview(srv, { headers: ipHeader('203.0.113.9') })).status, 200);
      const calls = provider.callCount;
      const over = await postReview(srv, { headers: ipHeader('203.0.113.9') });
      assert.equal(over.status, 429);
      assert.ok(Number(over.headers.get('retry-after')) >= 1);
      assert.equal(provider.callCount, calls);
      const other = await postReview(srv, { headers: ipHeader('203.0.113.10') });
      assert.equal(other.status, 200, 'another IP has its own quota');
    } finally {
      await srv.close();
    }
  });
});

describe('AC68 client IP comes from one named header', () => {
  it('uses the configured header, the last element of a list, and never the first', () => {
    assert.equal(CLIENT_IP_HEADER, 'x-vercel-forwarded-for');
    assert.equal(clientBucket({ 'x-vercel-forwarded-for': '1.2.3.4' }, CLIENT_IP_HEADER), 'v4:1.2.3.4');
    assert.equal(clientBucket({ 'x-vercel-forwarded-for': '6.6.6.6, 1.2.3.4' }, CLIENT_IP_HEADER), 'v4:1.2.3.4');
    assert.equal(clientBucket({ 'x-forwarded-for': '6.6.6.6', 'x-real-ip': '7.7.7.7' }, CLIENT_IP_HEADER), SHARED_BUCKET, 'other headers are ignored');
  });

  it('header absent or garbage: one shared bucket', () => {
    assert.equal(clientBucket({}, CLIENT_IP_HEADER), SHARED_BUCKET);
    assert.equal(clientBucket({ [CLIENT_IP_HEADER]: 'not an ip' }, CLIENT_IP_HEADER), SHARED_BUCKET);
    assert.equal(clientBucket({ [CLIENT_IP_HEADER]: '' }, CLIENT_IP_HEADER), SHARED_BUCKET);
  });

  it('IPv6 addresses in the same /64 share a bucket; different /64 do not; mapped IPv4 is IPv4', () => {
    const a = bucketForIp('2001:db8:1:2:aaaa:bbbb:cccc:dddd');
    assert.equal(a, bucketForIp('2001:db8:1:2::1'));
    assert.equal(a, bucketForIp('2001:0db8:0001:0002:ffff:ffff:ffff:ffff'));
    assert.notEqual(a, bucketForIp('2001:db8:1:3::1'));
    assert.equal(bucketForIp('::ffff:1.2.3.4'), 'v4:1.2.3.4');
  });

  it('through the handler: no header means everyone shares one bucket; a spoofed first element does not help', async () => {
    const provider = createFakeProvider({ turns: goodTurns(), repeatLast: true });
    const srv = await startServer({ provider, config: loadConfig({ RATE_LIMIT_PER_HOUR: '1' }) });
    try {
      assert.equal((await postReview(srv)).status, 200);
      assert.equal((await postReview(srv, { headers: { 'x-forwarded-for': '9.9.9.9' } })).status, 429);
      assert.equal((await postReview(srv, { headers: ipHeader('1.1.1.1') })).status, 200);
      assert.equal((await postReview(srv, { headers: ipHeader('8.8.8.8, 1.1.1.1') })).status, 429, 'same last element, same bucket');
      assert.equal((await postReview(srv, { headers: ipHeader('1.1.1.1, 2.2.2.2') })).status, 200);
    } finally {
      await srv.close();
    }
  });
});

describe('AC69 bounded limiter map', () => {
  it('never exceeds its size cap', () => {
    const clock = createFakeClock();
    const lim = createLimiter({ limit: 5, windowMs: 3600000, maxEntries: 100, now: clock.now });
    for (let i = 0; i < 1000; i++) lim.take(`k${i}`);
    assert.ok(lim.size() <= 100);
  });

  it('a TTL sweep removes expired entries', () => {
    const clock = createFakeClock();
    const lim = createLimiter({ limit: 5, windowMs: 1000, maxEntries: 100, now: clock.now });
    for (let i = 0; i < 10; i++) lim.take(`k${i}`);
    assert.equal(lim.size(), 10);
    clock.advance(1001);
    lim.sweep();
    assert.equal(lim.size(), 0);
  });

  it('a key gets its quota back after the window', () => {
    const clock = createFakeClock();
    const lim = createLimiter({ limit: 1, windowMs: 1000, maxEntries: 10, now: clock.now });
    assert.equal(lim.take('a').ok, true);
    assert.equal(lim.take('a').ok, false);
    clock.advance(1000);
    assert.equal(lim.take('a').ok, true);
  });
});

describe('AC70 concurrency cap', () => {
  it('with the cap taken the next request gets 503 and Retry-After, and the provider sees nothing of it', async () => {
    const provider = createFakeProvider({ turns: [{ hang: true }] });
    const srv = await startServer({ provider, config: loadConfig({ MAX_CONCURRENT_REVIEWS: '1' }) });
    const ac = new AbortController();
    try {
      const first = fetch(srv.url, { method: 'POST', headers: { 'x-provider-key': KEY }, body: JSON.stringify({ firmware: 'shrub' }), signal: ac.signal }).catch(() => null);
      await waitFor(() => provider.requests.length === 1);
      const second = await postReview(srv, { key: 'sk-other-key-0000000001' });
      assert.equal(second.status, 503);
      assert.ok(second.headers.get('retry-after'));
      assert.equal(provider.callCount, 1, 'the busy request never reached the provider');
      ac.abort();
      await first;
      await waitFor(() => provider.aborted);
    } finally {
      await srv.close();
    }
  });
});
