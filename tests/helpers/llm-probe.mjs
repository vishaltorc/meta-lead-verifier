// Child process for tests/llm.test.mjs: imports lib/llm.mjs under the env it was started with,
// with fetch mocked, and prints what provider/URL/body it would use.
const calls = [];
globalThis.fetch = async (url, opts) => {
  calls.push({ url: String(url), body: JSON.parse(opts.body), headers: opts.headers });
  const anthropic = String(url).endsWith('/v1/messages');
  return new Response(JSON.stringify(anthropic
    ? { content: [{ text: 'Here you go: {"icp_score": 81}' }] }
    : { choices: [{ message: { content: '```json\n{"icp_score": 72}\n```' } }] }));
};
const m = await import('../../lib/llm.mjs');
const out = { label: m.llmLabel, ready: m.llmReady };
if (m.llmReady) { out.json = await m.llmJson('x'); out.call = calls[0]; }
console.log(JSON.stringify(out));
