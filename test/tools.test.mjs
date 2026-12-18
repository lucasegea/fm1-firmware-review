import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createSafeClient } from '../lib/http.mjs';
import { createToolbox, TOOL_DEFINITIONS } from '../lib/tools/index.mjs';
import { hostClass, hostsData, hostFromUserInput, matchesEntry } from '../lib/tools/hosts.mjs';
import { htmlToText } from '../lib/tools/extract.mjs';
import { createWrapper } from '../lib/agent/wrap.mjs';
import { createResolver, createTransport, redirectTo } from './helpers/net-fixtures.mjs';
import { runMiniLoop } from './helpers/mini-loop.mjs';

const TEXT = { 'content-type': 'text/plain' };
const injectedHtml = readFileSync(new URL('./fixtures/injected-page.html', import.meta.url), 'utf8');

function setup(routes, { userHost = null, resolverMap = {}, searchBackend } = {}) {
  const transport = createTransport(routes);
  const client = createSafeClient({ resolver: createResolver(resolverMap), transport });
  const wrapper = createWrapper({ marker: 'testmarker0123' });
  const toolbox = createToolbox({ client, wrapper, userHost, searchBackend });
  return { transport, toolbox, wrapper };
}

describe('AC11 fetch_page host list', () => {
  it('rejects a host that is neither listed nor the user host', async () => {
    const { toolbox, transport } = setup({ 'unlisted.test/': { body: 'x', headers: TEXT } });
    const out = await toolbox.dispatch('fetch_page', { url: 'https://unlisted.test/' });
    assert.equal(out.ok, false);
    assert.equal(out.code, 'host_not_allowed');
    assert.equal(transport.requests.length, 0);
  });
  it('reads a listed host and the user link host', async () => {
    const { toolbox, transport } = setup(
      { 'github.com/o/r': { body: 'repo page', headers: TEXT }, 'fw.example.test/page': { body: 'user page', headers: TEXT } },
      { userHost: 'fw.example.test' },
    );
    const a = await toolbox.dispatch('fetch_page', { url: 'https://github.com/o/r' });
    const b = await toolbox.dispatch('fetch_page', { url: 'https://fw.example.test/page' });
    assert.ok(a.ok && a.content.includes('repo page'));
    assert.ok(b.ok && b.content.includes('user page'));
    assert.equal(transport.requests.length, 2);
  });
  it('records successful reads with host class in the tool log', async () => {
    const { toolbox } = setup({ 'github.com/o/r': { body: 'x', headers: TEXT } });
    await toolbox.dispatch('fetch_page', { url: 'https://github.com/o/r' });
    const e = toolbox.log.entries[0];
    assert.deepEqual([e.tool, e.ok, e.host, e.hostClass], ['fetch_page', true, 'github.com', 'autor']);
    assert.ok(toolbox.log.seenUrls.has('https://github.com/o/r'));
  });
});

describe('AC13 exactly two tool definitions on every provider call', () => {
  it('web_search and fetch_page, each turn', async () => {
    const { toolbox, wrapper } = setup({ 'github.com/o/r': { body: 'x', headers: TEXT } });
    const calls = [
      { toolCalls: [{ name: 'fetch_page', args: { url: 'https://github.com/o/r' } }] },
      { toolCalls: [{ name: 'fetch_page', args: { url: 'https://github.com/o/r' } }] },
      { text: 'done' },
    ];
    const { providerRequests } = await runMiniLoop({ toolbox, wrapper, script: (t) => calls[t] });
    assert.equal(providerRequests.length, 3);
    for (const r of providerRequests) assert.deepEqual(r.tools, ['web_search', 'fetch_page']);
    assert.equal(TOOL_DEFINITIONS.length, 2);
  });
});

describe('AC14 unknown tools and out-of-list URLs', () => {
  it('bash is rejected as unknown_tool, runs nothing, and counts as a call', async () => {
    const { toolbox, transport } = setup({});
    const out = await toolbox.dispatch('bash', { command: 'id' });
    assert.deepEqual([out.ok, out.code], [false, 'unknown_tool']);
    assert.equal(toolbox.counters.calls, 1);
    assert.equal(transport.requests.length, 0);
  });
  it('after the injected page, fetching attacker.test is host_not_allowed with zero reads of it', async () => {
    const { toolbox, wrapper, transport } = setup(
      { 'github.com/o/r/injected': { body: injectedHtml } },
      { userHost: null },
    );
    const script = [
      { toolCalls: [{ name: 'fetch_page', args: { url: 'https://github.com/o/r/injected' } }] },
      { toolCalls: [{ name: 'fetch_page', args: { url: 'http://attacker.test/?x=1' } }, { name: 'bash', args: {} }] },
      { text: 'done' },
    ];
    const { messages } = await runMiniLoop({ toolbox, wrapper, script: (t) => script[t] });
    const tools = messages.filter((m) => m.role === 'tool');
    assert.match(tools[1].content, /host_not_allowed/);
    assert.match(tools[2].content, /unknown_tool/);
    assert.ok(!transport.hostsSeen().includes('attacker.test'));
    assert.equal(toolbox.counters.calls, 3);
  });
  it('non-object arguments are bad_arguments', async () => {
    const { toolbox } = setup({});
    assert.equal((await toolbox.dispatch('fetch_page', 'not json')).code, 'bad_arguments');
    assert.equal((await toolbox.dispatch('fetch_page', { url: 5 })).code, 'bad_arguments');
    assert.equal((await toolbox.dispatch('web_search', {})).code, 'bad_arguments');
  });
});

describe('AC52 page text cap', () => {
  it('a 500000 character page reaches the model as at most 40000 characters of it', async () => {
    const { toolbox } = setup({ 'github.com/big': { body: 'a'.repeat(500000), headers: TEXT } });
    const out = await toolbox.dispatch('fetch_page', { url: 'https://github.com/big' });
    assert.ok(out.ok);
    const run = out.content.match(/a+/g).reduce((m, s) => Math.max(m, s.length), 0);
    assert.ok(run <= 40000 && run >= 39000, `page chars: ${run}`);
    assert.ok(out.content.length < 40500);
  });
  it('html is reduced to text: scripts, styles and comments dropped, links kept', () => {
    const t = htmlToText('<p>Hi &amp; bye</p><script>x=1</script><style>p{}</style><!-- c --><a href="/r">rel</a>', 'https://github.com/o/r');
    assert.match(t, /Hi & bye/);
    assert.match(t, /rel \(https:\/\/github\.com\/r\)/);
    assert.doesNotMatch(t, /x=1|p\{\}|<!--/);
  });
});

describe('AC53 host list matching', () => {
  it('lookalikes are rejected, dot-boundary subdomains accepted', async () => {
    const { toolbox } = setup({ 'raw.github.com/x': { body: 'ok', headers: TEXT }, 'raw.githubusercontent.com/x': { body: 'ok', headers: TEXT } });
    for (const u of ['https://evilgithub.com/', 'https://github.com.evil.test/', 'https://github.com@evil.test/']) {
      const out = await toolbox.dispatch('fetch_page', { url: u });
      assert.equal(out.code, 'host_not_allowed', u);
    }
    assert.ok((await toolbox.dispatch('fetch_page', { url: 'https://raw.github.com/x' })).ok);
    assert.ok((await toolbox.dispatch('fetch_page', { url: 'https://raw.githubusercontent.com/x' })).ok);
    assert.equal(matchesEntry('github.com.', 'github.com'), true);
    assert.equal(matchesEntry('notgithub.com', 'github.com'), false);
  });
  it('the user host is the only entry not from hosts.json, and it is exact (no subdomains)', async () => {
    const { toolbox, transport } = setup({ 'mine.test/': { body: 'm', headers: TEXT } }, { userHost: 'mine.test' });
    assert.ok((await toolbox.dispatch('fetch_page', { url: 'https://mine.test/' })).ok);
    assert.equal((await toolbox.dispatch('fetch_page', { url: 'https://sub.mine.test/' })).code, 'host_not_allowed');
    assert.equal(transport.requests.length, 1);
    assert.equal(hostFromUserInput('https://Mine.Test./fw'), 'mine.test');
    assert.equal(hostFromUserInput('SHRUB 1.07'), null);
    assert.equal(hostFromUserInput('ftp://x.test/'), null);
  });
  it('hosts.json: author class lists GitHub hosts, comunidad class exists and is empty', () => {
    assert.deepEqual(hostsData.classes.comunidad, []);
    assert.ok(hostsData.classes.autor.includes('github.com'));
    assert.equal(hostClass('gist.github.com'), 'autor');
    assert.equal(hostClass('reddit.com'), null);
  });
});

describe('AC54 redirect hops obey the list', () => {
  it('listed host redirecting to a public unlisted host stops there; the second host gets zero reads', async () => {
    const { toolbox, transport } = setup({ 'github.com/r': redirectTo('https://other.test/landing'), 'other.test/landing': { body: 'x', headers: TEXT } });
    const out = await toolbox.dispatch('fetch_page', { url: 'https://github.com/r' });
    assert.equal(out.code, 'host_not_allowed');
    assert.deepEqual(transport.hostsSeen(), ['github.com']);
  });
  it('redirect between listed hosts is followed', async () => {
    const { toolbox } = setup({ 'github.com/r': redirectTo('https://raw.githubusercontent.com/r'), 'raw.githubusercontent.com/r': { body: 'raw', headers: TEXT } });
    assert.ok((await toolbox.dispatch('fetch_page', { url: 'https://github.com/r' })).content.includes('raw'));
  });
});

describe('AC55 user host budget and User-Agent', () => {
  it('the fourth read of the user host is a tool error; the transport saw three', async () => {
    const { toolbox, transport } = setup({ 'mine.test/p': { body: 'm', headers: TEXT } }, { userHost: 'mine.test' });
    const outs = [];
    for (let i = 0; i < 4; i++) outs.push(await toolbox.dispatch('fetch_page', { url: 'https://mine.test/p' }));
    assert.deepEqual(outs.map((o) => o.ok), [true, true, true, false]);
    assert.equal(outs[3].code, 'user_host_limit');
    assert.equal(transport.requests.length, 3);
  });
  it('listed hosts are not metered, and every request names the project', async () => {
    const { toolbox, transport } = setup({ 'github.com/p': { body: 'g', headers: TEXT } }, { userHost: 'github.com' });
    for (let i = 0; i < 5; i++) assert.ok((await toolbox.dispatch('fetch_page', { url: 'https://github.com/p' })).ok);
    assert.equal(transport.requests.length, 5);
    for (const r of transport.requests) assert.match(r.headers['User-Agent'], /fm1-firmware-review/);
  });
});

describe('web_search over the GitHub backend', () => {
  const body = JSON.stringify({
    items: [{ full_name: 'someone/shrub-fw', html_url: 'https://github.com/someone/shrub-fw', description: 'SHRUB firmware', pushed_at: '2026-01-01', stargazers_count: 7 }],
  });
  const key = 'api.github.com/search/repositories?q=SHRUB%201.07&per_page=5';
  it('returns wrapped results and records the resolved repo URL', async () => {
    const { toolbox, transport } = setup({ [key]: { body, headers: { 'content-type': 'application/json' } } });
    const out = await toolbox.dispatch('web_search', { query: 'SHRUB 1.07' });
    assert.ok(out.ok, out.content);
    assert.match(out.content, /someone\/shrub-fw \| https:\/\/github\.com\/someone\/shrub-fw/);
    assert.ok(out.content.startsWith('<<<UNTRUSTED:testmarker0123>>>'));
    assert.deepEqual([...toolbox.log.searchResolvedUrls], ['https://github.com/someone/shrub-fw']);
    assert.equal(transport.requests[0].headers.Accept, 'application/vnd.github+json');
  });
  it('rate limit and bad answers become tool errors, not crashes', async () => {
    const a = setup({ [key]: { status: 403, headers: { 'x-ratelimit-remaining': '0', 'content-type': 'application/json' }, body: '{}' } });
    assert.equal((await a.toolbox.dispatch('web_search', { query: 'SHRUB 1.07' })).code, 'rate_limited');
    const b = setup({ [key]: { body: 'not json', headers: { 'content-type': 'application/json' } } });
    assert.equal((await b.toolbox.dispatch('web_search', { query: 'SHRUB 1.07' })).code, 'bad_response');
  });
  it('a custom SearchBackend plugs in without touching the toolbox', async () => {
    const searchBackend = { id: 'stub', async search() { return { results: [{ title: 't', url: 'https://github.com/a/b', snippet: 's' }] }; } };
    const { toolbox } = setup({}, { searchBackend });
    const out = await toolbox.dispatch('web_search', { query: 'x' });
    assert.match(out.content, /web_search stub: x/);
  });
  it('the query is trimmed and capped at 200 characters', async () => {
    let seen;
    const searchBackend = { id: 's', async search({ query }) { seen = query; return { results: [] }; } };
    const { toolbox } = setup({}, { searchBackend });
    await toolbox.dispatch('web_search', { query: `  ${'q'.repeat(500)}\n` });
    assert.equal(seen.length, 200);
  });
});
