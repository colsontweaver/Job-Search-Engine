import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { basename, join } from 'node:path';
import { load } from 'js-yaml';
import { fetchJdText } from '../jd-years.mjs';
import { checkLivenessViaApi } from '../liveness-api.mjs';
import { publish } from './local-file.mjs';
import { findDuplicateCandidates, loadTrackerRows } from '../precheck-duplicate.mjs';
import { getCodeRoot, getDataRoot, getProfilePath, resolveTrackerPath } from '../path-resolver.mjs';
import { families, graduationYear, resumeText, sourceMarkdown, tailorResume } from './resume-tailoring.mjs';
import { applyAiDraft, makeReviewContext, reviewedWording, validateAiReview } from './ai-plan.mjs';

async function readJson(file) {
  return JSON.parse(await readFile(file, 'utf8'));
}

function run(script, ...args) {
  const result = spawnSync(process.execPath, [join(getCodeRoot(), script), ...args], {
    cwd: getCodeRoot(), stdio: 'inherit',
  });
  if (result.error || result.status !== 0) throw result.error ?? new Error(script + ' failed.');
}

async function renderWord(template, destination, candidate, draft) {
  if (process.platform !== 'win32') throw new Error('Rendering the Word template requires Windows PowerShell.');
  const script = await readFile(join(getCodeRoot(), 'personal', 'render-resume-docx.ps1'), 'utf8');
  const plan = {
    headline: draft.summary.headline ?? '',
    contact: [candidate.location, candidate.email, candidate.phone, candidate.linkedin].filter(Boolean).join('  /  '),
    summary: draft.summary.text,
    roles: draft.roles.map(({ company, role, dates, bullets }) => ({ company, role, dates, bullets: bullets.map(({ wording }) => wording) })),
    skills: draft.skills.map(({ items }) => items.join(', ')),
  };
  const result = spawnSync('powershell.exe', [
    '-NoProfile', '-NonInteractive', '-EncodedCommand', Buffer.from(script, 'utf16le').toString('base64'),
  ], {
    env: { ...process.env, CI_RESUME_TEMPLATE: template, CI_RESUME_DOCX: destination },
    input: JSON.stringify(plan), stdio: ['pipe', 'ignore', 'inherit'], windowsHide: true, timeout: 30_000,
  });
  if (result.error || result.status !== 0) throw result.error ?? new Error('Word draft rendering failed.');
}

function safeBasename(text) {
  return text.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '').slice(0, 70);
}

async function checkedPosting(job, tracker, liveCache, descriptionCache) {
  const prior = findDuplicateCandidates(tracker, { company: job.company, title: job.title, url: job.url });
  const matched = prior.some(({ reason, status }) => ['url', 'req', 'same-title'].includes(reason) &&
    /^(applied|responded|screening|interview|offer|hired|rejected|withdrawn)$/i.test(status));
  if (matched) return { skipped: 'The tracker shows a prior application for this posting.' };
  const status = await checkLivenessViaApi(job.url, { boardCache: liveCache }).catch(() => null);
  if (status?.result !== 'active') return { skipped: 'The official ATS could not confirm that this posting remains active.' };
  const description = await fetchJdText(job.url, { boardCache: descriptionCache }).catch(() => null);
  return { description: description || job.description, evidenceLabel: description ? 'Current official ATS job description' : 'Previously saved shortlist excerpt' };
}

function reviewNote(facts, draft, job, evidenceLabel, aiReview) {
  const note = ['# Résumé review', '', 'Family · ' + draft.family, 'Source · ' + facts.source + ' (' + facts.asOf + ')', facts.evidenceStatus, ''];
  if (job) {
    note.push('Posting · ' + job.company + ' / ' + job.title, job.url, '',
      'Posting evidence · ' + evidenceLabel,
      'Role signals · ' + (draft.signals.join(', ') || 'Limited detail in the posting'), '',
      '## Application checks', '', ...(job.gaps ?? []).map((gap) => '- ' + gap),
      '- Confirm application questions, eligibility and availability before submitting.', '');
  }
  if (aiReview) {
    note.push('## AI assessment', '', 'Priority · ' + aiReview.priority + ' · ' + aiReview.score + '/100',
      aiReview.reason, 'Check · ' + aiReview.gap, 'Posting evidence · ' + aiReview.postingQuote, '');
  }
  note.push('## Changes and supporting facts', '', 'Summary · ' + draft.summary.text,
    'Summary evidence · ' + (draft.summary.facts.join(', ') || 'Baseline summary'), '',
    'Skills order · ' + draft.skills.map(({ id }) => id).join(', '), '');
  for (const role of draft.roles) {
    note.push('### ' + role.company + ' / ' + role.role, '',
      '- Source order · ' + role.sourceIds.join(', '),
      '- Draft order · ' + role.bullets.map(({ id }) => id).join(', '),
      ...role.bullets.map(({ id, wording, signals, aiRewriteReviewed }) => '- ' + id + ' · ' + wording + (aiRewriteReviewed ? ' [Reviewed rewrite]' : '') +
        (signals.length ? ' [Posting signals: ' + signals.join(', ') + ']' : '')), '');
  }
  if (draft.aiSuggestions?.length) {
    const source = new Map(facts.roles.flatMap(({ bullets }) => bullets.map(([id, wording]) => [id, wording])));
    note.push('## Optional AI rewrites for review', '', 'The Word and PDF drafts use approved source wording. Compare suggestions with the exact source before adopting a rewrite.', '');
    for (const suggestion of draft.aiSuggestions) {
      note.push('- Suggested · ' + suggestion.text.replace(/[\r\n]+/g, ' '),
        '  Source ' + suggestion.factId + ' · ' + source.get(suggestion.factId), '');
    }
  }
  note.push('Review disclosures, credential names and contact details before sending. Application submission and messaging are manual.', '');
  return note.join('\n');
}

async function writeDraft({ root, out, candidate, facts, job, checked, family, aiPlan, aiReview, approved }) {
  const baseline = tailorResume(facts, job, checked?.description, family);
  const draft = aiPlan ? applyAiDraft(baseline, aiPlan, facts, approved) : baseline;
  const experience = draft.roles.map(({ company, role, dates, bullets }) => ({
    company, role, dates, bullets: bullets.map(({ wording }) => wording),
  }));
  const payload = {
    lang: 'en', page_format: 'letter',
    candidate: { ...candidate, title: draft.summary.headline, linkedin: candidate.linkedin ? { url: candidate.linkedin } : undefined },
    summary: draft.summary.text,
    experience, education: facts.education.map(({ id: _id, year, ...item }) => ({ ...item, year: graduationYear(year) })),
    skills: draft.skills.map(({ items }) => ({ items })),
    certifications: (facts.certifications ?? []).map(({ id: _id, ...item }) => item),
  };
  await mkdir(out, { recursive: true });
  const input = join(out, 'payload.json');
  const html = join(out, 'resume.html');
  const pdf = join(out, 'resume-review-draft.pdf');
  await writeFile(input, JSON.stringify(payload, null, 2) + '\n', 'utf8');
  await writeFile(join(out, 'resume.txt'), resumeText(candidate, draft, facts) + '\n', 'utf8');
  await writeFile(join(out, 'review.md'), reviewNote(facts, draft, job, checked?.evidenceLabel, aiReview), 'utf8');
  if (facts.template) {
    if (basename(facts.template) !== facts.template) throw new Error('The résumé template must be a file under private/documents.');
    await renderWord(join(root, 'documents', facts.template), join(out, 'resume-review-draft.docx'), candidate, draft);
  }
  run('build-cv-html.mjs', input, html);
  if (facts.template) {
    const compact = '<style>:root{--page-margin:0.42in} body{line-height:1.36} .header{margin-bottom:10px} ' +
      '.header-gradient{margin-bottom:5px} .section{margin-bottom:8px} .section-title{margin-bottom:4px;padding-bottom:2px} ' +
      '.summary-text,.job li{line-height:1.35} .job{margin-bottom:7px} .skills-grid{gap:4px} .cert-item>*{padding-bottom:3px}</style>';
    const generated = await readFile(html, 'utf8');
    await writeFile(html, generated.replace('</head>', compact + '</head>'), 'utf8');
  }
  run('generate-pdf.mjs', html, pdf, '--format=letter', '--strict-fact-check', '--strict-pages');
  return pdf;
}

function renderBatchIndex(checkedAt, results) {
  const escape = (text) => String(text).replace(/[&<>"']/g, (char) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  })[char]);
  const cards = results.map(({ label, message, folder, word }) => '<li><strong>' + escape(label) + '</strong>' +
    (message ? '<p>' + escape(message) + '</p>' : '<p>' +
      (word ? '<a href="' + folder + '/resume-review-draft.docx">Word</a> · ' : '') +
      '<a href="' + folder + '/resume-review-draft.pdf">PDF</a> · ' +
      '<a href="' + folder + '/resume.txt">Text</a> · ' +
      '<a href="' + folder + '/review.md">Review notes</a></p>') + '</li>').join('');
  const completed = results.filter((result) => !result.message).length;
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'">' +
    '<title>Shortlist résumé drafts</title><style>body{background:#f3f6f3;color:#183033;font:16px/1.55 system-ui,sans-serif;max-width:810px;margin:30px auto;padding:0 18px}h1{letter-spacing:-.045em}ol{padding-left:1.5em}li{background:white;border:1px solid #d8e2dd;border-radius:8px;margin:10px 0;padding:12px 15px}li p{margin:4px 0}a{color:#165850;text-underline-offset:.2em}</style>' +
    '</head><body><h1>Shortlist résumé drafts</h1><p>' + completed + ' of ' + results.length +
    ' drafts generated · Shortlist checked ' + escape(checkedAt) + '</p><ol>' + cards + '</ol></body></html>';
}


async function main() {
  const root = getDataRoot();
  const profile = load(await readFile(getProfilePath(root), 'utf8'));
  const facts = await readJson(join(root, 'documents', 'candidate-facts.json'));
  const { full_name: name, location, linkedin, email, phone } = profile.candidate;
  const candidate = { name, location, linkedin, email, phone };
  const [requested, override, ...extra] = process.argv.slice(2);
  const number = /^\d+$/.test(requested || '') ? Number(requested) : null;
  if (extra.length || (override && number === null) ||
      (requested && !['--all', '--ai'].includes(requested) && number === null && !families.includes(requested))) {
    throw new Error('Usage: node personal/prepare.mjs [deployment|product|solutions|strategy|SHORTLIST_NUMBER [family]|--all|--ai]');
  }
  if (override && !families.includes(override)) throw new Error('Choose deployment, product, solutions or strategy.');
  await writeFile(join(root, 'cv.md'), sourceMarkdown(candidate, facts), { encoding: 'utf8', flag: 'wx' }).catch((error) => {
    if (error.code !== 'EEXIST') throw error;
  });

  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const drafts = join(root, 'output', 'review-drafts');
  if (number === null && !['--all', '--ai'].includes(requested)) {
    const pdf = await writeDraft({
      root, out: join(drafts, stamp + '-' + (requested ?? 'deployment')), candidate, facts, family: requested ?? 'deployment',
    });
    console.log(pdf);
    return;
  }

  const latest = await readJson(join(root, 'data', 'discovery', 'latest-run.json'));
  const tracker = loadTrackerRows(resolveTrackerPath(root));
  if (!tracker) throw new Error('The application tracker is unavailable.');
  let ai;
  let savedReview;
  if (requested === '--ai') {
    const saved = await readJson(join(root, 'data', 'discovery', 'ai-review.json'));
    savedReview = saved;
    const context = makeReviewContext(latest, facts, profile);
    if (saved.signature !== context.signature) throw new Error('The shortlist or candidate evidence changed. Run the AI review again.');
    ai = validateAiReview(saved, context);
  }
  const selected = ai
    ? ai.drafts.map((plan) => ({ job: latest.jobs[plan.job - 1], number: plan.job, plan, review: ai.rankings.find((row) => row.job === plan.job) }))
    : number === null
      ? latest.jobs.map((job, index) => ({ job, number: index + 1 }))
      : [{ job: latest.jobs[number - 1], number }];
  if (!selected.length || selected.some(({ job }) => !job)) throw new Error('No matching roles in the current shortlist.');
  const liveCache = new Map();
  const descriptionCache = new Map();
  const batch = number === null ? join(drafts, stamp + (ai ? '-ai-shortlist' : '-shortlist')) : drafts;
  await mkdir(batch, { recursive: true });
  const results = [];
  let failures = 0;
  for (const { job, number: index, plan, review } of selected) {
    const checked = await checkedPosting(job, tracker, liveCache, descriptionCache);
    const label = job.company + ' / ' + job.title;
    if (checked.skipped) {
      if (number !== null) throw new Error(checked.skipped);
      results.push({ label, message: 'Skipped. ' + checked.skipped });
      continue;
    }
    const folder = (number === null ? String(index).padStart(2, '0') : stamp) + '-' + safeBasename(label);
    try {
      const pdf = await writeDraft({ root, out: join(batch, folder), candidate, facts, job, checked, family: override, aiPlan: plan, aiReview: review, approved: plan ? reviewedWording(savedReview, plan) : undefined });
      console.log(pdf);
      results.push({ label, folder, word: Boolean(facts.template) });
    } catch (error) {
      if (number !== null) throw error;
      failures += 1;
      results.push({ label, message: 'Draft rendering needs review. ' + error.message });
      console.error(label + ': ' + error.message);
    }
  }
  if (number === null) {
    await writeFile(join(batch, 'index.html'), renderBatchIndex(latest.checkedAt, results), 'utf8');
    if (ai) {
      await publish(join(root, 'data', 'discovery', 'ai-drafts.json'), JSON.stringify({
        signature: savedReview.signature, reviewedAt: savedReview.reviewedAt, folder: basename(batch),
        count: results.filter((result) => !result.message).length,
      }) + '\n');
    }
    console.log(join(batch, 'index.html'));
  }
  if (failures) process.exitCode = 1;
}

main().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
