import { createPublicKey, sign } from 'node:crypto';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

import { releaseSignedBytes } from '../../shared/node/releaseTrust.ts';
import { RELEASE_SIGNING_PUBLIC_KEY } from '../../shared/runtime/releaseChannelContracts.ts';
import { installTestPublicKey } from '../distributionKey.mts';
import { isRehearsalRef } from '../release-identity.mts';
import { publishedEnvelope } from './legacyLinux.mts';

const root = path.resolve(import.meta.dirname, '../..');

/**
 * Раннеры обмениваются только открытой частью временной пары в формате SPKI.
 * Чужой алгоритм, неоднозначное представление и ключ настоящего выпуска запрещены.
 */
export function rehearsalPublicKey(spki: string): string {
  const key = createPublicKey({
    key: Buffer.from(spki, 'base64'),
    type: 'spki',
    format: 'der',
  });
  const encoded = key.export({ type: 'spki', format: 'der' }).toString('base64');
  const pem = String(key.export({ type: 'spki', format: 'pem' }));

  if (key.asymmetricKeyType !== 'ed25519' || encoded !== spki
    || pem.trim() === RELEASE_SIGNING_PUBLIC_KEY.trim()) {
    throw new Error('rehearsal_key_invalid');
  }

  return pem;
}

/**
 * Каждая машина Linux создаёт свою пару. Закрытая часть остаётся во временной
 * папке сборщика, проверяющий раннер получает открытый ключ через выход задания.
 */
async function prepareKey() {
  const { GITHUB_REF, GITHUB_OUTPUT, RUNNER_TEMP, RUNNER_ENVIRONMENT } = process.env;
  const [action, ...extra] = process.argv.slice(2);

  if (!isRehearsalRef(GITHUB_REF ?? '') || RUNNER_ENVIRONMENT !== 'github-hosted'
    || !RUNNER_TEMP || !GITHUB_OUTPUT || extra.length || (action !== 'generate' && action !== 'install')) {
    throw new Error('rehearsal_runner_required');
  }

  let encoded = process.env.REHEARSAL_PUBLIC_KEY ?? '';

  if (action === 'generate') {
    await promisify(execFile)(process.execPath, ['tools/release-keygen.mts', RUNNER_TEMP], { cwd: root });

    const pem = await fs.readFile(path.join(RUNNER_TEMP, 'release-signing.pub.pem'));

    encoded = createPublicKey(pem).export({ type: 'spki', format: 'der' }).toString('base64');
    await fs.appendFile(GITHUB_OUTPUT, `public_key=${encoded}\n`);

    // У одноразового helper только один ключ доверия. Переподписываем тем же тестовым ключом
    // исключительно проверенную опись 0.2.0, сохраняя исходные байты компонентов и digest.
    if (process.env.REHEARSAL_LEGACY === 'true') {
      const envelope = await publishedEnvelope(path.join(RUNNER_TEMP, 'legacy-linux'));
      const key = await fs.readFile(path.join(RUNNER_TEMP, 'release-signing.pem'));
      const signature = sign(null, releaseSignedBytes(envelope), key).toString('base64');

      await fs.appendFile(GITHUB_OUTPUT, `legacy_signature=${signature}\n`);
    }
  }

  await installTestPublicKey(root, rehearsalPublicKey(encoded));
}

if (import.meta.main) {
  await prepareKey();
}
