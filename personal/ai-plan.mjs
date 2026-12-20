import { createHash } from 'node:crypto';
import { guardPosting } from '../posting-guard.mjs';
import { configuredMarkets } from './markets.mjs';

const tier = { apply: 0, verify: 1, stretch: 2, skip: 3 };
const sentenceSegmenter = new Intl.Segmenter('en', { granularity: 'sentence' });
const privateText = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b|(?:https?:\/\/|www\.|linkedin\.com\/)\S+|\b(?:\+1[- .]?)?\(?\d{3}\)?[- .]\d{3}[- .]\d{4}\b/gi;
const safeText = (value, limit = 8500) => String(value ?? '').replace(privateText, '[redacted]').replace(/\s+/g, ' ').trim().slice(0, limit);
const comparison = (value) => String(value ?? '').normalize('NFKD').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
const short = (value, max) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const sentences = (text) => [...sentenceSegmenter.segment(text)].map(({ segment }) => segment.trim()).filter(Boolean);
const stringType = { type: 'string' };
const integerType = { type: 'integer' };
const strings = { type: 'array', items: stringType };
const objectSchema = (properties) => ({ type: 'object', properties, required: Object.keys(properties), additionalProperties: false });

export const reviewSchema = objectSchema({
  rankings: { type: 'array', items: objectSchema({
    job: integerType, score: integerType, priority: { type: 'string', enum: Object.keys(tier) },
    reason: stringType, gap: stringType, postingQuote: stringType, factIds: strings,
  }) },
  drafts: { type: 'array', items: objectSchema({
    job: integerType, summaryId: stringType, factOrder: strings, skillOrder: strings,
    emphasis: { type: 'array', items: objectSchema({ factId: stringType, sentences: { type: 'array', items: integerType } }) },
    rewriteSuggestions: { type: 'array', items: objectSchema({ factId: stringType, text: stringType }) },
  }) },
});

export function makeReviewContext(run, facts, profile) {
  const allowedMarkets = configuredMarkets(profile.career_intelligence.allowedMarkets);
  const scope = allowedMarkets.map(({ key }) => key).sort().join(',');
  const savedScope = (run.marketScope ?? []).map(({ key }) => key).sort().join(',');
  if (scope !== savedScope) throw new Error('Refresh the shortlist for the current locations before running AI review.');
  const roles = facts.roles.map(({ id, role, dates, bullets }) => ({
    id, role: safeText(role, 160), dates: safeText(dates, 50),
    facts: bullets.map(([factId, wording]) => ({ id: factId, sentences: sentences(safeText(wording, 900)) })),
  }));
  const candidate = {
    direction: 'Business-oriented AI deployment, implementation, product ownership and technical solutions. Favor leading discovery, implementation, adoption and measurable outcomes.',
    roles,
    summaries: (facts.summaries ?? []).map(({ id, headline, text, facts: sourceIds }) => ({
      id, headline: safeText(headline, 140), text: safeText(text, 450), factIds: sourceIds,
    })),
    skills: (facts.skills ?? []).map(({ id, items }) => ({ id, items: items.map((item) => safeText(item, 150)) })),
    education: facts.education.map(({ title }) => safeText(title, 180)),
    preferredAreas: (profile.career_intelligence.preferredAreas ?? []).map((item) => safeText(item, 50)),
    consideredAreas: (profile.career_intelligence.consideredAreas ?? []).map((item) => safeText(item, 50)),
    ...(allowedMarkets.length ? { eligibleWorkLocations: allowedMarkets.map(({ label }) => label) } : {}),
    idealBase: profile.career_intelligence.idealBase,
    exceptionalBase: profile.career_intelligence.exceptionalBase,
  };
  const jobs = run.jobs.slice(0, 15).map((job, index) => ({
    number: index + 1, company: safeText(job.company, 120), title: safeText(job.title, 180),
    location: safeText(job.location, 450), basePay: safeText(job.dimensionScores?.['Base pay']?.evidence, 300),
    baseline: job.score, coverage: job.coverage,
    ...(job.verifiedRemote ? { verifiedWorkModel: 'Fully remote within the allowed U.S. geography' } : {}),
    posting: safeText(guardPosting(String(job.description ?? '').slice(0, 12_000), 'text').clean, 9500),
  }));
  if (!jobs.length || !roles.length) throw new Error('A verified shortlist and candidate evidence are required.');
  const signature = createHash('sha256').update(JSON.stringify({
    checkedAt: run.checkedAt, urls: run.jobs.slice(0, 15).map(({ url }) => url), candidate, jobs, ...(scope ? { scope } : {}),
  })).digest('hex');
  return { signature, candidate, jobs };
}

export function validateAiReview(result, context) {
  const facts = new Map(context.candidate.roles.flatMap((role) => role.facts.map((fact) => [fact.id, fact])));
  const jobs = new Map(context.jobs.map((job) => [job.number, job]));
  if (!Array.isArray(result?.rankings) || result.rankings.length !== jobs.size || !Array.isArray(result?.drafts) || result.drafts.length > 4) {
    throw new Error('The model must rank each verified job once and return at most four draft plans.');
  }
  const rankings = new Map();
  for (const row of result.rankings) {
    const job = jobs.get(row?.job);
    if (!job || rankings.has(row.job) || !Object.hasOwn(tier, row.priority) ||
        !Number.isInteger(row.score) || row.score < 0 || row.score > 100 ||
        !short(row.reason, 500) || !short(row.gap, 450) || !short(row.postingQuote, 300) ||
        !Array.isArray(row.factIds) || row.factIds.length > 4 || row.factIds.some((id) => !facts.has(id))) {
      throw new Error('Invalid model ranking, posting reference, or résumé evidence ID.');
    }
    const quote = comparison(row.postingQuote);
    if (quote.length < 12 || !comparison(job.posting + ' ' + job.title).includes(quote)) {
      throw new Error('A model-supplied quotation could not be found in shortlist row ' + row.job + '.');
    }
    rankings.set(row.job, row);
  }
  const ranked = [...rankings.values()].sort((a, b) => tier[a.priority] - tier[b.priority] || b.score - a.score || a.job - b.job);
  const drafted = new Set();
  const allowedJobs = new Set(ranked.filter((row) => ['apply', 'verify'].includes(row.priority)).slice(0, 4).map((row) => row.job));
  const knownSkills = new Set(context.candidate.skills.map(({ id }) => id));
  const summaries = new Set(context.candidate.summaries.map(({ id }) => id));
  for (const plan of result.drafts) {
    if (!allowedJobs.has(plan?.job) || drafted.has(plan.job) || !summaries.has(plan.summaryId) ||
        !Array.isArray(plan.factOrder) || new Set(plan.factOrder).size !== facts.size || plan.factOrder.length !== facts.size ||
        plan.factOrder.some((id) => !facts.has(id)) || !Array.isArray(plan.skillOrder) ||
        new Set(plan.skillOrder).size !== knownSkills.size || plan.skillOrder.length !== knownSkills.size ||
        plan.skillOrder.some((id) => !knownSkills.has(id)) ||
        !Array.isArray(plan.emphasis) || plan.emphasis.length > facts.size ||
        !Array.isArray(plan.rewriteSuggestions) || plan.rewriteSuggestions.length > 2) {
      throw new Error('An AI draft plan references an ineligible job or unknown candidate evidence.');
    }
    const emphasis = new Set();
    for (const item of plan.emphasis) {
      const fact = facts.get(item?.factId);
      if (!fact || emphasis.has(item.factId) || !Array.isArray(item.sentences) || !item.sentences.length ||
          item.sentences.length > fact.sentences.length || new Set(item.sentences).size !== item.sentences.length ||
          item.sentences.some((index) => !Number.isInteger(index) || index < 0 || index >= fact.sentences.length)) {
        throw new Error('A résumé emphasis instruction could not be traced to exact source sentences.');
      }
      emphasis.add(item.factId);
    }
    const suggestions = new Set();
    for (const suggestion of plan.rewriteSuggestions) {
      if (!facts.has(suggestion?.factId) || suggestions.has(suggestion.factId) ||
          !short(suggestion.text, 320) || safeText(suggestion.text, 320).includes('[redacted]')) {
        throw new Error('An optional rewrite suggestion failed the evidence boundary.');
      }
      suggestions.add(suggestion.factId);
    }
    drafted.add(plan.job);
  }
  return { rankings: ranked, drafts: result.drafts.sort((a, b) =>
    ranked.findIndex((row) => row.job === a.job) - ranked.findIndex((row) => row.job === b.job)) };
}

export function reviewedWording(saved, plan) {
  const approved = new Map();
  for (const entry of saved.reviewedRewrites ?? []) {
    if (entry.job !== plan.job) continue;
    const proposed = plan.rewriteSuggestions.find(({ factId, text }) => factId === entry.factId && text === entry.text);
    if (!proposed || approved.has(entry.factId)) throw new Error('A reviewed rewrite does not match the saved proposal.');
    approved.set(proposed.factId, proposed.text);
  }
  return approved;
}

export function applyAiDraft(draft, plan, facts, approved = new Map()) {
  const summary = facts.summaries.find(({ id }) => id === plan.summaryId);
  if (!summary) throw new Error('The approved summary has changed since the AI review.');
  const factOrder = new Map(plan.factOrder.map((id, index) => [id, index]));
  const skillOrder = new Map(plan.skillOrder.map((id, index) => [id, index]));
  const emphasis = new Map(plan.emphasis.map(({ factId, sentences: positions }) => [factId, positions]));
  const roles = draft.roles.map((role) => ({
    ...role,
    bullets: [...role.bullets].sort((a, b) => factOrder.get(a.id) - factOrder.get(b.id)).map((bullet) => {
      if (approved.has(bullet.id)) return { ...bullet, wording: approved.get(bullet.id), aiRewriteReviewed: true };
      if (!emphasis.has(bullet.id)) return bullet;
      const source = sentences(bullet.wording);
      // Keep every approved sentence and move the most relevant ones to the front.
      const selected = emphasis.get(bullet.id);
      return { ...bullet, wording: [...selected, ...source.flatMap((_, index) => selected.includes(index) ? [] : [index])]
        .map((index) => source[index]).join(' ') };
    }),
  }));
  return {
    ...draft, family: summary.family, summary, roles,
    skills: [...draft.skills].sort((a, b) => skillOrder.get(a.id) - skillOrder.get(b.id)),
    aiSuggestions: plan.rewriteSuggestions.filter(({ factId }) => !approved.has(factId)),
  };
}
