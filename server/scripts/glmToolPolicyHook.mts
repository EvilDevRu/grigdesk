// Hook политики инструментов GLM. Канал hooks в DSH fail-open: блокирует только exit 2,
// поэтому любая ошибка, неразбираемый вход и неизвестное событие здесь тоже дают exit 2.
// Hook исполняется в песочнице процесса: наружу он сообщает только через stderr,
// который DSH публикует в событии hook/result. Аргументы вызова в stderr не попадают.
import { readFileSync } from 'node:fs';
import { StringDecoder } from 'node:string_decoder';

import { glmGateHash, parseGlmGateBinding } from '../../shared/node/glmGateProtocol.ts';

import { decideGlmFactoryTool, parseGlmFactoryToolPolicy } from '../src/lib/glm/factoryPolicy.ts';
import { decideGlmTool, glmArgumentsHash, parseGlmToolPolicy } from '../src/lib/glm/policy.ts';

/**
 * Отказ с причиной для модели. Exit 1 или сигнал DSH пропустил бы инструмент,
 * поэтому любой путь отказа завершается кодом 2.
 */
function deny(reason: string): never {
  process.stderr.write(`Инструмент запрещён политикой GrigDesk (GLM): ${reason}\n`);
  process.exit(2);
}

process.on('uncaughtException', () => deny('внутренняя ошибка hook'));
process.on('unhandledRejection', () => deny('внутренняя ошибка hook'));

function report(value: Record<string, unknown>): void {
  process.stderr.write(`GLM-POLICY ${JSON.stringify(value)}\n`);
}

/**
 * Лимит считается по входным байтам до декодирования, чтобы огромный stdin не держал ход.
 * Потоковый decoder сохраняет UTF-8 символ на границе блоков и исходный хэш аргументов.
 */
async function stdin(): Promise<string> {
  const decoder = new StringDecoder('utf8');
  let value = '';
  let bytes = 0;

  for await (const chunk of process.stdin) {
    bytes += chunk.length;

    if (bytes > 4 * 1024 * 1024) {
      deny('вход hook слишком велик');
    }

    value += decoder.write(chunk);
  }

  return value + decoder.end();
}

const index = process.argv.indexOf('--policy');
const policyFile = index >= 0 ? process.argv[index + 1] : '';

if (!policyFile) {
  deny('не задана политика запуска');
}

const document = JSON.parse(readFileSync(policyFile!, 'utf8')) as unknown;
// Потребитель различается до разбора: у чата прежний JSON без consumer, у этапа фабрики
// строгий документ; любой отказ parser ловит fail-closed обработчик выше (exit 2).
const factoryPolicy = document && typeof document === 'object' && Object.hasOwn(document, 'consumer')
  ? parseGlmFactoryToolPolicy(document) : null;
const policy = factoryPolicy ? null : parseGlmToolPolicy(document);
const payload = JSON.parse(await stdin()) as Record<string, unknown> | null;

if (process.argv.includes('--native-gate')) {
  if ((!policy && !factoryPolicy?.native) || !payload || typeof payload !== 'object') {
    deny('повреждена native политика запуска');
  }

  const policyHash = glmGateHash(document);
  const preflight = payload!.preflight as { launchId?: unknown; policyHash?: unknown } | undefined;

  if (preflight) {
    if (typeof preflight.launchId !== 'string' || !preflight.launchId
      || preflight.policyHash !== policyHash) {
      deny('не совпала identity native gate');
    }

    process.stdout.write(JSON.stringify({ ready: true, ...preflight }));
    process.exit(0);
  }

  const binding = parseGlmGateBinding(payload!.binding);

  if (binding.policyHash !== policyHash || binding.sha256 !== glmGateHash(payload!.arguments)) {
    deny('аргументы native gate не совпали');
  }

  const decision = factoryPolicy ? decideGlmFactoryTool(binding.name, payload!.arguments, factoryPolicy)
    : decideGlmTool(binding.name, payload!.arguments, policy!);

  process.stdout.write(JSON.stringify({
    ...binding,
    decision: decision.allow ? 'allow' : 'deny',
    kind: decision.kind,
    reason: decision.reason,
  }));
  process.exit(0);
}


if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
  deny('вход hook повреждён');
}

if (payload!.hook_event_name === 'UserPromptSubmit') {
  // Имена (не значения) окружения — наблюдаемое доказательство, что ключа маршрута здесь нет.
  report({
    event: 'UserPromptSubmit',
    marker: 'hooks-alive',
    envNames: Object.keys(process.env).sort(),
  });
  process.exit(0);
}

if (payload!.hook_event_name !== 'PreToolUse' || typeof payload!.tool_name !== 'string'
  || typeof payload!.tool_use_id !== 'string') {
  deny('неожиданное событие hook');
}

const name = String(payload!.tool_name);
const decision = factoryPolicy ? decideGlmFactoryTool(name, payload!.tool_input, factoryPolicy)
  : decideGlmTool(name, payload!.tool_input, policy!);

report({
  event: 'PreToolUse',
  tool_use_id: payload!.tool_use_id,
  name,
  sha256: glmArgumentsHash(payload!.tool_input ?? null),
  kind: decision.kind,
  decision: decision.allow ? 'allow' : 'deny',
});

if (!decision.allow) {
  deny(decision.reason);
}

process.exit(0);
