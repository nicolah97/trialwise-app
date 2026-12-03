// Trialwise email alerts: sign-up, confirm, unsubscribe/delete, weekly digest.
import { addDays, esc, maskEmail, randomToken, safeEqual, todayUTC } from './util.js';
import { sendEmail } from './mail.js';
import { confirmEmail } from './emails.js';
import { runDigest } from './digest.js';

const STATUSES = ['RECRUITING', 'RECRUITING,NOT_YET_RECRUITING'];
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const RESEND_AFTER_MS = 5 * 60 * 1000;   // don't send another confirmation email within 5 minutes
const UNCONFIRMED_DAYS = 7;              // unconfirmed sign-ups are deleted after this long

/* ---------- small response helpers ---------- */
const json = (obj, status = 200, headers = {}) =>
  new Response(JSON.stringify(obj), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } });

function page(title, body, status = 200) {
  const html = `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="robots" content="noindex"><title>${esc(title)}</title>
<style>body{font:16px/1.55 system-ui,sans-serif;max-width:520px;margin:48px auto;padding:0 20px;color:#13232E}h1{font-size:1.3rem}button{font:inherit;background:#0E7C86;color:#fff;border:0;border-radius:8px;padding:10px 20px;cursor:pointer}a{color:#0E7C86}.small{color:#556873;font-size:.88rem}</style></head><body>${body}
<p class="small">Trialwise is a class prototype. This is general information, not medical advice.</p></body></html>`;
  return new Response(html, {
    status,
    headers: {
      'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Robots-Tag': 'noindex',
      'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'; form-action 'self'"
    }
  });
}
const backLink = env => `<p><a href="${esc(env.SITE_URL || '#')}">Back to Trialwise</a></p>`;

/* ---------- CORS: only our own site (and localhost when developing) may call /subscribe ---------- */
function allowedOrigin(request, env) {
  const origin = request.headers.get('Origin');
  if (!origin) return null;
  const list = String(env.ALLOWED_ORIGINS || '').split(',').map(s => s.trim()).filter(Boolean);
  if (list.includes(origin)) return origin;
  if (env.ALLOW_LOCALHOST === 'true' && /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return origin;
  return null;
}
function corsHeaders(request, env) {
  const o = allowedOrigin(request, env);
  return o
    ? { 'Access-Control-Allow-Origin': o, 'Access-Control-Allow-Methods': 'POST, OPTIONS', 'Access-Control-Allow-Headers': 'Content-Type', Vary: 'Origin' }
    : { Vary: 'Origin' };
}

/* ---------- POST /subscribe ---------- */
async function subscribe(request, env, cors) {
  if (request.headers.get('Origin') && !allowedOrigin(request, env)) return json({ ok: false, error: 'Not allowed from this site' }, 403, cors);

  const raw = await request.text();
  if (raw.length > 4096) return json({ ok: false, error: 'Request too large' }, 413, cors);
  let b;
  try { b = JSON.parse(raw); } catch { return json({ ok: false, error: 'Invalid request' }, 400, cors); }
  if (!b || typeof b !== 'object') return json({ ok: false, error: 'Invalid request' }, 400, cors);

  const email = String(b.email || '').trim().toLowerCase();
  const condition = String(b.condition || '').trim();
  const city = String(b.city || '').trim();
  const status = String(b.status || '');
  const sex = String(b.sex || '');
  let age = b.age == null || b.age === '' ? null : Number(b.age);

  if (!EMAIL_RE.test(email) || email.length > 254) return json({ ok: false, error: 'Enter a valid email address' }, 400, cors);
  if (!condition || condition.length > 100) return json({ ok: false, error: 'Choose a condition' }, 400, cors);
  if (city.length > 100) return json({ ok: false, error: 'City is too long' }, 400, cors);
  if (!STATUSES.includes(status)) return json({ ok: false, error: 'Choose a trial status' }, 400, cors);
  if (!['', 'FEMALE', 'MALE'].includes(sex)) return json({ ok: false, error: 'Invalid sex value' }, 400, cors);
  if (age != null) {
    if (!Number.isFinite(age) || age < 0 || age > 120) return json({ ok: false, error: 'Age should be 0 to 120' }, 400, cors);
    age = Math.round(age);
  }

  // Test mode: only approved addresses can sign up (nothing is stored for anyone else).
  const allow = String(env.SIGNUP_ALLOWLIST || '').toLowerCase().split(',').map(s => s.trim()).filter(Boolean);
  if (allow.length && !allow.includes(email)) {
    return json({ ok: false, error: 'Email alerts are in test mode and this address is not on the approved list yet' }, 403, cors);
  }

  const today = todayUTC();
  const now = new Date();
  const existing = await env.DB.prepare('SELECT * FROM subscribers WHERE email = ?').bind(email).first();
  let token;
  if (existing) {
    // Don't reveal whether an address is already signed up, and don't let a stranger change a confirmed search.
    if (existing.confirmed) return json({ ok: true }, 200, cors);
    if (existing.confirm_sent_at && now - Date.parse(existing.confirm_sent_at) < RESEND_AFTER_MS) return json({ ok: true }, 200, cors);
    token = randomToken();
    await env.DB.prepare('UPDATE subscribers SET condition=?, city=?, status=?, age=?, sex=?, token=?, created_on=?, confirm_sent_at=? WHERE id=?')
      .bind(condition, city, status, age, sex || null, token, today, now.toISOString(), existing.id).run();
  } else {
    token = randomToken();
    try {
      await env.DB.prepare('INSERT INTO subscribers (email, condition, city, status, age, sex, confirmed, token, created_on, confirm_sent_at) VALUES (?,?,?,?,?,?,0,?,?,?)')
        .bind(email, condition, city, status, age, sex || null, token, today, now.toISOString()).run();
    } catch {
      return json({ ok: true }, 200, cors);   // two sign-ups at the same moment: the other one wins
    }
  }

  try {
    const mail = confirmEmail({ sub: { condition, city, status }, confirmUrl: `${env.WORKER_URL}/confirm?t=${token}` });
    await sendEmail(env, { to: email, ...mail });
  } catch (e) {
    console.error('confirmation email failed for', maskEmail(email), String(e.message).slice(0, 160));
    await env.DB.prepare('DELETE FROM subscribers WHERE token = ? AND confirmed = 0').bind(token).run();   // keep nothing for a failed sign-up
    return json({ ok: false, error: 'We could not send the confirmation email. Please try again later' }, 502, cors);
  }
  return json({ ok: true }, 200, cors);
}

/* ---------- GET/POST /confirm and /unsubscribe ----------
   The link in an email only shows a page with a button (GET). The button does the real work (POST).
   This stops email scanners that "click" every link from confirming or deleting by accident. */
async function byToken(env, t) {
  if (!/^[0-9a-f]{48}$/.test(t || '')) return null;
  return env.DB.prepare('SELECT * FROM subscribers WHERE token = ?').bind(t).first();
}

async function confirmRoute(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const sub = await byToken(env, url.searchParams.get('t'));
  if (!sub) return page('Link not valid', `<h1>This link is no longer valid</h1><p>It may have expired, or the email updates were already removed.</p>${backLink(env)}`, 404);
  if (request.method === 'POST') {
    await env.DB.prepare('UPDATE subscribers SET confirmed = 1 WHERE id = ?').bind(sub.id).run();
    return page('Confirmed', `<h1>You're signed up</h1><p>We'll email you once a week if new trials match your search. If nothing new is posted, we won't email you.</p><p class="small">Every email has a link to stop and delete your information.</p>${backLink(env)}`);
  }
  return page('Confirm email updates',
    `<h1>Confirm your email updates</h1><p>Search: <strong>${esc([sub.condition, sub.city].filter(Boolean).join(' · '))}</strong></p>
<form method="post"><button type="submit">Yes, email me new trials</button></form>
<p class="small">We save your email and search settings only to send this weekly update.</p>`);
}

async function unsubscribeRoute(request, env, url) {
  if (request.method !== 'GET' && request.method !== 'POST') return new Response('Method not allowed', { status: 405 });
  const sub = await byToken(env, url.searchParams.get('t'));
  if (request.method === 'POST') {
    // Also used by mail apps' built-in "unsubscribe" button (one-click POST).
    if (sub) {
      await env.DB.batch([
        env.DB.prepare('DELETE FROM sent_trials WHERE subscriber_id = ?').bind(sub.id),
        env.DB.prepare('DELETE FROM subscribers WHERE id = ?').bind(sub.id)
      ]);
    }
    return page('Removed', `<h1>Done. Your information is deleted.</h1><p>We removed your email address and saved search. You won't get any more emails.</p>${backLink(env)}`);
  }
  if (!sub) return page('Already removed', `<h1>Nothing to remove</h1><p>This link is no longer valid. Your information may already be deleted.</p>${backLink(env)}`, 404);
  return page('Stop emails and delete my information',
    `<h1>Stop emails and delete my information?</h1><p>This removes your email address and saved search from Trialwise.</p>
<form method="post"><button type="submit">Yes, delete everything</button></form>`);
}

/* ---------- POST /admin/run-digest (demo trigger, protected by ADMIN_TOKEN) ----------
   Query options: lookback=N (pretend the last email was N days ago), email=..., dryRun=1, resend=1 */
async function adminDigest(request, env, url) {
  const auth = request.headers.get('Authorization') || '';
  if (!env.ADMIN_TOKEN || !safeEqual(auth, 'Bearer ' + env.ADMIN_TOKEN)) return json({ ok: false, error: 'Not allowed' }, 401);
  const lb = url.searchParams.get('lookback');
  const opts = {
    lookbackDays: lb == null ? null : Math.max(0, Math.min(365, parseInt(lb, 10) || 0)),
    onlyEmail: url.searchParams.get('email') || null,
    dryRun: url.searchParams.get('dryRun') === '1',
    resend: url.searchParams.get('resend') === '1'
  };
  return json({ ok: true, results: await runDigest(env, opts) });
}

/* ---------- scheduled job ---------- */
async function scheduledJob(env) {
  await env.DB.prepare('DELETE FROM subscribers WHERE confirmed = 0 AND created_on < ?').bind(addDays(todayUTC(), -UNCONFIRMED_DAYS)).run();
  if (new Date().getUTCDay() === 1) {   // Mondays only
    const r = await runDigest(env, {});
    console.log('weekly digest', JSON.stringify(r.map(x => ({ sent: x.sent, fresh: x.fresh, error: x.error }))));
  }
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);
    const path = url.pathname.replace(/\/+$/, '') || '/';
    const cors = corsHeaders(request, env);
    try {
      if (request.method === 'OPTIONS') return new Response(null, { status: 204, headers: cors });
      if (path === '/subscribe' && request.method === 'POST') return await subscribe(request, env, cors);
      if (path === '/confirm') return await confirmRoute(request, env, url);
      if (path === '/unsubscribe') return await unsubscribeRoute(request, env, url);
      if (path === '/admin/run-digest' && request.method === 'POST') return await adminDigest(request, env, url);
      if (path === '/') return new Response('Trialwise alerts service', { headers: { 'Content-Type': 'text/plain' } });
      return new Response('Not found', { status: 404 });
    } catch (e) {
      console.error('unhandled error', String(e && e.message).slice(0, 200));
      return json({ ok: false, error: 'Something went wrong. Please try again' }, 500, cors);
    }
  },
  async scheduled(event, env, ctx) {
    ctx.waitUntil(scheduledJob(env));
  }
};
