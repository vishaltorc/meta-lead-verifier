# Meta lead verifier · Torc Infotech

Checks every Meta lead-form submission, scrapes the lead's website, scores ICP fit and ranks who to call first. Includes a small CRM (status, call log, next-call reminders, notes).

## Run

    node server.mjs        # then open http://localhost:4317

No npm install needed. Data is saved in `data/`.

Optional environment keys:
- `FIRECRAWL_API_KEY`: better scraping, and finds a website from the company name when the form has none. Without it, the tool fetches pages directly.
- `ANTHROPIC_API_KEY`: Claude reads the scraped site and writes the ICP score, the reason and the battle card (opener, pains, objection). Without it, ICP fit comes from the keyword lists.

## Getting leads in

- **CSV:** Import Meta leads → drop the export from Leads Center or Ads Manager. UTF-16 and tab-separated files both work.
- **Live:** POST JSON (one lead or an array) to `/api/leads` from Zapier, Make or a Meta webhook relay. Meta field names like `full_name` and `phone_number` are mapped automatically, and custom questions are kept.

## What it checks

- Genuine or spam: phone pattern (repeated or sequential digits, Indian mobile prefix), disposable email domains, an MX record on the email domain, fake-looking names and companies, duplicates, whether the website loads, and whether the email domain matches the website.
- ICP fit: what we sell and who we sell to (edit under "ICP and offer"), compared with the scraped site and the form answers.
- Chance to convert: `conversionOdds()` in `server.mjs` combines ICP fit, genuineness, lead age, job seniority, a work email and a working website.

Keyboard: `j` / `k` move through the queue, Cmd+Enter adds a note.
