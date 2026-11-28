import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { runPackageTests } from '../../shared/node/packageTests.ts';

/**
 * Consumer-набор GrigDesk против готового ELF поставки grigdesk-dsh.
 * Быстрый набор идёт параллельно, SEA (настоящий ELF, web/ACP, native) — последовательно.
 * Сам ELF и его cache наборам передаёт вызывающий через GRIGDESK_TEST_DEEPSEEK_BINARY;
 * сборки из исходников здесь нет: пакет сборки живёт в репозитории grigdesk-dsh.
 */
async function main(): Promise<number> {
  const root = fileURLToPath(new URL('../..', import.meta.url));
  const args = process.argv.slice(2);
  const sea = args.length === 1 && args[0] === '--sea';

  if (args.length > 1 || args.length === 1 && !sea) {
    process.stderr.write('Использование: node tests/deepseek/run.mts [--sea]\n');

    return 2;
  }

  return await runPackageTests({
    root,
    runner: path.join(root, 'tests/run-node-tests-safe.sh'),
    directory: path.join(root, sea ? 'tests/deepseek/sea' : 'tests/deepseek'),
    sea,
  });
}

process.exitCode = await main();
