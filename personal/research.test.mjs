import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, rmdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { officialPosting, postingFromBoard } from './official-posting.mjs';
import { extractLeads, researchSources } from './research-sources.mjs';
import { hydrateResearch } from './discover.mjs';

const id = 'a0b0c0d0-1234-4567-89ab-112233445566';
const second = 'b0b0c0d0-1234-4567-89ab-112233445566';
const url = 'https://jobs.ashbyhq.com/example/' + id;
const external = 'https://jobs.ashbyhq.com/external/' + second;

test('official links deduplicate apply routes and tracking parameters', () => {
  assert.equal(officialPosting(url + '/application?utm_source=search#apply')?.url, url);
  assert.equal(officialPosting(url + '/application')?.key, officialPosting(url)?.key);
  assert.equal(officialPosting('https://boards.greenhouse.io/embed/job_app?for=test&token=123')?.url,
    'https://job-boards.greenhouse.io/test/jobs/123');
  assert.notEqual(officialPosting('https://jobs.eu.lever.co/test/' + id)?.key,
    officialPosting('https://jobs.lever.co/test/' + id)?.key);
});

test('unknown hosts, injected credentials, arbitrary ports and board roots are rejected', () => {
  for (const value of [
    'https://jobs.ashbyhq.com.bad.example/board/' + id,
    'https://user@jobs.ashbyhq.com/example/' + id,
    'https://jobs.ashbyhq.com:448/example/' + id,
    'http://jobs.ashbyhq.com/example/' + id,
    'https://jobs.ashbyhq.com/example',
    'https://jobs.ashbyhq.com/example/benefits',
  ]) assert.equal(officialPosting(value), null, value);
});

test('provider results pass only supported ATS links to hydration', () => {
  assert.deepEqual(extractLeads('headcountlabs', { structuredContent: { data: [
    { job_ad: { employer: 'Example' }, posting_url: url, apply_url: url + '/application' },
    { posting_url: 'https://www.linkedin.com/jobs/view/12345' },
  ] } }), [{ company: 'Example', url }]);
  assert.deepEqual(extractLeads('exa', { content: [{
    type: 'text', text: 'Title: Deployment Strategist @ Example\nURL: ' + url + '/application\nHighlights: A description',
  }] }), [{ company: 'Example', url }]);
  assert.deepEqual(extractLeads('firecrawl', { structuredContent: { data: { web: [{ url }] } } }), [{ company: '', url }]);
});

test('hydration retains official data, annotates overlaps and fetches only targeted supplemental boards', async () => {
  const official = { url, company: 'Example', title: 'Deployment Strategist', description: 'Official details' };
  const other = { url: external, company: 'External', title: 'AI Implementation', description: 'Official details from added board' };
  const unrelated = { url: 'https://jobs.ashbyhq.com/external/' + id, company: 'External', title: 'Other role' };
  const result = await hydrateResearch([
    { name: 'headcountlabs', leads: [{ url, company: 'Wrong title metadata' }, { url: external, company: 'External' }] },
    { name: 'exa', leads: [{ url: external + '/application' }] },
  ], [{ key: officialPosting(url).boardKey, jobs: [official] }], async (entry) => {
    assert.equal(entry.careers_url, 'https://jobs.ashbyhq.com/external');
    return { jobs: [other, unrelated] };
  });
  assert.deepEqual(result.additions, [other]);
  assert.deepEqual(official.discoverySources, ['headcountlabs']);
  assert.deepEqual([...other.discoverySources].sort(), ['exa', 'headcountlabs']);
  assert.equal(result.stats[0].matched, 2);
  assert.equal(result.stats[1].added, 1);
});

test('TheirStack uses an authenticated endpoint and its daily credit slot is consumed once', async () => {
  const output = await mkdtemp(join(tmpdir(), 'ci-research-test-'));
  const calls = [];
  const client = {
    status: async () => ({ httpUrl: 'https://api.theirstack.com/mcp', authStatus: 'oAuth', tools: { search_jobs: {} } }),
    call: async (name, tool, args) => {
      calls.push({ name, tool, args });
      if (tool === 'get_credit_balance') return { structuredContent: { credits_left: 3 } };
      const checkpoint = JSON.parse(await readFile(join(output, 'research-cache.json'), 'utf8'));
      assert.deepEqual(checkpoint.attempted, ['theirstack']);
      return { structuredContent: { data: [{ url, company: 'Example' }] } };
    },
    close() {},
  };
  const opts = { root: output, output, cwd: output, connect: async () => client };
  const config = { providers: { theirstack: true }, theirstack_daily_jobs: 5 };
  try {
    const [first] = await researchSources(config, opts);
    const [cached] = await researchSources(config, opts);
    assert.equal(first.leads.length, 1);
    assert.equal(cached.cached, true);
    assert.deepEqual(calls.map(({ tool }) => tool), ['get_credit_balance', 'search_jobs']);
    assert.equal(calls[1].args.limit, 3);
  } finally {
    await rm(join(output, 'research-cache.json'), { force: true });
    await rmdir(output);
  }
});

test('wrong endpoints cannot receive searches and provider failures keep the direct pipeline available', async () => {
  const output = await mkdtemp(join(tmpdir(), 'ci-research-test-'));
  try {
    const results = await researchSources({ providers: { headcountlabs: true, exa: true } }, {
      root: output, output, cwd: output,
      connect: async () => ({
        status: async (name) => name === 'exa'
          ? { httpUrl: 'https://mcp.exa.ai/mcp', tools: { web_search_exa: {} } }
          : { httpUrl: 'https://wrong.example/mcp', tools: { search_jobs: {} } },
        call: async (name) => {
          assert.equal(name, 'exa');
          throw new Error('Search timeout.');
        },
        close() {},
      }),
    });
    assert.match(results[0].error, /approved URL/);
    assert.equal(results[1].error, 'Search timeout.');
    assert.ok(results.every((source) => source.leads.length === 0));
  } finally {
    await rm(join(output, 'research-cache.json'), { force: true });
    await rmdir(output);
  }
});

test('trusted board IDs recover official URLs when a board uses a custom employer domain', () => {
  const boardUrl = 'https://job-boards.greenhouse.io/verified-employer';
  const key = 'greenhouse/default/verified-employer';
  const listingIdentity = { ats_provider: 'greenhouse', board_slug: 'verified-employer', posting_id: '8968108002' };
  const job = { url: 'https://example.com/careers?gh_jid=8968108002', listingIdentity };
  assert.equal(postingFromBoard(job, { boardUrl, provider: 'greenhouse', slug: 'verified-employer', key })?.url,
    boardUrl + '/jobs/8968108002');
  assert.equal(postingFromBoard({ ...job, listingIdentity: { ...listingIdentity, board_slug: 'different-employer' } },
    { boardUrl, provider: 'greenhouse', slug: 'verified-employer', key }), null);
});
