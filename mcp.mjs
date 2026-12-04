#!/usr/bin/env node
// stdio MCP bridge for Claude Desktop, Claude Code, Cursor and other local MCP clients.
// It forwards each JSON-RPC message to the running verifier's /mcp endpoint.
//   VERIFIER_URL  default http://127.0.0.1:4317
//   API_TOKEN     same token the server uses, if you set one
import readline from 'node:readline';

const URL_ = (process.env.VERIFIER_URL || 'http://127.0.0.1:4317').replace(/\/$/, '') + '/mcp';
const TOKEN = process.env.API_TOKEN || '';
const out = (m) => process.stdout.write(JSON.stringify(m) + '\n');

readline.createInterface({ input: process.stdin }).on('line', async (line) => {
  if (!line.trim()) return;
  let msg;
  try { msg = JSON.parse(line); } catch { return out({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
  try {
    const r = await fetch(URL_, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', ...(TOKEN ? { authorization: `Bearer ${TOKEN}` } : {}) },
      body: JSON.stringify(msg),
    });
    if (r.status === 202) return; // notification accepted
    const j = await r.json();
    out(j);
  } catch (e) {
    if (msg.id !== undefined) out({ jsonrpc: '2.0', id: msg.id, error: { code: -32603, message: `Verifier not reachable at ${URL_}: ${e.message}. Start it with node server.mjs` } });
  }
});
