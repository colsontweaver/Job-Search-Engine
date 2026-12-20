import { guardPosting } from '../posting-guard.mjs';

const topics = {
  deployment: /\b(deployment|implementation|go.live|onboarding|rollout|forward deployed)\b/gi,
  enablement: /\b(adoption|train(?:ing)?|enablement|change management|customer success|workshops?)\b/gi,
  enterprise: /\b(enterprise|erp|financial reporting|finance|stakeholders?|manufacturing|business process)\b/gi,
  integration: /\b(integrat(?:e|ion|ions)|apis?|mcp|connectors?|solution design)\b/gi,
  engineering: /\b(python|react|fastapi|software engineering|technical implementation|code|prototyp\w+|ci\/cd|github actions)\b/gi,
  product: /\b(product|roadmap|features?|prioriti[sz]\w+|product feedback|user research)\b/gi,
  evaluation: /\b(evaluation|validat(?:e|ion)|test(?:ing|s)?|human review|quality|measurement)\b/gi,
  governance: /\b(governance|controls?|compliance|responsible ai|risk|polic(?:y|ies)|audit|regulated|legal)\b/gi,
  strategy: /\b(strategy|business transformation|process improvement|value creation|business outcomes|roi)\b/gi,
  operations: /\b(operations|infrastructure|continuity|uptime|support|reliability|service delivery)\b/gi,
  solutions: /\b(solutions?|demos?|proof of concept|customer facing|customer discovery|technical discovery)\b/gi,
};

const legacySummaries = {
  deployment: 'AI implementation and technology transformation professional with experience assessing enterprise AI workflows, supporting deployment and translating risks into practical requirements.',
  product: 'AI application and technology transformation professional with experience turning requirements into prototypes, testing workflows and supporting rollout.',
  solutions: 'AI implementation professional with hands-on experience in retrieval-augmented generation, APIs and workflow automation, alongside enterprise IT and controls.',
  strategy: 'Technology transformation professional combining enterprise consulting, responsible AI adoption and manufacturing IT operations.',
};
const byFamily = { Primary: 'deployment', Adjacent: 'product', Selective: 'solutions' };
export const families = Object.keys(legacySummaries);

function inferFamily(job) {
  const title = job?.title ?? '';
  if (/\bproduct\b/i.test(title)) return 'product';
  if (/\b(deployment strategist|deployment manager|implementation specialist)\b/i.test(title)) return 'deployment';
  if (/\b(solutions?|architect)\b/i.test(title)) return 'solutions';
  if (/\b(value creation|strategy and operations|business operations|strategic projects)\b/i.test(title)) return 'strategy';
  return byFamily[job?.family] ?? 'deployment';
}

export function tailorResume(facts, job, description, requestedFamily) {
  const family = requestedFamily ?? inferFamily(job);
  if (!families.includes(family)) throw new Error('Choose deployment, product, solutions or strategy.');
  const sourceText = typeof description === 'string' ? description.slice(0, 36_000) : '';
  const text = sourceText ? guardPosting(sourceText, 'text').clean : '';
  const title = job?.title ?? '';
  const weights = Object.fromEntries(Object.entries(topics).map(([topic, pattern]) => {
    const phrases = [...text.matchAll(pattern)].map(([match]) => match.toLowerCase());
    return [topic, Math.min(4, new Set(phrases).size) + ([...title.matchAll(pattern)].length ? 2 : 0)];
  }));
  const rank = (labels) => [...new Set(labels)].reduce((sum, topic) => sum + (weights[topic] ?? 0) + Number(topic === family), 0);
  // Sort within each employer. Every draft bullet remains an exact sourced line.
  const roles = facts.roles.map(({ id, company, role, dates, bullets }) => ({
    id, company, role, dates,
    sourceIds: bullets.map(([factId]) => factId),
    bullets: [...bullets].sort((a, b) => rank(b.slice(2)) - rank(a.slice(2)))
      .map(([factId, wording, ...labels]) => ({ id: factId, wording, signals: labels.filter((topic) => weights[topic] > 0) })),
  }));
  const summary = [...(facts.summaries ?? [])].filter((entry) => entry.family === family)
    .sort((a, b) => rank(b.topics) - rank(a.topics))[0] ??
    { id: 'baseline-' + family, text: legacySummaries[family], headline: undefined, facts: [] };
  const validIds = new Set(roles.flatMap((role) => role.sourceIds));
  if (summary.facts.some((id) => !validIds.has(id))) throw new Error('A summary cites a missing candidate fact.');
  const skills = [...(facts.skills ?? [])].sort((a, b) => rank(b.topics ?? []) - rank(a.topics ?? []));
  const signals = Object.entries(weights).filter(([, value]) => value > 0)
    .sort(([, a], [, b]) => b - a).slice(0, 5).map(([name]) => name);
  return { family, summary, roles, skills, signals };
}

export function graduationYear(dates) {
  return dates ? String(dates).match(/\d{4}\s*$/)?.[0].trim() || dates : undefined;
}

export function resumeText(candidate, draft, facts) {
  const contact = [candidate.location, candidate.email, candidate.phone, candidate.linkedin].filter(Boolean).join(' | ');
  const lineForEducation = ({ title, org, year, description }) =>
    [title, org && (org + (year ? ' (' + graduationYear(year) + ')' : '')), description].filter(Boolean).join(', ');
  return [
    candidate.name, draft.summary.headline, contact, '', 'PROFESSIONAL SUMMARY', draft.summary.text, '',
    'EXPERIENCE',
    ...draft.roles.flatMap(({ company, role, dates, bullets }) => [
      '', company, role, dates, ...bullets.map(({ wording }) => '- ' + wording),
    ]),
    ...(draft.skills.length ? ['', 'SKILLS', ...draft.skills.map(({ items }) => items.join(', '))] : []),
    ...(facts.certifications?.length ? ['', 'CERTIFICATIONS', ...facts.certifications.map(({ title }) => title)] : []),
    '', 'EDUCATION', ...facts.education.map(lineForEducation), '',
  ].filter((line) => line !== undefined).join('\n');
}

export function sourceMarkdown(candidate, facts) {
  const contact = [candidate.location, candidate.linkedin, candidate.email, candidate.phone].filter(Boolean).join(' | ');
  return [
    '# ' + candidate.name, '', contact, '',
    ...(facts.sourceSummary ? ['## Professional Summary', facts.sourceSummary, ''] : []),
    '## Professional Experience', '',
    ...facts.roles.flatMap(({ company, role, dates, bullets }) => [
      '### ' + company, '', '**' + role + '**', dates, '', ...bullets.map(([, text]) => '- ' + text), '',
    ]),
    ...(facts.skills?.length ? ['## Skills', ...facts.skills.map(({ items }) => '- ' + items.join(', ')), ''] : []),
    ...(facts.certifications?.length ? ['## Certifications', ...facts.certifications.map(({ title }) => '- ' + title), ''] : []),
    '## Education', ...facts.education.map(({ title, org, year }) =>
      '- ' + title + ', ' + org + (year ? ' (' + graduationYear(year) + ')' : '')), '',
  ].join('\n');
}
