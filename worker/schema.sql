-- Trialwise email alerts: the minimum data we keep.
-- One saved search per email address. No free text, no names.

CREATE TABLE IF NOT EXISTS subscribers (
  id              INTEGER PRIMARY KEY AUTOINCREMENT,
  email           TEXT    NOT NULL UNIQUE,   -- stored lowercase
  condition       TEXT    NOT NULL,
  city            TEXT    NOT NULL DEFAULT '',
  status          TEXT    NOT NULL,          -- 'RECRUITING' or 'RECRUITING,NOT_YET_RECRUITING'
  age             INTEGER,                   -- age entered at signup (optional)
  sex             TEXT,                      -- 'FEMALE' or 'MALE' (optional)
  confirmed       INTEGER NOT NULL DEFAULT 0,
  token           TEXT    NOT NULL UNIQUE,   -- secret, used in confirm and unsubscribe links
  created_on      TEXT    NOT NULL,          -- YYYY-MM-DD; also the date "age" was entered
  confirm_sent_at TEXT,                      -- ISO time of the last confirmation email
  last_sent_on    TEXT                       -- YYYY-MM-DD of the last digest
);

-- Trials we emailed a person in the last 30 days. Older rows are deleted by the weekly job.
CREATE TABLE IF NOT EXISTS sent_trials (
  subscriber_id INTEGER NOT NULL,
  nct_id        TEXT    NOT NULL,
  sent_on       TEXT    NOT NULL,            -- YYYY-MM-DD
  PRIMARY KEY (subscriber_id, nct_id)
);
