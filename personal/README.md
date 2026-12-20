# Career Intelligence on Windows

This installation uses Career-Ops for public ATS providers, application tracking, evidence checks and PDF rendering. A local workflow runs a bounded public-board scan and writes a static shortlist. The installed workflow performs no application submissions or messaging and requires no model provider.

## Daily use

Open **Open Shortlist.cmd** in the parent project folder. The report shows verified postings, source coverage, scoring evidence and a snapshot of the application tracker. **Refresh Shortlist.cmd** refreshes it immediately. Windows Task Scheduler runs **Career Intelligence Daily Discovery** daily at 8 a.m. local time when the account is signed in and the computer is available.

Run the following commands from the Career-Ops checkout.

| Action | Command |
| --- | --- |
| Check the setup | `node doctor.mjs --json` |
| List application records | `node tracker.mjs query` |
| See options for recording a confirmed status change | `node set-status.mjs --help` |
| Prepare a draft for shortlist role #1 | `node personal/prepare.mjs 1` |
| Prepare a deployment baseline draft | `node personal/prepare.mjs deployment` |
| Save the local backup | `node backup.mjs --dest ../local-backup` |
| Query the daily task | `schtasks /Query /TN "Career Intelligence Daily Discovery"` |
| Run the local test suite | `node --test personal/discovery.test.mjs` |

A shortlist draft command rechecks the role on the public ATS. It writes the PDF, HTML, plain-text résumé and review note to a new dated folder. The note shows the source and draft bullet order and their fact IDs. The four available draft families are deployment, product, solutions and strategy. Contact details and exact credential names await confirmation. The generator preserves an existing master CV.

## Local files

- **private/config/profile.yml** holds ranking targets and candidate identity.
- **private/portals.yml** holds employer boards.
- **private/documents/candidate-facts.json** holds editable résumé evidence and credentials awaiting verification.
- **private/data/applications.md** is the authoritative tracker. Unknown application dates are blank.
- **private/data/discovery/shortlist.html** is the daily report. **latest-run.json** holds detailed coverage and verification, and **scheduled.log** holds the last scheduled run's console output.
- **private/documents/Career_Intelligence_Playbook.md** preserves the supplied specification and research.
- **local-backup** is the local backup. Restore into a separate folder and compare files before changing the live data root.

Public posting data flows through the upstream ATS adapters, tracker deduplication, evidence scoring and exact-posting liveness verification. The report escapes external text and loads no remote assets. Drafts use the local evidence file and Career-Ops’ renderer. The owner reviews and manually submits any application.

## Setup record and limits

- Career-Ops core is MIT-licensed and pinned to 494a5b645a7c1d624fd80f003126aeab1f3c573b on the local personal-setup branch. Node v24.13.0 and npm 11.6.2 were already installed. Dependencies were installed with lifecycle scripts disabled. Chromium was installed explicitly for PDF rendering and npm audit reported zero known vulnerabilities for the installed dependencies.
- JobOps at 606062d54b736fbe4e7c4043143d7bf25201744b was reviewed as a fallback. Its Docker stack and AGPL/Commons Clause license add overhead for this setup. Career-Ops’ providers, tracker and export passed the trial. The static report provides the day-to-day review interface.
- Scoring is rule-based. Growth, marketability and fit use posting signals. Employer durability, unpublished compensation and uncertain residence eligibility remain unknown. Unavailable and partial board responses are listed in the report.
- The installed workflow uses no paid APIs or subscriptions. The optional web app, shared index, email integration, hosted AI and automatic outreach are outside the installed workflow.
- Synthetic tracker and PDF tests ran before personal draft generation. The scheduled task completed a live run, and the local tracker contains 13 user-reported records. The role-specific résumé run produced a one-page PDF, review note and supporting facts. The final draft passed native strict fact checking and fits on one US Letter page. PDF text extractors can introduce spaces in some words. Use the plain-text copy for text fields. Verify the credential names and contact details against a current résumé or credential record before sending.
