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
  manifestDigest: '16bb993e286d5a87dc20a7711624dd550c790a87bd8169e10c47e76647804c27',
};
const previous = {
  publicKeyBase64,
  signerFingerprint,
  manifestDigest: 'b4711d3e75d371ae00da06a58d1cd30f2f8f0518789191ede5f9f179a3773389',
};

console.log(await runPlatformAcceptance('linux-x64',
  path.join(root, 'candidate-input/current'), path.join(root, 'candidate-input/previous'), plan,
  current, previous));
