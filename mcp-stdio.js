#!/usr/bin/env node
// Local read-only MCP Server over stdio (JSON-RPC 2.0, newline-delimited).
// Never writes logs to stdout — stdout is strictly reserved for MCP frames.
const readline = require('node:readline');
const { handleMcpPayload } = require('./lib/mcp-handler');

const rl = readline.createInterface({
  input: process.stdin,
  terminal: false,
});

rl.on('line', line => {
  const trimmed = line.trim();
  if (!trimmed) return;
  let parsed;
  try {
    parsed = JSON.parse(trimmed);
  } catch {
    process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }) + '\n');
    return;
  }
  const response = handleMcpPayload(parsed);
  if (response !== null) {
    process.stdout.write(JSON.stringify(response) + '\n');
  }
});
