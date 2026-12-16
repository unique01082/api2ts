const assert = require('assert');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const ts = require('typescript');

const { generateService, getSchema } = require('../dist/index');
const { getGenInfo } = require('../dist/serviceGenerator');

const listen = (server) =>
  new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server.address()));
  });

const close = (server) => new Promise((resolve, reject) => server.close((error) => error ? reject(error) : resolve()));

const testAuthorizationHeader = async () => {
  const receivedHeaders = [];
  const server = http.createServer((request, response) => {
    receivedHeaders.push(request.headers);
    response.setHeader('content-type', 'application/json');
    response.end(JSON.stringify({ openapi: '3.0.0', info: { title: 'test', version: '1.0.0' }, paths: {} }));
  });
  const address = await listen(server);
  const schemaUrl = `http://${address.address}:${address.port}/openapi.json`;

  try {
    await getSchema(schemaUrl);
    await getSchema(schemaUrl, 'Bearer secret');
  } finally {
    await close(server);
  }

  assert.strictEqual(receivedHeaders[0].authorization, undefined);
  assert.strictEqual(receivedHeaders[1].authorization, 'Bearer secret');
};

const assertTypescriptParses = (filePath) => {
  const program = ts.createProgram([filePath], { noEmit: true, skipLibCheck: true });
  const diagnostics = ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
  assert.deepStrictEqual(diagnostics, []);
};

const compileGeneratedTypescript = (outputPath) => {
  fs.writeFileSync(
    path.join(outputPath, 'request.ts'),
    'export default function request<T>(_url: string, _options: unknown): Promise<T> { return Promise.resolve(undefined as T); }\n',
  );
  const files = fs
    .readdirSync(outputPath)
    .filter((fileName) => fileName.endsWith('.ts'))
    .map((fileName) => path.join(outputPath, fileName));
  const program = ts.createProgram(files, {
    module: ts.ModuleKind.CommonJS,
    moduleResolution: ts.ModuleResolutionKind.NodeJs,
    noEmit: true,
    skipLibCheck: true,
    target: ts.ScriptTarget.ES2015,
  });
  return ts
    .getPreEmitDiagnostics(program)
    .map((diagnostic) => ts.flattenDiagnosticMessageText(diagnostic.messageText, '\n'));
};

const testDeclareTypeIsOptIn = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-declare-type-'));
  const schemaPath = path.join(__dirname, 'example-files/swagger-custom-hook.json');

  try {
    await generateService({ schemaPath, serversPath: path.join(outputRoot, 'default') });
    await generateService({
      schemaPath,
      serversPath: path.join(outputRoot, 'interface'),
      declareType: 'interface',
    });

    const defaultDeclaration = path.join(outputRoot, 'default/api/typings.d.ts');
    const interfaceDeclaration = path.join(outputRoot, 'interface/api/typings.d.ts');
    const defaultSource = fs.readFileSync(defaultDeclaration, 'utf8');
    const interfaceSource = fs.readFileSync(interfaceDeclaration, 'utf8');

    assert.match(defaultSource, /\btype\s+\w+\s*=/);
    assert.match(interfaceSource, /\binterface\s+\w+\s*{/);
    assert.doesNotMatch(interfaceSource, /\binterface\s+\w+\s*=/);
    assertTypescriptParses(interfaceDeclaration);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testApiPrefixDeduplicationCanBeDisabled = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-prefix-'));
  const schemaPath = path.join(outputRoot, 'openapi.json');
  fs.writeFileSync(
    schemaPath,
    JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'prefix test', version: '1.0.0' },
      paths: {
        '/api/users': {
          get: {
            operationId: 'listUsers',
            tags: ['Users'],
            responses: { 200: { description: 'OK' } },
          },
        },
      },
    }),
  );

  try {
    await generateService({
      schemaPath,
      serversPath: path.join(outputRoot, 'default'),
      apiPrefix: "'/api'",
    });
    await generateService({
      schemaPath,
      serversPath: path.join(outputRoot, 'disabled'),
      apiPrefix: "'/api'",
      dedupeApiPrefix: false,
    });

    const defaultController = fs.readFileSync(path.join(outputRoot, 'default/api/users.ts'), 'utf8');
    const disabledController = fs.readFileSync(path.join(outputRoot, 'disabled/api/users.ts'), 'utf8');
    assert.match(defaultController, /request(?:<[^>]+>)?\(`\/api\/users`/);
    assert.match(disabledController, /request(?:<[^>]+>)?\(`\/api\/api\/users`/);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testNumericAndReservedControllerNamesCompile = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-controller-names-'));
  const schemaPath = path.join(outputRoot, 'openapi.json');
  fs.writeFileSync(
    schemaPath,
    JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'controller names', version: '1.0.0' },
      paths: {
        '/numeric': {
          get: {
            operationId: 'getNumeric',
            tags: ['2.0 User'],
            responses: { 200: { description: 'OK' } },
          },
        },
        '/imports': {
          get: {
            operationId: 'getImports',
            tags: ['Import'],
            responses: { 200: { description: 'OK' } },
          },
        },
      },
    }),
  );

  try {
    await generateService({ schemaPath, serversPath: outputRoot, requestLibPath: './request' });
    const generatedPath = path.join(outputRoot, 'api');
    const diagnostics = compileGeneratedTypescript(generatedPath);
    const indexSource = fs.readFileSync(path.join(generatedPath, 'index.ts'), 'utf8');

    assert.deepStrictEqual(diagnostics, []);
    assert.match(indexSource, /import \* as __openAPI__20User from '\.\/20User'/);
    assert.match(indexSource, /import \* as __openAPI__import from '\.\/import'/);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testMswMocksAreOptIn = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-mocks-'));
  const schemaPath = path.join(__dirname, 'example-files/apispec_1.json');
  const legacyPath = path.join(outputRoot, 'legacy');
  const mswPath = path.join(outputRoot, 'msw');

  try {
    await generateService({ schemaPath, serversPath: path.join(outputRoot, 'services-legacy'), mockFolder: legacyPath });
    await generateService({
      schemaPath,
      serversPath: path.join(outputRoot, 'services-msw'),
      mockFolder: mswPath,
      mockConfig: { msw: true },
    });

    const legacySource = fs.readFileSync(path.join(legacyPath, 'list.mock.ts'), 'utf8');
    const mswSource = fs.readFileSync(path.join(mswPath, 'list.ts'), 'utf8');
    assert.match(legacySource, /import { Request, Response } from 'express'/);
    assert.match(legacySource, /\(req: Request, res: Response\) =>/);
    assert.doesNotMatch(mswSource, /from 'express'/);
    assert.doesNotMatch(mswSource, /\(req: Request, res: Response\) =>/);
    assert.match(mswSource, /'GET [^']+': {/);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testJsonFormDataBlobIsOptIn = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-form-data-'));
  const schemaPath = path.join(__dirname, 'example-files/swagger-file-convert.json');

  try {
    await generateService({ schemaPath, serversPath: path.join(outputRoot, 'legacy') });
    await generateService({
      schemaPath,
      serversPath: path.join(outputRoot, 'blob'),
      formDataJsonBlob: true,
    });

    const legacySource = fs.readFileSync(path.join(outputRoot, 'legacy/api/fileController.ts'), 'utf8');
    const blobSource = fs.readFileSync(path.join(outputRoot, 'blob/api/fileController.ts'), 'utf8');
    assert.match(legacySource, /formData\.append\(ele, JSON\.stringify\(item\)\)/);
    assert.doesNotMatch(legacySource, /new Blob/);
    assert.match(
      blobSource,
      /formData\.append\(ele, new Blob\(\[JSON\.stringify\(item\)\], { type: 'application\/json' }\)\)/,
    );
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testEmptyRequestBodyContentDoesNotCrash = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-empty-body-'));
  const schemaPath = path.join(outputRoot, 'openapi.json');
  fs.writeFileSync(
    schemaPath,
    JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'empty body', version: '1.0.0' },
      paths: {
        '/empty': {
          post: {
            operationId: 'postEmpty',
            tags: ['Empty'],
            requestBody: { content: {} },
            responses: { 204: { description: 'No content' } },
          },
        },
      },
    }),
  );

  try {
    await generateService({ schemaPath, serversPath: outputRoot });
    const controllerSource = fs.readFileSync(path.join(outputRoot, 'api/empty.ts'), 'utf8');
    assert.doesNotMatch(controllerSource, /\bbody\b/);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testIncompleteMockSchemaDoesNotCrash = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-incomplete-mock-'));
  const schemaPath = path.join(outputRoot, 'openapi.json');
  fs.writeFileSync(
    schemaPath,
    JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'incomplete mock schema', version: '1.0.0' },
      paths: {
        '/items': {
          get: {
            operationId: 'listItems',
            tags: ['Items'],
            responses: {
              200: {
                description: 'OK',
                content: { 'application/json': { schema: { type: 'array' } } },
              },
            },
          },
        },
      },
    }),
  );

  try {
    await generateService({
      schemaPath,
      serversPath: path.join(outputRoot, 'services'),
      mockFolder: path.join(outputRoot, 'mocks'),
    });
    assert.ok(fs.existsSync(path.join(outputRoot, 'mocks/listItems.mock.ts')));
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testRegenerationCleansStaleFiles = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-clean-'));
  const schemaPath = path.join(__dirname, 'example-files/swagger-empty.json');
  const apiPath = path.join(outputRoot, 'api');

  try {
    fs.mkdirSync(path.join(apiPath, 'stale/nested'), { recursive: true });
    fs.mkdirSync(path.join(apiPath, 'old_deperated'));
    ['stale.ts', 'stale/nested/a.ts', 'old_deperated/keep.ts', '.keep'].forEach((file) =>
      fs.writeFileSync(path.join(apiPath, file), ''),
    );
    fs.writeFileSync(path.join(outputRoot, 'sibling.ts'), '');

    await generateService({ schemaPath, serversPath: outputRoot });

    assert.ok(!fs.existsSync(path.join(apiPath, 'stale.ts')));
    assert.ok(!fs.existsSync(path.join(apiPath, 'stale')));
    assert.ok(fs.existsSync(path.join(apiPath, 'old_deperated/keep.ts')));
    assert.ok(fs.existsSync(path.join(apiPath, '.keep')));
    assert.ok(fs.existsSync(path.join(outputRoot, 'sibling.ts')));
    assert.ok(fs.existsSync(path.join(apiPath, 'typings.d.ts')));
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testGetGenInfoFindsExistingIndex = () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-gen-info-'));
  const appPath = path.join(root, 'services/app');

  try {
    fs.mkdirSync(appPath, { recursive: true });
    assert.deepStrictEqual(getGenInfo(false, 'app', root), [false, true]);
    assert.deepStrictEqual(getGenInfo(true, 'app', root), [true, true]);
    fs.writeFileSync(path.join(appPath, 'index.ts'), '// API modified time：now\n');
    assert.deepStrictEqual(getGenInfo(true, 'app', root), [false, false]);
    fs.writeFileSync(path.join(appPath, 'index.ts'), 'export {};\n');
    assert.deepStrictEqual(getGenInfo(true, 'app', root), [true, true]);
  } finally {
    fs.rmSync(root, { recursive: true, force: true });
  }
};

const testMockPlaceholdersAreResolved = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-placeholders-'));
  const primitives = require('../dist/openAPIParserMock/primitives').default;
  const properties = {};
  Object.keys(primitives).forEach((key, index) => {
    properties[`field${index}`] = { type: 'string', example: primitives[key] };
  });
  const schemaPath = path.join(outputRoot, 'openapi.json');
  fs.writeFileSync(
    schemaPath,
    JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'placeholders', version: '1.0.0' },
      paths: {
        '/all': {
          get: {
            operationId: 'getAll',
            responses: {
              200: {
                description: 'OK',
                content: { 'application/json': { schema: { type: 'object', properties } } },
              },
            },
          },
        },
      },
    }),
  );

  try {
    await generateService({
      schemaPath,
      serversPath: path.join(outputRoot, 'services'),
      mockFolder: path.join(outputRoot, 'mocks'),
      mockConfig: { msw: true },
    });
    const source = fs.readFileSync(path.join(outputRoot, 'mocks/getAll.ts'), 'utf8');
    const unresolved = Object.values(primitives).filter((value) => source.includes(`'${value}'`));
    assert.deepStrictEqual(unresolved, []);
    assert.match(source, /field0: '/);
  } finally {
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const testMockExamplesCannotExecuteCode = async () => {
  const outputRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'api2ts-mock-eval-'));
  const schemaPath = path.join(outputRoot, 'openapi.json');
  const attack = 'globalThis.api2tsPwned=1';
  const examples = {
    direct: `@string(${attack})`,
    embedded: `hello @integer(1, ${attack}) world`,
    template: '@string(`${' + attack + '}`)',
    unknown: `@nope(${attack})`,
    string: `@string(${attack})`,
    nested: `@pick(["@string(${attack}"])`,
    escaped: `@pick("\\x40string\\x28${attack}\\x29")`,
    object: { 'joined|2': `x)@string(${attack}, ` },
    list: [`@string(${attack})`, { deep: `@string(${attack})` }],
    date: '@date(yyyy-MM-dd)',
    range: '@integer(5, 5)',
    picked: "@pick(['only'])",
  };
  const properties = {};
  Object.keys(examples).forEach((key) => {
    properties[key] = { type: 'string', example: examples[key] };
  });
  const operation = (operationId, schema) => ({
    get: {
      operationId,
      responses: { 200: { description: 'OK', content: { 'application/json': { schema } } } },
    },
  });
  fs.writeFileSync(
    schemaPath,
    JSON.stringify({
      openapi: '3.0.0',
      info: { title: 'mock eval', version: '1.0.0' },
      paths: {
        '/flat': operation('getFlat', { type: 'object', properties }),
        '/nested': operation('getNested', {
          type: 'object',
          properties: { data: { type: 'object', properties } },
        }),
      },
    }),
  );

  try {
    await generateService({
      schemaPath,
      serversPath: path.join(outputRoot, 'services'),
      mockFolder: path.join(outputRoot, 'mocks'),
      mockConfig: { msw: true },
    });
    assert.strictEqual(globalThis.api2tsPwned, undefined);
    ['getFlat', 'getNested'].forEach((name) => {
      const source = fs.readFileSync(path.join(outputRoot, `mocks/${name}.ts`), 'utf8');
      assert.match(source, /date: ["']\d{4}-\d{2}-\d{2}["']/);
      assert.match(source, /range: 5,/);
      assert.match(source, /picked: ["']only["']/);
      assert.ok(source.includes(`@nope(${attack})`));
    });
  } finally {
    delete globalThis.api2tsPwned;
    fs.rmSync(outputRoot, { recursive: true, force: true });
  }
};

const run = async () => {
  await testAuthorizationHeader();
  await testDeclareTypeIsOptIn();
  await testApiPrefixDeduplicationCanBeDisabled();
  await testNumericAndReservedControllerNamesCompile();
  await testMswMocksAreOptIn();
  await testJsonFormDataBlobIsOptIn();
  await testEmptyRequestBodyContentDoesNotCrash();
  await testIncompleteMockSchemaDoesNotCrash();
  await testRegenerationCleansStaleFiles();
  testGetGenInfoFindsExistingIndex();
  await testMockPlaceholdersAreResolved();
  await testMockExamplesCannotExecuteCode();
};

run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
