// Talks to ClinicalTrials.gov (public data only; no subscriber details beyond condition and city).
const API = 'https://clinicaltrials.gov/api/v2/studies';
const FIELDS = 'NCTId,BriefTitle,BriefSummary,OverallStatus,StudyFirstPostDate,LocationCity,LocationState,MinimumAge,MaximumAge,Sex';

function toYears(str) {
  const m = /(\d+)\s*(year|month|week|day)/i.exec(str || '');
  if (!m) return null;
  const n = +m[1], u = m[2].toLowerCase();
  return u === 'year' ? n : u === 'month' ? n / 12 : u === 'week' ? n / 52 : n / 365;
}

function trim(s, n = 300) {
  s = String(s || '').replace(/\s+/g, ' ').trim();
  if (s.length <= n) return s;
  const cut = s.slice(0, n);
  const i = cut.lastIndexOf('. ');
  return i > 120 ? cut.slice(0, i + 1) : cut.replace(/\s+\S*$/, '') + '…';
}

function siteText(locs, city) {
  const c = String(city || '').split(',')[0].trim().toLowerCase();
  const near = c ? locs.filter(l => (l.city || '').toLowerCase().includes(c)) : [];
  if (near.length) return `${near.length} site${near.length > 1 ? 's' : ''} in ${near[0].city}${near[0].state ? ', ' + near[0].state : ''}`;
  return locs.length ? `${locs.length} site${locs.length > 1 ? 's' : ''}` : '';
}

// Turns one raw API record into the small object the emails use.
export function parseStudy(s, city) {
  const p = s.protocolSection || {};
  const id = p.identificationModule?.nctId;
  const elig = p.eligibilityModule || {};
  return {
    id,
    title: p.identificationModule?.briefTitle || id,
    summary: trim(p.descriptionModule?.briefSummary),
    status: p.statusModule?.overallStatus || '',
    firstPosted: p.statusModule?.studyFirstPostDateStruct?.date || '',
    sites: siteText(p.contactsLocationsModule?.locations || [], city),
    minAge: toYears(elig.minimumAge),
    maxAge: toYears(elig.maximumAge),
    sex: elig.sex || '',
    url: 'https://clinicaltrials.gov/study/' + id
  };
}

// Age and sex are checked by code from the trial's structured fields. Missing fields never exclude a trial.
export function eligible(t, p) {
  if (p.age != null) {
    if (t.minAge != null && p.age < t.minAge) return false;
    if (t.maxAge != null && p.age > t.maxAge) return false;
  }
  if (p.sex && t.sex && t.sex !== 'ALL' && t.sex !== p.sex) return false;
  return true;
}

export const stillOpen = (t, statusCsv) => String(statusCsv).split(',').includes(t.status);

async function get(params) {
  const res = await fetch(API + '?' + params.toString(), { headers: { Accept: 'application/json' } });
  if (!res.ok) throw new Error('ClinicalTrials.gov HTTP ' + res.status);
  return res.json();
}

// Trials first posted on or after `since` that match the saved search.
export async function fetchNewTrials(sub, since) {
  const p = new URLSearchParams({
    'query.cond': sub.condition,
    'filter.overallStatus': sub.status,
    'filter.advanced': `AREA[StudyFirstPostDate]RANGE[${since},MAX]`,
    sort: 'StudyFirstPostDate:desc',
    pageSize: '50',
    countTotal: 'true',
    fields: FIELDS
  });
  if (sub.city) p.set('query.locn', sub.city);
  const data = await get(p);
  const studies = (data.studies || []).map(s => parseStudy(s, sub.city)).filter(t => t.id);
  return { studies, total: data.totalCount ?? studies.length };
}

// Look up specific trials again (used for the "Sent earlier" section, to see if they are still open).
export async function fetchByIds(ids, city) {
  if (!ids.length) return [];
  const p = new URLSearchParams({ 'filter.ids': ids.join(','), pageSize: String(Math.min(ids.length, 50)), fields: FIELDS });
  const data = await get(p);
  return (data.studies || []).map(s => parseStudy(s, city)).filter(t => t.id);
}
