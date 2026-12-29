import path from 'node:path';

import { androidNative } from './androidNative.mts';
import { unixStableInputs, verifyUnixNative } from './linuxNative.mts';

const [target, planFile, source, output, ...extra] = process.argv.slice(2);

if (!planFile || !source || !output || extra.length) {
  throw new Error('stable_native_verify_arguments_invalid');
}

if (target === 'linux-arm64') {
  const input = await unixStableInputs(target, planFile);

  await verifyUnixNative(
    input.target, input.plan, input.planDigest, path.resolve(source), path.resolve(output),
  );
} else if (target === 'android') {
  await androidNative(planFile, path.resolve(output), {
    stage: 'verify',
    source: path.resolve(source),
  });
} else {
  throw new Error(`stable_native_adapter_missing (${target})`);
}
