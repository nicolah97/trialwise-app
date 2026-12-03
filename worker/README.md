# Trialwise email alerts (Worker)

A small Cloudflare Worker that handles the email-alert sign-up form on the Trialwise site.
Trialwise is a class prototype. Nothing here is medical advice.

## What it does
| Address | What happens |
|---|---|
| `POST /subscribe` | The site's form posts here. Saves the search, sends a confirmation email. |
| `/confirm?t=…` | Link in the confirmation email. Shows a button; pressing it confirms. |
| `/unsubscribe?t=…` | Link in every email. Shows a button; pressing it **deletes everything** about that person. Also handles mail apps' one-click unsubscribe. |
| `POST /admin/run-digest` | Demo trigger (needs `ADMIN_TOKEN`). Sends the digest now. |
| Daily cron, 14:00 UTC | Deletes unconfirmed sign-ups older than 7 days. On **Mondays** it also sends the weekly digest. |

**Digest rules:** only trials *first posted* since the last email; filtered by age and sex from the trial's structured fields; trials sent in the last 30 days that are still recruiting appear under "Sent earlier"; **no new trials means no email**. Subjects are generic ("Your Trialwise update"); the condition appears only in the body.

**Data kept:** email, condition, city, trial status, age (optional), sex (optional), confirmed yes/no, a secret token, dates, and the IDs of trials sent in the last 30 days. No free text. Subscriber details are never sent to an AI.

## Settings (secrets stay out of GitHub)
| Name | Secret? | Meaning |
|---|---|---|
| `MAILGUN_API_KEY` | yes | Mailgun key |
| `MAILGUN_DOMAIN` | yes | e.g. `sandbox….mailgun.org` |
| `MAIL_FROM` | yes | e.g. `Trialwise <postmaster@sandbox….mailgun.org>` |
| `ADMIN_TOKEN` | yes | any long random string; protects the demo trigger |
| `SIGNUP_ALLOWLIST` | yes | comma-separated approved addresses. **Required while using the Mailgun sandbox** (it only delivers to authorized recipients). Empty = anyone may sign up. |
| `WORKER_URL`, `SITE_URL`, `ALLOWED_ORIGINS`, `MAILGUN_API_BASE` | no | in `wrangler.toml` |

## Run the tests (no installs, no accounts)
```
cd worker
node --test test/
```
They use a stand-in database and fake email / ClinicalTrials.gov responses.
**What the tests cannot cover:** real Mailgun delivery, the real Cloudflare database, and the cron schedule.

## Run it on your own computer
1. `cd worker && npm install`
2. Copy `.dev.vars.example` to `.dev.vars` and fill it in (this file is git-ignored).
3. `npm run db:local` (creates the local database)
4. `npm run dev` (starts the Worker at `http://localhost:8787`)
5. Serve the site on a local port and set `ALERTS_URL` in a **local copy** of `index.html` to `http://localhost:8787`.

Send the digest right away (replace the token and email):
```
curl -X POST "http://localhost:8787/admin/run-digest?lookback=60&resend=1&email=you@example.com" -H "Authorization: Bearer YOUR_ADMIN_TOKEN"
```
`lookback=N` pretends the last email was N days ago, `resend=1` ignores the "already sent" list, `dryRun=1` sends nothing.

## Deploy checklist (needs access to the Cloudflare account that hosts `trialwise-proxy`)
**Order matters: deploy the Worker first, then merge/publish the site.** `index.html` already points at the Worker's expected address, so publishing the page before the Worker exists would make the sign-up form fail.

Needs Node.js. All commands run in the `worker/` folder.
1. `npm install`
2. `npx wrangler login`
3. `npx wrangler d1 create trialwise-alerts`. It prints a `database_id`; paste it into `wrangler.toml` in place of `REPLACE_AFTER_CREATING_DATABASE`.
4. `npm run db:remote` (creates the tables)
5. Add each secret. Each command asks you to paste the value:
   ```
   npx wrangler secret put MAILGUN_API_KEY
   npx wrangler secret put MAILGUN_DOMAIN
   npx wrangler secret put MAIL_FROM
   npx wrangler secret put ADMIN_TOKEN
   npx wrangler secret put SIGNUP_ALLOWLIST
   ```
   (`MAIL_FROM` looks like `Trialwise <postmaster@YOUR-SANDBOX.mailgun.org>`; `ADMIN_TOKEN` is any long random string; `SIGNUP_ALLOWLIST` is the comma-separated approved addresses.)
6. `npm run deploy`. Check the address it prints. It should be `https://trialwise-alerts.nicolah97.workers.dev`. If it differs, fix `WORKER_URL` in `wrangler.toml` and `ALERTS_URL` in `../index.html`, then deploy again.
7. Check it is alive: open the Worker's address in a browser. It should say "Trialwise alerts service".
8. Merge the pull request so GitHub Pages publishes the updated `index.html`.

**Where the secrets come from:** the Mailgun values come from whoever holds the Mailgun account. Never put them in the repo, a chat or an email.

**Checking it after deploy:** sign up on the live site with an approved address, click the confirmation link, then trigger a digest:
```
curl -X POST "https://trialwise-alerts.nicolah97.workers.dev/admin/run-digest?lookback=30&resend=1" -H "Authorization: Bearer YOUR_ADMIN_TOKEN"
```
(`dryRun=1` shows what would be sent without sending anything.)

**Going public later** needs a domain with a verified Mailgun sender (then empty `SIGNUP_ALLOWLIST`) and a privacy/legal review of the health-related data. Until then the form tells outsiders it is in test mode.

## Known limits
- One saved search per email address. To change it, unsubscribe and sign up again.
- Emails link to the Trialwise home page, not to a specific trial there (the site has no per-trial link yet). Each trial links to ClinicalTrials.gov.
- Trial descriptions are ClinicalTrials.gov's own short summary, trimmed. No AI-written summaries yet.
- Mailgun sandbox mail often lands in spam. Public sending needs a verified domain and a legal/privacy review first.
