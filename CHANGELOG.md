# Changelog

## 0.2.2 - 2026-12-27

Security release. Upgrading from 0.2.1 is strongly recommended if you generate code from specs you do not fully control.

### Security
- Spec text (`summary`, `description`, titles) can no longer close the generated JSDoc comment with `*/` and inject code (#6).
- API paths are escaped when emitted as string or template literals, so quotes and backticks in a path cannot inject code (#7).
- Mock generation no longer uses the vulnerable `mockjs`/`glob` dependencies and blocks `eval` (1d22967).

### Fixed
- `$ref` entries in path-level and operation-level `parameters` are resolved before types are generated (#8).

### Changed
- Paths without path variables are now emitted through `JSON.stringify` (double-quoted) before formatting. After Prettier runs, ordinary paths such as `/pets` still come out single-quoted, so diffs are normally empty; if formatting is skipped or fails, you will see `"..."` instead of `'...'`. Paths containing `'` or `"` now come out correctly escaped.

### Tests
- Added regression tests for the injection fixes (`test/security-injection.test.js`).
