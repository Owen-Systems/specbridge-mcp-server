#!/usr/bin/env node
// Unified CLI and MCP entrypoint for SpecBridge MCP Server.
// Zero arguments (or "stdio") starts the newline-delimited MCP stdio server with zero stdout banners.
const pkg = require('./package.json');

const HELP_TEXT = `SpecBridge MCP Server v${pkg.version}
Deterministic, zero-LLM industrial proximity sensor spec checker and MCP server.

Usage:
  specbridge-mcp [--catalog <file>]                       Start MCP stdio server (default)
  specbridge-mcp [--catalog <file>] stdio                 Start MCP stdio server
  specbridge-mcp [--catalog <file>] http                  Start local Streamable HTTP server (/mcp)
  specbridge-mcp [--catalog <file>] list [--json]         List loaded sensors and ambiguity prefixes
  specbridge-mcp [--catalog <file>] lookup <query> [--json]
  specbridge-mcp [--catalog <file>] diff <source> <candidate> [--markdown | --json | --fail-on-conflict]
  specbridge-mcp [--catalog <file>] checklist <source> <candidate> [--json]
  specbridge-mcp --help | -h                              Show this help
  specbridge-mcp --version | -v                           Show version

Environment:
  SPECBRIDGE_EXTRA_CATALOG   Path to a custom JSON catalog file (same as --catalog)
  HOST                       HTTP server bind host (default: 127.0.0.1)
  PORT                       HTTP server bind port (default: 4175)
  ALLOWED_ORIGINS            Comma-separated extra allowed Origin headers for /mcp

Exit codes for "diff --fail-on-conflict":
  0  COMPATIBLE_WITH_CHECKS
  2  CONFLICT_DETECTED
  3  AMBIGUOUS_MULTI_MAPPING or NOT_FOUND
`;

function parseArgs(argv) {
  const positionals = [];
  const flags = {
    catalog: null,
    json: false,
    markdown: false,
    failOnConflict: false,
    help: false,
    version: false,
  };

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--catalog') {
      const next = argv[i + 1];
      if (!next || next.startsWith('-')) {
        throw new Error('Missing file path after --catalog.');
      }
      flags.catalog = next;
      i += 1;
    } else if (arg.startsWith('--catalog=')) {
      const val = arg.slice('--catalog='.length);
      if (!val) throw new Error('Missing file path after --catalog=.');
      flags.catalog = val;
    } else if (arg === '--json') {
      flags.json = true;
    } else if (arg === '--markdown') {
      flags.markdown = true;
    } else if (arg === '--fail-on-conflict') {
      flags.failOnConflict = true;
    } else if (arg === '--help' || arg === '-h') {
      flags.help = true;
    } else if (arg === '--version' || arg === '-v') {
      flags.version = true;
    } else if (arg.startsWith('-')) {
      throw new Error(`Unknown option: ${arg}`);
    } else {
      positionals.push(arg);
    }
  }

  return { flags, positionals };
}

function formatSpecValue(spec) {
  if (!spec || spec.status !== 'verified') return 'UNVERIFIED_MISSING';
  return `${spec.value}${spec.unit ? ' ' + spec.unit : ''}`;
}

function printLookupHuman(result) {
  console.log(`Status: ${result.status}`);
  console.log(`Query: ${result.query}`);
  if (result.ambiguity_group) {
    console.log(`Warning: ${result.ambiguity_group.warning_summary}`);
    console.log('Disambiguation prompts:');
    for (const p of result.ambiguity_group.disambiguation_prompts || []) {
      console.log(`  - [${p.key}] ${p.question}`);
    }
  }
  if (result.message) {
    console.log(result.message);
  }
  for (const part of result.matches || []) {
    console.log(`\n${part.canonical_id} (${part.manufacturer} ${part.mpn})`);
    const s = part.specs || {};
    console.log(
      `  thread=${formatSpecValue(s.thread_size)} | shielding=${formatSpecValue(s.shielding)} | range=${formatSpecValue(s.sensing_distance_mm)} | power=${formatSpecValue(s.power_type)} | wiring=${formatSpecValue(s.wiring_type)} | polarity=${formatSpecValue(s.output_polarity)} | logic=${formatSpecValue(s.output_logic)}`
    );
    if (part.unverified_missing && part.unverified_missing.length > 0) {
      console.log(`  unverified_missing: ${part.unverified_missing.join(', ')}`);
    }
  }
  console.log(`\nDisclaimer: ${result.engineering_disclaimer}`);
}

function printDiffHuman(diff) {
  console.log(`Verdict: ${diff.verdict} (schema ${diff.schema_version})`);
  if (diff.verdict === 'AMBIGUOUS_MULTI_MAPPING' || diff.verdict === 'NOT_FOUND') {
    if (diff.source?.status !== 'EXACT_MATCH') {
      console.log(`Source status: ${diff.source?.status} (${diff.source?.query})`);
    }
    if (diff.candidate?.status !== 'EXACT_MATCH') {
      console.log(`Candidate status: ${diff.candidate?.status} (${diff.candidate?.query})`);
    }
    console.log(`\nDisclaimer: ${diff.engineering_disclaimer}`);
    return;
  }
  console.log(`Source: ${diff.source.manufacturer} ${diff.source.mpn}`);
  console.log(`Candidate: ${diff.candidate.manufacturer} ${diff.candidate.mpn}`);

  const levels = ['FATAL_ELECTRICAL', 'FATAL_MECHANICAL', 'WARNING_OPERATING', 'UNVERIFIED_MISSING'];
  for (const level of levels) {
    const items = diff.conflicts.filter(c => c.level === level);
    if (items.length === 0) continue;
    console.log(`\n${level} (${items.length}):`);
    for (const c of items) {
      console.log(`  - [${c.attr_key}] ${c.source_val} -> ${c.candidate_val}: ${c.message}`);
    }
  }
  console.log(`\nDisclaimer: ${diff.engineering_disclaimer}`);
}

function printChecklistHuman(checklist) {
  console.log(`Verdict: ${checklist.verdict}`);
  for (const step of checklist.steps || []) {
    console.log(`- [${step.priority}] (${step.tool_needed}) ${step.instruction}`);
  }
  console.log(`\nDisclaimer: ${checklist.engineering_disclaimer}`);
}

function main() {
  let parsed;
  try {
    parsed = parseArgs(process.argv.slice(2));
  } catch (err) {
    process.stderr.write(`Error: ${err.message}\nRun "specbridge-mcp --help" for usage.\n`);
    process.exit(1);
  }

  const { flags, positionals } = parsed;
  if (flags.help || positionals[0] === 'help') {
    process.stdout.write(HELP_TEXT);
    return;
  }
  if (flags.version) {
    process.stdout.write(`${pkg.name} ${pkg.version}\n`);
    return;
  }

  if (flags.catalog) {
    process.env.SPECBRIDGE_EXTRA_CATALOG = flags.catalog;
  }

  const cmd = positionals[0] || 'stdio';
  if (cmd === 'stdio') {
    if (positionals.length > 1) {
      process.stderr.write('Error: "stdio" does not accept extra arguments.\n');
      process.exit(1);
    }
    require('./mcp-stdio');
    return;
  }

  if (cmd === 'http') {
    const { createMcpHttpServer } = require('./mcp-http');
    const host = process.env.HOST || '127.0.0.1';
    const port = Number(process.env.PORT) || 4175;
    const server = createMcpHttpServer();
    server.listen(port, host, () => {
      process.stderr.write(`SpecBridge MCP HTTP server listening on http://${host}:${port}/mcp\n`);
    });
    return;
  }

  let engine;
  try {
    engine = require('./lib/spec-engine');
  } catch (err) {
    process.stderr.write(`Error loading catalog: ${err.message}\n`);
    process.exit(1);
  }

  if (cmd === 'list') {
    const summary = {
      category: engine.CATEGORY,
      parts: engine.PARTS.map(p => ({
        canonical_id: p.canonical_id,
        manufacturer: p.manufacturer,
        mpn: p.mpn,
        thread_size: formatSpecValue(p.specs.thread_size),
        shielding: formatSpecValue(p.specs.shielding),
        output_polarity: formatSpecValue(p.specs.output_polarity),
      })),
      ambiguity_prefixes: engine.AMBIGUITY_GROUPS.map(g => g.display_code),
    };
    if (flags.json) {
      console.log(JSON.stringify(summary, null, 2));
      return;
    }
    console.log(`${summary.category.display_name} (${summary.parts.length} parts)`);
    for (const p of summary.parts) {
      console.log(`  - ${p.canonical_id} | ${p.thread_size} | ${p.shielding} | ${p.output_polarity}`);
    }
    console.log(`Ambiguous prefixes: ${summary.ambiguity_prefixes.join(', ')}`);
    return;
  }

  if (cmd === 'lookup') {
    const query = positionals[1];
    if (!query) {
      process.stderr.write('Error: "lookup" requires a part number or prefix.\nRun "specbridge-mcp --help" for usage.\n');
      process.exit(1);
    }
    const result = engine.lookupPartSpecs(query);
    if (flags.json) {
      console.log(JSON.stringify(result, null, 2));
    } else {
      printLookupHuman(result);
    }
    if (result.status === 'NOT_FOUND') process.exit(1);
    return;
  }

  if (cmd === 'diff') {
    const source = positionals[1];
    const candidate = positionals[2];
    if (!source || !candidate) {
      process.stderr.write('Error: "diff" requires <source> and <candidate>.\nRun "specbridge-mcp --help" for usage.\n');
      process.exit(1);
    }
    const diff = engine.diffReplacementRisks(source, candidate);
    if (flags.markdown) {
      const checklist = engine.getFieldChecklist(source, candidate);
      console.log(engine.formatVerificationMarkdown(diff, checklist));
    } else if (flags.json) {
      console.log(JSON.stringify(diff, null, 2));
    } else {
      printDiffHuman(diff);
    }
    if (flags.failOnConflict) {
      if (diff.verdict === 'CONFLICT_DETECTED') process.exit(2);
      if (diff.verdict !== 'COMPATIBLE_WITH_CHECKS') process.exit(3);
    }
    return;
  }

  if (cmd === 'checklist') {
    const source = positionals[1];
    const candidate = positionals[2];
    if (!source || !candidate) {
      process.stderr.write('Error: "checklist" requires <source> and <candidate>.\nRun "specbridge-mcp --help" for usage.\n');
      process.exit(1);
    }
    const checklist = engine.getFieldChecklist(source, candidate);
    if (flags.json) {
      console.log(JSON.stringify(checklist, null, 2));
    } else {
      printChecklistHuman(checklist);
    }
    if (checklist.verdict === 'NOT_FOUND') process.exit(1);
    return;
  }

  process.stderr.write(`Error: Unknown command "${cmd}".\nRun "specbridge-mcp --help" for usage.\n`);
  process.exit(1);
}

main();
