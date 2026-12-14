# Backend architecture

This document describes the backend that turns WhatsApp realtor group chats into searchable property cards. The portal UI is a separate app and is not covered here. It talks to this API over HTTP and Socket.IO.

Two Node processes do the work. Postgres is the source of truth. OpenAI is the only model on the live normalize path.

```
Portal
  │  JWT + Socket.IO (QR, scrape status, new messages)
  ▼
Express API  (server.js, default :3000, also :8000 for old dashboard paths)
  │                         │
  │ HTTP (127.0.0.1)        │ in-process, every 20 minutes
  ▼                         ▼
whatsapp-web.js worker      OpenAI gpt-4o-mini
  Chromium, one session     extract → phase fill → normalized_messages
  per portal user
  │
  ▼
WhatsApp (linked device)
```

| Process | Entry | Role |
|---|---|---|
| API | `server.js` | Auth, billing, QR, ingest, search, favourites, complaints. Starts the AI worker inside the same process. |
| WhatsApp worker | `whatsapp-web-worker/src/index.js` | One Chromium session per user via `whatsapp-web.js`. Live messages plus scheduled catch-up. |
| Postgres | `DATABASE_URL` | Users, chats, raw messages, listings, jobs, billing. Schema is created on API boot in `db.js`. |

The API binds the public port. The worker HTTP server binds `127.0.0.1` only. The API reaches it through `WORKER_BASE_URL` (code default port `4100`, so it can sit where an older Baileys worker used to listen). Comments in the API still say “Baileys”; the session routes the API calls (`/sessions/:userId/start`, `/stop`, `/fresh-qr`) are implemented by this web worker.

---

## 1. Tenancy

Every chat, message, listing, QR, and subscription row is scoped by `users.id`.

`userMiddleware.extractUserId` runs on every request and sets `req.userId` from, in order:

1. A valid JWT (`Authorization: Bearer`).
2. `x-user-id`.
3. Body `userId` / `user_id`.
4. Query `userId` / `user_id`.

There is no anonymous fallback to user 1. The worker identifies itself with `x-user-id`, `x-force-user-id: 1`, `x-wa-worker: 1`, and `x-wa-web: 1`. Ingest then uses that id as the tenant.

User 1 is the seeded admin (`default_admin@whatsapp.com`). The worker never starts a session for that id (`skipAdminUserId`).

A portal user can bind one WhatsApp account (`users.bound_whatsapp_jid` / `bound_whatsapp_phone`). Linking a different number is rejected when the accounts do not match.

---

## 2. Linking WhatsApp

```
Portal joins Socket.IO room user_{id}
        │
        ▼
API claimLinkSession(userId)          whatsapp_link_sessions.status = waiting | linked
        │
        ▼
API POST {WORKER_BASE_URL}/sessions/{id}/start     (x-api-key)
        │
        ▼
Worker starts Chromium + whatsapp-web.js LocalAuth
        │
        ├─ qr event  → POST /api/qr  → Socket.IO new_qr to that room only
        │
        └─ ready     → POST /api/qr/status (disappeared) + WhatsApp JID
                       refresh monitored chats, start health + backfill
```

The worker also polls `GET /api/qr/sessions?worker=1` every `CLAIM_POLL_MS` (8s) and starts any `waiting` or `linked` user it is allowed to run. On boot it restores any `sessions/user_{id}` folder that already has auth files. A session that is not ready and has produced no QR for `QR_STALL_MS` (90s) is restarted. Saved auth is kept. `POST /sessions/{id}/fresh-qr` is the exception: it stops, deletes the auth folder, resets the claim to `waiting`, and starts again.

Capacity is `MAX_LIVE_SESSIONS` (default 8). `WEB_USER_IDS` restricts which portal users this process will run. Empty, `*`, or `all` means every claim except the admin.

Session files live under `SESSIONS_DIR/user_{id}` with LocalAuth client id `portal_{id}`. Chromium runs headless. A stuck Chrome for that profile is killed by matching `/proc` cmdline to `user_{id}/session-portal_{id}`; other users’ browsers are left alone.

Optional `PROXY_URL` is a single sticky proxy (`http://user:pass@host:port`). The worker passes `--proxy-server` and authenticates the page. A rotating proxy is the wrong setting: WhatsApp treats IP churn as a ban risk.

Each ready session polls `GET /api/scraped-chats/monitored` every `MONITORED_POLL_MS` (30s) and keeps an in-memory map of chats with `is_monitored = true`. Live traffic from any other chat is dropped.

---

## 3. Scraping

### Live

`whatsapp-web.js` emits `message`, and `message_create` for messages the linked account sent. `messageMapper.mapMessage` keeps a row only when:

- the chat is monitored,
- there is a WhatsApp message id (`wa_key_id`),
- the timestamp is a real Unix epoch,
- the body is not junk (greetings, “ok”, emoji-only, system notices — `messageFilter.js`).

The worker posts one message at a time to `POST /api/scraped-chats/messages`.

### Catch-up

Two crons walk every live session:

| Cron | Default | What it does |
|---|---|---|
| `BACKFILL_CRON` | `5 * * * *` | `runReconcile('cron-backfill')` |
| `RECONCILE_CRON` | `*/15 * * * *` | `runReconcile('cron-reconcile')` |

`runBackfill` is the same function. After `ready`, the first pass is delayed 20 seconds so WhatsApp Web can finish loading.

Reconcile, per monitored chat:

1. `chat.fetchMessages({ limit })` — cap is `min(BACKFILL_FETCH_LIMIT, 800)`.
2. Keep messages newer than `BACKFILL_HOURS` (code default 24; the worker `.env.example` still says 6).
3. `GET /api/scraped-chats/wa-keys` returns ids already stored for that chat since the window start.
4. Map and filter the missing ones, then `POST` them in slices of 40.

`POST /backfill` and `POST /sessions/{id}/backfill` run the same pass by hand. `count-raw` and `diagnose-drop` compare the WhatsApp store with what the filter would drop; they do not insert.

### Health

Every 60 seconds the session probes the Puppeteer page (`page.evaluate`) and `POST /api/qr/scrape-health`. The API stores that in `whatsapp_scrape_health`. A dead page schedules a restart of that session only.

`scrapeWatch.js` runs inside the API every 5 minutes. For users who have at least one monitored chat it classifies:

- `worker_down` — no heartbeat for `SCRAPE_HEARTBEAT_STALE_MIN` (5).
- `not_linked` — heartbeat is fresh but the worker reports offline / auth failure.
- `not_saving` — linked, but nothing saved for `SCRAPE_STALL_HOURS` (3). Overnight 23:00–08:00 PKT this case stays quiet so an idle group is not treated as a dead worker.

Connection status exposed to the portal (`GET /api/qr/connection-status`) treats a heartbeat older than 90 seconds as scrape-broken even if the link row still says `linked`.

---

## 4. Ingest

`POST /api/scraped-chats/messages` is the only write path for raw text. The worker, and any older client that still posts the same shape, both land here.

1. Resolve the tenant. Reject with 402 when that user has no paid access (admins skip this). A billing lookup error is logged and ingest continues.
2. `findOrCreateCanonicalChat` maps the posted JID or name onto `whatsapp_chats` for that user. System-notification payloads are ignored.
3. Drop empty bodies and the same junk list the worker uses.
4. In one transaction, lock the chat row and dedupe:

| Rule | Result |
|---|---|
| Same `wa_key_id` already in this chat | Skip |
| Same full content fingerprint for this user, any chat | Skip, and record the key in `whatsapp_seen_wa_keys` so reconcile does not post it again |
| Same body, different footer (new agent / phone) | Insert |

The fingerprint helpers live in `contentFingerprint.js`. Full fingerprint includes the footer. Body fingerprint does not. Recent rows for the chat (last ~20,000 ids) are loaded into memory for the comparison; full fingerprints in the incoming batch are also checked against the whole user.

5. Insert into `whatsapp_messages`. Uniqueness is `(user_id, chat_jid, sender, timestamp, message)`.
6. `seqHelper` assigns `seq_in_chat` labels. The first monitored chat for a user is `a-1`, `a-2`, …; the next chat is `b-1`, and so on. The letter is sticky on `whatsapp_chats.monitor_letter`.
7. Bump `whatsapp_chats.last_scraped_at`.
8. Socket.IO `messages_updated` to `user_{id}`.
9. `queueNormalizeJob(userId)`. If the job is already queued, running, or paused, nothing else happens. A new queue calls `wakePipeline`. That wake does not start an OpenAI call early; the normalizer still waits for its interval (section 5). A `paused` job is left paused so a scrape burst cannot resume a quota or auth stop.

`POST /api/scraped-chats/monitor` is how a chat becomes eligible for scrape and for product use. `POST /api/scraped-chats/pause-scraping` stamps a pause on monitored chats.

---

## 5. Normalization

The live path is extract-v2. `useExtractV2()` is hard-coded `true`. Gemini, Together, local NER, and the geocode cascade are still in the tree (`ai/geminiClient.js`, `ai/llmClient.js`, `ai/localNer.js`, `ai/geocodeClient.js`) and are not called by this path. `LLM_PROVIDERS` in the extractor is `['openai']`.

### Schedule

`startPipelineWorker()` runs at API boot unless `AI_PIPELINE=off`. The loop in `ai/pipelineWorker.js` sleeps `NORMALIZE_INTERVAL_MS` (default 20 minutes, minimum 1 minute) and then calls `processUnnormalizedMessages({ intervalBatch: true })`.

One hit drains every pending message above the cutoff, for every user who is not paused. It does not wait until a batch of 50 is full.

Pending means: `whatsapp_messages` with a non-empty body, no `normalized_messages` row yet, timestamp on or after `NORMALIZE_NOT_BEFORE` (default `2026-11-25T00:00:00+05:00`), and optionally `id > NORMALIZE_AFTER_ID`.

### One OpenAI call

`ai/normalizer.js` walks pending rows and drops work that does not need a model:

- Same body and same footer already normalized for that user: copy is not re-sent; the message is closed so it leaves the queue.
- No place and no phase in the text: a stub row is saved (`provider: scrap-skip`) and OpenAI is not called.
- A duplicate of a body already extracted for another user can be copied (`copyCrossUserExtraction`) instead of paying again.

What remains is claimed in `normalize_claims` (model name `extract-v2`, stale leases released via `CLAIM_STALE_SECONDS`) and sent by `ai/extract/extractor.js`.

- Model: `OPENAI_MODEL` or `EXTRACT_MODEL`, default `gpt-4o-mini`.
- Chunk size: `NORMALIZE_AI_BATCH` is 50. For `gpt-4o-mini` the interval path caps a call at 12 so the JSON reply can name every id.
- System prompt: `ai/normalizePrompt.js`, sent as structured output (`ai/extract/schema.js`). The prompt text is kept stable so provider prompt caching can hit.
- Each block in the user message carries the `whatsapp_messages.id`. The model must copy that id back. A reply that omits an id is retried once in the same hit. A second miss is recorded in `normalize_fail_batches` and stays pending for the next interval (`keepOnFailure`).
- A failed HTTP call retries once. Auth (`401`/`403`) or a quota streak pauses `normalize_jobs` for that user. Scrape will not un-pause it.

Each call is counted in `openai_api_counter` and `openai_api_hits` (`ai/extract/openaiHitCounter.js`).

### From JSON to rows

`buildRows` turns one extraction into one or more `normalized_messages` rows. A WhatsApp blob with several offers becomes several rows (`listing_index`, `listing_excerpt`). `listing_kind` separates inventory offers from buyer requirements (`ai/extract/listingKind.js`). Requirement wording is decided from the excerpt, not from the model’s label alone.

`persistExtraction` then, in order:

1. `correctSplitListingPhases` — if one message was split, keep phase consistent across the parts (`ai/googlePhaseMap.js`).
2. `applyKnownAreaPhase` and `phaseFromEarlierListings` — a commercial whose phase is already known (Rahat, Bukhari, …) is not left to the model (`phaseTerritory.js`).
3. `fillMissingPhases` — only when the message did not state a phase. Google Places may fill one. It does not override a phase written in the WhatsApp text.
4. `fillBtkNamedPrecincts` — Bahria Town Karachi precinct names (`ai/btkPrecincts.js`, `data/btkKarachiPrecincts.json`).
5. `resolveMultiPhaseRows` and `geocodeUnpinned` — a place that exists in more than one DHA phase is reduced to one phase using the polygon pin, a known area, or an earlier saved listing.
6. `saveMessageRows` (`ai/extract/persist.js`) deletes that message’s previous normalized rows and inserts the new ones in a transaction. A user-set status (`SOLD`, `HOLD`, …) and the original `created_at` are copied back by `listing_index`, so “newest” order and manual status survive a re-run. A row whose content fingerprint already exists on another message is skipped. If every row is skipped, a stub is written so the message is not queued again.

`normalized_messages` is the search table. Important columns: `is_property`, `purpose`, `property_type`, `property_sub_type`, `city`, `area`, `vicinity`, `phase`, `phase_max`, `phase_marks`, `size` / `size_value` / `size_unit`, `price` / `price_value`, `place_tags`, `listing_kind`, `listing_excerpt`, `content_fingerprint`, `search_text`, `property_status`, `geo_lat` / `geo_lng`. `search_text` is maintained by a Postgres trigger (`set_nm_search_text`) so location search does not concatenate those fields on every query.

Embeddings (`ai/embeddings.js`, Ollama `nomic-embed-text`) are not part of the 20-minute loop. The older per-job path can embed after a job, and it skips that step when `EMBEDDING_BASE_URL` points at localhost.

### Job row vs the loop

`normalize_jobs` is one row per user: `queued`, `running`, `paused`, `completed`, `failed`. Ingest and `POST /api/normalize/trigger` upsert it. The loop’s actual gate is “paused or not”, plus “does this message already have a normalized row”. `GET /api/normalize/status` reports counts and the job row for the logged-in user.

`POST /api/normalize/trigger` is the manual queue. It does not call OpenAI itself.

---

## 6. Location model

Search quality depends on phase and place, so those are computed after the model and again at query time.

| Piece | File | Used for |
|---|---|---|
| DHA phase polygons | `data/dhaPhasePolygons.geojson`, `phaseTerritory.js` | Point-in-ring when the message does not name a phase. Phase 7 Extension is searched as phase 7. Known pins (Ittehad, Rahat, Bukhari, …) are checked against the rings. |
| Google phase cache | `google_phase_places`, `google_phase_area_sets`, `ai/googlePhaseMap.js` | Fill a missing phase. Confirm which area names belong to a phase the user typed. |
| DHA / locality gazetteer | `data/dhaKarachiRegions.json`, `place_regions`, `pakistanLocalities.js` | Parent → children (Phase 6 → Rahat, Bukhari, …). Typo fix and khayaban expansion. Seeded at boot; DB seed replaces children rather than merging stale ones. |
| BTK precincts | `data/btkKarachiPrecincts.json`, `ai/btkPrecincts.js` | Bahria Town Karachi precinct names on the listing and in search. |
| Smart query parser | `smartLocationSearch.js` | Turns “Phase 5”, “DHA”, “Bukhari”, “Bahria precinct 10” into a SQL mode: parent expand, exact locality, society guard so Bahria and DHA do not bleed into each other. |

`GET /api/places/suggest` autocompletes from the user’s own inventory under the active filters, not from a global place list.

---

## 7. Search

All property search goes through `runPropertySearch` in `server.js`.

| Route | Handler |
|---|---|
| `GET`/`POST /api/properties`, `/api/properties/filter` | `handlePropertyFilter` |
| `GET`/`POST /api/dashboard-search` | `handleDashboardSearch` |
| `/ml-api/api/dashboard-search`, `/ml-api/dashboard-search` | same handler, old portal paths |

The process also listens on `ML_COMPAT_PORT` (default `8000`) with the same Express app, so an old client that called a Python ML host on 8000 still hits this search.

SQL (`buildPropertySearchWhere`) filters `user_id`, `is_property`, purpose, city, type, subtype, status, and location. Location SQL is built by `smartLocationSearch` plus phase-polygon and Google area helpers. Requirements are excluded from inventory results via `listingKind` SQL.

Price and area ranges are applied in JavaScript after the SQL page (`propertyHelper.filterAndSortProperties`): parse price to PKR, parse area (Marla pivot: 1 Marla = 25 sq yd = 225 sq ft), drop noise cards, dedupe same-body rows, then sort. The SQL read oversamples so the JS pass still has enough rows after those drops. `totalMatched` for a price or area filter is the post-filter count.

`GET /api/properties/statuses` returns the allowed card statuses. `PATCH /api/properties/:id/status` writes `property_status` on that user’s listing.

Favourites (`property_favourites`) and comments (`property_comments`) are private to the portal user who created them. They are attached onto search cards; they are not shared across tenants.

---

## 8. Auth and billing

Login is `POST /api/auth/login` (bcrypt password, JWT). `authenticateToken` verifies the JWT and then `requirePaidAccess`.

| Role | Access |
|---|---|
| `admin` | Always allowed. Subscription row is `complimentary`. |
| Everyone else | `subscriptions.status = active` inside `current_period_end`, or inside the 5-day renewal grace after a paid month. A brand-new unpaid user has no grace. |

Plan amount is PKR 7000 per month (`billing.js`). Checkout and webhooks go through Safepay (`safepayClient.js`, `@sfpy/node-sdk`): `POST /api/billing/checkout`, `POST /api/billing/confirm`, `POST /api/billing/webhook`. Admins can set a user’s billing with `POST /api/users/:id/billing`.

Paths that stay open while unpaid: login, logout, reset password, and the billing routes themselves. Ingest of new messages is also rejected with 402 when the tenant has no access.

Every 6 hours the API refreshes locks (and emails newly locked users) and deletes chats older than the 6-month retention window (`billing.purgeOldChats`). Retention is counted in Asia/Karachi calendar months.

---

## 9. Realtime

Socket.IO is mounted on the API HTTP server. CORS is open. Clients join `user_{id}` with `join_user_room`. Events for one tenant are emitted to that room.

| Event | Direction | Meaning |
|---|---|---|
| `join_user_room` | portal → API | Join room, claim link session, start worker if waiting or linked |
| `new_qr` / `qr_updated` | API → portal | Pairing string to render. The worker posts the raw QR text, not a PNG. |
| `qr_disappeared` / `qr_cleared` | API → portal | Session linked or QR gone |
| `link_session_claimed` | API → portal | Claim row |
| `whatsapp_connection_status` | API → portal | Linked, JID, bound phone |
| `messages_updated` | API → portal | Ingest added rows for one chat |

---

## 10. Data model

Created and migrated in `db.initializeDb()` under a Postgres advisory lock so two boots do not race DDL.

| Table | One row is |
|---|---|
| `users` | A portal account. Role, password hash, bound WhatsApp. |
| `subscriptions`, `payments` | Billing state and Safepay receipts. |
| `whatsapp_link_sessions` | `waiting` or `linked` for a user, plus the linked JID. |
| `qr_codes` | QR payloads posted by the worker, for the portal to poll if the socket missed one. |
| `whatsapp_chats` | A chat for one user. `is_monitored`, `monitor_letter`, `last_scraped_at`. Unique `(user_id, jid)`. |
| `whatsapp_messages` | Raw body. `wa_key_id`, `content_fingerprint`, `sender_phone`, `seq_in_chat`, `from_me`. |
| `whatsapp_seen_wa_keys` | Keys skipped as content duplicates, so reconcile stops re-posting them. |
| `whatsapp_scrape_health` | Last worker heartbeat and last inbound time per user. |
| `normalized_messages` | One listing (or a non-property stub) extracted from one message. |
| `normalize_jobs` | Per-user queue / pause flag. |
| `normalize_claims` | Short lease on a message while OpenAI is in flight. |
| `normalize_batch_state` | When the current interval window opened. |
| `normalize_fail_batches` | Batch HTTP errors and ids the model omitted. |
| `place_regions` | Parent place → child names. |
| `google_phase_places`, `google_phase_area_sets` | Cached Google phase answers. |
| `property_favourites`, `property_comments` | Private to one portal user. |
| `openai_api_counter`, `openai_api_hits` | Spend accounting. |
| `complaints` | Portal complaints and their status. |
| `trash` | Rows moved aside by the duplicate-purge script before delete. |

`pg_trgm` indexes on `area`, `vicinity`, `city`, and `search_text` back fuzzy location search. `place_tags` is a GIN array index.

---

## 11. HTTP surface

Auth routes that need a JWT say so. Worker routes trust `x-user-id` from the local worker.

**Account.** `POST /api/auth/login`, `POST /api/auth/logout`, `POST /api/auth/reset-password`, `POST /api/auth/admin/signup`. Admin user CRUD: `GET/POST /api/users`, `GET/DELETE /api/users/:id`, `GET /api/admin/usage`.

**Billing.** `GET /api/billing/me`, `POST /api/billing/checkout`, `POST /api/billing/confirm`, `POST /api/billing/webhook`, `POST /api/users/:id/billing`.

**Link.** `POST /api/qr`, `POST /api/qr/claim`, `POST /api/qr/release`, `POST /api/qr/status`, `POST /api/qr/reset-waiting`, `GET /api/qr/latest`, `GET /api/qr/active-session`, `GET /api/qr/sessions`, `GET /api/qr/connection-status`, `POST /api/qr/scrape-health`.

**Chats.** `POST /api/scraped-chats/messages`, `GET /api/scraped-chats/messages`, `GET /api/scraped-chats`, `GET /api/scraped-chats/stats`, `GET /api/scraped-chats/monitored`, `GET /api/scraped-chats/wa-keys`, `POST /api/scraped-chats/monitor`, `POST /api/scraped-chats/pause-scraping`, `POST /api/scraped-chats/contacts`, `POST|DELETE /api/scraped-chats/delete`, `GET /api/realtors`.

**Listings.** Property filter and dashboard search (section 7), `GET /api/places/suggest`, property status, favourites, comments.

**Normalize.** `GET /api/normalize/status`, `POST /api/normalize/trigger`, normalize-failure list and assign.

**Other.** `POST/GET /api/complaints`, `PATCH /api/complaints/:id/status`, `GET /api/ml/dataset`, `GET /health`, `GET /`.

Worker HTTP (loopback, `x-api-key` = `WORKER_API_KEY`): `GET /health`, `GET /sessions`, `GET /sessions/:id`, `POST /sessions/:id/start|stop|fresh-qr|backfill|reconcile|count-raw|diagnose-drop`, `POST /backfill`.

`GET /health` on the API checks Postgres and reports pipeline mode, whether the in-process worker started, and whether `WORKER_BASE_URL` is set.

---

## 12. Boot and background work

On API start:

1. `db.initializeDb()` and sequence-label migration.
2. `phaseTerritory.ensurePhaseStore` (PostGIS polygon store when the database can create it; search still works from the GeoJSON file if that step is skipped).
3. Load locality names already present on listings into `pakistanLocalities` (refreshed every 30 minutes).
4. Billing lock + retention, first run after 15 seconds, then every 6 hours.
5. Scrape-health watch, first run after 20 seconds, then every 5 minutes.
6. Start the normalize loop.
7. Listen on `PORT` (3000) and `ML_COMPAT_PORT` (8000).

The worker, separately: restore sessions from disk, start the claim poll, schedule both crons, listen on `127.0.0.1`. `SIGINT` / `SIGTERM` destroys each Chromium client. The API’s normalize loop re-queues an in-flight job on the same signals and exits the loop.

Postgres pool size defaults to 4 (`DB_POOL_MAX`) because the hosted pooler (Supabase transaction mode) fails when too many clients check out. DNS is forced to IPv4 (`ipv4first`) for hosts that have no working IPv6.

`scripts/` is operational tooling (backfill, re-normalize, duplicate purge, search probes). Those scripts are not on the request path. `scripts/cron_purge_duplicates.sh` moves duplicate listings into `trash` before deleting them.

---

## 13. Configuration

API (`.env.example`):

| Variable | Effect |
|---|---|
| `PORT`, `DATABASE_URL`, `JWT_SECRET` | Process, database, tokens |
| `WORKER_BASE_URL`, `WORKER_API_KEY` | How the API starts and stops sessions |
| `AI_PIPELINE` | `local` (default), `remote` (legacy `AI_BOT_URL`), `off` |
| `OPENAI_API_KEY`, `OPENAI_MODEL` | Required for `local`. Default model `gpt-4o-mini` |
| `NORMALIZE_INTERVAL_MS` | Default 20 minutes |
| `NORMALIZE_NOT_BEFORE` | Messages older than this are never sent to OpenAI |
| `NORMALIZE_AFTER_ID` | Optional id floor |
| `GOOGLE_MAPS_API_KEY` | Optional fill when the message left phase empty |
| `SAFEPAY_*`, `FRONTEND_URL` | Checkout and webhook |
| `DB_POOL_MAX` | Default 4 |

Worker (`whatsapp-web-worker/src/config.js`; `.env.example` in that folder is older than these defaults):

| Variable | Code default |
|---|---|
| `BACKEND_API_URL` | `http://127.0.0.1:3000` |
| `WEB_USER_IDS` | empty = all users except admin |
| `PORT` or `WORKER_PORT` | `4100` |
| `SESSIONS_DIR` | `./sessions` |
| `BACKFILL_HOURS` | `24` |
| `BACKFILL_FETCH_LIMIT` | `2500`, then capped at 800 per chat |
| `BACKFILL_CRON` | `5 * * * *` |
| `RECONCILE_CRON` | `*/15 * * * *` |
| `MAX_LIVE_SESSIONS` | `8` |
| `PROXY_URL` | unset |
| `PUPPETEER_EXECUTABLE_PATH` | Puppeteer’s own Chromium |

---

## 14. Where to read the code

| Concern | Files |
|---|---|
| HTTP API, search, sockets, boot | `server.js` |
| Schema | `db.js` |
| JWT and paywall | `middleware.js`, `userMiddleware.js`, `billing.js`, `safepayClient.js` |
| Ingest helpers | `contactHelper.js`, `contentFingerprint.js`, `seqHelper.js` |
| Worker process | `whatsapp-web-worker/src/index.js`, `webSession.js`, `backendClient.js`, `messageMapper.js`, `messageFilter.js` |
| Normalize loop | `ai/pipelineWorker.js`, `ai/normalizer.js`, `normalizeHelper.js` |
| Model call and row shape | `ai/extract/extractor.js`, `ai/extract/schema.js`, `ai/extract/persist.js`, `ai/normalizePrompt.js` |
| Phase and place | `phaseTerritory.js`, `smartLocationSearch.js`, `ai/googlePhaseMap.js`, `ai/btkPrecincts.js`, `pakistanLocalities.js` |
| Search post-filter | `propertyHelper.js` |
| Scrape alerts | `scrapeWatch.js` |
| Offer vs requirement | `ai/extract/listingKind.js` |

`docs/TECHNICAL_REVIEW_BRIEF.md` describes an older cascade (Gemini, then Together, then local NER) and a Baileys worker. The running design is this file: `whatsapp-web.js` plus one OpenAI extract per batch.
