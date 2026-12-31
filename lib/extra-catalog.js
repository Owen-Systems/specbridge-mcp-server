const fs = require('node:fs');

function isPlainObject(value) {
  return Boolean(value && typeof value === 'object' && !Array.isArray(value));
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || !value.trim()) {
    throw new Error(`${label} must be a non-empty string.`);
  }
  return value.trim();
}

function normalizeToken(raw) {
  if (typeof raw !== 'string') return '';
  return raw.toUpperCase().replace(/[^A-Z0-9]/g, '');
}

function validateAndNormalizeExtraCatalog(
  rawObj,
  builtInParts,
  builtInSourceDocs,
  builtInAmbiguityGroups,
  attrOrder,
  categorySlug = 'inductive-proximity-sensors'
) {
  if (!isPlainObject(rawObj)) {
    throw new Error('Extra catalog root must be a JSON object.');
  }

  const attrSet = new Set(attrOrder);
  const extraSourceDocs = {};
  const mergedSourceDocs = { ...builtInSourceDocs };

  if (rawObj.source_documents !== undefined) {
    if (!isPlainObject(rawObj.source_documents)) {
      throw new Error('Extra catalog source_documents must be an object map.');
    }
    for (const [docKey, doc] of Object.entries(rawObj.source_documents)) {
      if (!isPlainObject(doc)) {
        throw new Error(`source_documents.${docKey} must be an object.`);
      }
      const id = assertNonEmptyString(doc.id, `source_documents.${docKey}.id`);
      if (id !== docKey) {
        throw new Error(`source_documents.${docKey}.id ("${id}") must match its object key "${docKey}".`);
      }
      if (Object.prototype.hasOwnProperty.call(builtInSourceDocs, id)) {
        throw new Error(`Duplicate source document id "${id}" collides with built-in catalog.`);
      }
      extraSourceDocs[id] = {
        id,
        manufacturer: assertNonEmptyString(doc.manufacturer, `source_documents.${docKey}.manufacturer`),
        title: assertNonEmptyString(doc.title, `source_documents.${docKey}.title`),
        page_ref: assertNonEmptyString(doc.page_ref, `source_documents.${docKey}.page_ref`),
      };
      mergedSourceDocs[id] = extraSourceDocs[id];
    }
  }

  const rawParts = rawObj.parts === undefined ? [] : rawObj.parts;
  if (!Array.isArray(rawParts)) {
    throw new Error('Extra catalog parts must be an array.');
  }

  const knownCanonicalIds = new Set(builtInParts.map(p => p.canonical_id));
  const extraParts = [];

  for (let i = 0; i < rawParts.length; i += 1) {
    const item = rawParts[i];
    const label = `parts[${i}]`;
    if (!isPlainObject(item)) {
      throw new Error(`${label} must be an object.`);
    }

    const canonicalId = assertNonEmptyString(item.canonical_id, `${label}.canonical_id`);
    if (knownCanonicalIds.has(canonicalId)) {
      throw new Error(`Duplicate canonical_id "${canonicalId}" in extra catalog.`);
    }

    const manufacturer = assertNonEmptyString(item.manufacturer, `${label}.manufacturer`);
    const mpn = assertNonEmptyString(item.mpn, `${label}.mpn`);
    const sourceDocId = assertNonEmptyString(item.source_doc_id, `${label}.source_doc_id`);
    if (!Object.prototype.hasOwnProperty.call(mergedSourceDocs, sourceDocId)) {
      throw new Error(`${label}.source_doc_id "${sourceDocId}" is not defined in source_documents.`);
    }

    const category = item.category === undefined ? categorySlug : assertNonEmptyString(item.category, `${label}.category`);
    if (category !== categorySlug) {
      throw new Error(`${label}.category "${category}" is not supported (expected "${categorySlug}").`);
    }

    let aliases = [];
    if (item.aliases !== undefined) {
      if (!Array.isArray(item.aliases)) {
        throw new Error(`${label}.aliases must be an array of non-empty strings.`);
      }
      aliases = item.aliases.map((alias, idx) => assertNonEmptyString(alias, `${label}.aliases[${idx}]`));
    }
    if (!aliases.some(a => normalizeToken(a) === normalizeToken(mpn))) {
      aliases.unshift(mpn);
    }

    if (!isPlainObject(item.specs)) {
      throw new Error(`${label}.specs must be an object.`);
    }
    for (const key of Object.keys(item.specs)) {
      if (!attrSet.has(key)) {
        throw new Error(`${label}.specs contains unknown attribute "${key}".`);
      }
    }

    const normalizedSpecs = {};
    for (const key of attrOrder) {
      const entry = item.specs[key];
      if (entry === undefined) {
        normalizedSpecs[key] = {
          status: 'unverified_missing',
          value: null,
          unit: null,
          source_doc_id: null,
          source_page: null,
          note: 'Not confirmed in custom catalog — verify in latest OEM datasheet and on site.',
        };
        continue;
      }

      if (!isPlainObject(entry)) {
        throw new Error(`${label}.specs.${key} must be an object.`);
      }
      if (entry.status === 'unverified_missing') {
        normalizedSpecs[key] = {
          status: 'unverified_missing',
          value: null,
          unit: null,
          source_doc_id: null,
          source_page: null,
          note: typeof entry.note === 'string' && entry.note.trim()
            ? entry.note.trim()
            : 'Not confirmed in custom catalog — verify in latest OEM datasheet and on site.',
        };
        continue;
      }
      if (entry.status !== 'verified') {
        throw new Error(`${label}.specs.${key}.status must be "verified" or "unverified_missing".`);
      }
      if (entry.value === null || entry.value === undefined || (typeof entry.value === 'string' && !entry.value.trim())) {
        throw new Error(`${label}.specs.${key}.value is required when status is "verified".`);
      }
      if (entry.unit !== undefined && entry.unit !== null && typeof entry.unit !== 'string') {
        throw new Error(`${label}.specs.${key}.unit must be a string or null.`);
      }

      const specDocId = entry.source_doc_id === undefined || entry.source_doc_id === null
        ? sourceDocId
        : assertNonEmptyString(entry.source_doc_id, `${label}.specs.${key}.source_doc_id`);
      if (!Object.prototype.hasOwnProperty.call(mergedSourceDocs, specDocId)) {
        throw new Error(`${label}.specs.${key}.source_doc_id "${specDocId}" is not defined in source_documents.`);
      }
      const sourcePage = entry.source_page === undefined || entry.source_page === null
        ? mergedSourceDocs[specDocId].page_ref
        : assertNonEmptyString(entry.source_page, `${label}.specs.${key}.source_page`);

      normalizedSpecs[key] = {
        status: 'verified',
        value: typeof entry.value === 'string' ? entry.value.trim() : entry.value,
        unit: entry.unit === undefined || entry.unit === null || !entry.unit.trim() ? null : entry.unit.trim(),
        source_doc_id: specDocId,
        source_page: sourcePage,
      };
    }

    knownCanonicalIds.add(canonicalId);
    extraParts.push({
      canonical_id: canonicalId,
      manufacturer,
      mpn,
      aliases,
      category,
      source_doc_id: sourceDocId,
      specs: normalizedSpecs,
    });
  }

  const rawGroups = rawObj.ambiguity_groups === undefined ? [] : rawObj.ambiguity_groups;
  if (!Array.isArray(rawGroups)) {
    throw new Error('Extra catalog ambiguity_groups must be an array.');
  }

  const knownCodeKeys = new Set(builtInAmbiguityGroups.map(g => g.code_key));
  const extraAmbiguityGroups = [];

  for (let i = 0; i < rawGroups.length; i += 1) {
    const grp = rawGroups[i];
    const label = `ambiguity_groups[${i}]`;
    if (!isPlainObject(grp)) {
      throw new Error(`${label} must be an object.`);
    }
    const displayCode = assertNonEmptyString(grp.display_code, `${label}.display_code`);
    const codeKey = normalizeToken(displayCode);
    if (!codeKey) {
      throw new Error(`${label}.display_code must contain alphanumeric characters.`);
    }
    if (knownCodeKeys.has(codeKey)) {
      throw new Error(`Duplicate ambiguity group code_key "${codeKey}" from display_code "${displayCode}".`);
    }
    const warningSummary = assertNonEmptyString(grp.warning_summary, `${label}.warning_summary`);
    if (!Array.isArray(grp.member_ids) || grp.member_ids.length === 0) {
      throw new Error(`${label}.member_ids must be a non-empty array.`);
    }
    const memberIds = grp.member_ids.map((id, idx) => {
      const clean = assertNonEmptyString(id, `${label}.member_ids[${idx}]`);
      if (!knownCanonicalIds.has(clean)) {
        throw new Error(`${label}.member_ids[${idx}] "${clean}" does not match any known canonical_id.`);
      }
      return clean;
    });
    if (!Array.isArray(grp.disambiguation_prompts) || grp.disambiguation_prompts.length === 0) {
      throw new Error(`${label}.disambiguation_prompts must be a non-empty array.`);
    }
    const prompts = grp.disambiguation_prompts.map((p, idx) => {
      if (!isPlainObject(p)) {
        throw new Error(`${label}.disambiguation_prompts[${idx}] must be an object.`);
      }
      const key = assertNonEmptyString(p.key, `${label}.disambiguation_prompts[${idx}].key`);
      if (!attrSet.has(key)) {
        throw new Error(`${label}.disambiguation_prompts[${idx}].key "${key}" is not a known attribute.`);
      }
      const question = assertNonEmptyString(p.question, `${label}.disambiguation_prompts[${idx}].question`);
      return { key, question };
    });

    knownCodeKeys.add(codeKey);
    extraAmbiguityGroups.push({
      code_key: codeKey,
      display_code: displayCode,
      warning_summary: warningSummary,
      member_ids: memberIds,
      disambiguation_prompts: prompts,
    });
  }

  return {
    source_documents: extraSourceDocs,
    parts: extraParts,
    ambiguity_groups: extraAmbiguityGroups,
  };
}

function loadExtraCatalogFromFile(
  filePath,
  builtInParts,
  builtInSourceDocs,
  builtInAmbiguityGroups,
  attrOrder,
  categorySlug = 'inductive-proximity-sensors'
) {
  const cleanPath = assertNonEmptyString(filePath, 'SPECBRIDGE_EXTRA_CATALOG');
  const rawText = fs.readFileSync(cleanPath, 'utf8');
  let parsed;
  try {
    parsed = JSON.parse(rawText);
  } catch (err) {
    throw new Error(`Invalid JSON in extra catalog "${cleanPath}": ${err.message}`);
  }
  return validateAndNormalizeExtraCatalog(
    parsed,
    builtInParts,
    builtInSourceDocs,
    builtInAmbiguityGroups,
    attrOrder,
    categorySlug
  );
}

module.exports = {
  validateAndNormalizeExtraCatalog,
  loadExtraCatalogFromFile,
};
