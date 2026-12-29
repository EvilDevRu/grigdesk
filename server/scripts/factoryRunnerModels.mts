import { collectFactoryRunnerModels } from '../src/lib/factoryRunnerModels.ts';
import { reserveFactoryCli } from '../src/lib/providerInstall/factoryCliLease.ts';

try {
  const [provider, catalog, cli, ...extra] = process.argv.slice(2);

  if (!provider || catalog === undefined || extra.length > 1) {
    throw new Error('metadata_unavailable: требуется исполнитель и каталог раннера');
  }

  if (extra[0] !== undefined) {
    await reserveFactoryCli(extra[0], provider, cli);
  }

  console.log(JSON.stringify({
    schema: 1,
    models: await collectFactoryRunnerModels(provider, catalog === '--native' ? null : catalog, cli),
  }));
} catch (error) {
  console.error((error as Error).message);
  process.exitCode = 4;
}
