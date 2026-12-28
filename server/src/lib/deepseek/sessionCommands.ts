import { isRecord, recordOrEmpty } from '../../../../shared/lib/objects.ts';
import type { SessionCommand, SessionCommandCatalog } from '../chat/commandCatalog.ts';
import type { DeepSeekWebClient } from './serverClient.ts';

const COMPACT_ID = '@deepseek-ai/dsh-command-compact';
const PLAN_ID = '@deepseek-ai/dsh-plan-mode';

type Client = Pick<DeepSeekWebClient, 'rpc'>;

/**
 * Передаём только однострочные описания, без путей и служебных полей плагинов.
 * Имя само по себе не даёт прав исполнять одноимённую команду другого расширения.
 */
function descriptors(value: unknown, skills: boolean): SessionCommand[] {
  const commands = new Map<string, SessionCommand>();

  for (const item of Array.isArray(value) ? value : []) {
    if (!isRecord(item) || typeof item.name !== 'string'
      || !/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/u.test(item.name)) {
      continue;
    }

    const cmd = '/' + item.name;
    const desc = typeof item.description === 'string'
      ? item.description.replace(/\s+/gu, ' ').trim().slice(0, 120) : '';

    if (commands.has(cmd)) {
      continue;
    }

    const prompt = {
      cmd,
      desc,
      run: 'prompt' as const,
    };

    if (skills) {
      commands.set(cmd, { ...prompt, kind: 'skill' });
    } else if (cmd === '/compact' && item.definitionId === COMPACT_ID) {
      commands.set(cmd, prompt);
    } else if (cmd === '/plan' && item.definitionId === PLAN_ID) {
      commands.set(cmd, {
        ...prompt,
        args: true,
        userMessage: true,
      });
    } else {
      // Экспорт, смена прав и другие действия с отдельным протоколом требуют
      // поддержки адаптера. Автоматически исполнять произвольный RPC нельзя.
      commands.set(cmd, { ...prompt, run: 'none' });
    }

    if (!skills && commands.size >= 256) {
      break;
    }
  }

  return [...commands.values()];
}

/**
 * Используем только уже запущенный web-процесс и его подтверждённую сессию.
 * Старые версии могут поддерживать лишь один метод. Сбой чтения не отменяет вопрос.
 */
export async function readSessionCommands(
  client: Client, sessionId: string, signal?: AbortSignal,
): Promise<SessionCommandCatalog> {
  const [commands, response] = await Promise.all([
    client.rpc('commands/list', { agentId: sessionId }, 1500, signal).catch(() => null),
    client.rpc('skills/list', { request: { sessionId } }, 1500, signal).catch(() => null),
  ]);
  const { skills } = recordOrEmpty(response);

  return {
    commands: descriptors(commands, false),
    ...(Array.isArray(skills) ? { skills: descriptors(skills, true) } : {}),
  };
}

/**
 * Строку выбирает адаптер, не клиент. Для сжатия требуем номер события,
 * а для переключения режима возвращаем подтверждение Harness.
 */
export async function executeSessionCommand(
  client: Client, sessionId: string, line: '/plan' | '/plan off' | '/compact', signal?: AbortSignal,
) {
  const execution = recordOrEmpty(await client.rpc('commands/execute', {
    agentId: sessionId,
    line,
    submittedAttachments: [],
  }, line === '/compact' ? 180_000 : 5000, signal));
  const result = recordOrEmpty(execution.result);

  if (result.kind !== 'success') {
    throw new Error(typeof result.text === 'string' && result.text
      ? result.text : 'Harness не подтвердил выполнение команды ' + line);
  }

  const seq = result.sourceEventSeq;

  if (line === '/compact' && (typeof seq !== 'number' || !Number.isSafeInteger(seq) || seq < 0)) {
    throw new Error('Harness не подтвердил сжатие. Возможно, в истории пока мало сообщений.');
  }

  return typeof result.text === 'string' ? result.text : '';
}
