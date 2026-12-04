import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const probe = fileURLToPath(new URL('./helpers/llm-probe.mjs', import.meta.url));
const run = (env) => JSON.parse(execFileSync(process.execPath, [probe], { env: { PATH: process.env.PATH, NO_DOTENV: '1', ...env } }).toString());

test('no keys: LLM off, keyword scoring', () => {
  assert.deepEqual(run({}), { label: 'off', ready: false });
});

test('anthropic: messages API with default model', () => {
  const r = run({ ANTHROPIC_API_KEY: 'k' });
  assert.equal(r.label, 'anthropic · claude-sonnet-5-5');
  assert.equal(r.call.url, 'https://api.anthropic.com/v1/messages');
  assert.equal(r.call.headers['x-api-key'], 'k');
  assert.equal(r.json.icp_score, 81);
});

test('openai: chat completions with max_completion_tokens', () => {
  const r = run({ OPENAI_API_KEY: 'k', LLM_MODEL: 'm' });
  assert.equal(r.call.url, 'https://api.openai.com/v1/chat/completions');
  assert.ok(r.call.body.max_completion_tokens && !r.call.body.max_tokens);
  assert.equal(r.json.icp_score, 72); // parsed out of a ```json fence
});

test('openai-compatible providers hit the right base URL', () => {
  const cases = {
    gemini: [{ GEMINI_API_KEY: 'k', LLM_MODEL: 'm' }, 'https://generativelanguage.googleapis.com/v1beta/openai/chat/completions'],
    openrouter: [{ OPENROUTER_API_KEY: 'k', LLM_MODEL: 'm' }, 'https://openrouter.ai/api/v1/chat/completions'],
    groq: [{ GROQ_API_KEY: 'k', LLM_MODEL: 'm' }, 'https://api.groq.com/openai/v1/chat/completions'],
    ollama: [{ LLM_PROVIDER: 'ollama', LLM_MODEL: 'm' }, 'http://localhost:11434/v1/chat/completions'],
    custom: [{ LLM_PROVIDER: 'custom', LLM_BASE_URL: 'https://gw.example/v1/', LLM_API_KEY: 'k', LLM_MODEL: 'm' }, 'https://gw.example/v1/chat/completions'],
  };
  for (const [name, [env, url]] of Object.entries(cases)) {
    const r = run(env);
    assert.equal(r.call.url, url, name);
    assert.ok(r.call.body.max_tokens, name);
  }
});

test('LLM_PROVIDER picks between several keys', () => {
  assert.match(run({ ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o', LLM_PROVIDER: 'openai', LLM_MODEL: 'm' }).label, /^openai/);
  assert.match(run({ ANTHROPIC_API_KEY: 'a', OPENAI_API_KEY: 'o' }).label, /^anthropic/);
});

test('misconfiguration gives a clear error, not a crash', () => {
  assert.equal(run({ OPENAI_API_KEY: 'k' }).label, 'error: openai needs LLM_MODEL');
  assert.equal(run({ LLM_PROVIDER: 'nope' }).label, 'error: Unknown LLM_PROVIDER "nope"');
  assert.equal(run({ LLM_PROVIDER: 'custom', LLM_MODEL: 'm', LLM_API_KEY: 'k' }).label, 'error: custom provider needs LLM_BASE_URL');
});
