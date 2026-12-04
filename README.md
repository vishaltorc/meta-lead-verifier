# Meta lead verifier · Torc Infotech

Checks every Meta lead-form submission, scrapes the lead's website, scores ICP fit and ranks who to call first. Includes a small CRM (status, call log, next-call reminders, notes). Pulls leads straight from Meta Lead Ads, works with any LLM, and AI agents can drive it over MCP.

## Run

    cp .env.example .env     # fill in what you use; all of it is optional
    node server.mjs          # then open http://localhost:4317

Needs Node 22 or newer. No npm install. Data is saved in `data/`. To try it, import `fixtures/sample-leads.csv` (fictional leads).

Developing on it? Read [DEVELOPING.md](DEVELOPING.md) for the code map, how a lead flows, how to add tools or providers, and the security rules. `npm test` runs the suite.

## Getting leads in

| Way | How |
|---|---|
| Meta sync (pull) | Set `META_ACCESS_TOKEN` and `META_PAGE_ID`. The server pulls new leads from every active lead form every 15 minutes, and the **Sync from Meta** button pulls on demand. Works on localhost. |
| Meta webhook (push) | Set `META_APP_SECRET` and `META_VERIFY_TOKEN`, expose the server over HTTPS (see below), and subscribe your app to the Page's `leadgen` field with callback `https://<host>/meta/webhook`. Leads arrive within seconds. |
| CSV | **Import Meta leads**: drop the export from Leads Center or Ads Manager. UTF-16 and tab-separated files both work. |
| Any system | POST JSON (one lead or an array) to `/api/leads` from Zapier, Make or your own code. |

Leads pulled from Meta carry their Meta lead id, so sync, webhook and CSV never create duplicates of the same lead.

### Meta setup, step by step

1. In [Meta for Developers](https://developers.facebook.com/apps), create a Business app and add the **Webhooks** product.
2. Get a Page access token with `leads_retrieval`, `pages_show_list`, `pages_read_engagement`, `pages_manage_metadata` and `ads_management`. Graph API Explorer works for testing. For production, exchange it for a long-lived token or use a system-user token from Business Settings.
3. In Business Settings → Integrations → **Leads Access**, make sure your app (or the system user) is allowed to read the Page's leads.
4. Put the token and Page id in `.env`, then restart. That's enough for sync.
5. Webhook only: put the app secret and a verify token of your choice in `.env`. In the app's Webhooks settings, pick **Page**, enter the callback URL and the same verify token, then subscribe to `leadgen`. Finally, subscribe the Page to your app:
   `POST https://graph.facebook.com/v27.0/<PAGE_ID>/subscribed_apps?subscribed_fields=leadgen&access_token=<PAGE_TOKEN>`
6. Test with Meta's [Lead Ads Testing Tool](https://developers.facebook.com/tools/lead-ads-testing).

## LLM (optional)

Without an LLM, ICP fit comes from the keyword lists under **ICP and offer**. With one, the model reads the scraped site and writes the score, the reason and the battle card (opener, pain points, objection and reply).

| Provider | Env |
|---|---|
| Anthropic | `ANTHROPIC_API_KEY` (model defaults to `claude-sonnet-5-5`) |
| OpenAI | `OPENAI_API_KEY` + `LLM_MODEL` |
| Google Gemini | `GEMINI_API_KEY` + `LLM_MODEL` |
| OpenRouter | `OPENROUTER_API_KEY` + `LLM_MODEL` |
| Groq | `GROQ_API_KEY` + `LLM_MODEL` |
| Ollama (local) | `LLM_PROVIDER=ollama` + `LLM_MODEL` |
| Any OpenAI-compatible gateway | `LLM_PROVIDER=custom` + `LLM_BASE_URL` + `LLM_API_KEY` + `LLM_MODEL` |

The first key found wins; set `LLM_PROVIDER` to choose when you have several.

## AI agents (MCP and tool API)

Agents can work the pipeline: ask who to call first, read a battle card, log calls, add notes, schedule callbacks, change the ICP and sync Meta.

Tools: `call_queue`, `search_leads`, `get_lead`, `add_leads`, `log_call`, `add_note`, `update_lead`, `verify_lead`, `pipeline_stats`, `get_icp`, `update_icp`, `sync_meta`.

**Claude Desktop, Claude Code, Cursor (local, stdio).** Keep the server running, then add:

```json
{
  "mcpServers": {
    "lead-verifier": {
      "command": "node",
      "args": ["/full/path/to/meta-lead-verifier/mcp.mjs"],
      "env": { "VERIFIER_URL": "http://127.0.0.1:4317", "API_TOKEN": "" }
    }
  }
}
```

Claude Code: `claude mcp add lead-verifier -- node /full/path/to/meta-lead-verifier/mcp.mjs`

**Remote MCP clients:** `POST https://<host>/mcp` with `Authorization: Bearer <API_TOKEN>`.

**Any LLM with function calling:** `GET /api/tools` returns the tools in OpenAI function format. Run one with `POST /api/tools/<name>` and a JSON body of arguments:

    curl -X POST localhost:4317/api/tools/call_queue -H 'Content-Type: application/json' -d '{"limit":5}'

## Exposing it (webhook, remote agents, team use)

By default the server listens on 127.0.0.1 only and accepts requests addressed to localhost. To reach it from outside:

1. Set `API_TOKEN` to a long random string. The server refuses to start on a public interface without one.
2. Put it behind HTTPS, for example `cloudflared tunnel --url http://localhost:4317`, and add the tunnel's hostname to `ALLOWED_HOSTS`.
3. The UI asks for the token once and keeps it in the browser.

`/meta/webhook` is protected by Meta's signature check (`META_APP_SECRET`), not by the token.

## What it checks

- **Genuine or spam:** phone pattern (repeated or sequential digits, Indian mobile prefix), disposable email domains, an MX record on the email domain, fake-looking names and companies, duplicates, whether the website loads, and whether the email domain matches the website.
- **ICP fit:** what we sell and who we sell to, compared with the scraped site and the form answers.
- **Chance to convert:** `conversionOdds()` in `server.mjs` combines ICP fit, genuineness, lead age, job seniority, a work email and a working website. Tune the weights to your pipeline.

Website fetching refuses private, loopback and cloud-metadata addresses, re-checks every redirect, and stops reading after 1.5 MB.

Keyboard: `j` / `k` move through the queue, Cmd+Enter adds a note.
