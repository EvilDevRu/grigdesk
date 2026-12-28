import { promises as fs } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';
import { parse } from 'yaml';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { withinWorkspace } from '../chat/workspaceWrite.ts';

interface UserSkillCommand {
  cmd: string;
  desc: string;
  run: 'prompt';
  kind: 'skill';
}

/**
 * Повторяет строгую грамматику invocation-полей файлового provider Harness.
 * Неизвестное значение запрещает публикацию навыка вместо расширения его видимости.
 */
function invocationFlag(value: unknown): boolean | null | undefined {
  if (value === undefined || typeof value === 'boolean') {
    return value;
  }

  if (typeof value !== 'string' && typeof value !== 'number') {
    return null;
  }

  const text = String(value).toLowerCase();

  if (['true', 'yes', 'on', '1'].includes(text)) {
    return true;
  }

  if (['false', 'no', 'off', '0'].includes(text)) {
    return false;
  }

  return null;
}

function frontmatter(text: string): unknown {
  const header = text.match(/^---\r?\n([\s\S]*?)\r?\n---(?:\r?\n|$)/);

  return header ? parse(header[1]!) ?? {} : {};
}

/**
 * Читает только метаданные навыка; раскрытие тела по /имя остаётся у native CLI.
 * Навык без model invocation допустим человеку, а user-invocable: false скрывает пункт.
 */
function skillCommand(text: string): UserSkillCommand | null {
  const data = frontmatter(text);

  if (!isRecord(data) || typeof data.name !== 'string'
    || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(data.name)
    || typeof data.description !== 'string' || !data.description.trim()) {
    return null;
  }

  const legacy = ['disableModelInvocation', 'modelInvocable', 'userInvocable'];
  const model = invocationFlag(data['disable-model-invocation']);
  const user = invocationFlag(data['user-invocable']);

  if (legacy.some((key) => Object.hasOwn(data, key)) || model === null || user === null || user === false) {
    return null;
  }

  return {
    cmd: `/${data.name}`,
    desc: data.description.replace(/\s+/g, ' ').trim().slice(0, 120),
    run: 'prompt',
    kind: 'skill',
  };
}

/**
 * Читаем только метаданные файлов навыков. Для проектного каталога проверяем
 * физические пути до обхода и перед чтением, в том числе у вложенных ссылок.
 */
async function readDirectory(
  directory: string,
  describe: (text: string, dirName: string) => UserSkillCommand | null,
  bundlesOnly: boolean,
  projectRoot?: string,
): Promise<UserSkillCommand[]> {
  if (projectRoot) {
    const root = await fs.realpath(directory).catch(() => null);

    if (!root || !withinWorkspace(projectRoot, root)) {
      return [];
    }
  }

  const entries = await fs.readdir(directory, { withFileTypes: true }).catch(() => []);
  const commands = new Map<string, UserSkillCommand>();

  entries.sort((left, right) => left.name.localeCompare(right.name));

  for (const entry of entries) {
    try {
      const target = path.join(directory, entry.name);
      const stat = entry.isSymbolicLink() ? await fs.stat(target) : entry;
      const file = stat.isDirectory() ? path.join(target, 'SKILL.md')
        : !bundlesOnly && stat.isFile() && entry.name.endsWith('.md') ? target : null;

      if (!file) {
        continue;
      }

      const source = await fs.realpath(file);

      if ((projectRoot && !withinWorkspace(projectRoot, source)) || !(await fs.stat(source)).isFile()) {
        continue;
      }

      const command = describe(await fs.readFile(source, 'utf8'), entry.name);

      if (command && !commands.has(command.cmd)) {
        commands.set(command.cmd, command);
      }
    } catch {
      // Исчезнувший файл, сломанная ссылка или неверный YAML не прячут соседние навыки.
    }
  }

  return [...commands.values()].sort((left, right) => left.cmd.localeCompare(right.cmd));
}

/**
 * Общий каталог Harness содержит только независимый от cwd user-agents root.
 * Файловый провайдер принимает как каталоги навыков, так и плоские Markdown-файлы.
 */
export function readUserSkillCommands({
  home = homedir(), bundlesOnly = false,
}: { home?: string; bundlesOnly?: boolean } = {}) {
  return readDirectory(path.join(home, '.agents', 'skills'), skillCommand, bundlesOnly);
}

/**
 * Claude и Kimi умеют вызывать каталог с SKILL.md по его имени, даже если
 * в заголовке нет name. Содержимое инструкций в описание не подставляем.
 */
function bundleCommand(text: string, dirName: string): UserSkillCommand | null {
  const data = frontmatter(text);

  if (!isRecord(data)
    || (data['user-invocable'] !== undefined && invocationFlag(data['user-invocable']) !== true)) {
    return null;
  }

  const name = data.name ?? dirName;

  if (typeof name !== 'string' || !/^[\w][\w.-]*$/u.test(name)) {
    return null;
  }

  const desc = typeof data.description === 'string' ? data.description.replace(/\s+/gu, ' ').trim() : '';

  return {
    cmd: '/' + name,
    desc: desc.slice(0, 120) || 'Пользовательский скилл',
    run: 'prompt',
    kind: 'skill',
  };
}

/**
 * Каталог выбирает адаптер с учётом профиля исполнителя и доступной ему папки.
 * Обход всегда ограничен одним уровнем каталогов с SKILL.md.
 */
export function readSkillBundles(directory: string, projectRoot?: string) {
  return readDirectory(directory, bundleCommand, true, projectRoot);
}
