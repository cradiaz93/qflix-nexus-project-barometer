-- Seed task data for QFlix Nexus Project Barometer.
-- Inserts only if the seeded flag isn't already set, so production data isn't clobbered.
-- Run after 0001_init.sql.

-- ResMan ↔ Sonar Sync
INSERT OR IGNORE INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order) VALUES
  ('rs-1','resman_sonar_sync','ResMan API auth + tenant pull (read-only)','Authenticated ResMan client returns active residents with unit, move-in, contact fields.',1.5,'P0','Not Started',1,1),
  ('rs-2','resman_sonar_sync','Sonar account upsert mapping (resident → account)','ResMan resident maps to Sonar account/service location with stable external_id; idempotent on re-run.',2,'P0','Not Started',1,2),
  ('rs-3','resman_sonar_sync','Move-in / move-out event handler','Move-in creates Sonar account with default plan; move-out flips account inactive within one sync cycle.',2,'P0','Not Started',1,3),
  ('rs-4','resman_sonar_sync','Hourly sync scheduler + retry/backoff','Cron runs hourly, fails safely on 5xx, alerts NOC if last successful sync >2h ago.',1,'P1','Not Started',1,4),
  ('rs-5','resman_sonar_sync','Conflict resolution UI (manual override)','Conflicts queue lets ops pick ResMan vs Sonar value; decision logged.',1.5,'P2','Not Started',0,5);

-- AI Phone Attendant
INSERT OR IGNORE INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order) VALUES
  ('ai-1','ai_phone_attendant','SIP/Twilio inbound bridge to AI agent','Inbound call to QFlix main line answered by AI within 2 rings; audio round-trip <800ms.',2,'P0','Not Started',1,1),
  ('ai-2','ai_phone_attendant','Caller ID → Sonar account lookup','AI greets identified callers by name; unknown numbers routed to identification flow.',1,'P0','Not Started',1,2),
  ('ai-3','ai_phone_attendant','Top 5 intent flows (outage, balance, slow speeds, move, billing)','Each intent resolves or escalates with structured handoff note.',2.5,'P0','Not Started',1,3),
  ('ai-4','ai_phone_attendant','Live tech escalation transfer + warm handoff','AI transfers to on-call tech with one-line context summary delivered as whisper.',1.5,'P1','Not Started',1,4),
  ('ai-5','ai_phone_attendant','After-hours voicemail → ticket with transcript','After-hours calls produce Sonar ticket with audio + transcript attached.',1,'P1','Not Started',1,5),
  ('ai-6','ai_phone_attendant','Spanish language support','Caller can switch to Spanish; intent flows mirror English.',1.5,'P2','Not Started',0,6);

-- Customer Interaction History
INSERT OR IGNORE INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order) VALUES
  ('ch-1','customer_history','Unified interaction timeline schema','Calls, tickets, sync events, manual notes share one timeline keyed by Sonar account.',1,'P0','Not Started',1,1),
  ('ch-2','customer_history','Call recording + transcript ingest','Every AI call produces a stored recording, transcript, and intent tag on the timeline.',1.5,'P0','Not Started',1,2),
  ('ch-3','customer_history','Ops console: search by phone, account, name','Tech finds a customer''s last 90 days of activity in <5 seconds.',1.5,'P0','Not Started',1,3),
  ('ch-4','customer_history','Inline note + tag from console','Tech adds free-text note + tag against an interaction; appears on timeline immediately.',1,'P1','Not Started',1,4),
  ('ch-5','customer_history','Sentiment + issue auto-tagging','Each interaction tagged with sentiment + top-3 inferred issues; reviewable in console.',1.5,'P2','Not Started',0,5);

-- Audit Log & Manual Review
INSERT OR IGNORE INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order) VALUES
  ('au-1','audit_review','Append-only audit log for sync writes','Every Sonar write from sync recorded with actor, before, after, request id; immutable.',1,'P0','Not Started',1,1),
  ('au-2','audit_review','Audit log for AI actions (transfers, ticket creates, account lookups)','Each AI side-effect attributable to call_id and reviewable in audit view.',1,'P0','Not Started',1,2),
  ('au-3','audit_review','Manual review queue for low-confidence AI calls','Calls below confidence threshold queued; reviewer can approve / correct / retrain tag.',1.5,'P1','Not Started',1,3),
  ('au-4','audit_review','Daily NOC digest: sync errors + flagged calls','07:00 email summarizes sync failures, flagged calls, and review queue depth.',0.5,'P1','Not Started',1,4),
  ('au-5','audit_review','Role-based access for audit views','NOC, billing, and admin roles see scoped audit views; access logged.',1,'P2','Not Started',0,5);

-- Customer Portal
INSERT OR IGNORE INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order) VALUES
  ('cp-1','customer_portal','Customer portal account lookup shell','Customer can verify account identity and view service status without exposing billing-sensitive data.',1.5,'P1','Not Started',0,1),
  ('cp-2','customer_portal','Portal outage/status banner by property','Customers see property-level known issue status before calling support.',1,'P1','Not Started',0,2),
  ('cp-3','customer_portal','Self-service support request form','Customer submits support request that creates internal timeline entry and optional Sonar ticket.',1,'P2','Not Started',0,3);

-- Billing Automation
INSERT OR IGNORE INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order) VALUES
  ('ba-1','billing_automation','Billing status read-only panel from Sonar','Ops can see balance/status indicators in Nexus without making billing changes.',1,'P1','Not Started',0,1),
  ('ba-2','billing_automation','Move-out billing review queue','Move-outs requiring final billing review are queued with Sonar account context.',1.5,'P1','Not Started',0,2),
  ('ba-3','billing_automation','Approved billing note automation','Approved billing workflow writes standardized note to Sonar and audit log.',1,'P2','Not Started',0,3);

-- Reporting Engine
INSERT OR IGNORE INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order) VALUES
  ('rp-1','reporting_engine','MVP health report export','Dashboard exports project health, utilization, blocked tasks, and sprint plan for weekly review.',1,'P1','Not Started',0,1),
  ('rp-2','reporting_engine','Customer service trend report','Reports top call intents, repeat units, flagged accounts, and unresolved trends.',1.5,'P2','Not Started',0,2),
  ('rp-3','reporting_engine','Sync reliability report','Reports sync failures, retries, stale properties, and last successful ResMan/Sonar sync.',1,'P2','Not Started',0,3);

-- Initial ideas
INSERT OR IGNORE INTO ideas (id, title, epic, date) VALUES
  ('idea-1','Add site/NOC monitoring map after MVP','reporting_engine','2026-05-06'),
  ('idea-2','Property manager weekly service summary','customer_portal','2026-05-06');

UPDATE settings SET value = '1', updated_at = strftime('%s','now') * 1000 WHERE key = 'seeded';
