# SpecBridge MCP Server

[![SpecBridge MCP server](https://glama.ai/mcp/servers/Owen-Systems/specbridge-mcp-server/badges/score.svg)](https://glama.ai/mcp/servers/Owen-Systems/specbridge-mcp-server)

Deterministic, zero-LLM Model Context Protocol (MCP) server (`2025-06-18`) for industrial proximity sensor specification conflict checking and part-number disambiguation. Zero runtime npm dependencies.

## Why SpecBridge MCP?

- **Stops part-number hallucinations:** General LLMs often treat incomplete prefixes like `E2E-X5` as interchangeable "5mm NPN NO" parts, even when variants differ across M12/M18 threads, flush/non-flush shielding, NPN/PNP polarity, or DC 3-wire vs. AC 2-wire power.
- **Zero-LLM deterministic rules:** Every lookup and comparison executes rule-based checks across 15 structured electrical and mechanical attributes — never model recall.
- **Honest about uncertainty:** Ambiguous prefixes return `AMBIGUOUS_MULTI_MAPPING` with nameplate disambiguation questions; unconfirmed datasheet fields are marked `UNVERIFIED_MISSING`; every response carries a mandatory `engineering_disclaimer`.

## Live Demo & Remote MCP Endpoint

- **Interactive web checker:** https://specbridge-mcp.pages.dev/
- **Read-only Remote Streamable HTTP MCP:** `https://specbridge-mcp.pages.dev/mcp` (no authentication required for the Phase 0 public sample)

## Glama MCP Server Listing

<a href="https://glama.ai/mcp/servers/Owen-Systems/specbridge-mcp-server">
  <img width="380" height="200" src="https://glama.ai/mcp/servers/Owen-Systems/specbridge-mcp-server/badge" alt="SpecBridge MCP server" />
</a>

You can view the [SpecBridge MCP listing on Glama](https://glama.ai/mcp/servers/Owen-Systems/specbridge-mcp-server) to:

- browse the server's tools and check its quality score
- test the server online using [MCP Inspector](https://glama.ai/mcp/inspector)

## Quick Start (Local, Zero Dependencies, Node.js 18+)

```sh
git clone https://github.com/Owen-Systems/specbridge-mcp-server.git
cd specbridge-mcp-server

# Run test suite
npm test

# Start local stdio MCP server
npm start

# Or start local Streamable HTTP MCP server (default http://127.0.0.1:4175/mcp)
npm run http
```

## Client Configuration

### Claude Desktop / Cursor (`stdio`, no clone required)

```json
{
  "mcpServers": {
    "specbridge-mcp": {
      "command": "npx",
      "args": ["-y", "github:Owen-Systems/specbridge-mcp-server"]
    }
  }
}
```

Or point directly to a local clone:

```json
{
  "mcpServers": {
    "specbridge-mcp": {
      "command": "node",
      "args": ["/absolute/path/to/specbridge-mcp-server/cli.js"]
    }
  }
}
```

## CLI Usage

Passing no arguments (or `stdio`) starts the MCP `stdio` server. Subcommands let engineers and CI pipelines run the same deterministic engine directly:

```sh
node cli.js list
node cli.js lookup E2E-X5
node cli.js diff E2E-X5ME1 PR12-4DN --markdown
node cli.js diff E2E-X5ME1 E2E-X5MF1 --fail-on-conflict   # exits 2 on CONFLICT_DETECTED
node cli.js checklist E2E-X5ME1 PR12-4DN --json
node cli.js http                                          # local Streamable HTTP on :4175/mcp
```

## Local Air-Gapped Custom Catalog

Extend the built-in sample with your own verified plant or OEM part records completely offline via `--catalog` or `SPECBRIDGE_EXTRA_CATALOG` (strictly validated; unknown keys, duplicate IDs, and unverified empty `verified` entries fail fast):

```sh
node cli.js --catalog examples/custom-catalog.example.json lookup EX12-4N1
SPECBRIDGE_EXTRA_CATALOG=/path/to/custom-parts.json node mcp-stdio.js
```

See [examples/custom-catalog.example.json](examples/custom-catalog.example.json) for the JSON template.

## Docker

```sh
docker build -t specbridge-mcp .
docker run -i --rm specbridge-mcp
```

### Remote Streamable HTTP (`curl` quick test)

```sh
curl -sS -X POST https://specbridge-mcp.pages.dev/mcp \
  -H "Content-Type: application/json" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"diff_replacement_risks","arguments":{"source_part_id":"E2E-X5ME1","candidate_part_id":"PR12-4DN"}}}'
```

When running `npm run http` locally, replace the URL with `http://127.0.0.1:4175/mcp`. A health probe is available at `GET /health`.

## MCP Tools (4)

| Tool | Required Args | Description |
|---|---|---|
| `lookup_part_specs` | `query` (`category` optional) | Look up verified sensor specs, explicit `unverified_missing` fields, and multi-mapping ambiguity warnings. Never guesses missing data. |
| `disambiguate_part_number` | `query`, `observed_clues` | Narrow an ambiguous part prefix using nameplate clues (`thread_size`, `power_type`, `wiring_type`, `output_polarity`, `shielding`). |
| `diff_replacement_risks` | `source_part_id`, `candidate_part_id` | Compare a source part against a candidate replacement, returning a 3-state verdict (`COMPATIBLE_WITH_CHECKS`, `CONFLICT_DETECTED`, `AMBIGUOUS_MULTI_MAPPING`), 4-tier conflicts, citations, and mandatory disclaimer. |
| `get_field_checklist` | `source_part_id`, `candidate_part_id` | Generate prioritized on-site verification steps (multimeter, caliper, feeler gauge, OEM datasheet checks) for a candidate swap. |

## MCP Resources (2)

| URI / Template | MIME Type | Description |
|---|---|---|
| `specbridge://categories` | `application/json` | Published component categories, schema version (`1.0.0`), and engineering disclaimer. |
| `specbridge://part/{canonical_id}` | `application/json` | Verified specification JSON for an exact canonical part ID (e.g., `specbridge://part/OMRON-E2E-X5ME1`). |

## Dataset Scope (v0.1.0)

- **Category:** Cylindrical inductive proximity sensors (`inductive-proximity-sensors`).
- **Sample size:** 19 public records across Omron E2E (`12`) and Autonics PR (`7`) series, modeled over 15 electrical and mechanical attributes.
- **Explicit ambiguity groups (4):** `E2E-X5`, `E2E-X2`, `E2E-X10`, `PR12-4`.
- **Conflict severity levels (4):**
  - `FATAL_ELECTRICAL` — AC/DC, wiring configuration, NPN/PNP/AC-SCR polarity, NO/NC logic, or lower max load current.
  - `FATAL_MECHANICAL` — barrel thread mismatch or shielded-to-unshielded replacement.
  - `WARNING_OPERATING` — voltage window, sensing distance, response frequency, or unshielded-to-shielded shift.
  - `UNVERIFIED_MISSING` — parameter not verified on at least one side; must be confirmed in the latest OEM datasheet or on site.

## Disclaimer & Independence

> Verification aid only — not a certified drop-in replacement sign-off. Always confirm nameplate ratings, wiring, mechanical fit, and safety compliance against the latest manufacturer datasheet and on-site measurements before energizing equipment.

Independent third-party verification tool. Not affiliated with, endorsed by, or sponsored by Omron or Autonics.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for guidelines on adding verified public OEM specification records and tests.

## License

[MIT](LICENSE)
