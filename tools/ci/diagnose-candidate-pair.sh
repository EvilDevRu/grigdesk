#!/bin/bash
set -euo pipefail

target="$1"
scratch="$RUNNER_TEMP/candidate-work/pair"
mkdir -m 700 "$scratch" "$RUNNER_TEMP/candidate-plan"
export GITHUB_ENV="$scratch/isolated-env"
export GITHUB_OUTPUT="$scratch/isolated-output"
if [ "$target" = linux-x64 ]; then
    export CANDIDATE_PLATFORMS=linux-and-macos
else
    export CANDIDATE_PLATFORMS=macos
fi
export CANDIDATE_CHANNEL=dev CANDIDATE_PUBLISH=false CANDIDATE_TEST_MODE=full

plan="$RUNNER_TEMP/candidate-plan/candidate-plan.json"
node tools/platformCandidate.mts plan "$plan"
export CANDIDATE_PLAN_SHA256="$(/usr/bin/shasum -a 256 "$plan" | cut -d ' ' -f 1)"
export CANDIDATE_SOURCE_DIGEST="$(jq -r '.plan.sourceDigest' "$plan")"
export CANDIDATE_RECIPE_DIGEST="$(jq -r '.plan.recipeDigest' "$plan")"
export CANDIDATE_PREVIOUS_VERSION="$(jq -r '.plan.previous.version' "$plan")"
export CANDIDATE_VERSION="$(jq -r '.plan.candidate.version' "$plan")"

key="$scratch/diagnostic-key.pem"
trap 'rm -f "$key"' EXIT
export CANDIDATE_PUBLIC_KEY_B64="$(node --input-type=module - "$key" <<'JS'
import { generateKeyPairSync } from 'node:crypto';
import { writeFileSync } from 'node:fs';
const { publicKey, privateKey } = generateKeyPairSync('ed25519');
writeFileSync(process.argv[2], privateKey.export({ type: 'pkcs8', format: 'pem' }), { mode: 0o600, flag: 'wx' });
console.log(Buffer.from(publicKey.export({ type: 'spki', format: 'pem' })).toString('base64'));
JS
)"

if [ "$target" = darwin-arm64 ] && [ "$DIAGNOSTIC_PART" = web-env ]; then
    node tools/platformCandidate.mts scope "$scratch/source"
    rm -f "$key"
    exec node tools/ci/stage-platform-candidate.mts "$scratch/source" "$scratch/staging" web-env
fi

parts=(previous current)
if [ "$target" = darwin-arm64 ] && [[ "${DIAGNOSTIC_PART:-}" == smoke || "${DIAGNOSTIC_PART:-}" == window || "${DIAGNOSTIC_PART:-}" == pin ]]; then
    parts=(previous)
fi

for part in "${parts[@]}"; do
    scope="$scratch/$part"
    mkdir -m 700 "$scope"
    node tools/platformCandidate.mts scope "$scope/source"
    version="$(jq -r --arg part "$part" '.plan[if $part == "previous" then "previous" else "candidate" end].version' "$plan")"
    CANDIDATE_PREVIOUS_VERSION="$version" node tools/ci/stage-platform-candidate.mts \
        "$scope/source" "$scope/staging" previous
    CANDIDATE_SIGNING_KEY_FILE="$key" node "$scope/source/tools/platformCandidate.mts" seal "$target" "$part" \
        "$scope/staging/unsigned" "$scope/staging/unsigned.sha256" "$scope/sealed"
done

rm -f "$key"
if [ "$target" = darwin-arm64 ] && [[ "${DIAGNOSTIC_PART:-}" == smoke || "${DIAGNOSTIC_PART:-}" == window || "${DIAGNOSTIC_PART:-}" == pin ]]; then
    export GRIGDESK_DIAG_CANDIDATE_DIR="$scratch/previous/sealed"
    export GRIGDESK_ACCEPTANCE_DISPOSABLE_MAC=1
    export NODE_TEST_MAX_RSS_MB=4096
    pattern='installed pipeline HTTP lifecycle in Go'
    if [ "$DIAGNOSTIC_PART" = pin ]; then
        export MACOS_PREVIOUS_DIR="$GRIGDESK_DIAG_CANDIDATE_DIR"
        export MACOS_CANDIDATE_DIR="$GRIGDESK_DIAG_CANDIDATE_DIR"
        export MACOS_COMMIT="$GITHUB_SHA"
        export MACOS_CANDIDATE_PUBLIC_KEY_B64="$CANDIDATE_PUBLIC_KEY_B64"
        export MACOS_EXPECTED_MANIFEST_DIGEST="$(jq -r '.manifestDigest' "$MACOS_CANDIDATE_DIR/release-acceptance.json")"
        export MACOS_PREVIOUS_MANIFEST_DIGEST="$MACOS_EXPECTED_MANIFEST_DIGEST"
        export MACOS_CANDIDATE_PUBLIC_KEY_FINGERPRINT="$(node --input-type=module -e 'import { candidateKey } from "./tools/platformCandidate.mts"; console.log(candidateKey(process.env.CANDIDATE_PUBLIC_KEY_B64).fingerprint)')"
        export TMPDIR="$(node -e 'console.log(require("fs").realpathSync(require("os").tmpdir()))')"
        export GRIGDESK_RUNTIME_PIN_WITNESS_DIR="$scratch/gate-witness"
        mkdir -m 700 "$GRIGDESK_RUNTIME_PIN_WITNESS_DIR"
        /opt/homebrew/opt/coreutils/bin/gtimeout 8m /bin/bash tests/run-node-tests-safe.sh --test --test-concurrency=1 --test-reporter=tap '--test-skip-pattern=^MAC-VERIFY-PIN-(?!GATE-(CATALOG-NONBLOCK|PENDING-READ-NONBLOCK|CONTEXT-TIMEOUT|FOREGROUND-INT)$)' tests/server/macos-release-runtime-pin-packaged.test.mts
        for barrier in CATALOG-NONBLOCK PENDING-READ-NONBLOCK CONTEXT-TIMEOUT FOREGROUND-INT; do
            test -f "$GRIGDESK_RUNTIME_PIN_WITNESS_DIR/MAC-VERIFY-PIN-GATE-$barrier.json"
        done
        exit 0
    fi
    if [ "$DIAGNOSTIC_PART" = window ]; then
        pattern='installed desktop pairs to a remote server over TLS'
    fi
    exec /opt/homebrew/opt/coreutils/bin/gtimeout 12m /bin/bash tests/run-node-tests-safe.sh --test --test-concurrency=1 --test-reporter=tap "--test-name-pattern=$pattern" tests/server/macos-candidate-smoke.diag.mts
fi

cat > "$scratch/verify.js" <<'JS'
import { chmod, mkdir, mkdtemp, readFile, realpath } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { candidateKey } from './tools/platformCandidate.mts';
import { runPlatformAcceptance } from './tools/verifyPlatformCandidate.mts';

const [scratch, planFile, platform] = process.argv.slice(2);
const plan = JSON.parse(await readFile(planFile, 'utf8'));
const publicKeyBase64 = process.env.CANDIDATE_PUBLIC_KEY_B64;
const { fingerprint: signerFingerprint } = candidateKey(publicKeyBase64);
const current = path.join(scratch, 'current/sealed');
const previous = path.join(scratch, 'previous/sealed');

async function trust(directory) {
  const { manifestDigest } = JSON.parse(await readFile(path.join(directory, 'release-acceptance.json'), 'utf8'));

  return { publicKeyBase64, signerFingerprint, manifestDigest };
}

if (platform === 'darwin-arm64' && process.env.DIAGNOSTIC_PART === 'pair') {
  const a = await trust(previous);
  const b = await trust(current);
  const temp = await mkdtemp(path.join(await realpath(tmpdir()), 'gd-pin-diag-'));
  const reports = path.join(temp, 'pin');
  await chmod(temp, 0o700);
  await mkdir(reports, { mode: 0o700 });
  const barriers = ['GOTO-PENDING-STOP', 'GATE-PENDING-READ-NONBLOCK', 'AUTO-UNPIN'];
  const select = '^MAC-VERIFY-PIN-(?!(' + barriers.join('|') + ')$)';
  execFileSync('/bin/bash', ['tests/run-node-tests-safe.sh', '--test', '--test-concurrency=1',
    '--test-reporter=tap', '--test-skip-pattern=' + select, 'tests/server/macos-release-runtime-pin-packaged.test.mts'], {
    stdio: 'inherit',
    env: {
      ...process.env,
      TMPDIR: temp,
      GRIGDESK_ARTIFACTS_DIR: temp,
      GRIGDESK_ACCEPTANCE_DISPOSABLE_MAC: '1',
      GRIGDESK_RUNTIME_PIN_WITNESS_DIR: reports,
      NODE_TEST_MAX_RSS_MB: '4096',
      MACOS_PREVIOUS_DIR: previous,
      MACOS_CANDIDATE_DIR: current,
      MACOS_COMMIT: plan.plan.candidate.commit,
      MACOS_CANDIDATE_PUBLIC_KEY_B64: publicKeyBase64,
      MACOS_CANDIDATE_PUBLIC_KEY_FINGERPRINT: b.signerFingerprint,
      MACOS_EXPECTED_MANIFEST_DIGEST: b.manifestDigest,
      MACOS_PREVIOUS_MANIFEST_DIGEST: a.manifestDigest,
    },
  });
  for (const barrier of barriers) {
    const record = await readFile(path.join(reports, 'MAC-VERIFY-PIN-' + barrier + '.json'), 'utf8');
    if (JSON.parse(record).barrier !== barrier) throw new Error('incorrect barrier ' + barrier);
    console.log(record);
  }
} else {
  const result = await runPlatformAcceptance(
    platform, current, previous, plan, await trust(current), await trust(previous),
  );
  console.log(result);
}
JS

verify=( "$(command -v node)" --input-type=module - "$scratch" "$plan" "$target" )
if [ "$target" = linux-x64 ]; then
    sudo /usr/bin/unshare --net /bin/bash -euc '
        /usr/sbin/ip link set lo up
        uid=$1 gid=$2 runner_path=$3 runner_home=$4 public_key=$5
        shift 5
        exec /usr/bin/setpriv --reuid "$uid" --regid "$gid" --init-groups \
            /usr/bin/env PATH="$runner_path" HOME="$runner_home" GRIGDESK_ACCEPTANCE_NETNS=1 \
            CANDIDATE_PUBLIC_KEY_B64="$public_key" "$@"
    ' bash "$(id -u)" "$(id -g)" "$PATH" "$HOME" "$CANDIDATE_PUBLIC_KEY_B64" "${verify[@]}" < "$scratch/verify.js"
else
    /opt/homebrew/opt/coreutils/bin/gtimeout 24m "${verify[@]}" < "$scratch/verify.js"
fi
