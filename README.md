# QFlix Nexus Project Barometer

Multi-user, persistent project barometer for **nexus.qflix.info**, served by a single Cloudflare Worker that:

- Hosts the dark-mode QFlix/NOC dashboard as static assets (`public/index.html`).
- Exposes a JSON API (`/api/*`) backed by **Cloudflare D1** (SQLite) for tasks, ideas, settings, and an audit/event log.
- Verifies **Cloudflare Access** JWTs (`Cf-Access-Jwt-Assertion`) on every write and restricts writes to an email allowlist.

The frontend has no `localStorage`, `sessionStorage`, IndexedDB, or cookie-backed persistence — everything lives in D1 so any authorized collaborator on the URL sees the same state. Edits autosave (debounced for free-text fields, immediate for dropdowns/toggles/reorders/idea actions) and the page polls `/api/state` every ~8 seconds to pick up changes from other collaborators.

---

## Repo layout

```
.
├── wrangler.toml                 # Worker config: D1 binding, custom domain, Access vars
├── package.json                  # npm scripts: dev / deploy / migrations / seed
├── migrations/
│   ├── 0001_init.sql             # tables + idempotent epic/seed defaults
│   └── 0002_seed.sql             # full backlog seed (ResMan↔Sonar Sync, AI Phone, etc.)
├── src/
│   └── worker.js                 # Worker: routes, Access JWT verify, D1 queries
├── public/
│   └── index.html                # frontend (single file, wired to /api/*)
└── CNAME                         # legacy GitHub Pages marker (ignored once Worker is live)
```

---

## One-time Cloudflare setup

You need `wrangler` (`npm i -g wrangler` or `npx wrangler`) and to be logged into the Cloudflare account that owns `qflix.info`.

```bash
npm install
npx wrangler login
```

### 1. Create the D1 database

```bash
npx wrangler d1 create qflix-nexus-barometer
```

Copy the printed `database_id` and paste it into `wrangler.toml` under `[[d1_databases]]` → `database_id` (replace `REPLACE_WITH_D1_DATABASE_ID`).

### 2. Apply schema + seed

```bash
# Schema
npx wrangler d1 migrations apply qflix-nexus-barometer --remote

# Seed backlog (epics + tasks + initial ideas). Idempotent — won't clobber existing rows.
npx wrangler d1 execute qflix-nexus-barometer --remote --file=./migrations/0002_seed.sql
```

For local dev:

```bash
npm run db:migrate:local
npm run db:seed:local
```

### 3. Configure Cloudflare Access

The site is already gated by Cloudflare Access (Email OTP) at the edge. To make **server-side write authorization** work, the Worker needs to know the team domain and the application AUD tag.

In the Cloudflare dashboard → **Zero Trust → Access → Applications**, open the application that protects `nexus.qflix.info` and copy:

- **Application Audience (AUD) tag** — paste into `wrangler.toml` → `[vars] AUTH_AUD`.
- **Team domain** — for example, if your Access URL is `https://qflix.cloudflareaccess.com`, then `AUTH_TEAM_DOMAIN = "qflix"`.

Confirm `AUTH_ALLOWED_EMAILS` in `wrangler.toml` lists everyone who should be able to write. Reads do not require this header (the edge already gates the domain), but writes do.

```toml
[vars]
AUTH_TEAM_DOMAIN   = "qflix"
AUTH_AUD           = "abc123…"            # AUD from Access app
AUTH_ALLOWED_EMAILS = "carlos@qflixnow.com,connor@qflixnow.com"
```

> Optional: prefer secrets over plaintext vars by running `npx wrangler secret put AUTH_AUD` and removing the line from `wrangler.toml`.

### 4. Deploy the Worker

```bash
npx wrangler deploy
```

This deploys the Worker and (because of the `[[routes]]` block in `wrangler.toml`) attaches it as a **Custom Domain** on `nexus.qflix.info`. Cloudflare will automatically:

- Detach the existing GitHub Pages CNAME for `nexus.qflix.info` (or you can remove it manually under DNS → Records).
- Create the proxied DNS records pointing the hostname at the Worker.
- Issue/renew TLS for the hostname.

If the route isn't picked up automatically (e.g. the zone is on a different account), do it manually:

1. Cloudflare → **Workers & Pages → qflix-nexus-barometer → Settings → Domains → Add Custom Domain → `nexus.qflix.info`**.
2. DNS → confirm the legacy GitHub Pages records are gone, the new `nexus` record is the orange-cloud Worker route.

---

## Cloudflare Access policy

Keep the existing app on `nexus.qflix.info` with Email OTP and these allowed users:

- `carlos@qflixnow.com`
- `connor@qflixnow.com`

That gates **reads** at the Cloudflare edge. The Worker additionally checks `Cf-Access-Jwt-Assertion` and the email claim before accepting any write. So even if the edge policy were ever loosened, server-side writes still require an authorized identity.

If you want the API specifically to be reachable from outside Access (e.g. for a future programmatic agent), add a **Service Token** Access policy and update the Worker to accept its JWT — out of scope for this drop.

---

## Local development

```bash
# 1. Apply schema + seed against the local D1 simulator
npm run db:migrate:local
npm run db:seed:local

# 2. Run the Worker locally (D1 simulator, asset serving from public/)
npm run dev
```

Local writes will fail with `401 no_access_jwt` because there is no Access in front of localhost. To exercise write paths during local dev, temporarily comment out the `requireWriteAuth` check at the top of `handleApi` in `src/worker.js`. **Do not commit this change.**

A cleaner pattern: add a `--service-token` request header from `curl` and stub `requireWriteAuth` to accept it when `env.ENVIRONMENT === "dev"`. Left as a future enhancement.

---

## API summary

All endpoints return JSON. Writes require `Cf-Access-Jwt-Assertion` from an allowed email.

| Method | Path                              | Purpose |
| ------ | --------------------------------- | ------- |
| GET    | `/api/state`                      | `{ settings, epics, tasks, ideas, server_time }` |
| GET    | `/api/health`                     | liveness check |
| PATCH  | `/api/tasks/:id`                  | update any subset of `{ title, acceptance, effort, priority, status, inMvp, epic, sort_order }` |
| POST   | `/api/tasks`                      | create a task (also used internally on idea promotion) |
| POST   | `/api/tasks/reorder`              | body `{ epic, ids: [taskId, ...] }` — atomic re-rank within an epic |
| POST   | `/api/ideas`                      | body `{ title, epic }` — add an idea |
| DELETE | `/api/ideas/:id`                  | remove an idea |
| POST   | `/api/ideas/:id/promote`          | body `{ effort? }` — promote idea into a backlog task |
| PUT    | `/api/settings`                   | upsert `capacity_per_week`, `default_new_effort`, `sprint_length_weeks`, `deadline` |
| POST   | `/api/seed`                       | clears tasks+ideas. After running, re-seed via `npm run db:seed:remote` |

Validation errors return `400`, missing JWT returns `401 no_access_jwt`, disallowed email returns `403 email_not_allowed`.

Every successful write inserts a row into the `events` table (`actor`, `action`, `entity`, `entity_id`, `payload`) so we have an audit trail.

---

## Frontend behavior

- On load, fetches `/api/state`, hydrates the dashboard, and shows a **save badge** (`Live` / `Saving…` / `Saved` / `Sign in required` / `Offline`).
- **Status, priority, MVP toggle, drag/reorder, add idea, promote idea** save immediately.
- **Title, acceptance criteria, effort** save with a 600ms debounce; flush on blur.
- **Capacity / sprint length / default new effort** save to the `settings` table with a 600ms debounce.
- **Today** date is local-only — it changes the deadline math view, not server state.
- Polling: every 8 seconds, the page re-fetches `/api/state`. It skips the refresh while the user is typing or while a save is in flight to avoid clobbering an unsent edit.

---

## Updating the seed data

Edit `migrations/0002_seed.sql`. Because it uses `INSERT OR IGNORE`, re-running it against an existing DB will only add rows that don't already exist — it won't clobber operator edits. To force a clean re-seed:

```bash
npm run db:reset:remote   # rerun init + seed
```

---

## Troubleshooting

- **`401 no_access_jwt` on every write** → the request didn't carry a Cloudflare Access JWT. Confirm the Access app still gates `nexus.qflix.info` and that the visitor authenticated.
- **`401 invalid_access_jwt: Audience mismatch`** → `AUTH_AUD` in `wrangler.toml` doesn't match the AUD tag on the Access application. Re-copy from the dashboard and `wrangler deploy` again.
- **`500 db_not_bound`** → D1 binding wasn't applied. Re-check `wrangler.toml` `[[d1_databases]]` and that you ran `wrangler deploy` after editing.
- **Frontend shows `Offline`** → the Worker isn't reachable. `npx wrangler tail` to inspect runtime logs.

---

## Original static deployment

The legacy in-memory single-file dashboard previously served on GitHub Pages is preserved at `public/index.html` (now wired to the API). The `CNAME` file at the repo root is left for safety; once the Worker custom domain is active, GitHub Pages is no longer authoritative.
