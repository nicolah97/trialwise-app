// Offline tests: no Cloudflare, no Mailgun, no internet. Run with:  cd worker && node --test test/
// The database is a stand-in built on Node's own SQLite; email and ClinicalTrials.gov are faked.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../src/index.js';
import { addDays, todayUTC } from '../src/util.js';

const schema = readFileSync(new URL('../schema.sql', import.meta.url), 'utf8');

function fakeD1() {
  const db = new DatabaseSync(':memory:');
  db.exec(schema);
  const stmt = (sql, args = []) => ({
    bind: (...a) => stmt(sql, a),
    first: async () => db.prepare(sql).get(...args) ?? null,
    all: async () => ({ results: db.prepare(sql).all(...args) }),
    run: async () => ({ meta: { changes: db.prepare(sql).run(...args).changes } })
  });
  return {
    prepare: sql => stmt(sql),
    batch: async list => { const out = []; for (const s of list) out.push(await s.run()); return out; },
    raw: db
  };
}

/* ---- fakes ---- */
let sent = [];            // emails "sent" through Mailgun
let mailStatus = 200;     // set to 500 to simulate Mailgun failing
let trials = [];          // fake ClinicalTrials.gov records
const today = todayUTC();

const study = o => ({
  protocolSection: {
    identificationModule: { nctId: o.id, briefTitle: o.title || 'Trial ' + o.id },
    statusModule: { overallStatus: o.status || 'RECRUITING', studyFirstPostDateStruct: { date: o.first } },
    descriptionModule: { briefSummary: 'Summary for ' + o.id + '.' },
    eligibilityModule: { sex: o.sex || 'ALL', minimumAge: o.min || '18 Years', maximumAge: o.max || '85 Years' },
    contactsLocationsModule: { locations: [{ city: 'Chicago', state: 'Illinois' }] }
  }
});

globalThis.fetch = async (input, init) => {
  const url = String(input);
  if (url.includes('api.mailgun.net')) {
    if (mailStatus !== 200) return new Response('boom', { status: mailStatus });
    const f = init.body;
    sent.push({ to: f.get('to'), subject: f.get('subject'), text: f.get('text'), html: f.get('html'), unsub: f.get('h:List-Unsubscribe'), post: f.get('h:List-Unsubscribe-Post') });
    return new Response('{"message":"Queued"}', { status: 200 });
  }
  if (url.startsWith('https://clinicaltrials.gov/')) {
    const q = new URL(url).searchParams;
    let list;
    if (q.get('filter.ids')) {
      const ids = q.get('filter.ids').split(',');
      list = trials.filter(t => ids.includes(t.id));
    } else {
      const since = /RANGE\[(.*?),MAX\]/.exec(q.get('filter.advanced'))[1];
      list = trials.filter(t => t.first >= since);
    }
    return new Response(JSON.stringify({ studies: list.map(study), totalCount: list.length }), { status: 200 });
  }
  throw new Error('unexpected fetch: ' + url);
};

const mkEnv = (extra = {}) => ({
  DB: fakeD1(), MAILGUN_API_KEY: 'k', MAILGUN_DOMAIN: 'sb.mailgun.org', MAIL_FROM: 'Trialwise <x@sb.mailgun.org>',
  WORKER_URL: 'https://w.test', SITE_URL: 'https://site.test/', ALLOWED_ORIGINS: 'https://site.test',
  ADMIN_TOKEN: 'secret-admin', SIGNUP_ALLOWLIST: '', ...extra
});
const reset = () => { sent = []; mailStatus = 200; trials = []; };

const send = (env, path, { method = 'POST', body, headers = {} } = {}) =>
  worker.fetch(new Request('https://w.test' + path, {
    method, headers: { 'Content-Type': 'application/json', Origin: 'https://site.test', ...headers },
    body: body === undefined ? undefined : JSON.stringify(body)
  }), env);

const good = { email: 'Pat@Example.com', condition: 'Asthma', city: 'Chicago', status: 'RECRUITING', age: 70, sex: 'FEMALE' };
const tokenOf = env => env.DB.raw.prepare('SELECT token FROM subscribers').get().token;
const admin = (env, qs = '') => send(env, '/admin/run-digest' + qs, { headers: { Authorization: 'Bearer secret-admin' } }).then(r => r.json());

async function confirmed(env, extra = {}) {
  await send(env, '/subscribe', { body: { ...good, ...extra } });
  await send(env, '/confirm?t=' + tokenOf(env), { method: 'POST' });
  env.DB.raw.prepare('UPDATE subscribers SET created_on = ?').run(addDays(today, -20));   // pretend they signed up 20 days ago
  sent = [];
}

/* ---- tests ---- */
test('sign-up rejects bad input', async () => {
  reset(); const env = mkEnv();
  for (const bad of [{ email: 'nope' }, { condition: '' }, { status: 'ALL' }, { age: 200 }, { sex: 'X' }]) {
    const r = await send(env, '/subscribe', { body: { ...good, ...bad } });
    assert.equal(r.status, 400, JSON.stringify(bad));
  }
  assert.equal(sent.length, 0);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM subscribers').get().n, 0);
});

test('only our own site may call /subscribe', async () => {
  reset(); const env = mkEnv();
  const r = await send(env, '/subscribe', { body: good, headers: { Origin: 'https://evil.test' } });
  assert.equal(r.status, 403);
  const pre = await worker.fetch(new Request('https://w.test/subscribe', { method: 'OPTIONS', headers: { Origin: 'https://site.test' } }), env);
  assert.equal(pre.headers.get('Access-Control-Allow-Origin'), 'https://site.test');
  const preBad = await worker.fetch(new Request('https://w.test/subscribe', { method: 'OPTIONS', headers: { Origin: 'https://evil.test' } }), env);
  assert.equal(preBad.headers.get('Access-Control-Allow-Origin'), null);
});

test('test mode: addresses not on the approved list are rejected and nothing is stored', async () => {
  reset(); const env = mkEnv({ SIGNUP_ALLOWLIST: 'friend@example.com' });
  const r = await send(env, '/subscribe', { body: good });
  assert.equal(r.status, 403);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM subscribers').get().n, 0);
  assert.equal(sent.length, 0);
});

test('sign-up -> confirmation email -> confirm needs a button press', async () => {
  reset(); const env = mkEnv();
  const r = await send(env, '/subscribe', { body: good });
  assert.deepEqual(await r.json(), { ok: true });
  assert.equal(sent.length, 1);
  assert.equal(sent[0].to, 'pat@example.com');
  assert.equal(sent[0].subject, 'Confirm your Trialwise email updates');
  assert.ok(!sent[0].subject.includes('Asthma'), 'condition must not be in the subject');
  assert.ok(sent[0].text.includes('Asthma'), 'condition is in the body');
  const t = tokenOf(env);
  assert.ok(sent[0].text.includes('https://w.test/confirm?t=' + t));

  const get = await send(env, '/confirm?t=' + t, { method: 'GET' });
  assert.equal(get.status, 200);
  assert.ok((await get.text()).includes('<form method="post">'));
  assert.equal(env.DB.raw.prepare('SELECT confirmed FROM subscribers').get().confirmed, 0, 'opening the link must not confirm');

  await send(env, '/confirm?t=' + t, { method: 'POST' });
  assert.equal(env.DB.raw.prepare('SELECT confirmed FROM subscribers').get().confirmed, 1);

  // signing up again with a confirmed address changes nothing and sends nothing
  sent = [];
  const again = await send(env, '/subscribe', { body: { ...good, condition: 'COPD' } });
  assert.deepEqual(await again.json(), { ok: true });
  assert.equal(sent.length, 0);
  assert.equal(env.DB.raw.prepare('SELECT condition FROM subscribers').get().condition, 'Asthma');
});

test('if the confirmation email cannot be sent, nothing is kept', async () => {
  reset(); const env = mkEnv(); mailStatus = 500;
  const r = await send(env, '/subscribe', { body: good });
  assert.equal(r.status, 502);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM subscribers').get().n, 0);
});

test('digest: filters by age and sex, sends nothing when nothing is new, adds "Sent earlier" for 30 days', async () => {
  reset(); const env = mkEnv(); await confirmed(env);
  assert.equal((await send(env, '/admin/run-digest', {})).status, 401, 'admin trigger needs the token');

  trials = [
    { id: 'NCT0000001', first: addDays(today, -5) },                       // fits
    { id: 'NCT0000002', first: addDays(today, -3), max: '65 Years' },      // too old for a 70-year-old
    { id: 'NCT0000003', first: addDays(today, -2), sex: 'MALE' },          // wrong sex
    { id: 'NCT0000004', first: addDays(today, -1) }                        // fits
  ];
  let r = await admin(env);
  assert.equal(r.results[0].sent, true);
  assert.equal(sent.length, 1);
  assert.equal(sent[0].subject, 'Your Trialwise update');
  assert.ok(sent[0].text.includes('NCT0000001') && sent[0].text.includes('NCT0000004'));
  assert.ok(!sent[0].text.includes('NCT0000002') && !sent[0].text.includes('NCT0000003'));
  assert.ok(sent[0].text.includes('https://site.test/#trial=NCT0000001'), 'each trial links to its Trialwise page');
  assert.ok(sent[0].html.includes('href="https://site.test/#trial=NCT0000004"'));
  assert.ok(sent[0].text.includes('https://clinicaltrials.gov/study/NCT0000001'), 'ClinicalTrials.gov link is still there');
  assert.ok(sent[0].html.includes('>View on ClinicalTrials.gov</a>'), 'labelled "View on ClinicalTrials.gov"');
  assert.ok(sent[0].html.indexOf('>View on Trialwise</a>') < sent[0].html.indexOf('>View on ClinicalTrials.gov</a>'), 'Trialwise link comes first');
  assert.ok(sent[0].unsub.includes('https://w.test/unsubscribe?t='));
  assert.equal(sent[0].post, 'List-Unsubscribe=One-Click');
  assert.ok(!sent[0].text.includes('SENT EARLIER'));

  // nothing new -> no email at all
  sent = [];
  r = await admin(env);
  assert.equal(r.results[0].sent, false);
  assert.equal(sent.length, 0);

  // a new trial arrives: it is "new", the two from before sit under "Sent earlier"
  trials.push({ id: 'NCT0000005', first: today });
  r = await admin(env);
  assert.equal(sent.length, 1);
  const body = sent[0].text;
  assert.ok(body.indexOf('NCT0000005') < body.indexOf('SENT EARLIER'));
  assert.ok(body.indexOf('SENT EARLIER') < body.indexOf('NCT0000001'));
  assert.ok(body.includes('NCT0000004'));

  // a trial that has closed drops out of "Sent earlier"
  trials.find(t => t.id === 'NCT0000001').status = 'COMPLETED';
  trials.push({ id: 'NCT0000006', first: today });
  sent = [];
  await admin(env);
  assert.ok(!sent[0].text.includes('NCT0000001'));
  assert.ok(sent[0].text.includes('NCT0000004'));

  // sent trials older than 30 days are forgotten
  env.DB.raw.prepare('UPDATE sent_trials SET sent_on = ?').run(addDays(today, -31));
  await admin(env, '?dryRun=1');
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM sent_trials').get().n, 0);
});

test('digest: dry run sends nothing; at most 5 new trials are shown with an "and N more" line', async () => {
  reset(); const env = mkEnv(); await confirmed(env);
  trials = Array.from({ length: 8 }, (_, i) => ({ id: 'NCT010000' + i, first: addDays(today, -1) }));
  let r = await admin(env, '?dryRun=1');
  assert.equal(r.results[0].dryRun, true);
  assert.equal(sent.length, 0);
  r = await admin(env);
  assert.equal(r.results[0].fresh, 8);
  assert.ok(sent[0].text.includes('and 3 more'));
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM sent_trials').get().n, 5, 'only trials that were shown are remembered');
});

test('digest: one failing email does not stop the others', async () => {
  reset(); const env = mkEnv();
  for (const email of ['a@example.com', 'b@example.com']) {
    await send(env, '/subscribe', { body: { ...good, email } });
    env.DB.raw.prepare('UPDATE subscribers SET confirmed = 1, created_on = ? WHERE email = ?').run(addDays(today, -20), email);
  }
  sent = []; trials = [{ id: 'NCT0200001', first: addDays(today, -1) }];
  const realFetch = globalThis.fetch; let n = 0;
  globalThis.fetch = async (i, init) => (String(i).includes('mailgun') && n++ === 0) ? new Response('boom', { status: 500 }) : realFetch(i, init);
  const r = await admin(env);
  globalThis.fetch = realFetch;
  assert.equal(r.results.filter(x => x.sent).length, 1);
  assert.equal(r.results.filter(x => x.error).length, 1);
});

test('unsubscribe: the link only shows a button; the button deletes everything', async () => {
  reset(); const env = mkEnv(); await confirmed(env);
  trials = [{ id: 'NCT0300001', first: addDays(today, -1) }];
  await admin(env);
  const t = tokenOf(env);
  const get = await send(env, '/unsubscribe?t=' + t, { method: 'GET' });
  assert.ok((await get.text()).includes('<form method="post">'));
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM subscribers').get().n, 1, 'opening the link must not delete');
  await send(env, '/unsubscribe?t=' + t, { method: 'POST' });
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM subscribers').get().n, 0);
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM sent_trials').get().n, 0);
  const again = await send(env, '/unsubscribe?t=' + t, { method: 'POST' });   // deleting twice is harmless
  assert.equal(again.status, 200);
  const junk = await send(env, '/confirm?t=not-a-token', { method: 'GET' });
  assert.equal(junk.status, 404);
});

test('daily job deletes unconfirmed sign-ups older than 7 days', async () => {
  reset(); const env = mkEnv();
  await send(env, '/subscribe', { body: good });
  env.DB.raw.prepare('UPDATE subscribers SET created_on = ?').run(addDays(today, -8));
  let pending; await worker.scheduled({}, env, { waitUntil: p => { pending = p; } }); await pending;
  assert.equal(env.DB.raw.prepare('SELECT COUNT(*) n FROM subscribers').get().n, 0);
});
