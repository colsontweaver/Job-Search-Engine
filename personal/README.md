# Career Intelligence on Windows

This installation uses Career-Ops for public ATS providers, application tracking, evidence checks and PDF rendering. A local workflow combines employer-board APIs with research MCP servers and writes a static shortlist. The daily discovery workflow runs without a model. The optional AI review uses Codex to rerank roles and tailor résumé drafts.

## Daily use

Open **Open Shortlist.cmd** in the parent project folder. The report shows verified postings, source coverage, scoring evidence and a snapshot of the application tracker. **Refresh Shortlist.cmd** refreshes it immediately. When enabled, the **Career Intelligence Daily Discovery** Windows task runs daily at 8 a.m. local time when the account is signed in and the computer is available.

Run the following commands from the Career-Ops checkout.

| Action | Command |
| --- | --- |
| Check the setup | `node doctor.mjs --json` |
| List application records | `node tracker.mjs query` |
| See options for recording a confirmed status change | `node set-status.mjs --help` |
| Prepare a draft for shortlist role #1 | `node personal/prepare.mjs 1` |
| Prepare drafts for the current shortlist | `node personal/prepare.mjs --all` |
| Rank the current shortlist with AI and draft up to four résumés | `node personal/ai-review.mjs` |
| Rebuild a saved AI review and its drafts without a model call | `node personal/ai-review.mjs --render` |
| Prepare a deployment baseline draft | `node personal/prepare.mjs deployment` |
| Save the local backup | `node backup.mjs --dest ../local-backup` |
| Query the daily task | `schtasks /Query /TN "Career Intelligence Daily Discovery"` |
| Run the local test suite | `node --test personal/discovery.test.mjs personal/research.test.mjs personal/resume-tailoring.test.mjs personal/ai-plan.test.mjs` |

Drafting rechecks each posting and reads its current official job description when available. The generator prioritizes sourced experience bullets and skill groups for that role, selects a supported summary, and preserves employer names, job titles and dates. It writes the PDF, HTML, plain-text résumé and review note to a dated folder. A supplied Word template also produces an editable DOCX using the original layout. The batch produces a browser index. The four available draft families are deployment, product, solutions and strategy. The generator preserves an existing master CV.

## Location and scoring

Set `career_intelligence.allowedMarkets` in the private profile to enforce a geographic shortlist. Supported keys are `florida`, `charlotte`, `charleston`, and `us-remote`. The `us-remote` option requires an explicit U.S. remote work location or a qualifying local location with remote status. Hybrid schedules, recurring office attendance and substantial stated travel stay out of the fully remote category. Restricted postal locations require evidence that the posted location qualifies. The report lists scored dimensions, points earned, evidence coverage and qualification checks. Unknown dimensions remain unscored.

## AI job review

Run **Run AI Career Review.cmd** from the project folder on this installation, or run `node personal/ai-review.mjs` in the checkout. The command uses GPT‑6.2 Sol through the existing Codex ChatGPT sign-in. If your account offers GPT‑6.3 Astra, select it with `--model gpt-6.3-astra`. Each review uses one Codex model turn subject to your ChatGPT account limits. The scheduled 8 a.m. scan continues to run without model turns.

The model evaluates up to 15 verified postings for evidence of fit, required qualifications, role scope, location, travel and known base pay. The report includes application priority, a fit explanation, an item to check and a quotation from each official posting. Drafts use the selected résumé summary and reorder supported evidence for the role. Compare suggested rewrites in the review note with the cited source before adopting them. The Word and PDF exports use approved wording and pass the résumé evidence check. They remain drafts for manual review and submission.

Codex receives the job excerpts, career preferences and the approved résumé evidence needed for scoring. The original Word file, candidate contact details, tracker and application documents stay local. AI rankings and draft files are saved under the private data root. A saved review is tied to its shortlist and evidence revision.

## Local files

- **private/config/profile.yml** holds ranking targets and candidate identity.
- **private/portals.yml** holds employer boards.
- **private/config/discovery-sources.json** enables research providers and holds public search terms, the local Codex executable path when needed, and the TheirStack daily job allowance.
- **private/data/job-leads.json** is an optional array of saved leads. Each item has an official ATS url and an optional company name.
- **private/documents/candidate-facts.json** holds editable résumé evidence, optional Word template name and credentials as reported by the candidate.
- **private/data/applications.md** is the authoritative tracker. Unknown application dates are blank.
- **private/data/discovery/shortlist.html** is the daily report. **latest-run.json** holds detailed coverage and verification, and **scheduled.log** holds the last scheduled run's console output.
- **private/data/discovery/ai-shortlist.html** holds the on-demand AI rankings and links to the tailored drafts. **ai-review.json** holds their underlying assessment and evidence references.
- **private/documents/Career_Intelligence_Playbook.md** preserves the supplied specification and research.
- **local-backup** is the local backup. Restore into a separate folder and compare files before changing the live data root.

Public posting data flows through the upstream ATS adapters, tracker deduplication, evidence scoring and exact-posting liveness verification. Research search results are used as leads. The verified title, duties, location and other job evidence come from the official ATS record. The report escapes external text and loads no remote assets. Drafts use the local evidence file and Career-Ops’ renderer. The owner reviews and manually submits any application.

## Connected sources

Set up the desired named MCP servers in Codex. Copy **discovery-sources.example.json** to the private config folder as **discovery-sources.json**. Use **codex_path** if the scheduled account cannot find the Codex executable on its PATH. The private file contains switches and role keywords only. Sign-ins stay in Codex.

| Source | Use in the shortlist |
| --- | --- |
| Ashby, Greenhouse and Lever | Direct employer-board APIs and exact posting verification. |
| Headcount Labs | Public job searches using the keyless MCP, with state filters when geographic targets are set. |
| Exa | Public search for employer ATS links using the keyless MCP. |
| TheirStack | Sign in through Codex OAuth. The job search checks the remaining credit balance and requests up to the configured daily cap of five records. |
| Firecrawl | Use the authenticated MCP if keyless access is unavailable. The daily query runs in the flat-price instant search mode and returns at most eight leads. |

The scheduled task calls only the named MCP search tools, plus the TheirStack credit balance check. It runs without a model turn. TheirStack and Firecrawl each reserve a daily request slot before searching. Results are cached for the UTC day. A manual refresh rechecks the ATS boards and uses that day's cached research. The report shows provider outages and counts for links found, matched to official ATS records, added beyond the existing watchlist and shown. Provider outages leave direct discovery available.

The search request contains public role keywords and geographic criteria. The scheduled search evaluates candidate data locally. The optional AI review uses the limited evidence described above. Direct employer boards remain the source for job details.

## Setup record and limits

- Career-Ops core is MIT-licensed and pinned to 494a5b645a7c1d624fd80f003126aeab1f3c573b on the local personal-setup branch. Node v24.13.0 and npm 11.6.2 were already installed. Dependencies were installed with lifecycle scripts disabled. Chromium was installed explicitly for PDF rendering and npm audit reported zero known vulnerabilities for the installed dependencies.
- JobOps at 606062d54b736fbe4e7c4043143d7bf25201744b was reviewed as a fallback. Its Docker stack and AGPL/Commons Clause license add overhead for this setup. Career-Ops’ providers, tracker and export passed the trial. The static report provides the day-to-day review interface.
- The daily shortlist scores growth, marketability and fit using stated posting signals. The optional AI assessment adds a second prioritization based on résumé evidence. Employer durability, unpublished compensation and uncertain residence eligibility remain unknown. Unavailable and partial board responses are listed in the report.
- The workflow uses public endpoints and included provider allowances. The optional web app, shared index, email integration and automatic outreach are outside the installed workflow.
- Synthetic tracker and PDF tests ran before personal draft generation. The scheduled task completed a live run, and the local tracker contains 13 user-reported records. The role-specific résumé run produced a one-page PDF, review note and supporting facts. The final draft passed native strict fact checking and fits on one US Letter page. PDF text extractors can introduce spaces in some words. Use the plain-text copy for text fields. Verify the credential names and contact details against a current résumé or credential record before sending.
