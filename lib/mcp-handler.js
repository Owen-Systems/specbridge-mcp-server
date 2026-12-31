const {
  CATEGORY,
  PARTS,
  ENGINEERING_DISCLAIMER,
  lookupPartSpecs,
  disambiguatePartNumber,
  diffReplacementRisks,
  getFieldChecklist,
} = require('./spec-engine');

const SUPPORTED_PROTOCOL_VERSION = '2025-06-18';
const SERVER_INFO = {
  name: 'specbridge-mcp',
  version: '0.1.0',
};

const TOOLS = [
  {
    name: 'lookup_part_specs',
    description: 'Look up verified industrial sensor specifications, explicit unverified_missing fields, and multi-mapping ambiguity warnings. Never guesses missing data.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string', description: 'Part number or prefix (e.g. E2E-X5ME1 or ambiguous prefix E2E-X5).' },
        category: { type: 'string', description: 'Optional category slug (currently inductive-proximity-sensors).' },
      },
      required: ['query'],
    },
  },
  {
    name: 'disambiguate_part_number',
    description: 'Narrow down an ambiguous part prefix using observed nameplate clues such as thread_size, power_type, wiring_type, or output_polarity.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        observed_clues: {
          type: 'object',
          properties: {
            thread_size: { type: 'string' },
            power_type: { type: 'string' },
            wiring_type: { type: 'string' },
            output_polarity: { type: 'string' },
            shielding: { type: 'string' },
          },
        },
      },
      required: ['query', 'observed_clues'],
    },
  },
  {
    name: 'diff_replacement_risks',
    description: 'Deterministically compare a source part against a candidate replacement, returning a 3-state verdict, 4-level risk conflicts, citations, and mandatory engineering disclaimer.',
    inputSchema: {
      type: 'object',
      properties: {
        source_part_id: { type: 'string' },
        candidate_part_id: { type: 'string' },
      },
      required: ['source_part_id', 'candidate_part_id'],
    },
  },
  {
    name: 'get_field_checklist',
    description: 'Generate prioritized on-site verification steps (multimeter, caliper, datasheet check) for a source/candidate part pair.',
    inputSchema: {
      type: 'object',
      properties: {
        source_part_id: { type: 'string' },
        candidate_part_id: { type: 'string' },
      },
      required: ['source_part_id', 'candidate_part_id'],
    },
  },
];

function ok(id, result) {
  return { jsonrpc: '2.0', id, result };
}

function err(id, code, message) {
  return { jsonrpc: '2.0', id: id !== undefined ? id : null, error: { code, message } };
}

function handleMcpMessage(message) {
  if (!message || typeof message !== 'object' || message.jsonrpc !== '2.0' || typeof message.method !== 'string') {
    return err(message?.id, -32600, 'Invalid JSON-RPC 2.0 request.');
  }

  // Notifications have no id and produce no JSON-RPC response.
  if (message.id === undefined) {
    return null;
  }

  const { id, method, params = {} } = message;

  if (method === 'initialize') {
    return ok(id, {
      protocolVersion: SUPPORTED_PROTOCOL_VERSION,
      capabilities: {
        tools: { listChanged: false },
        resources: { listChanged: false },
      },
      serverInfo: SERVER_INFO,
      instructions: ENGINEERING_DISCLAIMER,
    });
  }

  if (method === 'ping') {
    return ok(id, {});
  }

  if (method === 'tools/list') {
    return ok(id, { tools: TOOLS });
  }

  if (method === 'tools/call') {
    const name = params?.name;
    const args = params?.arguments || {};
    let payload;
    if (name === 'lookup_part_specs') {
      payload = lookupPartSpecs(args.query, args.category);
    } else if (name === 'disambiguate_part_number') {
      payload = disambiguatePartNumber(args.query, args.observed_clues);
    } else if (name === 'diff_replacement_risks') {
      payload = diffReplacementRisks(args.source_part_id, args.candidate_part_id);
    } else if (name === 'get_field_checklist') {
      payload = getFieldChecklist(args.source_part_id, args.candidate_part_id);
    } else {
      return err(id, -32601, `Unknown tool: ${name}`);
    }
    return ok(id, {
      content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
      structuredContent: payload,
      isError: false,
    });
  }

  if (method === 'resources/list') {
    const resources = [
      {
        uri: 'specbridge://categories',
        name: 'Published component categories',
        mimeType: 'application/json',
      },
      ...PARTS.map(p => ({
        uri: `specbridge://part/${p.canonical_id}`,
        name: `${p.manufacturer} ${p.mpn}`,
        mimeType: 'application/json',
      })),
    ];
    return ok(id, { resources });
  }

  if (method === 'resources/templates/list') {
    return ok(id, {
      resourceTemplates: [
        {
          uriTemplate: 'specbridge://part/{canonical_id}',
          name: 'Verified sensor specification by canonical ID',
          mimeType: 'application/json',
        },
      ],
    });
  }

  if (method === 'resources/read') {
    const uri = params?.uri;
    if (uri === 'specbridge://categories') {
      return ok(id, {
        contents: [
          {
            uri,
            mimeType: 'application/json',
            text: JSON.stringify({ categories: [CATEGORY], engineering_disclaimer: ENGINEERING_DISCLAIMER }, null, 2),
          },
        ],
      });
    }
    if (typeof uri === 'string' && uri.startsWith('specbridge://part/')) {
      const partId = uri.slice('specbridge://part/'.length);
      const result = lookupPartSpecs(partId);
      if (result.status !== 'EXACT_MATCH') {
        return err(id, -32002, `Resource not found: ${uri}`);
      }
      return ok(id, {
        contents: [{ uri, mimeType: 'application/json', text: JSON.stringify(result, null, 2) }],
      });
    }
    return err(id, -32002, `Unknown resource URI: ${uri}`);
  }

  return err(id, -32601, `Method not found: ${method}`);
}

function handleMcpPayload(payload) {
  if (Array.isArray(payload)) {
    if (payload.length === 0 || payload.length > 10) {
      return err(null, -32600, 'Batch must contain between 1 and 10 JSON-RPC requests.');
    }
    const replies = payload.map(item => handleMcpMessage(item)).filter(r => r !== null);
    return replies.length > 0 ? replies : null;
  }
  return handleMcpMessage(payload);
}

module.exports = {
  SUPPORTED_PROTOCOL_VERSION,
  SERVER_INFO,
  TOOLS,
  handleMcpMessage,
  handleMcpPayload,
};
