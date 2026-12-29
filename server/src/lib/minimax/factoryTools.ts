import { recordOrEmpty as record } from '../../../../shared/lib/objects.ts';
import { COMMAND_TOOL, createGuardedCommandTool } from '../executors/guardedCommandTool.ts';
import type { WorkToolsPort } from '../executors/workIpc.ts';
import { createFactoryStatusIpc } from '../factory/statusIpc.ts';
import { emitRunnerEvent } from '../factoryProviderRunner.ts';
import { DOCKER_PROJECT, DOCKER_STATE } from './factoryDocker.ts';
import { minimaxCommandRunner, type MinimaxFactoryRoots } from './factorySandbox.ts';
import { isMinimaxQuestion, type MinimaxPermissionParams } from './permission.ts';

/**
 * Список MCP можно прочесть при создании сессии. Эффекты доступны только
 * между подтверждением модели и единственной принятой сдачей этого запуска.
 */
export async function createMinimaxFactoryTools(
  env: NodeJS.ProcessEnv,
  roots: MinimaxFactoryRoots,
  signal: AbortSignal,
) {
  let active = false;
  let pending = false;
  let submitted = false;
  const names = new Set<string>();
  const run = minimaxCommandRunner(roots);
  const commands = createGuardedCommandTool({
    cwd: roots.mode === 'state-only' ? roots.state : roots.worktree,
    env: {},
    settings: { blockDirectSsh: true, blockDirectDb: true },
    permissionMode: 'sandbox',
    commandsAllowed: true,
    signal,
    nativeGuard: async () => active && !submitted && !signal.aborted,
    authorize: async () => ({ allow: active && !submitted && !signal.aborted }),
    /**
     * Если изоляция или остановка не подтвердились, штатная ошибка инструмента
     * не должна оставлять возможность принять успешную сдачу этого этапа.
     */
    async run(...args) {
      try {
        return await run(...args);
      } catch (error) {
        active = false;

        throw error;
      }
    },
  });

  /**
   * Только проверенные имена переходят в журнал. Параметры, ответы инструментов,
   * ключи браузера и приватная identity заявки остаются внутри канала.
   */
  function wrap(status: WorkToolsPort): WorkToolsPort {
    const descriptors = [
      ...Array.isArray(status.descriptors) ? status.descriptors : [],
      ...commands.descriptors,
    ];

    for (const entry of descriptors) {
      names.add(String(record(entry).name));
    }

    return {
      descriptors,
      /**
       * Операции одного этапа принимаем последовательно. Сдача считается
       * принятой только после успешного ответа статусного инструмента.
       */
      async invoke(name, input) {
        if (!names.has(name) || !active || pending || submitted || signal.aborted) {
          throw new Error('Инструмент этого этапа сейчас недоступен.');
        }

        pending = true;
        emitRunnerEvent({ event: 'tool_call', name });

        try {
          const port = name === COMMAND_TOOL ? commands : status;
          const result = await port.invoke(name, input);

          if (name === 'stage_result') {
            submitted = true;
          }

          return result;
        } finally {
          pending = false;
          emitRunnerEvent({ event: 'tool_result', name });
        }
      },
    };
  }

  const ipc = await createFactoryStatusIpc(env, wrap);

  return {
    ipc,
    activate() {
      signal.throwIfAborted();
      active = true;
    },
    /**
     * ACP может дополнительно спросить разрешение на MCP. Даём разовый ответ
     * только для своего сервера, без прав на встроенную оболочку или вопросы.
     */
    async permission(ask: Record<string, unknown>) {
      const params = ask.raw as MinimaxPermissionParams | undefined;
      const name = params?.toolCall?.name ?? '';
      const prefix = 'mcp__factory-status__';
      const allowed = name.startsWith(prefix) && names.has(name.slice(prefix.length));

      return { allow: active && !submitted && !signal.aborted && allowed && !isMinimaxQuestion(params) };
    },
    submitted: () => submitted && !pending,
    async close() {
      active = false;
      await commands.close();
      await ipc.close();
    },
  };
}

/**
 * Указываем эмуляцию рабочего каталога явно. Движок добавляет общий текст
 * о статусном CLI и путях, а mcode сдаёт тот же контракт через выданный MCP.
 */
export function minimaxStagePrompt(prompt: string, roots: MinimaxFactoryRoots, browser: boolean) {
  return [
    prompt,
    '',
    'Инструменты этого запуска MiniMax Code находятся на MCP-сервере factory-status.',
    'Файлы, поиск, правки и проверки выполняй через run_command с полем command (bash).',
    'Каждая команда запускается отдельно, без сети. Файлы проекта и состояния сохраняются.',
    'Проект ($GRIGDESK_WORKTREE) ' + JSON.stringify(roots.docker ? DOCKER_PROJECT : roots.worktree),
    'Состояние и артефакты ($STATE_DIR) ' + JSON.stringify(roots.docker ? DOCKER_STATE : roots.state),
    ...roots.docker ? ['В командах используй эти пути Linux вместо путей компьютера из задания.'] : [],
    roots.mode === 'state-only'
      ? 'Рабочая папка команд — $STATE_DIR. Проект доступен только для чтения.'
      : 'Рабочая папка команд — $GRIGDESK_WORKTREE. Можно менять файлы проекта и артефакты.',
    ...browser ? ['Для браузерных проверок доступен grigdesk_browser.'] : [],
    'Вызывай инструменты последовательно. Для промежуточного прогресса используй stage_progress.',
    'Закончи обязательным вызовом stage_result по контракту этапа. Не запускай статусный CLI в shell.',
    'Если нужное действие недоступно, сообщи причину через stage_result с result="failed".',
    'После принятой сдачи инструменты закрываются. Заверши ход кратким ответом.',
  ].join('\n');
}
