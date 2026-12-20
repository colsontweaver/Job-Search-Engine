import { parseYearsRequirement } from '../jd-years.mjs';
import { guardPosting } from '../posting-guard.mjs';
import { findDuplicateCandidates } from '../precheck-duplicate.mjs';
import { configuredMarkets, matchesMarkets } from './markets.mjs';

const signals = [
  ['Discovery and scoping', /\b(discovery|requirements gathering|scoping|scope (?:the|a|customer|use cases)|identify use cases)\b/i],
  ['Solution design and prototypes', /\b(solution design|design solutions|architect(?:ure| solutions)|prototyp(?:e|es|ing)|proofs? of concept)\b/i],
  ['Implementation and integration', /\b(implement(?:ation|ing)?|integrat(?:e|ion|ions)|deploy(?:ment|ing)?|go[- ]live)\b/i],
  ['Adoption and business outcomes', /\b(adoption|change management|value realization|business outcomes|roi|measurable impact)\b/i],
  ['Product or engineering partnership', /\b((?:partner|work|collaborate) (?:closely |cross-functionally )?with (?:product|engineering)|product feedback|product roadmap|cross-functional)\b/i],
  ['AI and automation', /\b(generative ai|ai agents?|agentic|llms?|rag|automation|machine learning|artificial intelligence)\b/i],
  ['Commercial ownership', /\b(quota[- ]carrying|quota attainment|own (?:the sale|renewals|the sales cycle)|sales targets?|commission)\b/i],
  ['Software engineering depth', /\b(production code|full[- ]stack|software engineering|distributed systems|production[- ]grade)\b/i],
];

export const weights = { Growth: 30, 'Base pay': 25, Marketability: 20, Fit: 20, Durability: 5 };

const dimension = (value, evidence) => ({ value, evidence });
const normalize = (value) => value.toLowerCase().replace(/[^\p{L}\p{N}+]+/gu, ' ').trim();
const clip = (text, max) => text.length > max ? text.slice(0, max).trimEnd() + '…' : text;
const plain = (value) => String(value || '').replace(/[\u0000-\u001f\u007f\u202a-\u202e\u2066-\u2069]+/g, ' ').replace(/\s+/g, ' ').trim();

function excerpt(text, pattern) {
  const match = pattern.exec(text);
  if (!match) return null;
  return plain((match.index > 80 ? '…' : '') + text.slice(Math.max(0, match.index - 80), match.index + match[0].length + 110) +
    (match.index + match[0].length + 110 < text.length ? '…' : ''));
}

function basePay(salary, targets) {
  if (salary?.currency?.toUpperCase() !== 'USD' || salary.period !== 'year' || salary.min == null) {
    return dimension(null, 'Annual USD base pay could not be established from the structured source.');
  }
  const range = salary.min === salary.max || salary.max == null
    ? '$' + salary.min.toLocaleString('en-US')
    : '$' + salary.min.toLocaleString('en-US') + '–$' + salary.max.toLocaleString('en-US');
  const value = salary.min >= targets.idealBase ? 5
    : salary.min >= targets.exceptionalBase ? 4
      : salary.max >= targets.idealBase ? 3 : salary.max >= targets.exceptionalBase ? 2 : 1;
  const payReason = value === 5 ? 'The low end meets the target.'
    : value === 4 ? 'The low end meets the stretch threshold.'
      : value === 3 ? 'The upper end reaches the target.' : value === 2 ? 'The upper end reaches the stretch threshold.' : 'The range is below the stretch threshold.';
  return dimension(value, 'Advertised annual USD salary ' + range + '. ' + payReason + ' Confirm the local base pay band.');
}

export function assess(job, targets, tracker, allowed = configuredMarkets(targets.allowedMarkets)) {
  const marketMatches = matchesMarkets(job, allowed);
  if (allowed.length && !marketMatches.length) return { excluded: 'Outside the requested locations' };
  const title = normalize(job.title);
  const contains = (term) => (' ' + title + ' ').includes(' ' + normalize(term) + ' ');
  if (targets.excludeTitles.some(contains) || job.employmentType === 'internship') return { excluded: 'Outside target role families' };

  const rawText = String(job.description || '').slice(0, 120_000);
  const text = rawText ? guardPosting(rawText, 'text').clean : '';
  const evidence = Object.fromEntries(signals.map(([name, pattern]) => [name, excerpt(text, pattern)]).filter(([, quote]) => quote));
  const family = Object.entries(targets.roles).find(([, names]) => names.some(contains))?.[0];
  const implementation = Boolean(evidence['Implementation and integration']);
  const discovery = Boolean(evidence['Discovery and scoping']);
  const design = Boolean(evidence['Solution design and prototypes']);
  const adoption = Boolean(evidence['Adoption and business outcomes']);
  const partners = Boolean(evidence['Product or engineering partnership']);
  const ai = Boolean(evidence['AI and automation']);
  if (!family && !(ai && implementation && (discovery || design) && /\b(product manager|customer strategist|solution consultant|implementation lead)\b/.test(title))) {
    return { excluded: 'Outside target role families' };
  }

  const duplicates = findDuplicateCandidates(tracker, {
    company: job.company, title: job.title, req: job.requisitionId, url: job.url,
  }).filter((row) => /^(?:applied|responded|screening|interview|offer|hired|rejected|withdrawn)$/i.test(row.status));
  if (duplicates.some((row) => ['url', 'req', 'same-title'].includes(row.reason))) return { excluded: 'Prior application for the same role' };

  const location = plain(job.location);
  const places = (job.locations?.length ? job.locations : location.split(/\s*(?:;|·|\|| \/ )\s*/)).filter(Boolean);
  const country = String(job.country || '').toUpperCase();
  const remote = job.workplaceType === 'remote' || /\bremote\b/i.test(location);
  const preferred = targets.preferredAreas.find((area) => places.some((place) => new RegExp('\\b' + area + '\\b', 'i').test(place)));
  const considered = targets.consideredAreas.find((area) => places.some((place) => new RegExp('\\b' + area + '\\b', 'i').test(place)));
  const nyc = /\b(?:new york city|new york,? ny|nyc|manhattan|brooklyn|queens)\b/i;
  const titleLocation = job.title.split(/\s+(?:[-–—|/])\s+/).at(-1);
  if (!remote && (nyc.test(titleLocation) ||
      (places.length && places.every((place) => nyc.test(place) || /^new york$/i.test(place))))) {
    return { excluded: 'NYC-only location' };
  }
  const foreign = /\b(?:Tokyo|Japan|London|United Kingdom|Paris|France|Berlin|Germany|Dublin|Ireland|Amsterdam|Netherlands|Toronto|Vancouver|Canada|Sydney|Australia|Singapore|Bangalore|India|United Kingdom|UK|Europe|Mexico|Brazil|Chile|Colombia|Argentina|Peru|Latin America|LATAM|EMEA|APAC)\b/i;
  const usScope = /\b(?:U\.?S\.?A?|United States)\b/i.test(location);
  const titleForeign = titleLocation !== job.title && foreign.test(titleLocation) && !/\b(?:US|USA|United States)\b/i.test(titleLocation);
  const foreignScope = !usScope && (foreign.test(location) && !preferred && !considered ||
    (country && !['US', 'USA', 'UNITED STATES'].includes(country) && !preferred && !considered && places.length <= 1));
  if (titleForeign || foreignScope) {
    return { excluded: 'Outside the US search area' };
  }
  const residency = excerpt(text, /\b(?:must (?:live|reside|be based)|eligible states|select (?:U\.S\. )?states|remote within|not available in|cannot hire in|work authori[sz]ation|citizenship|security clearance|visa sponsorship)\b/i);
  const years = text ? parseYearsRequirement(text) : null;
  const experience = years?.status === 'stated' ? years.display : 'Minimum experience could not be established from the posting.';
  const education = excerpt(text, /\b(?:bachelor(?:'s|’s)?|master(?:'s|’s)?|MBA|Ph\.?D\.?|degree or equivalent)\b/i);
  const travelConflict = allowed.length ? excerpt(text,
    /\b(?:travel|on[- ]site engagements?)\b[^.!?]{0,110}\b(?:across|throughout|within|primarily in)\s+(?:Europe|EMEA|APAC|Asia|Latin America)\b/i) : null;
  const travel = travelConflict || excerpt(text, /\b(?:travel|onsite visits|on-site visits)\b/i);
  const seniorTitle = /\b(senior|staff|principal|director|lead|leadership|head|vice president|vp)\b/.test(title);
  const ampleRequirement = years?.confident && years.status === 'stated' && years.min >= 5;
  const gaps = [
    ampleRequirement && 'Review specialized experience: posting indicates ' + experience + '.',
    seniorTitle && 'Check the level of independent ownership expected.',
    evidence['Commercial ownership'] && 'Check quotas, renewals and commercial ownership.',
    evidence['Software engineering depth'] && 'Check hands-on engineering depth and interview expectations.',
    duplicates.length > 0 && 'Possible overlap with tracker #'+duplicates[0].num+' ('+duplicates[0].role+'). Confirm the requisition.',
    (excerpt(text, /\b(?:fluency in|fluent in|native (?:speaker|level)|bilingual|professional proficiency)\b/i) || /\b(?:spanish|portuguese|japanese|german|french)[ -]speaking\b/i.test(job.title)) && 'Confirm any language requirement before applying.',
    residency && 'Review the posting’s residency, authorization or clearance language.',
    remote && !marketMatches.some(({ key }) => key === 'us-remote') && 'Confirm work-from-home eligibility from the intended state and check in-person expectations.',
    education && 'Check whether education is required or accepts equivalent experience.',
    travelConflict ? 'Confirm the actual travel region. The posting names a region outside the local search area.'
      : travel && 'Confirm the travel and on-site commitments.',
  ].filter(Boolean);

  const fit = ampleRequirement ? 1 : seniorTitle || evidence['Commercial ownership'] || (family === 'Selective' && evidence['Software engineering depth']) || /\bpartner applied ai engineer\b/.test(title) ? 2
    : family === 'Primary' && implementation && (discovery || adoption) ? 5
      : family === 'Primary' || family === 'Adjacent' ? 4 : 3;
  const growthSignals = ['Discovery and scoping', 'Solution design and prototypes', 'Implementation and integration',
    'Adoption and business outcomes', 'Product or engineering partnership'];
  const marketSignals = ['AI and automation', 'Solution design and prototypes', 'Implementation and integration', 'Product or engineering partnership'];
  const growthHits = growthSignals.filter((name) => evidence[name]);
  const marketHits = marketSignals.filter((name) => evidence[name]);
  const coreSignals = growthHits.length;
  const fitReason = ampleRequirement ? 'A stated requirement of at least five years makes this a stretch.'
    : fit === 2 ? 'The role has a seniority, commercial ownership, or engineering-depth signal to verify.'
      : fit === 5 ? 'Primary role with implementation and discovery or adoption evidence.'
        : fit === 4 ? 'The title matches a primary or adjacent role family.' : 'Selective or adjacent responsibilities warrant a closer review.';
  const compensationText = job.variablePayTiers?.length ? job.variablePayTiers.map(plain).join(' | ') : excerpt(text, /\b(?:on[- ]target earnings|ote|base (?:pay|salary|compensation)|compensation range|equity grant|annual bonus)\b/i);
  const dimensionScores = {
    Growth: dimension(text ? Math.min(5, 1 + coreSignals) : null, coreSignals ? coreSignals + ' of 5 responsibility signals. ' + growthHits.join(' · ') + '.' : 'No responsibility-breadth signal established.'),
    'Base pay': basePay(job.salary, targets),
    Marketability: dimension(text ? 1 + marketHits.length : null, marketHits.length ? marketHits.length + ' of 4 transferable skill signals. ' + marketHits.join(' · ') + '.' : 'No transferable skill signal established.'),
    Fit: dimension(fit, fitReason + ' ' + (years?.status === 'stated' ? 'Stated experience: ' + experience + ' years.' : experience)),
    Durability: dimension(null, 'Employer financial and commercial evidence was outside this scan.'),
  };
  const known = Object.entries(dimensionScores).filter(([, value]) => value.value !== null);
  const coverage = known.reduce((total, [name]) => total + weights[name], 0);
  const score = Math.round(known.reduce((total, [name, item]) => total + weights[name] * item.value * 20, 0) / coverage);
  const locationPreference = marketMatches.length ? 6 : preferred ? 6 : considered ? 2 : remote && /\b(?:usa|united states|us remote|remote us)\b/i.test(location) ? 4 : 0;
  const substanceAdjustment = coreSignals >= 3 && implementation && !evidence['Commercial ownership'] ? 4 : 0;
  const priority = score + locationPreference + substanceAdjustment;
  const category = ampleRequirement || fit <= 2 ? 'Stretch'
    : score >= 78 && coverage >= 70 && fit >= 4 && !duplicates.length && !travelConflict ? 'High' : 'Consider';
  return {
    company: plain(job.company), title: plain(job.title), url: job.url,
    location: location || 'Unknown', workplace: job.workplaceType ?? (remote ? 'Remote per location text' : 'Unknown'),
    locationPreference, substanceAdjustment, priority, score, coverage, category, family: family || 'Adjacent by responsibilities',
    posted: job.postedAt ? new Date(job.postedAt).toISOString().slice(0, 10) : null,
    experience, residency, education, travel, compensationText, gaps, evidence, dimensionScores, marketMatches,
    verifiedRemote: marketMatches.some(({ key }) => key === 'us-remote'),
    description: clip(plain(text), 9500), department: plain(job.department), team: plain(job.team),
  };
}
