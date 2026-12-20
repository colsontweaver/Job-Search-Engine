import { mkdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { load } from 'js-yaml';
import ashby from '../providers/ashby.mjs';
import greenhouse from '../providers/greenhouse.mjs';
import lever from '../providers/lever.mjs';
import { isMainModule } from '../lib/is-main-module.mjs';
import { makeHttpCtx } from '../providers/_http.mjs';
import { checkLivenessViaApi } from '../liveness-api.mjs';
import { computeListingFingerprint } from '../listing-fingerprint.mjs';
import { postingKey } from '../url-key.mjs';
import { loadTrackerRows } from '../precheck-duplicate.mjs';
import { withPipelineLock } from '../pipeline-lock.mjs';
import { getCodeRoot, getDataRoot, getProfilePath, resolveTrackerPath } from '../path-resolver.mjs';
import { assess } from './ranking.mjs';
import { renderReport, renderPendingAiReport } from './report.mjs';
import { configuredMarkets } from './markets.mjs';
import { officialPosting, postingFromBoard, atsHosts } from './official-posting.mjs';
import { researchSources } from './research-sources.mjs';
import { publish, readOptionalJson } from './local-file.mjs';

const providers = { ashby, greenhouse, lever };
const titleRelevant = (title) => /\b(ai|deployment|deployed|product|solutions?|implementation|consultant|strategic projects|business operations|strategy|automation|customer engineer|value creation)\b/i.test(title);

async function inBatches(items, size, fn) {
  const result = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(...await Promise.all(items.slice(offset, offset + size).map(fn)));
  }
  return result;
}

async function readBoard(entry) {
  const provider = Object.hasOwn(providers, entry.provider) && providers[entry.provider];
  const safe = provider && atsHosts[entry.provider].some((host) => entry.careers_url?.startsWith('https://' + host + '/')) &&
    /^https:\/\/[^/]+\/[a-z0-9][a-z0-9._-]*\/?$/i.test(entry.careers_url);
  if (!safe) return { name: entry.name, jobs: [], error: 'Expected a supported official public ATS board URL' };
  const slug = new URL(entry.careers_url).pathname.split('/')[1].toLowerCase();
  const region = new URL(entry.careers_url).hostname === 'jobs.eu.lever.co' ? 'eu' : 'default';
  const key = [entry.provider, region, slug].join('/');
  try {
    // Forward just the board identity. Optional proxy, scraping and distribution settings are outside this workflow.
    const jobs = await provider.fetch({ name: entry.name, careers_url: entry.careers_url }, { ...makeHttpCtx(), titleWanted: titleRelevant });
    return {
      name: entry.name, key, count: jobs.length, partial: Boolean(jobs.truncated),
      jobs: jobs.flatMap((job) => {
        const posting = postingFromBoard(job, { boardUrl: entry.careers_url, provider: entry.provider, slug, key });
        return posting ? [{ ...job, url: posting.url }] : [];
      }),
    };
  } catch (error) {
    return { name: entry.name, key: undefined, jobs: [], error: error.message };
  }
}

export async function verifyShortlist(ranked, limit, verificationLimit, verify = checkLivenessViaApi) {
  const verified = [];
  const coverage = { active: 0, closed: 0, unverified: 0 };
  const boardCache = new Map();
  const rank = { High: 0, Consider: 1, Stretch: 2 };
  ranked.sort((a, b) => rank[a.category] - rank[b.category] || b.priority - a.priority || a.title.localeCompare(b.title));
  const shownByEmployer = new Map();
  let tried = 0;
  for (const job of ranked) {
    if (verified.length === limit || tried === verificationLimit) break;
    if ((shownByEmployer.get(job.company) || 0) >= 3) continue;
    tried += 1;
    const result = await verify(job.url, { boardCache }).catch(() => null);
    if (result?.result === 'active') {
      verified.push({ ...job, verification: result.reason, verifiedAt: new Date().toISOString() });
      coverage.active += 1;
      shownByEmployer.set(job.company, (shownByEmployer.get(job.company) || 0) + 1);
    } else if (result?.result === 'expired' || result?.result === 'closed') {
      coverage.closed += 1;
    } else {
      coverage.unverified += 1;
    }
  }
  return { verified, coverage };
}

export async function hydrateResearch(sources, boards, fetchBoard = readBoard) {
  const requested = new Map();
  const existing = new Map();
  for (const board of boards) {
    for (const job of board.jobs) {
      const posting = officialPosting(job.url);
      if (posting && !existing.has(posting.key)) existing.set(posting.key, job);
    }
  }

  // Interleave sources so one feed cannot consume the entire extra-board budget.
  const length = Math.max(0, ...sources.map((source) => source.leads.length));
  for (let index = 0; index < length; index += 1) {
    for (const source of sources) {
      const lead = source.leads[index];
      const posting = officialPosting(lead?.url);
      if (!posting) continue;
      let entry = requested.get(posting.key);
      if (!entry) {
        entry = { ...posting, company: '', tags: new Set() };
        requested.set(posting.key, entry);
      }
      if (!entry.company && typeof lead.company === 'string') entry.company = lead.company.trim().slice(0, 160);
      entry.tags.add(source.name);
    }
  }

  const baseKeys = new Set(existing.keys());
  const newBoards = new Map();
  const attemptedBoards = new Set(boards.map((board) => board.key));
  for (const lead of requested.values()) {
    if (existing.has(lead.key) || attemptedBoards.has(lead.boardKey) || newBoards.has(lead.boardKey)) continue;
    if (newBoards.size === 12) break;
    newBoards.set(lead.boardKey, { name: lead.company || lead.slug, provider: lead.provider, careers_url: lead.boardUrl });
  }
  const supplemental = await inBatches([...newBoards.values()], 3, fetchBoard);
  for (const board of supplemental) {
    for (const job of board.jobs) {
      const posting = officialPosting(job.url);
      if (posting && requested.has(posting.key) && !existing.has(posting.key)) existing.set(posting.key, job);
    }
  }

  const additions = [];
  const stats = sources.map(({ leads, name, ...state }) => ({ ...state, name, leads: leads.length, matched: 0, added: 0, shortlisted: 0 }));
  const byName = new Map(stats.map((item) => [item.name, item]));
  for (const lead of requested.values()) {
    const job = existing.get(lead.key);
    if (!job) continue;
    job.discoverySources = [...lead.tags];
    const externalOnly = !baseKeys.has(lead.key);
    if (externalOnly) additions.push(job);
    for (const name of lead.tags) {
      const item = byName.get(name);
      item.matched += 1;
      if (externalOnly) item.added += 1;
    }
  }
  return { additions, stats, supplemental };
}


async function main() {
  const root = getDataRoot();
  const output = join(root, 'data', 'discovery');
  const targets = load(await readFile(getProfilePath(root), 'utf8')).career_intelligence;
  const portals = load(await readFile(join(root, 'portals.yml'), 'utf8'));
  const tracker = loadTrackerRows(resolveTrackerPath(root));
  if (!tracker || !targets?.roles || !portals?.companies?.length) throw new Error('Set up the local profile, boards and application tracker first.');
  const marketScope = configuredMarkets(targets.allowedMarkets);
  await mkdir(output, { recursive: true });
  const enabledBoards = portals.companies.filter((board) => board.enabled !== false);
  if (!enabledBoards.length) throw new Error('Enable at least one official ATS board.');
  const [boards, sources] = await Promise.all([
    inBatches(enabledBoards, 4, readBoard),
    readOptionalJson(join(root, 'config', 'discovery-sources.json'), {})
      .then((config) => researchSources(config, { root, output, cwd: getCodeRoot(), markets: marketScope }))
      .catch(() => [{ name: 'Research settings', leads: [], error: 'Unable to read or update local research configuration.' }]),
  ]);
  const { additions, stats, supplemental } = await hydrateResearch(sources, boards);
  const checkedAt = new Date().toISOString();

  const seen = new Set();
  const ranked = [];
  let excluded = 0;
  let locationExcluded = 0;
  for (const job of [...boards.flatMap((board) => board.jobs), ...additions]) {
    if (!job.title || !job.company || !job.url) continue;
    const identity = computeListingFingerprint({ strong: job.listingIdentity });
    const keys = [identity.listing_key, postingKey(job.url)].filter(Boolean);
    if (!keys.length || keys.some((key) => seen.has(key))) {
      excluded += 1;
      continue;
    }
    keys.forEach((key) => seen.add(key));
    const result = assess(job, targets, tracker, marketScope);
    if (result.excluded === 'Outside the requested locations') locationExcluded += 1;
    if (result.excluded === 'Prior application for the same role') excluded += 1;
    if (!result.excluded) ranked.push({ ...result, discoverySources: job.discoverySources ?? [] });
  }
  const { verified, coverage } = await verifyShortlist(ranked, 15, 32);
  for (const source of stats) {
    source.shortlisted = verified.filter((job) => job.discoverySources.includes(source.name)).length;
  }
  const snapshot = {
    checkedAt, jobs: verified, excluded, locationExcluded, marketScope, ranked: ranked.length, coverage,
    boards: boards.map(({ jobs: _jobs, key: _key, ...board }) => board),
    research: stats,
    supplementalBoards: supplemental.map(({ jobs: _jobs, key: _key, ...board }) => board),
  };
  await publish(join(output, 'latest-run.json'), JSON.stringify(snapshot, null, 2) + '\n');
  await publish(join(output, 'shortlist.html'), renderReport({ ...snapshot, tracker }));
  const aiReview = await readOptionalJson(join(output, 'ai-review.json'), null);
  if (aiReview?.shortlistCheckedAt !== snapshot.checkedAt) {
    await publish(join(output, 'ai-shortlist.html'), renderPendingAiReport(snapshot));
  }
  const failures = snapshot.boards.filter((board) => board.error);
  console.log(JSON.stringify({ ...snapshot, jobs: snapshot.jobs.length }));
  if (failures.length === boards.length && !verified.length) process.exitCode = 2;
}

if (isMainModule(import.meta.url)) withPipelineLock(join(getDataRoot(), 'data', 'discovery', 'latest-run.json'), main).catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
