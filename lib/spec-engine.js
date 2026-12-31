const {
  CATEGORY: BASE_CATEGORY,
  SOURCE_DOCUMENTS: BASE_SOURCE_DOCUMENTS,
  PARTS: BASE_PARTS,
  AMBIGUITY_GROUPS: BASE_AMBIGUITY_GROUPS,
} = require('./catalog-data');
const { validateAndNormalizeExtraCatalog, loadExtraCatalogFromFile } = require('./extra-catalog');

const ENGINEERING_DISCLAIMER =
  'Verification aid only — not a certified drop-in replacement sign-off. Always confirm nameplate ratings, wiring, mechanical fit, and safety compliance against the latest manufacturer datasheet and on-site measurements before energizing equipment.';

const ATTR_ORDER = [
  'power_type',
  'voltage_min_v',
  'voltage_max_v',
  'wiring_type',
  'output_polarity',
  'output_logic',
  'max_load_current_ma',
  'thread_size',
  'shielding',
  'sensing_distance_mm',
  'response_freq_hz',
  'ip_rating',
  'leakage_current_ma',
  'residual_voltage_v',
  'ambient_temp_c',
];

function normalizeToken(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function buildSpecEngine(normalizedExtra = null) {
  const SOURCE_DOCUMENTS = normalizedExtra
    ? { ...BASE_SOURCE_DOCUMENTS, ...normalizedExtra.source_documents }
    : BASE_SOURCE_DOCUMENTS;
  const PARTS = normalizedExtra
    ? [...BASE_PARTS, ...normalizedExtra.parts]
    : BASE_PARTS;
  const AMBIGUITY_GROUPS = normalizedExtra
    ? [...BASE_AMBIGUITY_GROUPS, ...normalizedExtra.ambiguity_groups]
    : BASE_AMBIGUITY_GROUPS;
  const CATEGORY = { ...BASE_CATEGORY, part_count: PARTS.length };

  function getPartById(idOrQuery) {
  if (!idOrQuery) return null;
  const exact = PARTS.find(p => p.canonical_id === idOrQuery);
  if (exact) return exact;
  const key = normalizeToken(idOrQuery);
  return PARTS.find(p => p.aliases.some(a => normalizeToken(a) === key) || normalizeToken(p.canonical_id) === key) || null;
}

function getMissingFields(part) {
  return ATTR_ORDER.filter(k => part.specs[k] && part.specs[k].status === 'unverified_missing');
}

function formatPartSummary(part) {
  return {
    canonical_id: part.canonical_id,
    manufacturer: part.manufacturer,
    mpn: part.mpn,
    category: part.category,
    source_doc: SOURCE_DOCUMENTS[part.source_doc_id],
    specs: part.specs,
    unverified_missing: getMissingFields(part),
  };
}

function lookupPartSpecs(query, category) {
  if (category && category !== CATEGORY.slug) {
    return {
      status: 'NOT_FOUND',
      query,
      matches: [],
      message: `Category "${category}" is not yet published. Available: ${CATEGORY.slug}.`,
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }
  const key = normalizeToken(query);
  if (!key) {
    return {
      status: 'NOT_FOUND',
      query,
      matches: [],
      message: 'Enter a part number or series prefix.',
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }

  const ambGroup = AMBIGUITY_GROUPS.find(g => g.code_key === key);
  if (ambGroup) {
    const members = ambGroup.member_ids.map(id => formatPartSummary(getPartById(id)));
    return {
      status: 'AMBIGUOUS_MULTI_MAPPING',
      query,
      ambiguity_group: {
        display_code: ambGroup.display_code,
        warning_summary: ambGroup.warning_summary,
        disambiguation_prompts: ambGroup.disambiguation_prompts,
      },
      matches: members,
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }

  const exactPart = getPartById(query);
  if (exactPart) {
    return {
      status: 'EXACT_MATCH',
      query,
      matches: [formatPartSummary(exactPart)],
      unverified_missing: getMissingFields(exactPart),
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }

  const prefixMatches = PARTS.filter(
    p =>
      normalizeToken(p.mpn).includes(key) ||
      p.aliases.some(a => normalizeToken(a).includes(key))
  );
  if (prefixMatches.length > 1) {
    return {
      status: 'AMBIGUOUS_MULTI_MAPPING',
      query,
      ambiguity_group: {
        display_code: query,
        warning_summary: `Query "${query}" matched ${prefixMatches.length} distinct catalog records.`,
        disambiguation_prompts: [
          { key: 'thread_size', question: 'Confirm barrel thread size (M8 / M12 / M18 / M30).' },
          { key: 'power_type', question: 'Confirm supply type (DC or AC).' },
          { key: 'output_polarity', question: 'Confirm output polarity (NPN / PNP / DC-2W-polarized / AC-SCR).' },
        ],
      },
      matches: prefixMatches.map(formatPartSummary),
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }
  if (prefixMatches.length === 1) {
    return {
      status: 'EXACT_MATCH',
      query,
      matches: [formatPartSummary(prefixMatches[0])],
      unverified_missing: getMissingFields(prefixMatches[0]),
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }

  return {
    status: 'NOT_FOUND',
    query,
    matches: [],
    message: 'Part not found in the current public Phase 0 sample. Do not guess specifications — submit a part request.',
    engineering_disclaimer: ENGINEERING_DISCLAIMER,
  };
}

function disambiguatePartNumber(query, observedClues = {}) {
  const lookup = lookupPartSpecs(query);
  if (lookup.status !== 'AMBIGUOUS_MULTI_MAPPING') return lookup;

  const clueEntries = Object.entries(observedClues || {}).filter(([, val]) => val !== undefined && val !== null && String(val).trim() !== '');
  const narrowed = lookup.matches.filter(part => {
    return clueEntries.every(([k, val]) => {
      const attr = part.specs[k];
      if (!attr || attr.status !== 'verified') return false;
      return String(attr.value).toLowerCase() === String(val).trim().toLowerCase();
    });
  });

  if (narrowed.length === 1) {
    return {
      status: 'EXACT_MATCH',
      query,
      observed_clues: observedClues,
      matches: narrowed,
      unverified_missing: narrowed[0].unverified_missing,
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }

  const remainingPrompts = (lookup.ambiguity_group?.disambiguation_prompts || []).filter(
    p => !clueEntries.some(([k]) => k === p.key)
  );
  return {
    status: 'AMBIGUOUS_MULTI_MAPPING',
    query,
    observed_clues: observedClues,
    matches: narrowed,
    remaining_prompts: remainingPrompts,
    engineering_disclaimer: ENGINEERING_DISCLAIMER,
  };
}

function citationFor(part, key) {
  const spec = part.specs[key];
  if (!spec || spec.status !== 'verified') return 'Missing / unverified';
  return `${SOURCE_DOCUMENTS[spec.source_doc_id].manufacturer} public spec (${spec.source_page})`;
}

function diffReplacementRisks(sourceIdOrQuery, candidateIdOrQuery) {
  const srcLookup = lookupPartSpecs(sourceIdOrQuery);
  const candLookup = lookupPartSpecs(candidateIdOrQuery);

  if (srcLookup.status === 'AMBIGUOUS_MULTI_MAPPING' || candLookup.status === 'AMBIGUOUS_MULTI_MAPPING') {
    return {
      verdict: 'AMBIGUOUS_MULTI_MAPPING',
      schema_version: CATEGORY.schema_version,
      source: srcLookup,
      candidate: candLookup,
      conflicts: [],
      missing_fields: [],
      comparison_rows: [],
      citations: [],
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }

  if (srcLookup.status !== 'EXACT_MATCH' || candLookup.status !== 'EXACT_MATCH') {
    return {
      verdict: 'NOT_FOUND',
      schema_version: CATEGORY.schema_version,
      source: srcLookup,
      candidate: candLookup,
      conflicts: [],
      missing_fields: [],
      comparison_rows: [],
      citations: [],
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }

  const src = getPartById(srcLookup.matches[0].canonical_id);
  const cand = getPartById(candLookup.matches[0].canonical_id);
  const conflicts = [];
  const missingFields = [];
  const comparisonRows = [];

  for (const key of ATTR_ORDER) {
    const a = src.specs[key];
    const b = cand.specs[key];
    const isMissing = !a || !b || a.status === 'unverified_missing' || b.status === 'unverified_missing';
    let rowStatus = 'MATCH';

    if (isMissing) {
      rowStatus = 'UNVERIFIED_MISSING';
      missingFields.push(key);
      conflicts.push({
        level: 'UNVERIFIED_MISSING',
        attr_key: key,
        message: `${key} is missing on at least one side — verify directly in OEM datasheet or on site before replacing.`,
        source_val: a && a.status === 'verified' ? `${a.value}${a.unit ? ' ' + a.unit : ''}` : 'UNVERIFIED_MISSING',
        candidate_val: b && b.status === 'verified' ? `${b.value}${b.unit ? ' ' + b.unit : ''}` : 'UNVERIFIED_MISSING',
      });
    } else if (key === 'power_type' && a.value !== b.value) {
      rowStatus = 'FATAL_ELECTRICAL';
      conflicts.push({
        level: 'FATAL_ELECTRICAL',
        attr_key: key,
        message: `Power supply mismatch (${a.value} vs ${b.value}). Energizing will damage the sensor or controller.`,
        source_val: a.value,
        candidate_val: b.value,
      });
    } else if (key === 'wiring_type' && a.value !== b.value) {
      rowStatus = 'FATAL_ELECTRICAL';
      conflicts.push({
        level: 'FATAL_ELECTRICAL',
        attr_key: key,
        message: `Wiring configuration mismatch (${a.value} vs ${b.value}). Terminals are not interchangeable.`,
        source_val: a.value,
        candidate_val: b.value,
      });
    } else if (key === 'output_polarity' && a.value !== b.value) {
      rowStatus = 'FATAL_ELECTRICAL';
      conflicts.push({
        level: 'FATAL_ELECTRICAL',
        attr_key: key,
        message: `Output polarity mismatch (${a.value} vs ${b.value}). Incompatible with PLC input sinking/sourcing wiring.`,
        source_val: a.value,
        candidate_val: b.value,
      });
    } else if (key === 'output_logic' && a.value !== b.value) {
      rowStatus = 'FATAL_ELECTRICAL';
      conflicts.push({
        level: 'FATAL_ELECTRICAL',
        attr_key: key,
        message: `Output switching logic mismatch (${a.value} vs ${b.value}).`,
        source_val: a.value,
        candidate_val: b.value,
      });
    } else if (key === 'max_load_current_ma' && Number(b.value) < Number(a.value)) {
      rowStatus = 'FATAL_ELECTRICAL';
      conflicts.push({
        level: 'FATAL_ELECTRICAL',
        attr_key: key,
        message: `Candidate max load current (${b.value} mA) is lower than source (${a.value} mA).`,
        source_val: `${a.value} mA`,
        candidate_val: `${b.value} mA`,
      });
    } else if (key === 'voltage_min_v' && Number(b.value) > Number(a.value)) {
      rowStatus = 'WARNING_OPERATING';
      conflicts.push({
        level: 'WARNING_OPERATING',
        attr_key: key,
        message: `Candidate minimum voltage (${b.value} ${b.unit}) is higher than source (${a.value} ${a.unit}). Check actual supply voltage.`,
        source_val: `${a.value} ${a.unit}`,
        candidate_val: `${b.value} ${b.unit}`,
      });
    } else if (key === 'voltage_max_v' && Number(b.value) < Number(a.value)) {
      rowStatus = 'WARNING_OPERATING';
      conflicts.push({
        level: 'WARNING_OPERATING',
        attr_key: key,
        message: `Candidate maximum voltage (${b.value} ${b.unit}) is lower than source (${a.value} ${a.unit}).`,
        source_val: `${a.value} ${a.unit}`,
        candidate_val: `${b.value} ${b.unit}`,
      });
    } else if (key === 'thread_size' && a.value !== b.value) {
      rowStatus = 'FATAL_MECHANICAL';
      conflicts.push({
        level: 'FATAL_MECHANICAL',
        attr_key: key,
        message: `Barrel thread mismatch (${a.value} vs ${b.value}). Will not mount in existing bracket/bore.`,
        source_val: a.value,
        candidate_val: b.value,
      });
    } else if (key === 'shielding' && a.value !== b.value) {
      if (a.value === 'shielded' && b.value === 'unshielded') {
        rowStatus = 'FATAL_MECHANICAL';
        conflicts.push({
          level: 'FATAL_MECHANICAL',
          attr_key: key,
          message: 'Replacing shielded (flush) with unshielded (non-flush) causes false triggering if mounted in metal.',
          source_val: a.value,
          candidate_val: b.value,
        });
      } else {
        rowStatus = 'WARNING_OPERATING';
        conflicts.push({
          level: 'WARNING_OPERATING',
          attr_key: key,
          message: 'Mounting changed from unshielded to shielded — verify target clearance and sensing margin.',
          source_val: a.value,
          candidate_val: b.value,
        });
      }
    } else if (key === 'sensing_distance_mm' && Number(b.value) !== Number(a.value)) {
      rowStatus = 'WARNING_OPERATING';
      conflicts.push({
        level: 'WARNING_OPERATING',
        attr_key: key,
        message: Number(b.value) < Number(a.value)
          ? `Sensing distance shortened (${a.value} mm -> ${b.value} mm). Verify target gap.`
          : `Sensing distance changed (${a.value} mm -> ${b.value} mm). Verify adjacent metal/target clearance.`,
        source_val: `${a.value} mm`,
        candidate_val: `${b.value} mm`,
      });
    } else if (key === 'response_freq_hz' && Number(b.value) < Number(a.value)) {
      rowStatus = 'WARNING_OPERATING';
      conflicts.push({
        level: 'WARNING_OPERATING',
        attr_key: key,
        message: `Response frequency reduced (${a.value} Hz -> ${b.value} Hz). Confirm high-speed pulse counting requirements.`,
        source_val: `${a.value} Hz`,
        candidate_val: `${b.value} Hz`,
      });
    }

    comparisonRows.push({
      attr_key: key,
      source_value: a && a.status === 'verified' ? `${a.value}${a.unit ? ' ' + a.unit : ''}` : 'UNVERIFIED_MISSING',
      candidate_value: b && b.status === 'verified' ? `${b.value}${b.unit ? ' ' + b.unit : ''}` : 'UNVERIFIED_MISSING',
      status: rowStatus,
      source_citation: citationFor(src, key),
      candidate_citation: citationFor(cand, key),
    });
  }

  const hasFatal = conflicts.some(c => c.level === 'FATAL_ELECTRICAL' || c.level === 'FATAL_MECHANICAL');
  const verdict = hasFatal ? 'CONFLICT_DETECTED' : 'COMPATIBLE_WITH_CHECKS';
  const citations = [SOURCE_DOCUMENTS[src.source_doc_id], SOURCE_DOCUMENTS[cand.source_doc_id]].filter(
    (doc, idx, arr) => arr.findIndex(d => d.id === doc.id) === idx
  );

  return {
    verdict,
    schema_version: CATEGORY.schema_version,
    source: formatPartSummary(src),
    candidate: formatPartSummary(cand),
    conflicts,
    missing_fields: missingFields,
    comparison_rows: comparisonRows,
    citations,
    engineering_disclaimer: ENGINEERING_DISCLAIMER,
  };
}

function getFieldChecklist(sourceIdOrQuery, candidateIdOrQuery) {
  const diff = diffReplacementRisks(sourceIdOrQuery, candidateIdOrQuery);
  if (diff.verdict === 'AMBIGUOUS_MULTI_MAPPING') {
    return {
      verdict: diff.verdict,
      steps: [
        { priority: 'CRITICAL', tool_needed: 'Flashlight / Nameplate photo', instruction: 'Resolve ambiguous part prefix by reading full suffix, supply type, and wire count directly on the installed sensor.', linked_attr_keys: ['thread_size', 'power_type', 'output_polarity'] },
      ],
      engineering_disclaimer: ENGINEERING_DISCLAIMER,
    };
  }
  if (diff.verdict === 'NOT_FOUND') {
    return { verdict: 'NOT_FOUND', steps: [], engineering_disclaimer: ENGINEERING_DISCLAIMER };
  }

  const steps = [];
  for (const c of diff.conflicts) {
    if (c.level === 'FATAL_ELECTRICAL') {
      steps.push({
        priority: 'CRITICAL',
        tool_needed: 'Multimeter & PLC I/O schematic',
        instruction: `STOP: ${c.message} Confirm supply voltage, wire count, and PLC common terminal polarity before energizing.`,
        linked_attr_keys: [c.attr_key],
      });
    } else if (c.level === 'FATAL_MECHANICAL') {
      steps.push({
        priority: 'CRITICAL',
        tool_needed: 'Caliper / Thread gauge',
        instruction: `STOP: ${c.message} Measure existing bore/bracket and check flush vs non-flush clearance.`,
        linked_attr_keys: [c.attr_key],
      });
    } else if (c.level === 'WARNING_OPERATING') {
      steps.push({
        priority: 'HIGH',
        tool_needed: 'Feeler gauge / Process spec',
        instruction: `Check operating margin: ${c.message}`,
        linked_attr_keys: [c.attr_key],
      });
    }
  }
  if (diff.missing_fields.length > 0) {
    steps.push({
      priority: 'HIGH',
      tool_needed: 'Latest OEM datasheet PDF',
      instruction: `Verify unverified/missing parameters before sign-off: ${diff.missing_fields.join(', ')}.`,
      linked_attr_keys: diff.missing_fields,
    });
  }
  steps.push({
    priority: 'STANDARD',
    tool_needed: 'Bench power check',
    instruction: 'Confirm LED switching state and load output with target material prior to full machine restart.',
    linked_attr_keys: ['output_logic'],
  });

  return {
    verdict: diff.verdict,
    schema_version: diff.schema_version,
    steps,
    engineering_disclaimer: ENGINEERING_DISCLAIMER,
  };
}

function formatVerificationMarkdown(diff, checklist) {
  if (!diff || !diff.source || !diff.candidate || diff.verdict === 'AMBIGUOUS_MULTI_MAPPING' || diff.verdict === 'NOT_FOUND') {
    return `# SpecBridge MCP Verification Sheet\n\nStatus: ${diff?.verdict || 'UNKNOWN'}\n\n${ENGINEERING_DISCLAIMER}\n`;
  }
  const lines = [
    `# SpecBridge MCP — Component Replacement Verification Sheet`,
    ``,
    `- **Verdict:** \`${diff.verdict}\` (schema \`${diff.schema_version}\`)`,
    `- **Source:** ${diff.source.manufacturer} \`${diff.source.mpn}\``,
    `- **Candidate:** ${diff.candidate.manufacturer} \`${diff.candidate.mpn}\``,
    ``,
    `## Parameter Comparison`,
    `| Parameter | Source | Candidate | Status |`,
    `|---|---|---|---|`,
    ...diff.comparison_rows.map(r => `| \`${r.attr_key}\` | ${r.source_value} | ${r.candidate_value} | \`${r.status}\` |`),
    ``,
    `## On-Site Verification Checklist`,
    ...(checklist?.steps || []).map(s => `- [ ] **[${s.priority}]** (${s.tool_needed}) ${s.instruction}`),
    ``,
    `## Sign-off`,
    `- Engineer: ___________________   Date: ___________`,
    `- Buyer / Approver: ___________   Date: ___________`,
    ``,
    `> ${ENGINEERING_DISCLAIMER}`,
  ];
  return lines.join('\n');
}

  return {
    ENGINEERING_DISCLAIMER,
    ATTR_ORDER,
    CATEGORY,
    SOURCE_DOCUMENTS,
    PARTS,
    AMBIGUITY_GROUPS,
    normalizeToken,
    lookupPartSpecs,
    disambiguatePartNumber,
    diffReplacementRisks,
    getFieldChecklist,
    formatVerificationMarkdown,
  };
}

function createSpecEngine(extraCatalog = null) {
  if (!extraCatalog) return buildSpecEngine(null);
  const normalized = validateAndNormalizeExtraCatalog(
    extraCatalog,
    BASE_PARTS,
    BASE_SOURCE_DOCUMENTS,
    BASE_AMBIGUITY_GROUPS,
    ATTR_ORDER,
    BASE_CATEGORY.slug
  );
  return buildSpecEngine(normalized);
}

const defaultExtra = process.env.SPECBRIDGE_EXTRA_CATALOG
  ? loadExtraCatalogFromFile(
      process.env.SPECBRIDGE_EXTRA_CATALOG,
      BASE_PARTS,
      BASE_SOURCE_DOCUMENTS,
      BASE_AMBIGUITY_GROUPS,
      ATTR_ORDER,
      BASE_CATEGORY.slug
    )
  : null;
const defaultEngine = buildSpecEngine(defaultExtra);

module.exports = {
  ...defaultEngine,
  createSpecEngine,
};
