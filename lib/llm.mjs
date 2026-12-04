// One function, any LLM. Anthropic uses its Messages API; everything else speaks the
// OpenAI-compatible /chat/completions shape (OpenAI, Gemini, OpenRouter, Groq, Ollama, any custom gateway).
//
// Pick with env:
//   LLM_PROVIDER = anthropic | openai | gemini | openrouter | groq | ollama | custom
//   LLM_MODEL    = model id (required for every provider except anthropic)
//   LLM_API_KEY  = overrides the provider's own key variable
//   LLM_BASE_URL = overrides the endpoint (required for custom)
// With no LLM_PROVIDER, the first provider whose key is set wins.

const env = process.env;
const PROVIDERS = {
  anthropic: { keyVar: 'ANTHROPIC_API_KEY', base: (env.ANTHROPIC_BASE_URL || 'https://api.anthropic.com').replace(/\/$/, ''), model: 'claude-sonnet-5-5' },
  openai: { keyVar: 'OPENAI_API_KEY', base: 'https://api.openai.com/v1' },
  gemini: { keyVar: 'GEMINI_API_KEY', base: 'https://generativelanguage.googleapis.com/v1beta/openai' },
  openrouter: { keyVar: 'OPENROUTER_API_KEY', base: 'https://openrouter.ai/api/v1' },
  groq: { keyVar: 'GROQ_API_KEY', base: 'https://api.groq.com/openai/v1' },
  ollama: { keyVar: null, base: 'http://localhost:11434/v1' },
  custom: { keyVar: 'LLM_API_KEY', base: '' },
};

function pick() {
  const name = (env.LLM_PROVIDER || Object.keys(PROVIDERS).find((p) => PROVIDERS[p].keyVar && p !== 'custom' && env[PROVIDERS[p].keyVar]) || '').toLowerCase();
  if (!name) return null;
  const p = PROVIDERS[name];
  if (!p) return { error: `Unknown LLM_PROVIDER "${name}"` };
  const key = env.LLM_API_KEY || (p.keyVar ? env[p.keyVar] : '') || '';
  const base = (env.LLM_BASE_URL || p.base).replace(/\/$/, '');
  const model = env.LLM_MODEL || (name === 'anthropic' ? env.CLAUDE_MODEL || p.model : '');
  if (p.keyVar && !key && name !== 'ollama') return { error: `${name} needs ${p.keyVar} or LLM_API_KEY` };
  if (!base) return { error: 'custom provider needs LLM_BASE_URL' };
  if (!model) return { error: `${name} needs LLM_MODEL` };
  return { name, key, base, model };
}

export const llm = pick();
export const llmReady = !!llm && !llm.error;
export const llmLabel = !llm ? 'off' : llm.error ? `error: ${llm.error}` : `${llm.name} · ${llm.model}`;

export async function llmText(prompt, { maxTokens = 1200 } = {}) {
  if (!llmReady) throw new Error(llm?.error || 'No LLM configured');
  const signal = AbortSignal.timeout(90000);
  if (llm.name === 'anthropic') {
    const r = await fetch(`${llm.base}/v1/messages`, {
      method: 'POST', signal,
      headers: { 'content-type': 'application/json', 'x-api-key': llm.key, 'anthropic-version': '2023-06-01' },
      body: JSON.stringify({ model: llm.model, max_tokens: maxTokens, messages: [{ role: 'user', content: prompt }] }),
    });
    const j = await r.json();
    if (!r.ok) throw new Error(j.error?.message || `Anthropic HTTP ${r.status}`);
    return (j.content || []).map((c) => c.text || '').join('');
  }
  const body = { model: llm.model, messages: [{ role: 'user', content: prompt }] };
  // OpenAI's reasoning models reject max_tokens; the others still expect it
  if (llm.name === 'openai') body.max_completion_tokens = maxTokens * 4; else body.max_tokens = maxTokens;
  const r = await fetch(`${llm.base}/chat/completions`, {
    method: 'POST', signal,
    headers: { 'content-type': 'application/json', ...(llm.key ? { authorization: `Bearer ${llm.key}` } : {}) },
    body: JSON.stringify(body),
  });
  const j = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(j.error?.message || `${llm.name} HTTP ${r.status}`);
  const c = j.choices?.[0]?.message?.content;
  return Array.isArray(c) ? c.map((x) => x.text || '').join('') : c || '';
}

export async function llmJson(prompt, opts) {
  const text = await llmText(prompt, opts);
  const a = text.indexOf('{'), b = text.lastIndexOf('}');
  if (a < 0 || b < a) throw new Error('Model did not return JSON');
  return JSON.parse(text.slice(a, b + 1));
}
