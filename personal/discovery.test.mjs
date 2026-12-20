import assert from 'node:assert/strict';
import test from 'node:test';
import { assess } from './ranking.mjs';
import { renderReport } from './report.mjs';
import { verifyShortlist } from './discover.mjs';

const targets = {
  idealBase: 130000, exceptionalBase: 105000,
  preferredAreas: ['Miami', 'Charleston'], consideredAreas: ['Chicago'],
  roles: {
    Primary: ['deployment strategist', 'forward deployed product manager'],
    Adjacent: ['technical implementation consultant'],
    Selective: ['solutions engineer', 'applied ai engineer'],
  },
  excludeTitles: ['intern', 'account executive'],
};
const description = 'Lead discovery and solution design. Work with engineering on implementation and adoption of AI agents. At least 2 years of experience.';
const job = {
  title: 'Deployment Strategist', company: 'Example', location: 'Miami, FL',
  url: 'https://jobs.ashbyhq.com/example/first', description,
};
const prior = { num: 1, company: 'Example', role: job.title, url: job.url, status: 'Applied' };
const check = (overrides = {}, rows = []) => assess({ ...job, ...overrides }, targets, rows);
const cases = [
  ['strong primary role', () => assert.equal(check().category, 'High')],
  ['recognized adjacent role', () => assert.equal(check({ title: 'Technical Implementation Consultant' }).family, 'Adjacent')],
  ['recognized selective role', () => assert.equal(check({ title: 'Solutions Engineer' }).family, 'Selective')],
  ['word boundary for intern filtering', () => assert.equal(check({ title: 'Internal Deployment Strategist' }).family, 'Primary')],
  ['internship excluded', () => assert.ok(check({ title: 'Deployment Strategist Intern' }).excluded)],
  ['sales title excluded', () => assert.ok(check({ title: 'Account Executive' }).excluded)],
  ['product design excluded', () => assert.ok(check({ title: 'Product Designer' }).excluded)],
  ['senior leadership stretch', () => assert.equal(check({ title: 'Senior Deployment Strategist' }).category, 'Stretch')],
  ['explicit experience gap', () => assert.equal(check({ description: description.replace('2 years', '7 years') }).category, 'Stretch')],
  ['unknown requirements retained', () => assert.match(check({ description: '' }).experience, /could not be established/)],
  ['NYC-only role excluded', () => assert.ok(check({ locations: ['New York City'], location: 'New York City' }).excluded)],
  ['NYC among alternatives', () => assert.equal(check({ locations: ['New York City', 'Chicago, IL'] }).locationPreference, 2)],
  ['city restriction in posting title', () => assert.ok(check({ title: 'Deployment Strategist - NYC' }).excluded)],
  ['foreign market restriction in title', () => assert.ok(check({ title: 'Deployment Strategist | Tokyo' }).excluded)],
  ['foreign remote market excluded', () => assert.ok(check({ location: 'Remote, Colombia', workplaceType: 'remote' }).excluded)],
  ['foreign on-site role excluded', () => assert.ok(check({ location: 'Paris', country: 'FR' }).excluded)],
  ['US remote eligibility separate', () => assert.match(check({ location: 'United States', workplaceType: 'remote' }).gaps.join(' '), /intended state/)],
  ['best location adds preference', () => assert.equal(check().locationPreference, 6)],
  ['missing salary remains unknown', () => assert.equal(check().dimensionScores['Base pay'].value, null)],
  ['hourly pay lacks annual base basis', () => assert.equal(check({ salary: { currency: 'USD', period: 'hour', min: 130000 } }).dimensionScores['Base pay'].value, null)],
  ['annual USD base pay assessed', () => assert.equal(check({ salary: { currency: 'USD', period: 'year', min: 135000, max: 170000 } }).dimensionScores['Base pay'].value, 5)],
  ['exact previously applied role excluded', () => assert.match(check({}, [prior]).excluded, /Prior application/)],
  ['exact rejected posting excluded', () => assert.match(check({}, [{ ...prior, status: 'Rejected' }]).excluded, /Prior application/)],
  ['evaluated tracker row can still appear', () => assert.equal(check({}, [{ ...prior, status: 'Evaluated' }]).category, 'High')],
  ['title match works without link in tracker', () => assert.match(check({}, [{ ...prior, url: '' }]).excluded, /Prior application/)],
  ['scoring is deterministic', () => assert.deepEqual(check(), check())],
  ['employer durability stays unknown', () => assert.equal(check().dimensionScores.Durability.value, null)],
];
for (const [name, run] of cases) test(name, run);

test('requested markets require a specific matching work location', () => {
  const select = (overrides) => assess({ ...job, ...overrides },
    { ...targets, allowedMarkets: ['florida', 'charlotte', 'charleston'] }, []);
  const match = (location, market) => assert.deepEqual(select({ location }).marketMatches.map(({ key }) => key), [market]);
  match('Orlando, Florida, United States', 'florida');
  match('Remote - FL', 'florida');
  match('Charlotte, North Carolina', 'charlotte');
  match('Atlanta, GA; Charleston, SC', 'charleston');
  for (const location of ['Remote (US)', 'Remote - US (except Florida)', 'Charleston, WV', 'Charlotte', 'Raleigh, NC', 'South Carolina']) {
    assert.equal(select({ location }).excluded, 'Outside the requested locations', location);
  }
  assert.equal(select({ location: 'Remote', description: 'Job location: Charleston, SC\n' + description }).marketMatches[0].key, 'charleston');
  assert.equal(select({ location: 'Raleigh, NC', description: description + ' The headquarters is in Florida.' }).excluded, 'Outside the requested locations');
  assert.equal(select({ location: 'Paris, France', country: 'FR', description: 'Office location: Miami, FL' }).excluded, 'Outside the requested locations');
  const conflicting = select({ description: description + ' Travel for on-site engagements roughly 30–50% of the time across Europe.' });
  assert.equal(conflicting.category, 'Consider');
  assert.match(conflicting.travel, /across Europe/);
});

test('fully remote requires explicit eligibility and screens out regular office work', () => {
  const choose = (overrides) => assess({ ...job, location: 'Remote (US)', description, ...overrides },
    { ...targets, allowedMarkets: ['florida', 'charlotte', 'charleston', 'us-remote'] }, []);
  assert.equal(choose({}).verifiedRemote, true);
  assert.equal(choose({ location: 'United States', workplaceType: 'remote' }).verifiedRemote, true);
  assert.equal(choose({ location: 'Remote', country: 'US' }).verifiedRemote, true);
  assert.equal(choose({ description: description + ' Applicants must be based in the United States.' }).verifiedRemote, true);
  assert.equal(choose({ location: 'Miami, FL', workplaceType: 'remote' }).verifiedRemote, true);
  assert.equal(choose({ description: description + ' Occasional team events and up to 10% travel.' }).verifiedRemote, true);
  for (const overrides of [
    { location: 'Remote' },
    { location: 'Remote (Canada)' },
    { location: 'Remote – California' },
    { location: 'Remote (US) excluding Florida' },
    { location: 'United States' },
    { workplaceType: 'hybrid' },
    { description: description + ' Candidates are expected to work on-site in New York.' },
    { description: description + ' Work Location: This is a hybrid role, requiring candidates to work onsite at our New York office three (3) days per week.' },
    { description: description + ' Expect regular travel for customer onsites.' },
    { description: description + ' This is a fully in-office role five days per week.' },
    { description: description + ' Only available in select states.' },
    { description: description + ' We cannot hire in Florida or North Carolina.' },
    { description: description + ' Expect 30–50% travel to customer locations.' },
  ]) assert.equal(choose(overrides).excluded, 'Outside the requested locations', JSON.stringify(overrides));
  const localHybrid = choose({ location: 'Charlotte, NC', workplaceType: 'hybrid' });
  assert.equal(localHybrid.verifiedRemote, false);
  assert.equal(localHybrid.marketMatches[0].key, 'charlotte');
});

test('verification distinguishes active, closed, uncertain, and unavailable postings', async () => {
  const basics = check();
  const endings = ['closed', 'uncertain', 'error', 'open'];
  const ranked = endings.map((ending) => ({ ...basics, title: ending, url: job.url + '/' + ending }));
  const result = await verifyShortlist(ranked, 4, 4, async (url) => {
    if (url.endsWith('/closed')) return { result: 'expired' };
    if (url.endsWith('/error')) throw new Error('timeout');
    if (url.endsWith('/open')) return { result: 'active', reason: 'Published posting' };
    return { result: 'uncertain' };
  });
  assert.deepEqual(result.coverage, { active: 1, closed: 1, unverified: 2 });
  assert.equal(result.verified[0].title, 'open');
});

test('rendered posting content stays text and displays source limitations', () => {
  const html = renderReport({
    checkedAt: '2026-12-19', excluded: 1, tracker: [prior],
    boards: [{ name: 'Example & Co', error: 'Timeout' }],
    research: [{ name: 'exa', leads: 2, matched: 1, added: 1, shortlisted: 1 }],
    jobs: [{ ...check(), title: '<script>bad</script>', verification: 'Published posting', discoverySources: ['exa'] }],
  });
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;bad/);
  assert.match(html, /Example &amp; Co/);
  assert.match(html, /Published posting/);
  assert.match(html, /Research source coverage/);
  assert.match(html, /Found by Exa/);
  assert.match(html, /weighted points/);
  assert.match(html, /evidence coverage/);
  assert.match(html, /Application tracker \(1\)/);
});
