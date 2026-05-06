-- QFlix Nexus Project Barometer - D1 schema
-- Idempotent: safe to apply multiple times.

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
);

CREATE TABLE IF NOT EXISTS epics (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  short TEXT NOT NULL,
  color TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS tasks (
  id TEXT PRIMARY KEY,
  epic TEXT NOT NULL REFERENCES epics(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  acceptance TEXT NOT NULL DEFAULT '',
  effort REAL NOT NULL DEFAULT 1,
  priority TEXT NOT NULL DEFAULT 'P2',
  status TEXT NOT NULL DEFAULT 'Not Started',
  in_mvp INTEGER NOT NULL DEFAULT 0,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000),
  updated_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
);

CREATE INDEX IF NOT EXISTS idx_tasks_epic_order ON tasks(epic, sort_order);

CREATE TABLE IF NOT EXISTS ideas (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  epic TEXT NOT NULL REFERENCES epics(id),
  date TEXT NOT NULL,
  created_at INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000)
);

CREATE TABLE IF NOT EXISTS events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts INTEGER NOT NULL DEFAULT (strftime('%s','now') * 1000),
  actor TEXT,
  action TEXT NOT NULL,
  entity TEXT,
  entity_id TEXT,
  payload TEXT
);

CREATE INDEX IF NOT EXISTS idx_events_ts ON events(ts);

-- Initial settings (deadline + capacity defaults). Insert-or-ignore so re-runs don't overwrite operator edits.
INSERT OR IGNORE INTO settings (key, value) VALUES ('deadline', '2026-07-01');
INSERT OR IGNORE INTO settings (key, value) VALUES ('capacity_per_week', '2.5');
INSERT OR IGNORE INTO settings (key, value) VALUES ('default_new_effort', '1');
INSERT OR IGNORE INTO settings (key, value) VALUES ('sprint_length_weeks', '2');
INSERT OR IGNORE INTO settings (key, value) VALUES ('seeded', '0');

-- Epics (idempotent insert).
INSERT OR IGNORE INTO epics (id, label, short, color, sort_order) VALUES
  ('resman_sonar_sync', 'ResMan ↔ Sonar Sync',           'Sync',      '#20d9f7', 1),
  ('ai_phone_attendant','AI Phone Attendant',             'AI Phone',  '#b891ff', 2),
  ('customer_history',  'Customer Interaction History',   'History',   '#ffb057', 3),
  ('audit_review',      'Audit Log & Manual Review',      'Audit',     '#38d996', 4),
  ('customer_portal',   'Customer Portal',                'Portal',    '#5bbcff', 5),
  ('billing_automation','Billing Automation',             'Billing',   '#15e3b3', 6),
  ('reporting_engine',  'Reporting Engine',               'Reporting', '#f6c85f', 7);
