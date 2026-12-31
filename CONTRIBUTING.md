# Contributing to SpecBridge MCP Server

Thank you for helping make industrial component verification safer for engineers and AI agents.

## Adding or Updating Component Specifications

1. **Public OEM sources only:** Submit specifications drawn from official, publicly available manufacturer documentation. Do not copy proprietary or paywalled databases.
2. **Never guess or fabricate:**
   - Do not invent PDF page numbers or revision IDs.
   - If a parameter cannot be confirmed in public documentation, mark it explicitly with `m()` (`unverified_missing`) in `lib/catalog-data.js`.
3. **Preserve ambiguity groups:** When adding a family where a short prefix maps to multiple electrical or mechanical variants, add or update the corresponding entry in `AMBIGUITY_GROUPS`.
4. **Add golden test cases:** Cover new parts, fatal mismatches, and disambiguation paths in `test.js`.

## Local Verification

This project has zero runtime dependencies and requires Node.js 18 or newer:

```sh
npm test
```

Ensure all tests pass before opening a pull request. By submitting a pull request, you agree that your contribution will be licensed under the [MIT License](LICENSE).
