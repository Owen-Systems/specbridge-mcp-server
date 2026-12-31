const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('node:path');
const fs = require('node:fs');
const { spawn } = require('node:child_process');
const {
  ENGINEERING_DISCLAIMER,
  createSpecEngine,
  lookupPartSpecs,
  disambiguatePartNumber,
  diffReplacementRisks,
  getFieldChecklist,
  formatVerificationMarkdown,
} = require('./lib/spec-engine');
const { SUPPORTED_PROTOCOL_VERSION, handleMcpMessage, handleMcpPayload } = require('./lib/mcp-handler');
const { MAX_BODY_BYTES, createMcpHttpServer } = require('./mcp-http');

test('spec-engine deterministic golden cases', () => {
  const exact = lookupPartSpecs('e2e x5me1');
  assert.equal(exact.status, 'EXACT_MATCH');
  assert.equal(exact.matches[0].canonical_id, 'OMRON-E2E-X5ME1');
  assert.ok(exact.unverified_missing.includes('leakage_current_ma'));
  assert.equal(exact.engineering_disclaimer, ENGINEERING_DISCLAIMER);

  const amb = lookupPartSpecs('E2E-X5');
  assert.equal(amb.status, 'AMBIGUOUS_MULTI_MAPPING');
  assert.equal(amb.matches.length, 5);
  assert.ok(amb.ambiguity_group.disambiguation_prompts.length >= 2);

  const resolved = disambiguatePartNumber('E2E-X5', { thread_size: 'M12', output_polarity: 'PNP' });
  assert.equal(resolved.status, 'EXACT_MATCH');
  assert.equal(resolved.matches[0].mpn, 'E2E-X5MF1');

  const npnPnp = diffReplacementRisks('E2E-X5ME1', 'E2E-X5MF1');
  assert.equal(npnPnp.verdict, 'CONFLICT_DETECTED');
  assert.ok(npnPnp.conflicts.some(c => c.level === 'FATAL_ELECTRICAL' && c.attr_key === 'output_polarity'));

  const dcAc = diffReplacementRisks('E2E-X5E1', 'E2E-X5Y1');
  assert.equal(dcAc.verdict, 'CONFLICT_DETECTED');
  assert.ok(dcAc.conflicts.some(c => c.level === 'FATAL_ELECTRICAL' && c.attr_key === 'power_type'));
  assert.ok(dcAc.conflicts.some(c => c.level === 'FATAL_ELECTRICAL' && c.attr_key === 'wiring_type'));

  const mech = diffReplacementRisks('E2E-X5E1', 'E2E-X5ME1');
  assert.equal(mech.verdict, 'CONFLICT_DETECTED');
  assert.ok(mech.conflicts.some(c => c.level === 'FATAL_MECHANICAL' && c.attr_key === 'thread_size'));
  assert.ok(mech.conflicts.some(c => c.level === 'FATAL_MECHANICAL' && c.attr_key === 'shielding'));

  const compat = diffReplacementRisks('E2E-X5ME1', 'PR12-4DN');
  assert.equal(compat.verdict, 'COMPATIBLE_WITH_CHECKS');
  assert.ok(compat.missing_fields.length > 0);
  const checklist = getFieldChecklist('E2E-X5ME1', 'PR12-4DN');
  assert.ok(checklist.steps.length >= 2);
  const md = formatVerificationMarkdown(compat, checklist);
  assert.ok(md.includes('COMPATIBLE_WITH_CHECKS'));
  assert.ok(md.includes(ENGINEERING_DISCLAIMER));

  assert.equal(diffReplacementRisks('E2E-X5', 'PR12-4DN').verdict, 'AMBIGUOUS_MULTI_MAPPING');
  assert.equal(lookupPartSpecs('UNKNOWN-PART-999').status, 'NOT_FOUND');
});

test('MCP handler protocol 2025-06-18 and batching', () => {
  const init = handleMcpMessage({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: SUPPORTED_PROTOCOL_VERSION },
  });
  assert.equal(init.result.protocolVersion, SUPPORTED_PROTOCOL_VERSION);
  assert.equal(handleMcpMessage({ jsonrpc: '2.0', method: 'notifications/initialized' }), null);
  assert.deepEqual(handleMcpMessage({ jsonrpc: '2.0', id: 2, method: 'ping' }).result, {});
  assert.equal(handleMcpMessage({ jsonrpc: '2.0', id: 3, method: 'tools/list' }).result.tools.length, 4);

  const call = handleMcpMessage({
    jsonrpc: '2.0',
    id: 4,
    method: 'tools/call',
    params: { name: 'diff_replacement_risks', arguments: { source_part_id: 'E2E-X5ME1', candidate_part_id: 'E2E-X5MF1' } },
  });
  assert.equal(call.result.structuredContent.verdict, 'CONFLICT_DETECTED');

  const resList = handleMcpMessage({ jsonrpc: '2.0', id: 5, method: 'resources/list' });
  assert.equal(resList.result.resources.length, 20);
  const tplList = handleMcpMessage({ jsonrpc: '2.0', id: 6, method: 'resources/templates/list' });
  assert.equal(tplList.result.resourceTemplates[0].uriTemplate, 'specbridge://part/{canonical_id}');

  const categories = handleMcpMessage({ jsonrpc: '2.0', id: 7, method: 'resources/read', params: { uri: 'specbridge://categories' } });
  assert.ok(categories.result.contents[0].text.includes('inductive-proximity-sensors'));
  const part = handleMcpMessage({ jsonrpc: '2.0', id: 8, method: 'resources/read', params: { uri: 'specbridge://part/OMRON-E2E-X5ME1' } });
  assert.ok(part.result.contents[0].text.includes('E2E-X5ME1'));

  const batch = handleMcpPayload([
    { jsonrpc: '2.0', id: 10, method: 'ping' },
    { jsonrpc: '2.0', method: 'notifications/initialized' },
    { jsonrpc: '2.0', id: 11, method: 'tools/list' },
  ]);
  assert.equal(Array.isArray(batch), true);
  assert.equal(batch.length, 2);

  const oversizedBatch = handleMcpPayload(Array.from({ length: 11 }, (_, i) => ({ jsonrpc: '2.0', id: i, method: 'ping' })));
  assert.equal(oversizedBatch.error.code, -32600);

  const unknownTool = handleMcpMessage({
    jsonrpc: '2.0',
    id: 12,
    method: 'tools/call',
    params: { name: 'does_not_exist', arguments: {} },
  });
  assert.equal(unknownTool.error.code, -32601);

  const unknownMethod = handleMcpMessage({ jsonrpc: '2.0', id: 13, method: 'prompts/unknown' });
  assert.equal(unknownMethod.error.code, -32601);
});

test('stdio MCP server subprocess end-to-end', async () => {
  const lines = await new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [path.join(__dirname, 'mcp-stdio.js')], { stdio: ['pipe', 'pipe', 'pipe'] });
    let out = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error('stdio timeout'));
    }, 5000);
    child.stdout.setEncoding('utf8');
    child.stdout.on('data', chunk => { out += chunk; });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      if (code !== 0) return reject(new Error(`stdio exited ${code}`));
      resolve(out.trim().split(/\r?\n/).map(line => JSON.parse(line)));
    });
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'initialize', params: {} }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }) + '\n');
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 11, method: 'tools/call', params: { name: 'lookup_part_specs', arguments: { query: 'PR12-4' } } }) + '\n');
    child.stdin.end();
  });

  assert.equal(lines.length, 2);
  assert.equal(lines[0].id, 10);
  assert.equal(lines[0].result.protocolVersion, SUPPORTED_PROTOCOL_VERSION);
  assert.equal(lines[1].id, 11);
  assert.equal(lines[1].result.structuredContent.status, 'AMBIGUOUS_MULTI_MAPPING');
});

test('local Streamable HTTP MCP server end-to-end', async t => {
  const server = createMcpHttpServer();
  t.after(() => new Promise(resolve => server.close(resolve)));
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  const health = await fetch(`${baseUrl}/health`);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);

  const methodNotAllowed = await fetch(`${baseUrl}/mcp`);
  assert.equal(methodNotAllowed.status, 405);
  assert.equal(methodNotAllowed.headers.get('allow'), 'POST');
  assert.equal(methodNotAllowed.headers.get('mcp-protocol-version'), SUPPORTED_PROTOCOL_VERSION);

  assert.equal((await fetch(`${baseUrl}/unknown`)).status, 404);

  const forbiddenOrigin = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: 'https://evil.example' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' }),
  });
  assert.equal(forbiddenOrigin.status, 403);

  const toolsRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Origin: baseUrl },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list' }),
  });
  assert.equal(toolsRes.status, 200);
  assert.equal(toolsRes.headers.get('mcp-protocol-version'), SUPPORTED_PROTOCOL_VERSION);
  assert.equal((await toolsRes.json()).result.tools.length, 4);

  const notifRes = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
  });
  assert.equal(notifRes.status, 202);

  const badType = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'text/plain' },
    body: '{}',
  });
  assert.equal(badType.status, 415);

  const badJson = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: '{invalid-json',
  });
  assert.equal(badJson.status, 400);

  const oversized = await fetch(`${baseUrl}/mcp`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', params: { pad: 'x'.repeat(MAX_BODY_BYTES + 100) } }),
  });
  assert.equal(oversized.status, 413);
});

function runNode(args, options = {}) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, args, {
      stdio: ['pipe', 'pipe', 'pipe'],
      env: options.env || process.env,
    });
    let stdout = '';
    let stderr = '';
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`Process timeout: ${args.join(' ')}`));
    }, 5000);
    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', chunk => { stdout += chunk; });
    child.stderr.on('data', chunk => { stderr += chunk; });
    child.on('error', err => { clearTimeout(timer); reject(err); });
    child.on('close', code => {
      clearTimeout(timer);
      resolve({ code, stdout, stderr });
    });
    if (options.stdin !== undefined) {
      child.stdin.write(options.stdin);
    }
    child.stdin.end();
  });
}

test('extra catalog extension: air-gapped custom parts, MCP resources, and strict schema rejection', async () => {
  const examplePath = path.join(__dirname, 'examples', 'custom-catalog.example.json');
  const exampleCatalog = JSON.parse(fs.readFileSync(examplePath, 'utf8'));
  const customEngine = createSpecEngine(exampleCatalog);

  assert.equal(customEngine.CATEGORY.part_count, 20);
  const found = customEngine.lookupPartSpecs('EX12-4N1');
  assert.equal(found.status, 'EXACT_MATCH');
  assert.equal(found.matches[0].canonical_id, 'EXAMPLE-OEM-M12-NPN-NO');
  assert.ok(found.unverified_missing.includes('leakage_current_ma'));
  assert.ok(found.unverified_missing.includes('response_freq_hz'));

  const stdioInput = [
    JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'resources/list' }),
    JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'lookup_part_specs', arguments: { query: 'EX12-4N1' } } }),
  ].join('\n') + '\n';
  const stdioRes = await runNode([path.join(__dirname, 'mcp-stdio.js')], {
    stdin: stdioInput,
    env: { ...process.env, SPECBRIDGE_EXTRA_CATALOG: examplePath },
  });
  assert.equal(stdioRes.code, 0);
  const replies = stdioRes.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(replies.length, 2);
  assert.equal(replies[0].result.resources.length, 21);
  assert.equal(replies[1].result.structuredContent.matches[0].canonical_id, 'EXAMPLE-OEM-M12-NPN-NO');

  // Strict schema rejection cases
  const baseDoc = {
    source_documents: {
      'test-doc': { id: 'test-doc', manufacturer: 'Test OEM', title: 'Test Sheet', page_ref: 'Rev A' },
    },
  };
  assert.throws(() => createSpecEngine({
    ...baseDoc,
    parts: [{ canonical_id: 'OMRON-E2E-X5ME1', manufacturer: 'Omron', mpn: 'DUP', source_doc_id: 'test-doc', specs: {} }],
  }), /Duplicate canonical_id/);

  assert.throws(() => createSpecEngine({
    ...baseDoc,
    parts: [{ canonical_id: 'TEST-UNKNOWN-KEY', manufacturer: 'Test OEM', mpn: 'UK-1', source_doc_id: 'test-doc', specs: { fake_attr: { status: 'verified', value: 1 } } }],
  }), /unknown attribute/);

  assert.throws(() => createSpecEngine({
    ...baseDoc,
    parts: [{ canonical_id: 'TEST-EMPTY-VAL', manufacturer: 'Test OEM', mpn: 'EV-1', source_doc_id: 'test-doc', specs: { thread_size: { status: 'verified', value: '' } } }],
  }), /required when status is "verified"/);

  assert.throws(() => createSpecEngine({
    ...baseDoc,
    parts: [{ canonical_id: 'TEST-BAD-STATUS', manufacturer: 'Test OEM', mpn: 'BS-1', source_doc_id: 'test-doc', specs: { thread_size: { status: 'guessed', value: 'M12' } } }],
  }), /status must be/);
});

test('CLI subcommands and zero-arg stdio compatibility', async () => {
  const cliPath = path.join(__dirname, 'cli.js');
  const examplePath = path.join(__dirname, 'examples', 'custom-catalog.example.json');

  const helpRes = await runNode([cliPath, '--help']);
  assert.equal(helpRes.code, 0);
  assert.ok(helpRes.stdout.includes('Usage:'));

  const verRes = await runNode([cliPath, '--version']);
  assert.equal(verRes.code, 0);
  assert.equal(verRes.stdout.trim(), 'specbridge-mcp-server 0.1.0');

  const listRes = await runNode([cliPath, 'list', '--json']);
  assert.equal(listRes.code, 0);
  assert.equal(JSON.parse(listRes.stdout).parts.length, 19);

  const lookupRes = await runNode([cliPath, 'lookup', 'E2E-X5', '--json']);
  assert.equal(lookupRes.code, 0);
  assert.equal(JSON.parse(lookupRes.stdout).status, 'AMBIGUOUS_MULTI_MAPPING');

  const diffMdRes = await runNode([cliPath, 'diff', 'E2E-X5ME1', 'PR12-4DN', '--markdown']);
  assert.equal(diffMdRes.code, 0);
  assert.ok(diffMdRes.stdout.includes('COMPATIBLE_WITH_CHECKS'));
  assert.ok(diffMdRes.stdout.includes(ENGINEERING_DISCLAIMER));

  const conflictRes = await runNode([cliPath, 'diff', 'E2E-X5ME1', 'E2E-X5MF1', '--fail-on-conflict']);
  assert.equal(conflictRes.code, 2);

  const checklistRes = await runNode([cliPath, 'checklist', 'E2E-X5ME1', 'PR12-4DN', '--json']);
  assert.equal(checklistRes.code, 0);
  assert.ok(JSON.parse(checklistRes.stdout).steps.length >= 2);

  const customRes = await runNode([cliPath, '--catalog', examplePath, 'lookup', 'EX12-4N1', '--json']);
  assert.equal(customRes.code, 0);
  assert.equal(JSON.parse(customRes.stdout).matches[0].canonical_id, 'EXAMPLE-OEM-M12-NPN-NO');

  const stdioRes = await runNode([cliPath], {
    stdin: [
      JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'initialize', params: {} }),
      JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'ping' }),
    ].join('\n') + '\n',
  });
  assert.equal(stdioRes.code, 0);
  const frames = stdioRes.stdout.trim().split(/\r?\n/).map(line => JSON.parse(line));
  assert.equal(frames.length, 2);
  assert.equal(frames[0].result.protocolVersion, SUPPORTED_PROTOCOL_VERSION);
  assert.deepEqual(frames[1].result, {});
});
