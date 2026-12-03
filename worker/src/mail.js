// The only file that knows about Mailgun. To switch email services later, rewrite sendEmail().
import { maskEmail } from './util.js';

export async function sendEmail(env, { to, subject, text, html, headers }) {
  // MAIL_MODE=log prints the email instead of sending it. For local development only.
  if (env.MAIL_MODE === 'log') {
    console.log(`[mail:log] to=${maskEmail(to)} subject="${subject}"\n${text}\n`);
    return;
  }
  const base = env.MAILGUN_API_BASE || 'https://api.mailgun.net';
  const body = new FormData();
  body.set('from', env.MAIL_FROM);
  body.set('to', to);
  body.set('subject', subject);
  body.set('text', text);
  body.set('html', html);
  for (const [k, v] of Object.entries(headers || {})) body.set('h:' + k, v);

  const res = await fetch(`${base}/v3/${env.MAILGUN_DOMAIN}/messages`, {
    method: 'POST',
    headers: { Authorization: 'Basic ' + btoa('api:' + env.MAILGUN_API_KEY) },
    body
  });
  if (!res.ok) {
    // The error text never contains the API key; still keep it short.
    throw new Error(`Mailgun ${res.status}: ${(await res.text()).slice(0, 160)}`);
  }
}
