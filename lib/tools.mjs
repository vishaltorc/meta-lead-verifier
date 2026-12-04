// Tools an AI agent can call. One definition feeds three surfaces:
//   GET  /api/tools          OpenAI-style function schemas (any LLM with function calling)
//   POST /api/tools/:name    run one tool with JSON args
//   POST /mcp                Model Context Protocol (Claude, ChatGPT connectors, Cursor…); mcp.mjs bridges stdio to it

export const STATUSES = ['New', 'Attempted', 'Connected', 'Qualified', 'Proposal', 'Won', 'Lost'];
const str = (description) => ({ type: 'string', description });

export function makeTools(ctx) {
  const find = (id) => {
    const l = ctx.leads().find((x) => x.id === id);
    if (!l) throw new Error(`No lead with id ${id}`);
    return l;
  };
  const summary = (l, rank) => ({
    ...(rank ? { rank } : {}),
    id: l.id, name: l.name, company: l.company, title: l.title, phone: l.phone, email: l.email,
    website: l.site?.url || l.website, verdict: l.verdict, genuine_score: l.genuine,
    icp_score: l.icp?.icp_score, industry: l.icp?.industry, conversion_odds_pct: l.odds,
    status: l.status, next_call: l.nextCall, last_call: l.calls?.[0] || null,
    due_now: !!l.nextCall && new Date(l.nextCall) <= new Date(), state: l.state,
  });
  const card = (l) => ({
    ...summary(l),
    city: l.city, campaign: l.campaign, created: l.created, form_answers: l.answers,
    why_icp: l.icp?.icp_reason, what_they_do: l.icp?.what_they_do,
    battle_card: { opener: l.icp?.opener, pain_points: l.icp?.pain_points, objection: l.icp?.objection, objection_reply: l.icp?.objection_reply },
    checks: l.checks, notes: l.notes, calls: l.calls,
  });

  const tools = [
    {
      name: 'call_queue',
      description: 'Who to call first, in order: overdue callbacks, then open leads by conversion odds, then callbacks booked for later. Spam and closed leads are left out.',
      inputSchema: { type: 'object', properties: { limit: { type: 'integer', description: 'How many leads (default 10, max 100)' } } },
      run: ({ limit = 10 }) => ctx.ranked().filter((l) => l.verdict !== 'Spam' && !['Won', 'Lost'].includes(l.status))
        .slice(0, Math.min(100, limit)).map((l, i) => summary(l, i + 1)),
    },
    {
      name: 'search_leads',
      description: 'List or search leads. Filter by verdict, status, or text in name, company, email, phone or industry.',
      inputSchema: {
        type: 'object',
        properties: {
          query: str('Text to match (optional)'),
          verdict: { type: 'string', enum: ['Genuine', 'Suspect', 'Spam'] },
          status: { type: 'string', enum: STATUSES },
          limit: { type: 'integer', description: 'Default 25, max 200' },
        },
      },
      run: ({ query = '', verdict, status, limit = 25 }) => {
        const q = query.toLowerCase();
        return ctx.ranked().filter((l) => (!verdict || l.verdict === verdict) && (!status || l.status === status) &&
          (!q || [l.name, l.company, l.email, l.phone, l.icp?.industry, l.city].join(' ').toLowerCase().includes(q)))
          .slice(0, Math.min(200, limit)).map((l) => summary(l));
      },
    },
    {
      name: 'get_lead',
      description: 'Full battle card for one lead: checks, ICP reasoning, call opener, pain points, objection handling, form answers, notes and call history.',
      inputSchema: { type: 'object', properties: { id: str('Lead id') }, required: ['id'] },
      run: ({ id }) => card(find(id)),
    },
    {
      name: 'add_leads',
      description: 'Add one or more leads and verify them. Each lead is an object of form fields such as full_name, email, phone_number, company_name, job_title, website, city, plus any custom answers.',
      inputSchema: { type: 'object', properties: { leads: { type: 'array', items: { type: 'object' } } }, required: ['leads'] },
      run: ({ leads }) => ({ added: ctx.addLeads(leads).map((l) => l.id), note: 'Verification runs in the background; check get_lead in ~20 seconds.' }),
    },
    {
      name: 'log_call',
      description: 'Record a call attempt and its outcome. Optionally set the next call time and status.',
      inputSchema: {
        type: 'object',
        properties: {
          id: str('Lead id'),
          outcome: { type: 'string', enum: ['Connected', 'No answer', 'Busy', 'Wrong number', 'Call back'] },
          next_call: str('ISO 8601 date-time for the follow-up (optional)'),
          status: { type: 'string', enum: STATUSES },
          note: str('What was said (optional)'),
        },
        required: ['id', 'outcome'],
      },
      run: ({ id, outcome, next_call, status, note }) => summary(ctx.patch(find(id), { call: outcome, nextCall: next_call, status, note })),
    },
    {
      name: 'add_note',
      description: 'Add a note to a lead.',
      inputSchema: { type: 'object', properties: { id: str('Lead id'), note: str('Note text') }, required: ['id', 'note'] },
      run: ({ id, note }) => summary(ctx.patch(find(id), { note })),
    },
    {
      name: 'update_lead',
      description: 'Change pipeline status and/or schedule the next call. Pass next_call as null to clear the reminder.',
      inputSchema: {
        type: 'object',
        properties: { id: str('Lead id'), status: { type: 'string', enum: STATUSES }, next_call: { type: ['string', 'null'], description: 'ISO 8601 date-time, or null' } },
        required: ['id'],
      },
      run: ({ id, status, next_call }) => summary(ctx.patch(find(id), { status, ...(next_call !== undefined ? { nextCall: next_call } : {}) })),
    },
    {
      name: 'verify_lead',
      description: 'Run the checks, scrape and ICP scoring again for one lead.',
      inputSchema: { type: 'object', properties: { id: str('Lead id') }, required: ['id'] },
      run: ({ id }) => { ctx.enqueue(find(id)); return { queued: id }; },
    },
    {
      name: 'pipeline_stats',
      description: 'Counts by verdict and status, callbacks due now, and average odds of open genuine leads.',
      inputSchema: { type: 'object', properties: {} },
      run: () => {
        const L = ctx.leads();
        const count = (f) => L.filter(f).length;
        const open = L.filter((l) => l.verdict === 'Genuine' && !['Won', 'Lost'].includes(l.status));
        return {
          total: L.length,
          by_verdict: Object.fromEntries(['Genuine', 'Suspect', 'Spam'].map((v) => [v, count((l) => l.verdict === v)])),
          by_status: Object.fromEntries(STATUSES.map((s) => [s, count((l) => l.status === s)])),
          callbacks_due_now: count((l) => l.nextCall && new Date(l.nextCall) <= new Date() && !['Won', 'Lost'].includes(l.status)),
          avg_odds_open_genuine: open.length ? Math.round(open.reduce((a, l) => a + (l.odds || 0), 0) / open.length) : null,
        };
      },
    },
    {
      name: 'get_icp',
      description: 'What we sell and the ideal customer profile every lead is scored against.',
      inputSchema: { type: 'object', properties: {} },
      run: () => ctx.getSettings(),
    },
    {
      name: 'update_icp',
      description: 'Change what we sell or the ideal customer profile. Set rescore true to score every lead again.',
      inputSchema: {
        type: 'object',
        properties: { offer: str('What we sell'), icp: str('Ideal customer'), include: str('Good-fit keywords, comma separated'), exclude: str('Wrong-fit keywords'), rescore: { type: 'boolean' } },
      },
      run: async ({ rescore, ...s }) => { const out = await ctx.setSettings(s); if (rescore) ctx.leads().forEach(ctx.enqueue); return out; },
    },
    {
      name: 'sync_meta',
      description: 'Pull new leads from Meta Lead Ads forms now.',
      inputSchema: { type: 'object', properties: {} },
      run: () => ctx.syncMeta(),
    },
  ];
  return tools;
}

// OpenAI function-calling format
export const toOpenAi = (tools) => tools.map((t) => ({ type: 'function', function: { name: t.name, description: t.description, parameters: t.inputSchema } }));

// Minimal MCP (JSON-RPC 2.0) handler: initialize, ping, tools/list, tools/call
export async function handleMcp(msg, tools) {
  const reply = (result) => ({ jsonrpc: '2.0', id: msg.id, result });
  const fail = (code, message) => ({ jsonrpc: '2.0', id: msg.id ?? null, error: { code, message } });
  if (!msg || msg.jsonrpc !== '2.0' || typeof msg.method !== 'string') return fail(-32600, 'Invalid request');
  if (msg.id === undefined) return null; // notification (e.g. notifications/initialized)
  switch (msg.method) {
    case 'initialize':
      return reply({
        protocolVersion: msg.params?.protocolVersion || '2025-06-18',
        capabilities: { tools: {} },
        serverInfo: { name: 'meta-lead-verifier', version: '1.1.0' },
        instructions: 'Torc Infotech lead verifier. Start with call_queue to see who to call first, get_lead for the battle card, log_call after each call.',
      });
    case 'ping': return reply({});
    case 'tools/list': return reply({ tools: tools.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    case 'tools/call': {
      const t = tools.find((x) => x.name === msg.params?.name);
      if (!t) return fail(-32602, `Unknown tool ${msg.params?.name}`);
      try {
        const out = await t.run(msg.params?.arguments || {});
        return reply({ content: [{ type: 'text', text: JSON.stringify(out, null, 1) }] });
      } catch (e) {
        return reply({ content: [{ type: 'text', text: String(e.message || e) }], isError: true });
      }
    }
    default: return fail(-32601, `Method not found: ${msg.method}`);
  }
}
