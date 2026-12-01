import fs from 'node:fs/promises';
import path from 'node:path';
import type { TestContext } from 'node:test';

import { writeDeepSeekBinaryStub } from './deepseekBinaryStub.mts';

/**
 * ELF-двойник отдаёт встроенный metadata и обслуживает каталог на настоящем loopback.
 * Унаследованные секреты считаются ошибкой, а журнал отражает только RPC этого теста.
 */
export async function writeGlmFactoryCatalogStub(t: TestContext, metadata: unknown) {
  const fakeWeb = new URL('../fixtures/deepseek-harness/fakeWeb.mjs', import.meta.url).href;
  const fixture = await writeDeepSeekBinaryStub(t, [
    'if (process.argv.includes("--runtime-info")) {',
    `  process.stdout.write(${JSON.stringify(JSON.stringify(metadata))});`,
    '} else {',
    '  if (Object.keys(process.env).some((key) => /(?:API|ROUTE)_KEY$/u.test(key))) {',
    '    throw new Error("Каталог получил ключ модели");',
    '  }',
    '  const path = require("node:path");',
    '  process.argv.push("--scenario", path.join(__dirname, "scenario.json"));',
    '  process.argv.push("--log", path.join(__dirname, "rpc.ndjson"));',
    `  import(${JSON.stringify(fakeWeb)});`,
    '}',
  ].join('\n'));
  const scenario = path.join(fixture.root, 'scenario.json');
  const log = path.join(fixture.root, 'rpc.ndjson');

  return {
    ...fixture,
    async setModels(entries: ReadonlyArray<readonly [string, readonly string[]]>) {
      const models = entries.map(([id, efforts]) => ({
        id,
        name: id,
        reasoning: { efforts: efforts.map((level) => ({ id: level, name: level })) },
      }));

      await fs.writeFile(scenario, JSON.stringify({ modelCatalog: { groups: [{ id: 'zai', models }] } }));
    },
    async methods() {
      const contents = await fs.readFile(log, 'utf8');

      return contents.trim().split('\n').map((line) => JSON.parse(line).message.method);
    },
  };
}
