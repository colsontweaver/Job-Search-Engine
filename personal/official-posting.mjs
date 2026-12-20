import { resolveAtsApi } from '../liveness-api.mjs';

export const atsHosts = {
  ashby: ['jobs.ashbyhq.com'],
  greenhouse: ['job-boards.greenhouse.io', 'boards.greenhouse.io'],
  lever: ['jobs.lever.co', 'jobs.eu.lever.co'],
};

export function officialPosting(value) {
  if (typeof value !== 'string' || /[\u0000-\u0020\u007f]/u.test(value)) return null;
  try {
    const url = new URL(value);
    if (url.protocol !== 'https:' || url.port || url.password || url.username) return null;
    const provider = Object.keys(atsHosts).find((name) => atsHosts[name].includes(url.hostname));
    if (!provider) return null;
    const resolved = resolveAtsApi(url.href);
    if (resolved?.ats !== provider) return null;
    const { parts } = resolved;
    const slug = parts.board || parts.slug || parts.org;
    const id = parts.id || parts.jobId;
    if (!/^[a-z0-9][a-z0-9._-]*$/i.test(slug ?? '') || !/^[a-z0-9-]+$/i.test(id ?? '')) return null;
    if (provider !== 'greenhouse' && !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(id)) return null;
    const host = provider === 'greenhouse' ? atsHosts.greenhouse[0] : url.hostname;
    const boardUrl = 'https://' + host + '/' + slug;
    const posting = boardUrl + (provider === 'greenhouse' ? '/jobs/' : '/') + id;
    const region = host === 'jobs.eu.lever.co' ? 'eu' : 'default';
    const boardKey = [provider, region, slug.toLowerCase()].join('/');
    return { boardKey, key: boardKey + '/' + id.toLowerCase(), boardUrl, provider, slug, url: posting };
  } catch {
    return null;
  }
}

export function postingFromBoard(job, { boardUrl, provider, slug, key }) {
  const direct = officialPosting(job.url);
  if (direct?.boardKey === key) return direct;
  // Greenhouse and Lever may publish an employer-owned application URL.
  // A native posting ID in this board's API response identifies the same job.
  const identity = job.listingIdentity;
  if (identity?.ats_provider !== provider || typeof identity.board_slug !== 'string' || identity.board_slug.toLowerCase() !== slug) return null;
  if (!/^[a-z0-9-]+$/i.test(identity.posting_id)) return null;
  const canonical = officialPosting(boardUrl.replace(/\/$/, '') + (provider === 'greenhouse' ? '/jobs/' : '/') + identity.posting_id);
  return canonical?.boardKey === key ? canonical : null;
}
