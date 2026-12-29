import { readFile } from 'node:fs/promises';

/**
 * Старая CLI нужна фикстурам готовых серверных выпусков.
 * Тестовый вход добавляется только к локальной копии манифеста.
 */
export async function legacyCtlManifest() {
  const file = new URL('../../server/build/helpers.json', import.meta.url);
  const manifest = JSON.parse(await readFile(file, 'utf8'));

  manifest.helpers.push({
    id: 'grigdesk-cli',
    entry: 'tests/fixtures/legacy-ctl/cli/main.ts',
    entryKind: 'script',
    exports: [],
    description: 'Фикстура для исторического server ELF.',
  });

  return manifest;
}
