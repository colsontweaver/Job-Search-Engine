import { mkdir, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { load } from 'js-yaml';
import ashby from '../providers/ashby.mjs';
import greenhouse from '../providers/greenhouse.mjs';
import lever from '../providers/lever.mjs';
import { isMainModule } from '../lib/is-main-module.mjs';
import { makeHttpCtx } from '../providers/_http.mjs';
import { checkLivenessViaApi, resolveAtsApi } from '../liveness-api.mjs';
import { computeListingFingerprint } from '../listing-fingerprint.mjs';
import { postingKey } from '../url-key.mjs';
import { loadTrackerRows } from '../precheck-duplicate.mjs';
import { getDataRoot, getProfilePath, resolveTrackerPath } from '../path-resolver.mjs';
import { assess } from './ranking.mjs';
import { renderReport } from './report.mjs';

const providers = { ashby, greenhouse, lever };
const hosts = {
  ashby: ['jobs.ashbyhq.com'],
  greenhouse: ['job-boards.greenhouse.io', 'boards.greenhouse.io'],
  lever: ['jobs.lever.co', 'jobs.eu.lever.co'],
};
const titleRelevant = (title) => /\b(ai|deployment|deployed|product|solutions?|implementation|consultant|strategic projects|business operations|strategy|automation|customer engineer|value creation)\b/i.test(title);

function allowedPosting(url, provider) {
  try {
    const parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.port && !parsed.username && !parsed.password &&
      hosts[provider].includes(parsed.hostname) && resolveAtsApi(url)?.ats === provider;
  } catch {
    return false;
  }
}

async function inBatches(items, size, fn) {
  const result = [];
  for (let offset = 0; offset < items.length; offset += size) {
    result.push(...await Promise.all(items.slice(offset, offset + size).map(fn)));
  }
  return result;
}

async function readBoard(entry) {
  const provider = Object.hasOwn(providers, entry.provider) && providers[entry.provider];
  const safe = provider && hosts[entry.provider].some((host) => entry.careers_url?.startsWith('https://' + host + '/')) &&
    /^https:\/\/[^/]+\/[a-z0-9][a-z0-9._-]*\/?$/i.test(entry.careers_url);
  if (!safe) return { name: entry.name, jobs: [], error: 'Expected a supported official public ATS board URL' };
  try {
    // Forward just the board identity. Optional proxy, scraping and distribution settings are outside this workflow.
    const jobs = await provider.fetch({ name: entry.name, careers_url: entry.careers_url }, { ...makeHttpCtx(), titleWanted: titleRelevant });
    return {
      name: entry.name, count: jobs.length, partial: Boolean(jobs.truncated),
      jobs: jobs.filter((job) => allowedPosting(job.url, entry.provider)),
    };
  } catch (error) {
    return { name: entry.name, jobs: [], error: error.message };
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

async function publish(file, contents) {
  const temporary = join(dirname(file), '.' + basename(file) + '-' + randomUUID());
  try {
    await writeFile(temporary, contents, 'utf8');
    await rename(temporary, file);
  } finally {
    await unlink(temporary).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  }
}

async function main() {
  const root = getDataRoot();
  const output = join(root, 'data', 'discovery');
  const targets = load(await readFile(getProfilePath(root), 'utf8')).career_intelligence;
  const portals = load(await readFile(join(root, 'portals.yml'), 'utf8'));
  const tracker = loadTrackerRows(resolveTrackerPath(root));
  if (!tracker || !targets?.roles || !portals?.companies?.length) throw new Error('Set up the local profile, boards and application tracker first.');
  await mkdir(output, { recursive: true });
  const enabledBoards = portals.companies.filter((board) => board.enabled !== false);
  if (!enabledBoards.length) throw new Error('Enable at least one official ATS board.');
  const boards = await inBatches(enabledBoards, 4, readBoard);
  const checkedAt = new Date().toISOString();

  const seen = new Set();
  const ranked = [];
  let excluded = 0;
  for (const job of boards.flatMap((board) => board.jobs)) {
    if (!job.title || !job.company || !job.url) continue;
    const identity = computeListingFingerprint({ strong: job.listingIdentity });
    const keys = [identity.listing_key, postingKey(job.url)].filter(Boolean);
    if (!keys.length || keys.some((key) => seen.has(key))) {
      excluded += 1;
      continue;
    }
    keys.forEach((key) => seen.add(key));
    const result = assess(job, targets, tracker);
    if (result.excluded === 'Prior application for the same role') excluded += 1;
    if (!result.excluded) ranked.push(result);
  }
  const { verified, coverage } = await verifyShortlist(ranked, 15, 32);
  const snapshot = {
    checkedAt, jobs: verified, excluded, ranked: ranked.length, coverage,
    boards: boards.map(({ jobs: _jobs, ...board }) => board),
  };
  await publish(join(output, 'latest-run.json'), JSON.stringify(snapshot, null, 2) + '\n');
  await publish(join(output, 'shortlist.html'), renderReport({ ...snapshot, tracker }));
  const failures = snapshot.boards.filter((board) => board.error);
  console.log(JSON.stringify({ ...snapshot, jobs: snapshot.jobs.length }));
  if (failures.length === boards.length) process.exitCode = 2;
}

if (isMainModule(import.meta.url)) main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
