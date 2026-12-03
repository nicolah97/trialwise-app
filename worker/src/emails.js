// Email wording and layout. Subjects are always generic: the condition only appears in the body.
import { esc } from './util.js';

const STATUS_LABEL = { RECRUITING: 'recruiting now', 'RECRUITING,NOT_YET_RECRUITING': 'recruiting or starting soon' };
const TRIAL_STATUS = { RECRUITING: 'Recruiting now', NOT_YET_RECRUITING: 'Starting soon' };
const FOOT = 'Trialwise is a class prototype. This is general information, not medical advice. Being listed does not mean you qualify or will be accepted. Ask your doctor whether a trial is right for you.';

const searchLine = sub => [sub.condition, sub.city, STATUS_LABEL[sub.status] || 'recruiting'].filter(Boolean).join(' · ');

const shell = inner => `<!doctype html><html><body style="margin:0;background:#F3F6F7;font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;color:#13232E">
<div style="max-width:600px;margin:0 auto;padding:24px 20px">
<div style="font-weight:700;font-size:18px;margin-bottom:16px">Trial<span style="color:#0E7C86">wise</span></div>
<div style="background:#fff;border:1px solid #D5DEE3;border-radius:12px;padding:22px">${inner}</div>
</div></body></html>`;

export function confirmEmail({ sub, confirmUrl }) {
  const subject = 'Confirm your Trialwise email updates';
  const text = `Someone (hopefully you) asked Trialwise to email a weekly update about new clinical trials.

Search: ${searchLine(sub)}

To start getting updates, confirm here:
${confirmUrl}

If this wasn't you, ignore this email. Nothing will be sent, and the request is deleted automatically within about a week.

${FOOT}
`;
  const html = shell(`
<h1 style="font-size:20px;margin:0 0 10px">Confirm your email updates</h1>
<p style="margin:0 0 10px">Someone (hopefully you) asked Trialwise to email a weekly update about new clinical trials.</p>
<p style="margin:0 0 16px"><strong>Search:</strong> ${esc(searchLine(sub))}</p>
<p style="margin:0 0 20px"><a href="${esc(confirmUrl)}" style="background:#0E7C86;color:#fff;text-decoration:none;padding:10px 20px;border-radius:8px;font-weight:600;display:inline-block">Confirm my email updates</a></p>
<p style="font-size:14px;color:#556873;margin:0 0 10px">If this wasn't you, ignore this email. Nothing will be sent, and the request is deleted automatically within about a week.</p>
<p style="font-size:13px;color:#556873;margin:0">${esc(FOOT)}</p>`);
  return { subject, text, html };
}

// Link that opens this one trial on the Trialwise site (plain-language summary and the "Ask about this trial" chat).
// Only the public trial ID goes in the link, after the "#", which browsers don't send to the web server.
const trialwiseLink = (siteUrl, t) => String(siteUrl).replace(/#.*$/, '') + '#trial=' + t.id;

const trialText = (t, siteUrl) => `${TRIAL_STATUS[t.status] || ''}\n${t.title}\n${t.summary}\n${t.sites ? t.sites + '\n' : ''}Plain-language summary and questions: ${trialwiseLink(siteUrl, t)}\nOfficial listing: ${t.url}\n`;
const trialHtml = (t, siteUrl) => `<div style="margin:0 0 14px;padding:14px 16px;border:1px solid #D5DEE3;border-radius:10px">
<div style="font-size:13px;font-weight:600;color:#0E7C86">${esc(TRIAL_STATUS[t.status] || '')}</div>
<div style="font-size:16px;font-weight:600;margin:4px 0 6px">${esc(t.title)}</div>
<div style="font-size:14px;color:#33444F">${esc(t.summary)}</div>
${t.sites ? `<div style="font-size:13px;color:#556873;margin-top:6px">${esc(t.sites)}</div>` : ''}
<div style="margin-top:10px"><a href="${esc(trialwiseLink(siteUrl, t))}" style="background:#0E7C86;color:#fff;text-decoration:none;padding:8px 14px;border-radius:8px;font-weight:600;font-size:14px;display:inline-block">View on Trialwise</a></div>
<div style="margin-top:8px;font-size:13px;color:#556873">Plain-language summary and questions to ask. <a href="${esc(t.url)}" style="color:#556873">Official listing</a></div>
</div>`;

export function digestEmail({ sub, fresh, earlier, more, siteUrl, unsubUrl }) {
  const subject = 'Your Trialwise update';
  const moreLine = more > 0 ? `and ${more} more. See them all on Trialwise.` : '';
  const text = `New trials that match your saved search: ${searchLine(sub)}

${fresh.map(t => trialText(t, siteUrl)).join('\n')}
${moreLine ? moreLine + '\n' : ''}${earlier.length ? `\nSENT EARLIER (still recruiting)\n\n${earlier.map(t => trialText(t, siteUrl)).join('\n')}` : ''}
See plain-language summaries and ask questions about a trial on Trialwise:
${siteUrl}

${FOOT}

Stop these emails and delete everything we saved about you:
${unsubUrl}
`;
  const html = shell(`
<h1 style="font-size:20px;margin:0 0 6px">New trials for your search</h1>
<p style="margin:0 0 16px;color:#556873;font-size:14px">${esc(searchLine(sub))}</p>
${fresh.map(t => trialHtml(t, siteUrl)).join('')}
${moreLine ? `<p style="font-size:14px;margin:0 0 16px">${esc(moreLine)}</p>` : ''}
${earlier.length ? `<h2 style="font-size:15px;margin:22px 0 10px;color:#556873">Sent earlier (still recruiting)</h2>${earlier.map(t => trialHtml(t, siteUrl)).join('')}` : ''}
<p style="margin:18px 0 18px"><a href="${esc(siteUrl)}" style="color:#0E7C86;font-weight:600">See plain-language summaries and ask questions on Trialwise</a></p>
<p style="font-size:13px;color:#556873;margin:0 0 10px">${esc(FOOT)}</p>
<p style="font-size:13px;margin:0"><a href="${esc(unsubUrl)}" style="color:#556873">Stop these emails and delete my information</a></p>`);
  return {
    subject, text, html,
    headers: { 'List-Unsubscribe': `<${unsubUrl}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click' }
  };
}
