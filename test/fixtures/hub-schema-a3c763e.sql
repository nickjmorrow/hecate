-- The hub's schema as main left it at a3c763e (before chats), read from sqlite_master of a fresh database. The chats
-- migration test builds his kind of database from it, so the migration is tried on the shape it will really meet.
CREATE TABLE projects (
  id TEXT PRIMARY KEY CHECK (id GLOB '[a-z0-9]*' AND id NOT GLOB '*[^a-z0-9-]*'),
  name TEXT NOT NULL CHECK (length(name) > 0),
  path TEXT NOT NULL CHECK (path GLOB '/*'),
  check_command TEXT,
  budget_usd REAL CHECK (budget_usd IS NULL OR budget_usd >= 0),
  sort REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- The model its new tasks start on: 'auto' (Hecate picks per task) or a model id.
  model TEXT NOT NULL DEFAULT 'auto'
);
CREATE TABLE goals (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL CHECK (length(title) > 0),
  budget_usd REAL CHECK (budget_usd IS NULL OR budget_usd >= 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE goal_projects (
  goal_id TEXT NOT NULL REFERENCES goals(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  PRIMARY KEY (goal_id, project_id)
);
CREATE TABLE tasks (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  goal_id TEXT REFERENCES goals(id),
  brief TEXT NOT NULL CHECK (length(brief) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  claimed_at TEXT,
  stop_requested INTEGER NOT NULL DEFAULT 0,
  spec TEXT CHECK (spec IS NULL OR json_valid(spec)),
  state TEXT CHECK (state IS NULL OR json_valid(state)),
  -- Who started it: he did, or the orchestrator agent (whose tasks wake it when they end).
  origin TEXT NOT NULL DEFAULT 'owner' CHECK (origin IN ('owner','orchestrator')),
  -- For the orchestrator's tasks: his chat message it was working on when it started the task (the graph's rows).
  request_id TEXT,
  -- The model chosen for it: 'auto' (picked from the work when it runs) or a model id.
  model TEXT NOT NULL DEFAULT 'auto',
  -- A turn of one of his Claude Code chats (its session id): it resumes that chat instead of starting a session.
  chat TEXT
);
CREATE TABLE sessions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  task_id TEXT REFERENCES tasks(id),
  role TEXT NOT NULL CHECK (role IN ('worker','verifier')),
  sdk_session_id TEXT,
  cost_total REAL NOT NULL DEFAULT 0 CHECK (cost_total >= 0),
  started_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE events (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  project_id TEXT NOT NULL REFERENCES projects(id),
  task_id TEXT REFERENCES tasks(id),
  session_id TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('task_queued','task_claimed','session_started','assistant_text','tool_use','inbox_opened','inbox_answered','tool_denied','session_result','verify_started','verdict','task_sent_back','task_done','task_failed','budget_blocked','user_message','tool_result','task_stopped','message_unsent','check_files_changed','task_result','task_interrupted','task_waiting','agent_nudged','plan_limited','ship_started','ship_done','ship_failed','ship_refused')),
  data TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(data))
);
CREATE INDEX events_project ON events(project_id, seq);
CREATE TABLE inbox (
  id TEXT PRIMARY KEY,
  -- No project for a harness item (the agent-setup review): one row with a count, never card text.
  project_id TEXT REFERENCES projects(id),
  task_id TEXT REFERENCES tasks(id),
  session_id TEXT,
  grp TEXT,
  kind TEXT NOT NULL CHECK (kind IN ('question','approval','harness')),
  title TEXT NOT NULL CHECK (length(title) > 0),
  detail TEXT,
  command TEXT,
  options TEXT NOT NULL CHECK (json_valid(options) AND json_array_length(options) BETWEEN 2 AND 4),
  default_label TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open','answered','cancelled')),
  answer TEXT,
  used_default INTEGER NOT NULL DEFAULT 0 CHECK (used_default IN (0,1)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  answered_at TEXT,
  -- For an approval: the exact call it is for (a hash of the tool's input), and whether a task has waited on it.
  call_tool TEXT,
  call_hash TEXT,
  waited_on INTEGER NOT NULL DEFAULT 0 CHECK (waited_on IN (0,1)),
  -- A question the orchestrator asked him, and whether it has been told his answer.
  asked_by TEXT CHECK (asked_by IS NULL OR asked_by = 'orchestrator'),
  seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0,1)),
  -- A picture for the whole question (pictures.id).
  image TEXT,
  -- Snoozed: his devices don't list the item until this time (ISO); it stays open for the agent.
  snoozed_until TEXT,
  CHECK ((status = 'answered') = (answer IS NOT NULL AND answered_at IS NOT NULL)),
  CHECK (kind != 'approval' OR command IS NOT NULL),
  CHECK (kind = 'harness' OR project_id IS NOT NULL)
);
CREATE INDEX inbox_open ON inbox(status, created_at);
CREATE TABLE pictures (
  id TEXT PRIMARY KEY,
  type TEXT NOT NULL CHECK (type IN ('image/png','image/jpeg','image/gif','image/webp')),
  data BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TRIGGER inbox_default_is_an_option
BEFORE INSERT ON inbox
WHEN NOT EXISTS (SELECT 1 FROM json_each(NEW.options) WHERE json_extract(value, '$.label') = NEW.default_label)
BEGIN SELECT RAISE(ABORT, 'default must be one of the options'); END;
CREATE TABLE costs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  -- No project for the orchestrator's own turns; they still count against the monthly cap.
  project_id TEXT REFERENCES projects(id),
  task_id TEXT REFERENCES tasks(id),
  goal_id TEXT REFERENCES goals(id),
  session_id TEXT,
  role TEXT NOT NULL CHECK (role IN ('worker','verifier','orchestrator')),
  usd REAL NOT NULL CHECK (usd >= 0),
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  model TEXT,
  -- Which credential paid: his Claude plan, or the API key (the caps count the API key's spend only).
  paid_by TEXT NOT NULL DEFAULT 'api' CHECK (paid_by IN ('api','plan')),
  CHECK (role = 'orchestrator' OR project_id IS NOT NULL)
);
CREATE TABLE messages (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  text TEXT NOT NULL CHECK (length(text) > 0),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  delivered_at TEXT
);
CREATE INDEX messages_task ON messages(task_id, delivered_at);
CREATE TABLE holds (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  goal_id TEXT,
  usd REAL NOT NULL CHECK (usd >= 0)
);
CREATE INDEX events_by_task ON events(task_id, seq);
CREATE INDEX tasks_by_request ON tasks(request_id);
CREATE INDEX costs_by_task ON costs(task_id);
CREATE TABLE chat (
  id TEXT PRIMARY KEY,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  sender TEXT NOT NULL CHECK (sender IN ('owner','orchestrator')),
  text TEXT NOT NULL CHECK (length(text) > 0),
  handled INTEGER NOT NULL DEFAULT 0 CHECK (handled IN (0,1))
);
CREATE TABLE steps (
  n INTEGER PRIMARY KEY AUTOINCREMENT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  after INTEGER NOT NULL,
  text TEXT NOT NULL CHECK (length(text) > 0),
  detail TEXT
);
CREATE INDEX steps_after ON steps(after);
CREATE TABLE orchestrator (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
CREATE TABLE chat_seen (
  session_id TEXT PRIMARY KEY,
  size INTEGER NOT NULL,
  messages INTEGER NOT NULL,
  written INTEGER,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE project_status (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  status TEXT NOT NULL CHECK (status IN ('working','waiting','checking','done','paused','inactive','archived')),
  set_by TEXT NOT NULL CHECK (set_by IN ('owner','orchestrator','rule')),
  rule TEXT,
  why TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE status_history (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id TEXT NOT NULL REFERENCES projects(id),
  status TEXT,
  prev TEXT,
  set_by TEXT NOT NULL,
  rule TEXT,
  why TEXT,
  at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE status_suggestions (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL REFERENCES projects(id),
  status TEXT NOT NULL CHECK (status IN ('working','waiting','checking','done','paused','inactive','archived')),
  kind TEXT NOT NULL CHECK (kind IN ('first_run','inactive','reactivate')),
  why TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT 'open' CHECK (state IN ('open','accepted','dismissed')),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  decided_at TEXT
);
CREATE TABLE updates (
  id TEXT PRIMARY KEY,
  part TEXT NOT NULL CHECK (part IN ('hub','app')),
  from_sha TEXT,
  to_sha TEXT NOT NULL,
  outcome TEXT NOT NULL CHECK (outcome IN ('updated','rolled_back','needs_restart')),
  title TEXT NOT NULL,
  items TEXT NOT NULL CHECK (json_valid(items)),
  more INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  seen INTEGER NOT NULL DEFAULT 0 CHECK (seen IN (0,1))
);
CREATE TABLE task_diffs (
  task_id TEXT PRIMARY KEY REFERENCES tasks(id),
  base TEXT NOT NULL,
  text TEXT NOT NULL,
  truncated INTEGER NOT NULL DEFAULT 0 CHECK (truncated IN (0,1)),
  files TEXT NOT NULL CHECK (json_valid(files)),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ship_recipes (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  steps TEXT NOT NULL CHECK (json_valid(steps) AND json_type(steps) = 'array'),
  auto_ship INTEGER NOT NULL DEFAULT 0 CHECK (auto_ship IN (0,1)),
  privacy_check TEXT,
  pass_env TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(pass_env)),
  allow_emails TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allow_emails)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ship_git_baseline (
  project_id TEXT PRIMARY KEY REFERENCES projects(id),
  meta TEXT NOT NULL CHECK (json_valid(meta)),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);
CREATE TABLE ships (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  project_id TEXT NOT NULL REFERENCES projects(id),
  via TEXT NOT NULL CHECK (via IN ('button','auto')),
  state TEXT NOT NULL DEFAULT 'queued' CHECK (state IN ('queued','running','passed','failed','refused')),
  plan TEXT NOT NULL CHECK (json_valid(plan)),
  steps TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(steps)),
  note TEXT,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  started_at TEXT,
  finished_at TEXT,
  confirmed TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(confirmed))
);
CREATE INDEX ships_by_project ON ships(project_id, created_at);
CREATE INDEX ships_by_task ON ships(task_id, created_at);
CREATE UNIQUE INDEX ships_one_open ON ships(project_id) WHERE state IN ('queued','running');
CREATE TABLE runner (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  last_seen TEXT NOT NULL
);
CREATE TABLE task_attachments (
  id TEXT PRIMARY KEY,
  task_id TEXT NOT NULL REFERENCES tasks(id),
  message_id TEXT,
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100 AND instr(name, '/') = 0 AND substr(name, 1, 1) != '.'),
  type TEXT NOT NULL CHECK (type IN ('image/png','image/jpeg','image/gif','image/webp','application/pdf','text/plain','text/markdown','application/json','text/csv')),
  size INTEGER NOT NULL CHECK (size > 0),
  data BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (task_id, name)
);
CREATE INDEX task_attachments_message ON task_attachments(message_id);
CREATE TABLE chat_attachments (
  id TEXT PRIMARY KEY,
  message_id TEXT NOT NULL REFERENCES chat(id),
  name TEXT NOT NULL CHECK (length(name) BETWEEN 1 AND 100 AND instr(name, '/') = 0 AND substr(name, 1, 1) != '.'),
  type TEXT NOT NULL CHECK (type IN ('image/png','image/jpeg','image/gif','image/webp','application/pdf','text/plain','text/markdown','application/json','text/csv')),
  size INTEGER NOT NULL CHECK (size > 0),
  data BLOB NOT NULL,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  UNIQUE (message_id, name)
);
