import { randomUUID } from 'node:crypto';
import { constants, promises as fs } from 'node:fs';
import type { Stats } from 'node:fs';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';

import { recordOrEmpty } from '../../../../shared/lib/objects.ts';
import type { FactoryRunIdentity } from '../factoryProviderRunner.ts';
import type { RemotePermissionAnswer } from '../deepseek/scopedRemote.ts';

const requestIdPattern = /^[a-f0-9-]{36}$/u;
const textLimit = 96 * 1024;

type FactoryInteractionView = {
  question: { pid: string; source: string; questions: unknown[] };
  approval?: never;
} | {
  question?: never;
  approval: { pid: string; tool: string; input: Record<string, unknown> };
};

export type FactoryInteraction = FactoryInteractionView & {
  id: string;
  owner: FactoryRunIdentity & { attempt: string; node: string };
};

type FactoryAnswer = NonNullable<RemotePermissionAnswer['rawAnswers']> | { allow: boolean };

function privateOwner(stat: Stats, mode: number): boolean {
  return stat.uid === process.getuid?.() && (stat.mode & 0o777) === mode;
}

async function requestDirectory(control: string, task: string, create = false): Promise<string> {
  if (!path.isAbsolute(control) || !/^[0-9]{1,20}$/u.test(task)) {
    throw new TypeError('Неверный канал решения человека');
  }

  let current = control;

  for (const component of ['', 'glm-interactions', `t${task}`]) {
    current = path.join(current, component);

    if (create && component) {
      await fs.mkdir(current, { mode: 0o700 }).catch((error) => {
        if (error.code !== 'EEXIST') throw error;
      });
    }

    const stat = await fs.lstat(current);

    if (!stat.isDirectory() || !privateOwner(stat, 0o700) || await fs.realpath(current) !== current) {
      throw new Error('Канал решения человека должен принадлежать хосту');
    }
  }

  return current;
}

async function readPrivate(file: string): Promise<unknown> {
  const handle = await fs.open(file, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);

  try {
    const stat = await handle.stat();

    if (!stat.isFile() || !privateOwner(stat, 0o600) || stat.size > textLimit) {
      throw new Error('Неверный документ канала решения');
    }

    return JSON.parse(await handle.readFile('utf8'));
  } finally {
    await handle.close();
  }
}

async function publish(file: string, value: unknown): Promise<void> {
  const text = JSON.stringify(value);

  if (Buffer.byteLength(text) > textLimit) throw new Error('Запрос решения слишком велик');

  const temp = path.join(path.dirname(file), `.${randomUUID()}.tmp`);

  try {
    await fs.writeFile(temp, text, { mode: 0o600, flag: 'wx' });
    await fs.link(temp, file);
  } finally {
    await fs.unlink(temp).catch(() => {});
  }
}

/** Канал находится вне всех корней записи этапа; DSH получает только callback. */
export async function openFactoryInteraction(control: string, writableRoots: string[],
  owner: FactoryInteraction['owner'], signal: AbortSignal, projectMcp?: string) {
  if (!owner.node || !owner.attempt) throw new TypeError('Канал решений требует узел и попытку');

  const physical = await Promise.all(writableRoots.map((dir) => fs.realpath(dir)));

  if (physical.some((dir) => {
    const relative = path.relative(dir, control);

    return !path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`);
  })) {
    throw new Error('Канал решения пересекается с корнем записи этапа');
  }

  const dir = await requestDirectory(control, owner.task, true);

  return async (presentation: Record<string, unknown>): Promise<RemotePermissionAnswer> => {
    const id = randomUUID();
    const view = factoryInteractionView(id, presentation, projectMcp);

    if (!view) return { allow: false };

    const remoteSignal = presentation.signal;
    const waiting = remoteSignal instanceof AbortSignal ? AbortSignal.any([signal, remoteSignal]) : signal;
    const single = path.join(dir, id);
    const answer = path.join(single, 'answer.json');

    waiting.throwIfAborted();
    await fs.mkdir(single, { mode: 0o700 });

    try {
      await publish(path.join(single, 'request.json'), { id, owner, ...view });
      while (!waiting.aborted) {
        const result = await readPrivate(answer).catch((error) => {
          if (error.code !== 'ENOENT') throw error;

          return null;
        });

        if (result) {
          return view.question ? { rawAnswers: factoryInteractionAnswer(result) }
            : { allow: recordOrEmpty(result).allow === true };
        }

        await pause(250, undefined, { signal: waiting });
      }

      return {};
    } finally {
      await fs.rm(single, { recursive: true, force: true }).catch(() => {});
    }
  };
}

/** Пропускает вопрос или разовое решение по выбранному MCP. Расширение sandbox закрыто. */
function factoryInteractionView(id: string, presentation: Record<string, unknown>,
  projectMcp?: string): FactoryInteractionView | null {
  if (presentation.isQuestion === true && Array.isArray(presentation.questions)) {
    return { question: { pid: id, source: 'GLM', questions: presentation.questions } };
  }

  const { tool } = presentation;
  const input = recordOrEmpty(presentation.input);

  if (!projectMcp || presentation.requiresExplicitUser !== true || typeof tool !== 'string'
    || Object.hasOwn(input, 'sandbox_permissions')) return null;

  if (tool === `MCP: ${projectMcp}` && input.kind === 'execute' && typeof input.command === 'string') {
    return { approval: { pid: id, tool, input: { command: input.command, details: input.cwd } } };
  }
  if (tool.startsWith(`mcp__${projectMcp}__`) && input.kind === 'mcp') {
    return { approval: { pid: id, tool, input: { details: JSON.stringify(input, null, 2) } } };
  }

  return null;
}

export function factoryInteractionAnswer(value: unknown): NonNullable<RemotePermissionAnswer['rawAnswers']> {
  if (!Array.isArray(value) || value.length > 20) throw new TypeError('Некорректные ответы на вопросы этапа');

  return value.map((item) => {
    const { selected, text } = recordOrEmpty(item);

    if (!Array.isArray(selected) || selected.length > 30
      || selected.some((entry) => typeof entry !== 'string' || entry.length > 1000)
      || typeof text !== 'string' || text.length > 4000) {
      throw new TypeError('Некорректный ответ на вопрос этапа');
    }

    return { selected, text };
  });
}

export async function listFactoryInteractions(control: string, task: string): Promise<FactoryInteraction[]> {
  try {
    const dir = await requestDirectory(control, task);
    const names = await fs.readdir(dir);
    const records = await Promise.all(names.filter((name) => requestIdPattern.test(name)).map(async (name) => {
      const single = path.join(dir, name);
      const stat = await fs.lstat(single).catch(() => null);

      if (!stat?.isDirectory() || !privateOwner(stat, 0o700)) return null;

      const files: string[] = await fs.readdir(single).catch(() => []);

      if (files.includes('answer.json') || !files.includes('request.json')) return null;

      const value = await readPrivate(path.join(single, 'request.json')).catch(() => null) as FactoryInteraction | null;

      return value?.owner?.task === task && value.id === name
        && (value.question?.pid === name || value.approval?.pid === name) ? value : null;
    }));

    return records.filter((value): value is FactoryInteraction => value !== null);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];

    throw error;
  }
}

export async function answerFactoryInteraction(control: string, interaction: FactoryInteraction,
  answer: FactoryAnswer): Promise<void> {
  const dir = await requestDirectory(control, interaction.owner.task);

  if (!requestIdPattern.test(interaction.id)) throw new TypeError('Неверный запрос решения');

  const single = path.join(dir, interaction.id);

  await fs.access(path.join(single, 'request.json'));
  await publish(path.join(single, 'answer.json'), answer);
}
