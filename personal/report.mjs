import { weights } from './ranking.mjs';
import { providerNames } from './research-sources.mjs';

const escaped = (value) => String(value ?? '').replace(/[&<>"']/g, (character) => ({
  '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
})[character]);

export function renderPendingAiReport({ jobs, marketScope }) {
  const places = marketScope.map(({ label }) => label).join(' · ');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<title>Career Intelligence | AI review</title></head><body><main><h1>AI job review</h1><p>' +
    escaped(places) + '</p><p>' + (jobs.length ? 'Run AI Career Review.cmd to assess the latest shortlist.' : 'The latest scan found no verified jobs in the selected locations.') +
    '</p><p><a href="shortlist.html">Open the verified shortlist</a></p></main></body></html>';
}

export function renderReport({ checkedAt, boards, jobs, excluded, tracker, research = [], supplementalBoards = [], marketScope = [], locationExcluded = 0 }) {
  const issues = [...boards, ...supplementalBoards].filter((board) => board.error || board.partial);
  const boardStatus = issues.map((board) => '<li>' + escaped(board.name) + ' · ' + escaped(board.error || 'Partial board response') + '</li>').join('');
  const researchRows = research.map((source) => '<tr><td>' + escaped(providerNames[source.name] ?? source.name) +
    '</td><td>' + escaped(source.error || source.status || (source.partial ? 'Partial results' : source.cached ? 'Cached today' : 'Checked')) +
    '</td><td>' + source.leads + '</td><td>' + source.matched + '</td><td>' + source.added + '</td><td>' + source.shortlisted + '</td></tr>').join('');
  const researchTable = researchRows ? '<details><summary>Research source coverage</summary><p class="muted">Employer boards verified the matched leads. Added leads came from outside the configured watchlist. A job can appear in more than one source.</p><div class="scroll"><table><thead><tr><th>Source</th><th>Status</th><th>ATS links</th><th>Matched</th><th>Added</th><th>Shown</th></tr></thead><tbody>' + researchRows + '</tbody></table></div></details>' : '';
  const cards = jobs.map((j, index) => '<article><div class="top"><div><p class="eyebrow">' + escaped(j.company) + ' · #' + (index + 1) +
    '</p><h2><a href="' + escaped(j.url) + '" rel="noreferrer">' + escaped(j.title) + '</a></h2></div>' +
    '<span class="tag ' + j.category.toLowerCase() + '">' + j.category + ' · ' + j.score + '/100</span></div>' +
    '<p class="muted">' + escaped(j.location) + ' · ' + escaped(j.workplace) + ' · ' + escaped(j.family) +
    (j.posted ? ' · Posted ' + escaped(j.posted) : ' · Posted date unknown') + '</p>' +
    (j.discoverySources?.length ? '<p class="muted">Found by ' + escaped(j.discoverySources.map((name) => providerNames[name] ?? name).join(', ')) + '</p>' : '') +
    (j.marketMatches?.length ? '<p class="location-note">' + (j.verifiedRemote ? 'Fully remote · ' : 'Posted location · ') +
      escaped(j.marketMatches.filter(({ key }) => !j.verifiedRemote || key === 'us-remote').map(({ place }) => place).join(' · ')) + '</p>' : '') +
    '<p>' + escaped(j.dimensionScores['Base pay'].evidence) + '</p>' +
    (j.gaps.length ? '<ul>' + j.gaps.map((gap) => '<li>' + escaped(gap) + '</li>').join('') + '</ul>' : '') +
    '<details><summary>Scoring and posting evidence</summary>' +
    '<p class="muted">Weighted evidence coverage ' + j.coverage + '%. Ranking adjustments: location +' + j.locationPreference + ' and role scope +' + j.substanceAdjustment + '.</p>' +
    '<dl>' + Object.entries(j.dimensionScores).map(([dimension, score]) => '<dt>' + escaped(dimension) + ' (' + weights[dimension] +
      '%) · ' + (score.value === null ? 'Unknown' : score.value + '/5') + '</dt><dd>' + escaped(score.evidence) +
      (score.value == null ? '' : '<small>' + (weights[dimension] * score.value / 5).toFixed(0) + ' of ' + weights[dimension] + ' weighted points</small>') +
      '</dd>').join('') + '</dl>' +
    '<p>' + escaped(j.experience) + '</p><p>' + escaped(j.verification) + '</p>' +
    Object.entries({ 'Eligibility or clearance': j.residency, 'Education': j.education, 'Travel and on-site expectations': j.travel })
      .filter(([, quote]) => quote).map(([label, quote]) => '<blockquote><b>' + label + '</b><br>' + escaped(quote) + '</blockquote>').join('') +
    (j.compensationText ? '<blockquote><b>Posting compensation wording</b><br>' + escaped(j.compensationText) + '</blockquote>' : '') +
    Object.entries(j.evidence).map(([name, quote]) => '<blockquote><b>' + escaped(name) + '</b><br>' + escaped(quote) + '</blockquote>').join('') +
    (j.description ? '<details><summary>Posting excerpt</summary><p>' + escaped(j.description) + '</p></details>' : '') +
    '</details></article>').join('');
  const history = tracker.map((row) => '<tr><td>' + escaped(row.company) + '</td><td>' + escaped(row.role) + '</td><td>' +
    escaped(row.status) + '</td></tr>').join('');
  return '<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="referrer" content="no-referrer"><meta http-equiv="Content-Security-Policy" content="default-src \'none\'; style-src \'unsafe-inline\'; base-uri \'none\'; form-action \'none\'">' +
    '<title>Career Intelligence | Shortlist</title><style>' +
    ':root{color-scheme:light;font:16px/1.55 system-ui,sans-serif;color:#182e35;background:#f5f4ef}body{max-width:980px;margin:auto;padding:24px 18px 72px}header{padding:28px clamp(18px,4vw,36px);color:#eef9f7;background:#15333d;border-radius:18px;margin-bottom:20px}header .muted,header a{color:#bce4dc}header p{max-width:72ch}h1{font-size:clamp(2.2rem,6vw,3.45rem);line-height:1.06;letter-spacing:-.055em;margin:0}h2{font-size:1.24rem;margin:0}p{margin:.7em 0}a{color:#165850;text-underline-offset:.2em}a:hover{color:#091f19}article{background:#fff;border:1px solid #d8e2dd;border-radius:14px;margin:14px 0;padding:clamp(16px,3vw,24px);box-shadow:0 3px 12px #133d4610}.location-note{font-size:.9rem;color:#265e59}small{display:block;color:#4b605e;margin-top:3px}.top{display:flex;justify-content:space-between;gap:12px;align-items:flex-start}.eyebrow{font-size:.81rem;font-weight:700;letter-spacing:.05em;text-transform:uppercase;margin:0 0 3px}.muted{color:#4b605e;font-size:.9rem}.tag{font-size:.8rem;font-weight:700;white-space:nowrap;padding:4px 9px;border-radius:6px;background:#e9eeec}.high{background:#d9efe2}.stretch{background:#f6e9d3}summary{cursor:pointer;font-weight:650;color:#165850}dl{display:grid;grid-template-columns:minmax(120px,1fr) 2fr;gap:7px 12px}dd{margin:0}blockquote{margin:12px 0;padding-left:14px;border-left:2px solid #80a9a0}table{width:100%;border-collapse:collapse}th,td{text-align:left;padding:6px;border-bottom:1px solid #d8e2dd}.scroll{overflow-x:auto}details{margin-top:12px}ul{padding-left:1.3em}@media(max-width:500px){.top{display:block}.tag{display:inline-block;margin-top:8px}dl{display:block}dd{margin-bottom:8px}}' +
    '</style></head><body><header><h1>Job shortlist</h1><p class="muted">Checked ' + escaped(checkedAt) + ' · ' + jobs.length +
    ' shown · ' + boards.length + ' boards checked · ' + excluded + ' prior or duplicate postings suppressed</p>' +
    (marketScope.length ? '<p>' + escaped(marketScope.map(({ label }) => label).join(' · ')) + ' · ' + locationExcluded + ' other or unconfirmed locations excluded</p>' : '') +
    '<p>Each role was active in its official ATS at verification time. Scores use available evidence. Open each breakdown to see weighted points and missing inputs.</p><p><a href="ai-shortlist.html">Open AI review</a></p></header>' +
    (issues.length ? '<details open><summary>Coverage issues (' + issues.length + ')</summary><ul>' + boardStatus + '</ul></details>' : '') +
    researchTable +
    (cards || '<p>No verified roles met the current filters in this run.</p>') +
    '<details><summary>Application tracker (' + tracker.length + ')</summary><table><thead><tr><th>Employer</th><th>Role</th><th>Status</th></tr></thead><tbody>' +
    history + '</tbody></table></details></body></html>';
}
