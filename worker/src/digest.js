// The weekly check: find new matching trials for each confirmed subscriber and email them.
import { addDays, daysBetween, maskEmail, todayUTC } from './util.js';
import { fetchByIds, fetchNewTrials, eligible, stillOpen } from './trials.js';
import { digestEmail } from './emails.js';
import { sendEmail } from './mail.js';

const EARLIER_DAYS = 30;   // "Sent earlier" looks back this far
const MAX_NEW = 5;
const MAX_EARLIER = 5;

// Age changes over time, so we store the age entered and the signup date and work out today's age.
const ageNow = (sub, today) => sub.age == null ? null : sub.age + Math.floor(daysBetween(sub.created_on, today) / 365.25);

// opts: lookbackDays (demo: pretend the last email was N days ago), onlyEmail, dryRun (send nothing),
//       resend (demo: ignore the "already sent" list)
export async function runDigest(env, opts = {}) {
  const today = todayUTC();
  await env.DB.prepare('DELETE FROM sent_trials WHERE sent_on < ?').bind(addDays(today, -EARLIER_DAYS)).run();

  let q = 'SELECT * FROM subscribers WHERE confirmed = 1';
  const args = [];
  if (opts.onlyEmail) { q += ' AND email = ?'; args.push(String(opts.onlyEmail).toLowerCase()); }
  const { results } = await env.DB.prepare(q).bind(...args).all();

  const out = [];
  for (const sub of results) {
    try {
      out.push(await digestFor(env, sub, today, opts));
    } catch (e) {
      // One person's failure must not stop everyone else's email.
      console.error('digest failed for', maskEmail(sub.email), String(e.message).slice(0, 160));
      out.push({ who: maskEmail(sub.email), sent: false, error: String(e.message).slice(0, 160) });
    }
  }
  return out;
}

async function digestFor(env, sub, today, opts) {
  const who = maskEmail(sub.email);
  const since = opts.lookbackDays != null ? addDays(today, -opts.lookbackDays) : (sub.last_sent_on || sub.created_on);
  const profile = { age: ageNow(sub, today), sex: sub.sex || '' };

  const sentRows = (await env.DB.prepare('SELECT nct_id, sent_on FROM sent_trials WHERE subscriber_id = ?').bind(sub.id).all()).results;
  const alreadySent = opts.resend ? new Set() : new Set(sentRows.map(r => r.nct_id));

  const found = await fetchNewTrials(sub, since);
  const fresh = found.studies.filter(t => !alreadySent.has(t.id) && eligible(t, profile));
  if (!fresh.length) return { who, fresh: 0, earlier: 0, sent: false };   // nothing new: send nothing

  const freshIds = new Set(fresh.map(t => t.id));
  const recentIds = sentRows.filter(r => r.sent_on >= addDays(today, -EARLIER_DAYS) && !freshIds.has(r.nct_id)).map(r => r.nct_id);
  const earlier = recentIds.length
    ? (await fetchByIds(recentIds.slice(0, 20), sub.city)).filter(t => stillOpen(t, sub.status) && eligible(t, profile)).slice(0, MAX_EARLIER)
    : [];

  const shown = fresh.slice(0, MAX_NEW);
  const more = fresh.length - shown.length + Math.max(0, found.total - found.studies.length);
  if (opts.dryRun) return { who, fresh: fresh.length, earlier: earlier.length, sent: false, dryRun: true, titles: shown.map(t => t.title) };

  const mail = digestEmail({
    sub, fresh: shown, earlier, more,
    siteUrl: env.SITE_URL,
    unsubUrl: `${env.WORKER_URL}/unsubscribe?t=${sub.token}`
  });
  await sendEmail(env, { to: sub.email, ...mail });

  // Only trials actually shown are remembered, so "Sent earlier" never lists something they didn't see.
  await env.DB.batch([
    ...shown.map(t => env.DB.prepare('INSERT OR REPLACE INTO sent_trials (subscriber_id, nct_id, sent_on) VALUES (?, ?, ?)').bind(sub.id, t.id, today)),
    env.DB.prepare('UPDATE subscribers SET last_sent_on = ? WHERE id = ?').bind(today, sub.id)
  ]);
  return { who, fresh: fresh.length, earlier: earlier.length, sent: true };
}
