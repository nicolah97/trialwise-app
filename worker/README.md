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

## Deploy (needs access to the Cloudflare account)
1. `npx wrangler login`
2. `npx wrangler d1 create trialwise-alerts`, then paste the `database_id` it prints into `wrangler.toml`.
3. `npm run db:remote`
4. Add each secret: `npx wrangler secret put MAILGUN_API_KEY` (repeat for the others above).
5. `npm run deploy`, then put the Worker's address into `WORKER_URL` in `wrangler.toml` and deploy again.
6. Set `ALERTS_URL` in `index.html` to the Worker's address and publish the site.

## Known limits
- One saved search per email address. To change it, unsubscribe and sign up again.
- Emails link to the Trialwise home page, not to a specific trial there (the site has no per-trial link yet). Each trial links to ClinicalTrials.gov.
- Trial descriptions are ClinicalTrials.gov's own short summary, trimmed. No AI-written summaries yet.
- Mailgun sandbox mail often lands in spam. Public sending needs a verified domain and a legal/privacy review first.
