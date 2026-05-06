// QFlix Nexus Project Barometer — Cloudflare Worker
// Serves the static frontend (via [assets] binding) and the JSON API backed by D1.
// Writes are gated by Cloudflare Access JWT (CF-Access-Jwt-Assertion) and an email allowlist.

const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const ALLOWED_PRIORITIES = new Set(["P0", "P1", "P2"]);
const ALLOWED_STATUSES = new Set(["Not Started", "In Progress", "Done", "Blocked"]);
const ALLOWED_EPICS = new Set([
  "resman_sonar_sync",
  "ai_phone_attendant",
  "customer_history",
  "audit_review",
  "customer_portal",
  "billing_automation",
  "reporting_engine"
]);

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);

    if (url.pathname.startsWith("/api/")) {
      try {
        return await handleApi(request, env, ctx, url);
      } catch (err) {
        console.error("api error", err);
        return jsonResponse({ error: "internal_error", message: err.message }, 500);
      }
    }

    if (env.ASSETS) {
      return env.ASSETS.fetch(request);
    }
    return new Response("Not found", { status: 404 });
  }
};

async function handleApi(request, env, ctx, url) {
  const method = request.method.toUpperCase();
  const path = url.pathname;

  if (method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "access-control-allow-origin": request.headers.get("origin") || "*",
        "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS",
        "access-control-allow-headers": "content-type, cf-access-jwt-assertion",
        "access-control-allow-credentials": "true"
      }
    });
  }

  if (!env.DB) {
    return jsonResponse({ error: "db_not_bound", message: "D1 binding 'DB' is missing." }, 500);
  }

  // Anonymous read endpoint. Cloudflare Access still gates the domain at the edge.
  if (method === "GET" && path === "/api/state") {
    return jsonResponse(await loadState(env));
  }

  if (method === "GET" && path === "/api/health") {
    return jsonResponse({ ok: true, ts: Date.now() });
  }

  // All remaining routes mutate state — require an authorized identity.
  const identity = await requireWriteAuth(request, env);
  if (!identity.ok) {
    return jsonResponse({ error: identity.error, message: identity.message }, identity.status);
  }
  const actor = identity.email;

  // PATCH /api/tasks/:id
  let m = path.match(/^\/api\/tasks\/([\w-]+)$/);
  if (m && (method === "PATCH" || method === "PUT")) {
    return jsonResponse(await updateTask(env, m[1], await readJson(request), actor));
  }

  // POST /api/tasks  (rarely used; promotion path is the main creator)
  if (method === "POST" && path === "/api/tasks") {
    return jsonResponse(await createTask(env, await readJson(request), actor), 201);
  }

  // POST /api/tasks/reorder  body: { epic, ids: [taskId, ...] }
  if (method === "POST" && path === "/api/tasks/reorder") {
    return jsonResponse(await reorderTasks(env, await readJson(request), actor));
  }

  // POST /api/ideas
  if (method === "POST" && path === "/api/ideas") {
    return jsonResponse(await createIdea(env, await readJson(request), actor), 201);
  }

  // DELETE /api/ideas/:id
  m = path.match(/^\/api\/ideas\/([\w-]+)$/);
  if (m && method === "DELETE") {
    return jsonResponse(await deleteIdea(env, m[1], actor));
  }

  // POST /api/ideas/:id/promote
  m = path.match(/^\/api\/ideas\/([\w-]+)\/promote$/);
  if (m && method === "POST") {
    const body = await readJson(request).catch(() => ({}));
    return jsonResponse(await promoteIdea(env, m[1], body, actor), 201);
  }

  // PUT /api/settings  body: { key: value, ... } (subset of allowed keys)
  if (method === "PUT" && path === "/api/settings") {
    return jsonResponse(await updateSettings(env, await readJson(request), actor));
  }

  // POST /api/seed  re-runs the seed migration. Allowed users only (already enforced).
  if (method === "POST" && path === "/api/seed") {
    return jsonResponse(await reseed(env, actor));
  }

  return jsonResponse({ error: "not_found", message: `No route for ${method} ${path}` }, 404);
}

// ───────────────────────── Auth ─────────────────────────

async function requireWriteAuth(request, env) {
  const allowedEmails = (env.AUTH_ALLOWED_EMAILS || "")
    .split(",")
    .map(s => s.trim().toLowerCase())
    .filter(Boolean);

  if (allowedEmails.length === 0) {
    return { ok: false, status: 500, error: "auth_misconfigured", message: "AUTH_ALLOWED_EMAILS is not set." };
  }

  const jwt = request.headers.get("Cf-Access-Jwt-Assertion") || request.headers.get("cf-access-jwt-assertion");
  if (!jwt) {
    return { ok: false, status: 401, error: "no_access_jwt", message: "Missing Cloudflare Access JWT." };
  }

  const teamDomain = env.AUTH_TEAM_DOMAIN;
  const aud = env.AUTH_AUD;
  if (!teamDomain || !aud) {
    return { ok: false, status: 500, error: "auth_misconfigured", message: "AUTH_TEAM_DOMAIN and AUTH_AUD must be set." };
  }

  const verification = await verifyAccessJwt(jwt, teamDomain, aud);
  if (!verification.ok) {
    return { ok: false, status: 401, error: "invalid_access_jwt", message: verification.message };
  }
  const email = (verification.payload.email || "").toLowerCase();
  if (!email) {
    return { ok: false, status: 401, error: "no_email_claim", message: "Access JWT missing email claim." };
  }
  if (!allowedEmails.includes(email)) {
    return { ok: false, status: 403, error: "email_not_allowed", message: `Email ${email} is not on the allowlist.` };
  }
  return { ok: true, email };
}

// Verify a Cloudflare Access JWT against the team's JWKS. Caches keys per request via the runtime cache.
const JWKS_CACHE = new Map(); // memo across same isolate; small and bounded.

async function verifyAccessJwt(jwt, teamDomain, expectedAud) {
  try {
    const parts = jwt.split(".");
    if (parts.length !== 3) return { ok: false, message: "Malformed JWT." };
    const [h64, p64, s64] = parts;
    const header = JSON.parse(b64urlToUtf8(h64));
    const payload = JSON.parse(b64urlToUtf8(p64));

    const now = Math.floor(Date.now() / 1000);
    if (payload.exp && payload.exp < now) return { ok: false, message: "JWT expired." };
    if (payload.nbf && payload.nbf > now) return { ok: false, message: "JWT not yet valid." };

    const issuerHost = `https://${teamDomain}.cloudflareaccess.com`;
    if (payload.iss && !payload.iss.startsWith(issuerHost)) {
      return { ok: false, message: `Issuer mismatch: ${payload.iss}` };
    }

    const audOk = Array.isArray(payload.aud) ? payload.aud.includes(expectedAud) : payload.aud === expectedAud;
    if (!audOk) return { ok: false, message: "Audience mismatch." };

    const jwks = await getJwks(teamDomain);
    const jwk = jwks.keys.find(k => k.kid === header.kid);
    if (!jwk) return { ok: false, message: "Signing key not found in JWKS." };

    const algo = (header.alg || "RS256").toUpperCase();
    const importAlg = algo === "RS256"
      ? { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }
      : algo === "ES256"
      ? { name: "ECDSA", namedCurve: "P-256" }
      : null;
    const verifyAlg = algo === "RS256"
      ? { name: "RSASSA-PKCS1-v1_5" }
      : algo === "ES256"
      ? { name: "ECDSA", hash: "SHA-256" }
      : null;
    if (!importAlg) return { ok: false, message: `Unsupported alg: ${algo}` };

    const key = await crypto.subtle.importKey("jwk", jwk, importAlg, false, ["verify"]);
    const data = new TextEncoder().encode(`${h64}.${p64}`);
    const sig = b64urlToBytes(s64);
    const ok = await crypto.subtle.verify(verifyAlg, key, sig, data);
    if (!ok) return { ok: false, message: "Signature verification failed." };
    return { ok: true, payload };
  } catch (err) {
    return { ok: false, message: `JWT verification error: ${err.message}` };
  }
}

async function getJwks(teamDomain) {
  const cached = JWKS_CACHE.get(teamDomain);
  if (cached && cached.expires > Date.now()) return cached.value;
  const res = await fetch(`https://${teamDomain}.cloudflareaccess.com/cdn-cgi/access/certs`);
  if (!res.ok) throw new Error(`JWKS fetch failed: ${res.status}`);
  const value = await res.json();
  JWKS_CACHE.set(teamDomain, { value, expires: Date.now() + 5 * 60 * 1000 });
  return value;
}

function b64urlToUtf8(s) {
  return new TextDecoder().decode(b64urlToBytes(s));
}

function b64urlToBytes(s) {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const b64 = (s + pad).replace(/-/g, "+").replace(/_/g, "/");
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

// ───────────────────────── State load ─────────────────────────

async function loadState(env) {
  const [settingsRows, epicsRows, taskRows, ideaRows] = await Promise.all([
    env.DB.prepare("SELECT key, value FROM settings").all(),
    env.DB.prepare("SELECT id, label, short, color, sort_order FROM epics ORDER BY sort_order ASC").all(),
    env.DB.prepare("SELECT id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order, updated_at FROM tasks ORDER BY epic ASC, sort_order ASC").all(),
    env.DB.prepare("SELECT id, title, epic, date, created_at FROM ideas ORDER BY created_at DESC").all()
  ]);

  const settings = {};
  for (const row of settingsRows.results || []) settings[row.key] = row.value;

  return {
    settings,
    epics: (epicsRows.results || []).map(e => ({ id: e.id, label: e.label, short: e.short, color: e.color, sort_order: e.sort_order })),
    tasks: (taskRows.results || []).map(taskRowToJson),
    ideas: (ideaRows.results || []).map(i => ({ id: i.id, title: i.title, epic: i.epic, date: i.date })),
    server_time: Date.now()
  };
}

function taskRowToJson(row) {
  return {
    id: row.id,
    epic: row.epic,
    title: row.title,
    acceptance: row.acceptance,
    effort: Number(row.effort),
    priority: row.priority,
    status: row.status,
    inMvp: !!row.in_mvp,
    sort_order: row.sort_order,
    updated_at: row.updated_at
  };
}

// ───────────────────────── Tasks ─────────────────────────

async function updateTask(env, id, body, actor) {
  if (!body || typeof body !== "object") throw new Error("Invalid body.");
  const allowed = ["title", "acceptance", "effort", "priority", "status", "inMvp", "epic", "sort_order"];
  const sets = [];
  const binds = [];
  for (const field of allowed) {
    if (!(field in body)) continue;
    let value = body[field];
    let column = field === "inMvp" ? "in_mvp" : field;
    if (field === "priority" && !ALLOWED_PRIORITIES.has(value)) throw new Error(`Invalid priority: ${value}`);
    if (field === "status" && !ALLOWED_STATUSES.has(value)) throw new Error(`Invalid status: ${value}`);
    if (field === "epic" && !ALLOWED_EPICS.has(value)) throw new Error(`Invalid epic: ${value}`);
    if (field === "effort") value = Number(value);
    if (field === "inMvp") value = value ? 1 : 0;
    if (field === "sort_order") value = Number(value);
    if (field === "title" || field === "acceptance") value = String(value);
    sets.push(`${column} = ?`);
    binds.push(value);
  }
  if (!sets.length) throw new Error("No updatable fields supplied.");
  sets.push("updated_at = ?");
  binds.push(Date.now());
  binds.push(id);

  const res = await env.DB.prepare(`UPDATE tasks SET ${sets.join(", ")} WHERE id = ?`).bind(...binds).run();
  if (!res.success || (res.meta && res.meta.changes === 0)) {
    const exists = await env.DB.prepare("SELECT id FROM tasks WHERE id = ?").bind(id).first();
    if (!exists) throw new Error(`Task ${id} not found.`);
  }
  await logEvent(env, actor, "task.update", "task", id, body);
  const row = await env.DB.prepare("SELECT id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order, updated_at FROM tasks WHERE id = ?").bind(id).first();
  return { task: taskRowToJson(row) };
}

async function createTask(env, body, actor) {
  if (!body || !body.title || !body.epic) throw new Error("title and epic are required.");
  if (!ALLOWED_EPICS.has(body.epic)) throw new Error(`Invalid epic: ${body.epic}`);
  const id = body.id || `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const epic = body.epic;
  const next = await nextSortOrder(env, epic);
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
  ).bind(
    id,
    epic,
    String(body.title),
    String(body.acceptance || ""),
    Number(body.effort || 1),
    ALLOWED_PRIORITIES.has(body.priority) ? body.priority : "P2",
    ALLOWED_STATUSES.has(body.status) ? body.status : "Not Started",
    body.inMvp ? 1 : 0,
    next,
    now,
    now
  ).run();
  await logEvent(env, actor, "task.create", "task", id, body);
  const row = await env.DB.prepare("SELECT id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order, updated_at FROM tasks WHERE id = ?").bind(id).first();
  return { task: taskRowToJson(row) };
}

async function nextSortOrder(env, epic) {
  const row = await env.DB.prepare("SELECT COALESCE(MAX(sort_order), 0) AS m FROM tasks WHERE epic = ?").bind(epic).first();
  return (row?.m || 0) + 1;
}

async function reorderTasks(env, body, actor) {
  if (!body || !ALLOWED_EPICS.has(body.epic) || !Array.isArray(body.ids)) {
    throw new Error("Body must include { epic, ids: [...] }.");
  }
  const stmts = body.ids.map((id, idx) =>
    env.DB.prepare("UPDATE tasks SET sort_order = ?, updated_at = ? WHERE id = ? AND epic = ?")
      .bind(idx + 1, Date.now(), id, body.epic)
  );
  if (stmts.length) await env.DB.batch(stmts);
  await logEvent(env, actor, "task.reorder", "epic", body.epic, { ids: body.ids });
  return { ok: true, epic: body.epic, count: body.ids.length };
}

// ───────────────────────── Ideas ─────────────────────────

async function createIdea(env, body, actor) {
  if (!body || !body.title || !body.epic) throw new Error("title and epic are required.");
  if (!ALLOWED_EPICS.has(body.epic)) throw new Error(`Invalid epic: ${body.epic}`);
  const id = body.id || `idea-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const date = body.date || isoDate(new Date());
  const now = Date.now();
  await env.DB.prepare(
    `INSERT INTO ideas (id, title, epic, date, created_at) VALUES (?, ?, ?, ?, ?)`
  ).bind(id, String(body.title), body.epic, date, now).run();
  await logEvent(env, actor, "idea.create", "idea", id, body);
  return { idea: { id, title: body.title, epic: body.epic, date } };
}

async function deleteIdea(env, id, actor) {
  const res = await env.DB.prepare("DELETE FROM ideas WHERE id = ?").bind(id).run();
  await logEvent(env, actor, "idea.delete", "idea", id, {});
  return { ok: true, deleted: res.meta?.changes || 0 };
}

async function promoteIdea(env, id, body, actor) {
  const idea = await env.DB.prepare("SELECT id, title, epic FROM ideas WHERE id = ?").bind(id).first();
  if (!idea) throw new Error("Idea not found.");
  const taskId = `new-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`;
  const next = await nextSortOrder(env, idea.epic);
  const now = Date.now();
  const effort = Number(body?.effort || 1);
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO tasks (id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, 'P2', 'Not Started', 0, ?, ?, ?)`
    ).bind(
      taskId,
      idea.epic,
      idea.title,
      "Promoted from Ideas Box. Define acceptance criteria before adding to MVP scope.",
      effort,
      next,
      now,
      now
    ),
    env.DB.prepare("DELETE FROM ideas WHERE id = ?").bind(id)
  ]);
  await logEvent(env, actor, "idea.promote", "idea", id, { taskId, effort });
  const row = await env.DB.prepare("SELECT id, epic, title, acceptance, effort, priority, status, in_mvp, sort_order, updated_at FROM tasks WHERE id = ?").bind(taskId).first();
  return { task: taskRowToJson(row), idea_id: id };
}

// ───────────────────────── Settings ─────────────────────────

const SETTING_KEYS = new Set(["deadline", "capacity_per_week", "default_new_effort", "sprint_length_weeks"]);

async function updateSettings(env, body, actor) {
  if (!body || typeof body !== "object") throw new Error("Body must be an object.");
  const stmts = [];
  const updated = {};
  for (const [k, v] of Object.entries(body)) {
    if (!SETTING_KEYS.has(k)) continue;
    const value = String(v);
    stmts.push(env.DB.prepare(
      `INSERT INTO settings (key, value, updated_at) VALUES (?, ?, ?)
       ON CONFLICT(key) DO UPDATE SET value = excluded.value, updated_at = excluded.updated_at`
    ).bind(k, value, Date.now()));
    updated[k] = value;
  }
  if (!stmts.length) throw new Error("No valid setting keys supplied.");
  await env.DB.batch(stmts);
  await logEvent(env, actor, "settings.update", "settings", null, updated);
  return { settings: updated };
}

async function reseed(env, actor) {
  // Drop tasks/ideas, then expect operator to re-run the seed migration via wrangler.
  // We don't ship migration SQL inside the Worker bundle by default; instead we just clear
  // mutable rows and tell the caller to rerun `npm run db:seed:remote`.
  await env.DB.batch([
    env.DB.prepare("DELETE FROM tasks"),
    env.DB.prepare("DELETE FROM ideas"),
    env.DB.prepare("UPDATE settings SET value = '0', updated_at = ? WHERE key = 'seeded'").bind(Date.now())
  ]);
  await logEvent(env, actor, "seed.reset", "system", null, {});
  return { ok: true, message: "Tasks and ideas cleared. Run `npm run db:seed:remote` to reload seed data." };
}

// ───────────────────────── Helpers ─────────────────────────

async function logEvent(env, actor, action, entity, entityId, payload) {
  try {
    await env.DB.prepare(
      `INSERT INTO events (ts, actor, action, entity, entity_id, payload) VALUES (?, ?, ?, ?, ?, ?)`
    ).bind(Date.now(), actor || null, action, entity || null, entityId || null, JSON.stringify(payload || {})).run();
  } catch (err) {
    console.warn("event log failed", err.message);
  }
}

async function readJson(request) {
  const text = await request.text();
  if (!text) return {};
  try { return JSON.parse(text); }
  catch { throw new Error("Invalid JSON body."); }
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), { status, headers: JSON_HEADERS });
}

function isoDate(date) {
  const d = new Date(date.getTime() - date.getTimezoneOffset() * 60000);
  return d.toISOString().slice(0, 10);
}
