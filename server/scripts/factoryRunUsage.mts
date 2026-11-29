import { createHash } from 'node:crypto';
import { fstatSync, fsyncSync, lstatSync, readSync, realpathSync } from 'node:fs';
import type { BigIntStats } from 'node:fs';
import path from 'node:path';

import { isPlainRecord } from '../../shared/lib/objects.ts';
import { canonicalJson } from '../src/lib/analytics/canonical.ts';
import { normalizeProviderUsage, parseJsonLines } from '../src/lib/analytics/normalizers.ts';
import { buildUsageDocument, encodeUsageDocument } from '../src/lib/analytics/usageDocument.ts';

const dialects = {
  codex: 'codex-jsonl-v1',
  claude: 'claude-code-jsonl-2.1.220',
} as const;
const eventsFD = 3;
const directoryFD = 4;
const maxRaw = 64 * 1024 * 1024;

interface UsageInput {
  identity: Record<string, unknown>;
  provider: keyof typeof dialects;
  model: string | null;
  directory: string;
  startedAt: string;
  finishedAt: string;
  startedEventHash: string;
  processComplete: boolean;
}

function fingerprint(stat: BigIntStats) {
  return {
    dev: String(stat.dev), ino: String(stat.ino), uid: String(stat.uid), mode: String(stat.mode),
    links: String(stat.nlink), size: String(stat.size), mtimeNs: String(stat.mtimeNs), ctimeNs: String(stat.ctimeNs),
  };
}

const hash = (bytes: Buffer | string) => createHash('sha256').update(bytes).digest('hex');

function retainedEvents(directory: string) {
  const where = path.join(directory, 'events.jsonl');
  const verifyName = (event: BigIntStats) => {
    const heldDir = fstatSync(directoryFD, { bigint: true });
    const namedDir = lstatSync(directory, { bigint: true });
    const named = lstatSync(where, { bigint: true });

    if (realpathSync(directory) !== directory || !heldDir.isDirectory() || !namedDir.isDirectory()
      || heldDir.dev !== namedDir.dev || heldDir.ino !== namedDir.ino
      || !event.isFile() || event.uid !== BigInt(process.getuid!()) || event.nlink !== 1n
      || (event.mode & 0o7777n) !== 0o600n || !named.isFile()
      || canonicalJson(fingerprint(event)) !== canonicalJson(fingerprint(named))) {
      throw new Error('eventsIdentityMismatch');
    }
  };
  const before = fstatSync(eventsFD, { bigint: true });

  verifyName(before);
  if (before.size > BigInt(maxRaw)) throw new Error('eventsTooLarge');
  fsyncSync(eventsFD);

  const raw = Buffer.alloc(Number(before.size));
  let offset = 0;

  while (offset < raw.length) {
    const count = readSync(eventsFD, raw, offset, raw.length - offset, offset);

    if (count === 0) throw new Error('eventsLengthChanged');
    offset += count;
  }

  const after = fstatSync(eventsFD, { bigint: true });
  const snapshot = fingerprint(after);

  verifyName(after);
  if (canonicalJson(fingerprint(before)) !== canonicalJson(snapshot)) throw new Error('eventsChanged');

  return {
    rawText: raw.toString('utf8'),
    sourceFingerprint: {
      dev: snapshot.dev, ino: snapshot.ino, size: snapshot.size, mtimeNs: snapshot.mtimeNs,
      sha256: hash(raw), finalFstatHash: hash(canonicalJson(snapshot)), rawFsyncCompleted: true,
    },
  };
}

try {
  const input = JSON.parse(process.argv[2] ?? '') as UsageInput;
  const { identity, provider, model, startedAt, finishedAt, startedEventHash, processComplete } = input;

  if (!path.isAbsolute(input.directory) || !Object.hasOwn(dialects, provider)
    || !/^[a-f0-9]{64}$/u.test(startedEventHash) || typeof processComplete !== 'boolean') {
    throw new Error('invalidUsageContext');
  }

  const { rawText, sourceFingerprint } = retainedEvents(input.directory);
  const normalization = normalizeProviderUsage({
    provider, dialect: dialects[provider], rawText,
    run: { ...identity, resolvedModel: model, startedAt, finishedAt, processComplete,
      lifecycleEventHash: startedEventHash, providerScopeUnique: true, providerSessionMode: 'fresh' },
  });
  const { terminalCounterCheckpoint, lastObservedCounter } = normalization;
  let observedProviderScope = (isPlainRecord(terminalCounterCheckpoint) ? terminalCounterCheckpoint.counterScope : null)
    ?? (isPlainRecord(lastObservedCounter) ? lastObservedCounter.counterScope : null) ?? null;

  if (provider === 'claude' && (normalization.completeness === 'complete' || normalization.completeness === 'partial')) {
    const first = parseJsonLines(rawText, provider).rows.find(({ value }) =>
      value.type === 'system' && value.subtype === 'init');

    observedProviderScope = first?.value.session_id ?? null;
  }
  const document = buildUsageDocument({ identity, provider, requestedModel: model, resolvedModel: model,
    observedAt: finishedAt, sourceFingerprint, providerSessionMode: 'fresh', observedProviderScope, normalization });

  process.stdout.write(encodeUsageDocument(document));
} catch (error) {
  const reason = (error as NodeJS.ErrnoException | null)?.code === 'ENOENT'
    ? 'eventsPathMissing' : (error as Error).message;

  process.stderr.write(`FACTORY_USAGE_ERROR=${/^[A-Za-z]+$/u.test(reason) ? reason : 'invalidUsageDocument'}\n`);
  process.exitCode = 78;
}
