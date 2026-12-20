import assert from 'node:assert/strict';
import test from 'node:test';
import { applyAiDraft, makeReviewContext, reviewedWording, validateAiReview } from './ai-plan.mjs';
import { tailorResume } from './resume-tailoring.mjs';

const facts = {
  name: 'Private Name',
  roles: [{ id: 'role1', company: 'Private Employer', role: 'Consultant', dates: '2024 - present', bullets: [
    ['f1', 'Built a pilot in Python. Validated the pilot with users.', 'product'],
    ['f2', 'Supported adoption workshops.', 'enablement'],
  ] }],
  summaries: [{ id: 's1', family: 'product', headline: 'AI Pilots', text: 'Builds AI pilots.', facts: ['f1'], topics: ['product'] }],
  skills: [{ id: 'k1', items: ['Python'], topics: ['engineering'] }],
  education: [{ title: 'BS Information Systems', org: 'Private School' }],
};
const run = { checkedAt: '2026-12-20', jobs: [
  { url: 'https://jobs.ashbyhq.com/examples/a0b0c0d0-1234-4567-89ab-112233445566', company: 'EmployCo',
    title: 'Product Manager', description: 'Prototype and validate pilots with users. Contact job@example.com.',
    location: 'US remote', score: 85, coverage: 70 },
  { url: 'https://job-boards.greenhouse.io/examples/jobs/12345', company: 'OtherCo',
    title: 'Implementation Lead', description: 'Requires six years of customer deployment experience.',
    location: 'US', score: 94, coverage: 70 },
] };
const profile = { career_intelligence: { preferredAreas: ['Miami'], idealBase: 130000 } };
const context = makeReviewContext(run, facts, profile);
const plan = { job: 1, summaryId: 's1', factOrder: ['f2', 'f1'], skillOrder: ['k1'],
  emphasis: [{ factId: 'f1', sentences: [1] }],
  rewriteSuggestions: [{ factId: 'f1', text: 'Built a Python pilot and validated it with users.' }] };
const rankings = [
  { job: 2, score: 35, priority: 'stretch', reason: 'Specialized requirement.', gap: 'Six years.',
    postingQuote: 'Requires six years of customer deployment experience.', factIds: ['f2'] },
  { job: 1, score: 88, priority: 'apply', reason: 'Pilot build and validation overlap.', gap: 'Confirm location.',
    postingQuote: 'Prototype and validate pilots with users.', factIds: ['f1'] },
];

test('the model packet omits résumé identity and redacts posting contact while retaining relevant facts', () => {
  const json = JSON.stringify(context);
  assert.doesNotMatch(json, /Private Name|Private Employer|Private School|job@example.com|https:\/\/jobs/);
  assert.match(json, /Validated the pilot with users/);
  assert.notEqual(context.signature, makeReviewContext({ ...run, checkedAt: '2026-12-21' }, facts, profile).signature);
});

test('validated review sorts by priority and requires exact posting evidence', () => {
  assert.deepEqual(validateAiReview({ rankings, drafts: [plan] }, context).rankings.map(({ job }) => job), [1, 2]);
  assert.throws(() => validateAiReview({
    rankings: [rankings[0], { ...rankings[1], postingQuote: 'Invented claim about six months of required work.' }],
    drafts: [],
  }, context), /quotation/);
  assert.throws(() => validateAiReview({ rankings, drafts: [{ ...plan, job: 2 }] }, context), /ineligible job/);
});

test('draft uses source sentences and holds optional rewrites out of the exported wording', () => {
  const result = validateAiReview({ rankings, drafts: [plan] }, context);
  const draft = applyAiDraft(tailorResume(facts, run.jobs[0], run.jobs[0].description), result.drafts[0], facts);
  assert.equal(draft.roles[0].bullets[0].id, 'f2');
  assert.equal(draft.roles[0].bullets[1].wording, 'Validated the pilot with users. Built a pilot in Python.');
  assert.equal(draft.aiSuggestions.length, 1);
});

test('reviewed wording must exactly match the private saved suggestion and evidence ID', () => {
  const text = plan.rewriteSuggestions[0].text;
  const approved = reviewedWording({ reviewedRewrites: [{ job: 1, factId: 'f1', text }] }, plan);
  const draft = applyAiDraft(tailorResume(facts, run.jobs[0], run.jobs[0].description), plan, facts, approved);
  assert.equal(draft.roles[0].bullets[1].wording, text);
  assert.equal(draft.aiSuggestions.length, 0);
  assert.throws(() => reviewedWording({ reviewedRewrites: [{ job: 1, factId: 'f1', text: 'Claimed ownership.' }] }, plan),
    /does not match/);
});
