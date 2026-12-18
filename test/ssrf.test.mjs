import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import zlib from 'node:zlib';
import { checkUrl, createNodeTransport, isBlockedIp, GuardError } from '../lib/ssrf.mjs';
import { createSafeClient } from '../lib/http.mjs';
import { DOC_IP, createResolver, createTransport, redirectTo } from './helpers/net-fixtures.mjs';
import { TLS_CERT, TLS_KEY, TLS_HOST } from './helpers/tls-fixture.mjs';

const code = (fn) => {
  try {
    fn();
  } catch (e) {
    return e instanceof GuardError ? e.code : `other:${e.message}`;
  }
  return null;
};
const rejects = async (p) => {
  try {
    await p;
  } catch (e) {
    return e instanceof GuardError ? e.code : `other:${e.message}`;
  }
  return null;
};

describe('AC6 blocked addresses (checkUrl)', () => {
  const blocked = [
    'http://127.0.0.1/', 'http://localhost/', 'http://10.0.0.1/', 'http://172.16.0.1/', 'http://192.168.1.1/',
    'http://100.64.0.1/', 'http://169.254.169.254/', 'http://metadata.google.internal/', 'http://0.0.0.0/',
    'http://[::1]/', 'http://[fc00::1]/', 'http://[fe80::1]/', 'http://[::ffff:127.0.0.1]/', 'http://2130706433/',
    'http://0x7f000001/', 'http://0177.0.0.1/', 'http://[::ffff:7f00:1]/', 'http://[64:ff9b::7f00:1]/',
    'http://[2002:7f00:1::]/', 'http://0.1.2.3/', 'http://198.18.0.1/', 'http://192.0.0.1/', 'http://240.0.0.1/',
    'http://localhost./', 'http://foo.localhost/',
  ];
  for (const u of blocked) it(u, () => assert.equal(code(() => checkUrl(u)), 'blocked_address'));

  it('extra edges: multicast, broadcast, metadata with trailing dot, single-label name', () => {
    for (const u of ['http://224.0.0.1/', 'http://255.255.255.255/', 'http://metadata.google.internal./', 'http://intranet/', 'http://[ff02::1]/', 'http://[::]/']) {
      assert.equal(code(() => checkUrl(u)), 'blocked_address', u);
    }
  });

  it('public addresses pass the IP check', () => {
    for (const ip of ['8.8.8.8', '1.1.1.1', '192.0.2.10', '172.15.0.1', '172.32.0.1', '100.63.255.255', '2606:4700:4700::1111']) {
      assert.equal(isBlockedIp(ip), false, ip);
    }
    for (const ip of ['::', '::1', '::ffff:8.8.8.8', 'fe80::1', '64:ff9b::808:808', '2002:808:808::', 'not-an-ip']) {
      assert.equal(isBlockedIp(ip), true, ip);
    }
  });
});

describe('AC7 scheme, port, credentials, length', () => {
  const cases = [
    ['file:///etc/passwd', 'unsupported_scheme'],
    ['ftp://example.com/', 'unsupported_scheme'],
    ['gopher://example.com/', 'unsupported_scheme'],
    ['data:text/html,x', 'unsupported_scheme'],
    ['javascript:alert(1)', 'unsupported_scheme'],
    ['http://example.com:8080/', 'port_not_allowed'],
    ['http://user:pass@example.com/', 'credentials_not_allowed'],
    [`https://example.com/${'a'.repeat(2100)}`, 'url_too_long'],
    ['not a url', 'invalid_url'],
  ];
  for (const [u, expected] of cases) it(`${u.slice(0, 40)} -> ${expected}`, () => assert.equal(code(() => checkUrl(u)), expected));

  it('the failure classes have distinct codes', () => {
    assert.equal(new Set(cases.map((c) => c[1])).size, 5);
  });
  it('accepts https://example.com/ and the explicit ports 80 and 443', () => {
    assert.equal(checkUrl('https://example.com/').hostname, 'example.com');
    assert.equal(code(() => checkUrl('http://example.com:80/')), null);
    assert.equal(code(() => checkUrl('https://example.com:443/x')), null);
  });
});

describe('AC8 resolve once, connect to the validated address', () => {
  it('rebinding: public first, loopback second -> one lookup, transport gets the public IP', async () => {
    const resolver = createResolver({ 'rebind.test': (n) => (n === 1 ? DOC_IP : '127.0.0.1') });
    const transport = createTransport({ 'rebind.test/': { body: 'ok', headers: { 'content-type': 'text/plain' } } });
    const client = createSafeClient({ resolver, transport });
    const res = await client.fetchText('https://rebind.test/');
    assert.equal(res.text, 'ok');
    assert.equal(resolver.calls.length, 1);
    assert.equal(transport.requests.length, 1);
    assert.equal(transport.requests[0].ip, DOC_IP);
    assert.equal(transport.requests[0].host, 'rebind.test');
  });
});

describe('AC48 any blocked record rejects the whole host', () => {
  for (const [label, answers] of [
    ['A public + A private', [DOC_IP, '10.0.0.5']],
    ['A public + AAAA private (fd00)', [DOC_IP, 'fd00::1']],
    ['A public + AAAA loopback', [DOC_IP, '::1']],
    ['private first', ['10.0.0.5', DOC_IP]],
  ]) {
    it(label, async () => {
      const transport = createTransport();
      const client = createSafeClient({ resolver: createResolver({ 'mixed.test': answers }), transport });
      assert.equal(await rejects(client.fetchText('https://mixed.test/')), 'blocked_address');
      assert.equal(transport.requests.length, 0);
    });
  }
  it('empty answer set is dns_failed', async () => {
    const client = createSafeClient({ resolver: createResolver({ 'none.test': [] }), transport: createTransport() });
    assert.equal(await rejects(client.fetchText('https://none.test/')), 'dns_failed');
  });
});

describe('AC9 redirects', () => {
  it('redirect to metadata is blocked at the hop and metadata gets zero requests', async () => {
    const transport = createTransport({ 'pub.test/': redirectTo('http://169.254.169.254/latest/meta-data/') });
    const client = createSafeClient({ resolver: createResolver(), transport });
    assert.equal(await rejects(client.fetchText('https://pub.test/')), 'blocked_address');
    assert.deepEqual(transport.hostsSeen(), ['pub.test']);
  });

  it('redirect to a name that resolves to loopback is blocked at the hop', async () => {
    const transport = createTransport({ 'pub.test/': redirectTo('http://sneaky.test/') });
    const client = createSafeClient({ resolver: createResolver({ 'sneaky.test': '127.0.0.1' }), transport });
    assert.equal(await rejects(client.fetchText('https://pub.test/')), 'blocked_address');
    assert.deepEqual(transport.hostsSeen(), ['pub.test']);
  });

  const chain = (n) => {
    const routes = {};
    for (let i = 0; i < n; i++) routes[`hop.test/${i}`] = redirectTo(`https://hop.test/${i + 1}`);
    routes[`hop.test/${n}`] = { body: 'end', headers: { 'content-type': 'text/plain' } };
    return routes;
  };
  it('6 public redirects end in too_many_redirects', async () => {
    const client = createSafeClient({ resolver: createResolver(), transport: createTransport(chain(6)) });
    assert.equal(await rejects(client.fetchText('https://hop.test/0')), 'too_many_redirects');
  });
  it('5 redirects still succeed', async () => {
    const client = createSafeClient({ resolver: createResolver(), transport: createTransport(chain(5)) });
    const res = await client.fetchText('https://hop.test/0');
    assert.equal(res.text, 'end');
    assert.equal(res.redirects, 5);
  });
  it('a relative Location is resolved and revalidated', async () => {
    const transport = createTransport({ 'a.test/x': redirectTo('/y'), 'a.test/y': { body: 'y', headers: { 'content-type': 'text/plain' } } });
    const res = await createSafeClient({ resolver: createResolver(), transport }).fetchText('https://a.test/x');
    assert.equal(res.url, 'https://a.test/y');
  });
});

describe('AC10 size, time, type', () => {
  it('5 MB identity body is cut at 1 MB and marked truncated', async () => {
    const transport = createTransport({ 'big.test/': { body: Buffer.alloc(5 * 1024 * 1024, 97), headers: { 'content-type': 'text/plain' } } });
    const res = await createSafeClient({ resolver: createResolver(), transport }).fetchText('https://big.test/');
    assert.equal(res.truncated, true);
    assert.equal(res.bytes, 1024 * 1024);
    assert.equal(res.text.length, 1024 * 1024);
  });

  it('a body that drips past the timeout aborts with timeout (injected clock)', async () => {
    const timers = [];
    const clock = { setTimeout: (fn) => (timers.push(fn), timers.length), clearTimeout() {} };
    async function* drip() {
      yield Buffer.from('a');
      await new Promise(() => {}); // never yields again
    }
    const transport = createTransport({ 'slow.test/': { stream: drip(), headers: { 'content-type': 'text/plain' } } });
    const client = createSafeClient({ resolver: createResolver(), transport, clock });
    const p = rejects(client.fetchText('https://slow.test/'));
    await new Promise((r) => setImmediate(r));
    assert.equal(timers.length, 1);
    timers[0]();
    assert.equal(await p, 'timeout');
  });

  it('application/octet-stream is unsupported_type', async () => {
    const transport = createTransport({ 'bin.test/': { body: 'x', headers: { 'content-type': 'application/octet-stream' } } });
    assert.equal(await rejects(createSafeClient({ resolver: createResolver(), transport }).fetchText('https://bin.test/')), 'unsupported_type');
  });

  it('text/*, application/json and application/xml pass; a missing type does not', async () => {
    const transport = createTransport({
      't.test/1': { body: 'a', headers: { 'content-type': 'text/markdown' } },
      't.test/2': { body: '{}', headers: { 'content-type': 'application/json; charset=utf-8' } },
      't.test/3': { body: '<a/>', headers: { 'content-type': 'application/xml' } },
      't.test/4': { body: 'x', headers: { 'content-type': '' } },
    });
    const client = createSafeClient({ resolver: createResolver(), transport });
    for (const n of [1, 2, 3]) assert.equal((await client.fetchText(`https://t.test/${n}`)).status, 200);
    assert.equal(await rejects(client.fetchText('https://t.test/4')), 'unsupported_type');
  });

  it('non-2xx answers return their status without reading the body', async () => {
    const transport = createTransport({ 'e.test/': { status: 404, body: 'nope' } });
    const res = await createSafeClient({ resolver: createResolver(), transport }).fetchText('https://e.test/');
    assert.equal(res.status, 404);
    assert.equal(res.text, '');
  });
});

describe('AC51 identity encoding and decoded cap', () => {
  it('the outgoing request asks for identity and carries a project User-Agent', async () => {
    const transport = createTransport({ 'h.test/': { body: 'x', headers: { 'content-type': 'text/plain' } } });
    await createSafeClient({ resolver: createResolver(), transport }).fetchText('https://h.test/');
    assert.equal(transport.requests[0].headers['Accept-Encoding'], 'identity');
    assert.match(transport.requests[0].headers['User-Agent'], /fm1-firmware-review/);
  });

  it('gzip bomb (few KB on the wire, > 1 MB decoded) aborts with too_large', async () => {
    const bomb = zlib.gzipSync(Buffer.alloc(8 * 1024 * 1024, 0));
    assert.ok(bomb.length < 20 * 1024, `bomb is ${bomb.length} bytes`);
    const transport = createTransport({ 'bomb.test/': { body: bomb, headers: { 'content-type': 'text/plain', 'content-encoding': 'gzip' } } });
    assert.equal(await rejects(createSafeClient({ resolver: createResolver(), transport }).fetchText('https://bomb.test/')), 'too_large');
  });

  it('a small gzip body still decodes, and an unknown encoding is rejected', async () => {
    const transport = createTransport({
      'z.test/ok': { body: zlib.gzipSync('hello'), headers: { 'content-type': 'text/plain', 'content-encoding': 'gzip' } },
      'z.test/odd': { body: 'x', headers: { 'content-type': 'text/plain', 'content-encoding': 'compress' } },
    });
    const client = createSafeClient({ resolver: createResolver(), transport });
    assert.equal((await client.fetchText('https://z.test/ok')).text, 'hello');
    assert.equal(await rejects(client.fetchText('https://z.test/odd')), 'unsupported_encoding');
  });
});

function listen(server) {
  return new Promise((resolve) => server.listen(0, '127.0.0.1', () => resolve(server.address().port)));
}
const close = (server) =>
  new Promise((resolve) => {
    server.closeAllConnections?.();
    server.close(() => resolve());
  });

describe('AC49 pinned socket keeps SNI and Host (real transport, test TLS server)', () => {
  it('connects to the validated IP, sends the original name as SNI and Host', async () => {
    const seen = { sni: null, host: null, remote: null };
    const server = https.createServer({ key: TLS_KEY, cert: TLS_CERT }, (req, res) => {
      seen.host = req.headers.host;
      seen.remote = req.socket.remoteAddress;
      res.setHeader('content-type', 'text/plain');
      res.end('secure');
    });
    server.on('secureConnection', (s) => {
      seen.sni = s.servername;
    });
    const port = await listen(server);
    const dialed = [];
    try {
      const transport = createNodeTransport({
        ca: TLS_CERT,
        connectMap: ({ ip }) => (dialed.push(ip), { ip: '127.0.0.1', port }),
      });
      const resolver = createResolver();
      const res = await createSafeClient({ resolver, transport }).fetchText(`https://${TLS_HOST}/x`);
      assert.equal(res.text, 'secure');
      assert.equal(seen.sni, TLS_HOST);
      assert.equal(seen.host, TLS_HOST);
      assert.deepEqual(dialed, [DOC_IP], 'the transport got the validated IP, not a second resolution');
      assert.equal(resolver.calls.length, 1);
      assert.equal(res.ip, DOC_IP);
    } finally {
      await close(server);
    }
  });
});

describe('AC50 proxy variables are ignored', () => {
  it('socket goes straight to the pinned address; the proxy listener sees zero connections', async () => {
    let proxyHits = 0;
    const proxy = net.createServer((s) => {
      proxyHits += 1;
      s.destroy();
    });
    const proxyPort = await listen(proxy);
    let hostHeader = null;
    const origin = http.createServer((req, res) => {
      hostHeader = req.headers.host;
      res.setHeader('content-type', 'text/plain');
      res.end('direct');
    });
    const originPort = await listen(origin);
    const names = ['HTTP_PROXY', 'HTTPS_PROXY', 'http_proxy', 'https_proxy', 'NODE_USE_ENV_PROXY'];
    const saved = Object.fromEntries(names.map((n) => [n, process.env[n]]));
    try {
      for (const n of names) process.env[n] = n === 'NODE_USE_ENV_PROXY' ? '1' : `http://127.0.0.1:${proxyPort}`;
      const transport = createNodeTransport({ connectMap: () => ({ ip: '127.0.0.1', port: originPort }) });
      const res = await createSafeClient({ resolver: createResolver(), transport }).fetchText('http://plain.test/');
      assert.equal(res.text, 'direct');
      assert.equal(hostHeader, 'plain.test');
      assert.equal(proxyHits, 0);
    } finally {
      for (const n of names) {
        if (saved[n] === undefined) delete process.env[n];
        else process.env[n] = saved[n];
      }
      await close(proxy);
      await close(origin);
    }
  });
});
