import fs from 'node:fs/promises';
import path from 'node:path';
import { runPlatformAcceptance } from '../verifyPlatformCandidate.mts';

const root = process.argv[2]!;
const plan = JSON.parse(await fs.readFile(path.join(root, 'candidate-plan/candidate-plan.json'), 'utf8'));
const publicKeyBase64 = 'LS0tLS1CRUdJTiBQVUJMSUMgS0VZLS0tLS0KTUNvd0JRWURLMlZ3QXlFQUZxLzZDVENNbnZsMHJsMFFjQS9MalcxMnNOclp0bkpLTFhLRmUvbHoxSDQ9Ci0tLS0tRU5EIFBVQkxJQyBLRVktLS0tLQo=';
const signerFingerprint = 'ed65c96b519b5b468f04c7bd4eff529f1aa87e4d10975a48ef6ed9df3458253a';
const current = {
  publicKeyBase64,
  signerFingerprint,
  manifestDigest: '3bad56f2517fb48dcadcf9ff7f62f4192382fa37b3c57dc8117b0155b88b6ea6',
};
const previous = {
  publicKeyBase64,
  signerFingerprint,
  manifestDigest: '55bd555d2d40e333aaf6a52f4131148bf0a7d3d3a184587881b6cf9c64a8b970',
};

console.log(await runPlatformAcceptance('linux-x64',
  path.join(root, 'candidate-input/current'), path.join(root, 'candidate-input/previous'), plan,
  current, previous));
