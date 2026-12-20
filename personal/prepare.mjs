import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { join } from 'node:path';
import { load } from 'js-yaml';
import { getCodeRoot, getDataRoot, getProfilePath, resolveTrackerPath } from '../path-resolver.mjs';
import { checkLivenessViaApi } from '../liveness-api.mjs';
import { assess } from './ranking.mjs';
import { loadTrackerRows } from '../precheck-duplicate.mjs';

const summaries = {
  deployment: 'AI implementation and technology transformation professional with experience assessing enterprise AI workflows, supporting deployment and translating risks into practical requirements.',
  product: 'AI application and technology transformation professional with experience turning requirements into prototypes, testing workflows and supporting rollout.',
  solutions: 'AI implementation professional with hands-on experience in retrieval-augmented generation, APIs and workflow automation, alongside enterprise IT and controls.',
  strategy: 'Technology transformation professional combining enterprise consulting, responsible AI adoption and manufacturing IT operations.',
};
const byFamily = { Primary: 'deployment', Adjacent: 'product', Selective: 'solutions' };

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

function run(script, ...args) {
  const result = spawnSync(process.execPath, [join(getCodeRoot(), script), ...args], {
    cwd: getCodeRoot(), stdio: 'inherit',
  });
  if (result.error || result.status !== 0) throw result.error ?? new Error(script + ' failed.');
}

async function main() {
  const root = getDataRoot();
  const profile = load(await readFile(getProfilePath(root), 'utf8'));
  const facts = await readJson(join(root, 'documents', 'candidate-facts.json'));
  const [requested, override, ...extra] = process.argv.slice(2);
  const number = /^\d+$/.test(requested || '') ? Number(requested) : null;
  if (extra.length || (override && number === null)) throw new Error('Usage: node personal/prepare.mjs [deployment|product|solutions|strategy|SHORTLIST_NUMBER [family]]');
  let job;
  if (number !== null) {
    const latest = await readJson(join(root, 'data', 'discovery', 'latest-run.json'));
    job = latest.jobs[number - 1];
    if (!job) throw new Error('That number is outside the current shortlist.');
    const tracker = loadTrackerRows(resolveTrackerPath(root));
    if (!tracker || assess(job, profile.career_intelligence, tracker).excluded === 'Prior application for the same role') {
      throw new Error('The application tracker is unavailable or shows an application for this role.');
    }
    const status = await checkLivenessViaApi(job.url);
    if (status?.result !== 'active') throw new Error('The ATS could not confirm the posting is still active. Refresh the shortlist first.');
  }
  const pathChoice = job && /\b(value creation|strategy and operations|business operations|strategic projects)\b/i.test(job.title)
    ? 'strategy' : job && /\bproduct\b/i.test(job.title) ? 'product' : byFamily[job?.family];
  const family = (number === null ? requested : override) || pathChoice || 'deployment';
  if (!Object.hasOwn(summaries, family)) throw new Error('Choose deployment, product, solutions or strategy.');
  const { full_name: name, location, linkedin, email, phone } = profile.candidate;
  const sourceOrder = facts.roles.map((role) => ({ ...role, bullets: role.bullets.map(([id, text]) => ({ id, text })) }));
  const sortForRole = ([, , ...tags]) => tags.includes(family) ? 0 : 1;
  const experience = facts.roles.map(({ company, role, dates, bullets }) => ({
    company, role, dates,
    bullets: [...bullets].sort((a, b) => sortForRole(a) - sortForRole(b)).map(([, text]) => text),
  }));
  const safeName = (job ? job.company + ' ' + job.title : family).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 65);
  const out = join(root, 'output', 'review-drafts', new Date().toISOString().replace(/[:.]/g, '-') + '-' + safeName);
  await mkdir(out, { recursive: true });

  const graduationYear = (dates) => String(dates).match(/\d{4}\s*$/)?.[0].trim() || dates;
  const cv = ['# ' + name, '', [location, linkedin, email, phone].filter(Boolean).join(' | '), '', '## Professional Experience', ''];
  for (const item of sourceOrder) {
    cv.push('### ' + item.company, '', '**' + item.role + '**', item.dates, '', ...item.bullets.map(({ text }) => '- ' + text), '');
  }
  cv.push('## Education', ...facts.education.map(({ title, org, year }) => '- ' + title + ', ' + org + ' (' + graduationYear(year) + ')'), '');
  const cvPath = join(root, 'cv.md');
  await writeFile(cvPath, cv.join('\n'), { encoding: 'utf8', flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });

  const payload = {
    lang: 'en', page_format: 'letter', candidate: { name, location, linkedin: linkedin ? { url: linkedin } : undefined, email, phone },
    summary: summaries[family], experience, education: facts.education.map(({ id: _id, year, ...item }) => ({ ...item, year: graduationYear(year) })),
  };
  const reviewedFacts = new Map(sourceOrder.flatMap(({ bullets }) => bullets.map(({ id, text }) => [text, id])));
  if (!experience.every((role) => role.bullets.every((bullet) => reviewedFacts.has(bullet)))) {
    throw new Error('A draft bullet could not be traced to a candidate fact.');
  }
  const input = join(out, 'payload.json');
  const html = join(out, 'resume.html');
  const pdf = join(out, 'resume-review-draft.pdf');
  await writeFile(input, JSON.stringify(payload, null, 2) + '\n');
  const text = [
    name, [location, linkedin, email, phone].filter(Boolean).join(' | '), '', 'PROFESSIONAL SUMMARY', payload.summary,
    '', 'EXPERIENCE',
    ...experience.flatMap(({ company, role, dates, bullets }) => [
      '', company, role, dates, ...bullets.map((bullet) => '- ' + bullet),
    ]),
    '', 'EDUCATION', ...payload.education.map(({ title, org, year }) => title + ', ' + org + ' (' + year + ')'), '',
  ];
  await writeFile(join(out, 'resume.txt'), text.join('\n'));
  const note = ['# Resume review', '', 'Family · ' + family, 'Source · ' + facts.source + ' (' + facts.asOf + ')', facts.evidenceStatus, ''];
  if (job) {
    note.push('Posting · ' + job.company + ' / ' + job.title, job.url, '',
      '## Application checks', '', ...job.gaps.map((gap) => '- ' + gap),
      '- Confirm application questions, authorization and availability before submitting.', '');
  }
  note.push('## Changes and supporting facts', '', 'Summary added · ' + summaries[family], '');
  for (const [index, item] of experience.entries()) {
    note.push('### ' + item.company + ' / ' + item.role, '',
      '- Source order · ' + sourceOrder[index].bullets.map(({ id }) => id).join(', '),
      '- Draft order · ' + item.bullets.map((bullet) => reviewedFacts.get(bullet)).join(', '),
      ...item.bullets.map((bullet) => '- ' + reviewedFacts.get(bullet) + ' · ' + bullet), '');
  }
  note.push('Review contact details, dates and disclosure before using externally. Credential claims await exact-title verification. Application and messaging are manual.', '');
  await writeFile(join(out, 'review.md'), note.join('\n'));
  run('build-cv-html.mjs', input, html);
  run('generate-pdf.mjs', html, pdf, '--format=letter', '--strict-fact-check', '--strict-pages');
  console.log(pdf);
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
