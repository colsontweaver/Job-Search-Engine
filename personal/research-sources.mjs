import { join } from 'node:path';
import { openMcpClient } from './codex-mcp.mjs';
import { atsHosts, officialPosting } from './official-posting.mjs';
import { publish, readOptionalJson } from './local-file.mjs';

const endpoints = {
  headcountlabs: ['https://api.headcountlabs.com/mcp/public'],
  exa: ['https://mcp.exa.ai/mcp'],
  theirstack: ['https://api.theirstack.com/mcp'],
  firecrawl: ['https://mcp.firecrawl.dev/v2/mcp', 'https://mcp.firecrawl.dev/v2/mcp-oauth', 'https://mcp.firecrawl.dev/v2/mcp-search'],
};

export const providerNames = {
  headcountlabs: 'Headcount Labs', exa: 'Exa', theirstack: 'TheirStack', firecrawl: 'Firecrawl', saved: 'Saved leads',
};

const objective = 'Find current US AI deployment and implementation jobs. Prefer official employer applicant tracking pages.';
const fallbackTerms = ['deployment strategist', 'forward deployed product manager', 'AI implementation'];

function resultPayload(result) {
  if (result?.isError) {
    const text = result.content?.filter((item) => item.type === 'text').map((item) => item.text).join(' ') ?? '';
    if (/\b(rate.limit|429)\b/i.test(text)) throw new Error('Provider rate limit reached.');
    if (/\b(credit|balance|402)\b/i.test(text)) throw new Error('Provider credit limit reached.');
    throw new Error('Provider rejected the search.');
  }
  if (result?.structuredContent) return result.structuredContent;
  const text = result?.content?.filter((item) => item.type === 'text').map((item) => item.text).join('\n') ?? '';
  try { return JSON.parse(text); } catch { return text; }
}

export function extractLeads(name, result) {
  const payload = resultPayload(result);
  let rows;
  if (typeof payload === 'string' && name === 'exa') {
    rows = [...payload.matchAll(/^Title:\s*(.+)\r?\nURL:\s*(https:\/\/[^\s]+)/gm)].map(([, title, url]) => ({
      url, company: title.includes(' @ ') ? title.split(' @ ').at(-1).trim() : '',
    }));
  } else {
    rows = [payload?.data?.web, payload?.web, payload?.data?.data, payload?.results, payload?.data, payload].find(Array.isArray);
    if (!rows) throw new Error('The provider returned an unrecognized result format.');
  }
  return rows.slice(0, 40).flatMap((row) => {
    const posting = [row.posting_url, row.source_url, row.url, row.apply_url].map(officialPosting).find(Boolean);
    if (!posting) return [];
    const fromTitle = typeof row.title === 'string' && row.title.includes(' @ ') ? row.title.split(' @ ').at(-1) : '';
    const value = row.job_ad?.employer || row.company?.name || row.company_object?.name || row.company_name || row.employer_name || row.company || fromTitle;
    return [{ url: posting.url, company: typeof value === 'string' ? value.slice(0, 160).trim() : '' }];
  });
}

function termsFor(config) {
  const terms = Array.isArray(config?.terms)
    ? config.terms.filter((term) => typeof term === 'string' && /^[\w -]{3,65}$/.test(term)).slice(0, 6)
    : [];
  return terms.length ? terms : fallbackTerms;
}

async function search(client, name, config, terms, markets, checkCap) {
  const titleQuery = terms.map((term) => '"' + term + '"').join(' OR ');
  const localMarkets = markets.filter(({ state }) => Boolean(state));
  const includeRemote = !markets.length || markets.some(({ key }) => key === 'us-remote');
  const searchLocations = [...localMarkets.map(({ label }) => '"' + label + '"'), ...(includeRemote ? ['"fully remote" "United States"'] : [])];
  const scope = searchLocations.join(' OR ');
  const query = '(' + titleQuery + ') jobs in (' + scope + ')';
  const searchObjective = objective + (localMarkets.length ? ' Include jobs based in ' + localMarkets.map(({ label }) => label).join(' or ') + '.' : '') +
    (includeRemote ? ' Include fully remote jobs that can be done from the United States without recurring office attendance.' : '');
  switch (name) {
    case 'headcountlabs': {
      const common = { title_advanced: titleQuery, country: 'US', has_application_url: true };
      const groups = [...new Set(localMarkets.map(({ state }) => state))].map((state) => ({ filters: { ...common, state }, limit: 10 }));
      if (includeRemote) groups.unshift({ filters: { ...common, work_arrangement: 'remote' }, limit: 10 });
      const results = await Promise.allSettled(groups.map(async (group) =>
        extractLeads(name, await client.call(name, 'search_jobs', { ...group, view: 'compact', sort: 'updated' }))));
      const okay = results.filter((item) => item.status === 'fulfilled');
      if (!okay.length) throw results[0].reason;
      return { leads: okay.flatMap((item) => item.value), partial: okay.length !== groups.length };
    }
    case 'exa':
      return { leads: extractLeads(name, await client.call(name, 'web_search_exa', {
        query: query + ' on Ashby, Greenhouse or Lever', objective: searchObjective, numResults: 8,
      })) };
    case 'theirstack': {
      const balance = resultPayload(await client.call(name, 'get_credit_balance', {}));
      const creditsLeft = Number(balance?.credits_left);
      const limit = Math.min(Number.isInteger(config.theirstack_daily_jobs) ? config.theirstack_daily_jobs : 0, 5, creditsLeft);
      if (!Number.isFinite(limit) || limit < 1) return { leads: [], status: 'No credits available within the daily limit.' };
      await checkCap();
      return { leads: extractLeads(name, await client.call(name, 'search_jobs', {
        job_title_or: terms, job_country_code_or: ['US'],
        ...(localMarkets.length ? { job_location_or: localMarkets.map(({ theirStackId }) => ({ id: theirStackId })) }
          : { workplace_types_or: markets.length ? ['remote'] : ['remote', 'hybrid'] }),
        posted_at_max_age_days: 45, is_closed: false, limit,
        url_domain_or: ['ashbyhq.com', 'greenhouse.io', 'lever.co'],
      })) };
    }
    case 'firecrawl':
      await checkCap();
      return { leads: extractLeads(name, await client.call(name, 'firecrawl_search', {
        query,
        objective: searchObjective, limit: 8, lane: 'instant', sources: ['web'], domainTools: false,
        includeDomains: Object.values(atsHosts).flat(),
      })) };
  }
}

export async function researchSources(config, { root, output, cwd, markets = [], connect = openMcpClient }) {
  const enabled = Object.keys(endpoints).filter((name) => config?.providers?.[name] === true);
  const manual = await readOptionalJson(join(root, 'data', 'job-leads.json'), []);
  const saved = Array.isArray(manual) ? manual.slice(0, 100).filter((item) => officialPosting(item?.url)) : [];
  const manualResult = saved.length ? [{ name: 'saved', leads: saved }] : [];
  if (!enabled.length) return manualResult;

  const day = new Date().toISOString().slice(0, 10);
  const cacheFile = join(output, 'research-cache.json');
  const scope = markets.map(({ key }) => key).sort().join(',');
  const cache = await readOptionalJson(cacheFile, { day, scope, results: {}, attempted: [] });
  const today = cache.day === day && (cache.scope ?? '') === scope ? cache : {
    day, scope, results: {}, attempted: cache.day === day ? cache.attempted : [],
  };
  // Preserve the metered request budget when preferences change during the current UTC day.
  if (cache.day === day && (cache.scope ?? '') !== scope) {
    for (const name of today.attempted) {
      if (cache.results[name]) today.results[name] = { ...cache.results[name], status: 'Cached before the location change; current locations still verified.' };
    }
  }
  const writeCache = () => publish(cacheFile, JSON.stringify(today, null, 2) + '\n');
  const updates = enabled.filter((name) => !today.results[name] && !today.attempted.includes(name));
  const report = new Map();
  if (updates.length) {
    let client;
    try {
      client = await connect(config.codex_path, cwd);
    } catch {
      for (const name of updates) report.set(name, { leads: [], error: 'Could not open the Codex MCP connection.' });
    }
    if (client) {
      try {
        // Check the effective registration before sending query data or consuming credits.
        const statuses = await Promise.allSettled(updates.map((name) => client.status(name)));
        for (const [index, name] of updates.entries()) {
          const status = statuses[index].value;
          if (!status || !endpoints[name].includes(status.httpUrl)) {
            report.set(name, { leads: [], error: 'Configured MCP endpoint is missing or different from the approved URL.' });
            continue;
          }
          if (status.toolsError || !Object.keys(status.tools ?? {}).length) {
            report.set(name, { leads: [], error: 'MCP connection unavailable. Check the provider sign-in and service status.' });
            continue;
          }
          if (name === 'theirstack' && !['oAuth', 'bearerToken'].includes(status.authStatus)) {
            report.set(name, { leads: [], error: 'TheirStack requires a Codex sign-in.' });
            continue;
          }
        }
        // Credit-metered calls reserve the daily slot before the request, even if it times out.
        // Serialize writes across queries so a fast completion cannot undo another reservation.
        let writes = Promise.resolve();
        const sync = () => { writes = writes.then(writeCache); return writes; };
        await Promise.all(updates.filter((name) => !report.has(name)).map(async (name) => {
          try {
            const found = await search(client, name, config, termsFor(config), markets, async () => {
              today.attempted.push(name);
              await sync();
            });
            today.results[name] = found;
            await sync();
            report.set(name, found);
          } catch (error) {
            report.set(name, { leads: [], error: error.message });
          }
        }));
      } finally { client.close(); }
    }
  }
  return [...enabled.map((name) => ({
    name,
    ...(report.get(name) ?? (today.results[name] ? { ...today.results[name], cached: true }
      : { leads: [], error: 'The daily request was already attempted. Retry after the next UTC day.' })),
  })), ...manualResult];
}
