const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { generateService } = require('../dist/index');

// Regression for #6 (JSDoc terminator in spec text) and #7 (quotes/backticks in paths).
// A hostile spec must never produce executable code outside strings/comments.
(async () => {
  const out = path.join(__dirname, 'servers/security-injection');
  await generateService({
    schemaPath: path.join(__dirname, 'example-files/evil-spec.json'),
    serversPath: out,
  });
  const dir = path.join(out, 'api');
  const files = fs.readdirSync(dir).filter((f) => f.endsWith('.ts'));
  const all = files.map((f) => fs.readFileSync(path.join(dir, f), 'utf8')).join('\n');

  assert.strictEqual(files.length, 8, 'unexpected generated file count: ' + files.join(','));
  // generated files must parse with the TypeScript compiler without
  // syntactic errors, and contain no top-level statement from the spec.
  const ts = require('typescript');
  files.forEach((f) => {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    const sf = ts.createSourceFile(f, src, ts.ScriptTarget.ES2019, true);
    assert.strictEqual(sf.parseDiagnostics.length, 0, f + ' has syntax errors');
    // Injected payloads must exist only as string/comment text, never as code:
    // no identifier/import from the hostile spec may appear in the syntax tree.
    const visit = (node) => {
      if (ts.isIdentifier(node)) {
        assert.ok(!/^(globalThis|PWNED|P[3-7]|Evil|evil)$/.test(node.text), f + ' has injected identifier ' + node.text);
      }
      if (ts.isImportDeclaration(node)) {
        assert.ok(!/evil/.test(node.moduleSpecifier.getText()), f + ' has injected import');
      }
      ts.forEachChild(node, visit);
    };
    visit(sf);
  });
  console.log('security-injection OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
