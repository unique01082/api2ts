const assert = require('assert');
const fs = require('fs');
const path = require('path');

const { generateService } = require('../dist/index');

// Regression: $ref parameters (path-level and operation-level) must be resolved.
(async () => {
  const out = path.join(__dirname, 'servers/parameter-refs');
  await generateService({
    schemaPath: path.join(__dirname, 'example-files/parameter-refs.json'),
    serversPath: out,
  });
  const typings = fs.readFileSync(path.join(out, 'api/typings.d.ts'), 'utf8');
  assert.ok(/\bq\?: number;/.test(typings), 'operation-level $ref parameter q missing');
  assert.ok(/\bid: string;/.test(typings), 'path-level $ref parameter id missing');
  assert.ok(!/""\??:/.test(typings), 'empty parameter name emitted');
  console.log('parameter-refs OK');
})().catch((e) => {
  console.error(e);
  process.exit(1);
});
