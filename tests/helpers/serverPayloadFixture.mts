import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type test from 'node:test';

import { makeReadOnlyTree } from '../../shared/node/files.ts';

/**
 * Миниатюрная раскладка проверяет упаковку, распаковку и аренды серверного payload.
 * Обычный файл, исполняемый файл и относительная ссылка различают пути проверки.
 */
export async function serverPayloadFixture(t: test.TestContext) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'payload source '));
  const directory = path.join(root, 'stage');
  const generation = path.join(directory, 'generation');

  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.mkdir(generation, { recursive: true });
  await fs.writeFile(path.join(generation, 'dependency.js'), 'payload-bytes', { mode: 0o755 });
  await fs.writeFile(path.join(generation, 'runtime.json'), '{}');
  await fs.symlink('dependency.js', path.join(generation, 'relative-link'));
  await fs.writeFile(path.join(directory, 'node'), 'ordinary-node-bytes', { mode: 0o755 });
  await makeReadOnlyTree(directory);

  return {
    root,
    options: {
      directory,
      outputFile: path.join(root, 'payload.zip'),
    },
  };
}
