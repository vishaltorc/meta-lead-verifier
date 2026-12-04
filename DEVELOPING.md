# Developing the lead verifier

Plain Node (22+), ES modules, no dependencies and no build step. Keep it that way unless a dependency removes real work.

## Start

```bash
git clone https://github.com/vishaltorc/meta-lead-verifier.git
cd meta-lead-verifier
cp .env.example .env      # all optional; leave empty to run offline
npm run dev               # restarts on file changes → http://localhost:4317
npm test                  # 24 tests, ~5 s, no network or keys needed
```

To see it work, open the UI, click **Import Meta leads** and drop `fixtures/sample-leads.csv`. Every name, phone number (US 555-01xx) and email (`example.*`) in `fixtures/` is fictional. Keep it that way, because the repo is public.

## Where things live

| File | What it does |
|---|---|
| `server.mjs` | HTTP routes, auth and CSRF gate, lead storage, the verify pipeline, `conversionOdds()`, ranking, Meta sync loop |
| `index.html` | The whole UI: call queue, battle card, CRM controls, CSV import. Vanilla JS; talks only to `/api/*` |
| `lib/net.mjs` | `safeFetch()`: the only way to fetch a URL that came from a lead (SSRF guard, pinned DNS, deadline, byte cap) |
| `lib/llm.mjs` | `llmJson()` for any provider; Anthropic natively, everything else through OpenAI-compatible `/chat/completions` |
| `lib/meta.mjs` | Graph API: list forms, pull leads, fetch one lead, webhook handshake and signature |
| `lib/tools.mjs` | Agent tools (one list) plus the MCP JSON-RPC handler and OpenAI function format |
| `lib/env.mjs` | Loads `.env` before anything else reads `process.env` |
| `mcp.mjs` | stdio MCP bridge that forwards to `/mcp` |
| `fixtures/` | Fictional sample CSV, a Graph lead, a webhook payload |
| `tests/` | `node:test` suites; `tests/server.test.mjs` boots the real server on a free port with a temp `DATA_DIR` |
| `data/` | Runtime storage (`leads.json`, `settings.json`). Git-ignored. Holds real customer data, so never commit it |

## How a lead flows

1. **In:** CSV import, `POST /api/leads`, the `add_leads` tool, Meta sync (`pullLeads`) or the Meta webhook (`fetchLead`).
2. **`addLeads()`** normalises any field names (`FIELD_MAP`), skips Meta ids it has already seen, stores the lead and queues it.
3. **`verify()`** runs in a pool of 4:
   - phone, email and MX checks; fake-name and duplicate checks
   - finds a website: form field, then work-email domain, then Firecrawl search
   - scrapes it with Firecrawl, or `safeFetch` as a fallback
   - ICP from the LLM, or from the keyword lists when no LLM is set
   - genuine score, verdict and `conversionOdds()`
4. **Ranking** (`ranked()` on the server, mirrored in `index.html`): overdue callbacks, then open leads by odds, then callbacks booked for later, then Won/Lost.
5. **CRM changes** all go through `patchLead()`, so the UI and agent tools behave the same.

### A lead record

```js
{ id, metaId?, name, email, phone, company, website, title, city, campaign, created, answers: {},
  state: 'queued'|'verifying'|'done'|'error', verdict: 'Genuine'|'Suspect'|'Spam', genuine: 0-100, odds: 0-95,
  icp: { icp_score, industry, what_they_do, icp_reason, opener, pain_points[], objection, objection_reply, ai },
  checks: { flags[], good[], ... }, site: { url, ok, title, description, via },
  status: 'New'|'Attempted'|'Connected'|'Qualified'|'Proposal'|'Won'|'Lost', nextCall, notes[], calls[] }
```

Storage is one JSON file. That's fine for thousands of leads and one team. If you outgrow it, swap `load()`, `save()` and the `leads` array for SQLite or Postgres. Nothing else reads the file.

## Common changes

- **Tune who gets called first:** `conversionOdds()` in `server.mjs`. Every weight there is a business guess; adjust it against real close data.
- **Add a spam check:** push a string to `flags` (bad) or `good` (corroborating) inside `verify()`. Each flag costs 18 points and each good signal adds 6.
- **Add an agent tool:** add an entry to the array in `lib/tools.mjs` with `name`, `description`, `inputSchema` and `run`. It appears in MCP, `/api/tools` and the stdio bridge automatically. Use `ctx.patch()` for writes.
- **Add an LLM provider:** if it speaks OpenAI `/chat/completions`, add one line to `PROVIDERS` in `lib/llm.mjs`. Otherwise add a branch in `llmText()`.
- **Change the default ICP or offer:** `DEFAULT_SETTINGS` in `server.mjs` (users can also edit it in the UI).
- **New Meta lead fields:** request them in `LEAD_FIELDS` (`lib/meta.mjs`), then map them in `leadToRow()` or `FIELD_MAP`.

## Security rules (tests enforce most of these)

- **Never `fetch()` a URL that came from a lead or a scraped page.** Use `safeFetch()` or call `assertPublicUrl()` first. Lead forms are attacker-controlled.
- **Every write goes through the gate in the request handler:** exact `application/json`, no cross-site `Origin` or `Sec-Fetch-Site`. Don't add routes before it.
- **The server binds to 127.0.0.1 and refuses a public `HOST` without `API_TOKEN`.** Keep both.
- **`/meta/webhook` is authenticated by Meta's HMAC signature.** Don't process a body before `validSignature()` passes.
- **Lead text and scraped pages go to the LLM as data.** The prompt says so. Never let model output choose URLs to fetch or tools to run.
- **Escape everything you render in `index.html` with `esc()`.** Lead fields are untrusted.
- **No real people in `fixtures/`, tests or screenshots.**

## Tests

- `npm test` runs offline. LLM and Graph calls are mocked; the server suite uses real HTTP on localhost.
- `npm run test:network` also fetches example.org through `safeFetch`.
- CI (`.github/workflows/ci.yml`) runs `npm run check` and `npm test` on Node 22 and 24 for every push and pull request.

Work on a branch, open a pull request, and keep CI green.
