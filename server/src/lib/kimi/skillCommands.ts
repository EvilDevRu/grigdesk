import { promises as fs } from 'node:fs';
import path from 'node:path';

import { readSkillBundles } from '../skills/userSkillCommands.ts';

// Текущий web-транспорт Kimi передаёт команды ACP модели как обычный текст.
// Оставляем их в справке, чтобы выбор пункта не запускал платный ход.
export const KIMI_ACP_COMMANDS = [
  { cmd: '/status', desc: 'Состояние сессии: модель, режим, контекст' },
  { cmd: '/usage', desc: 'Расход контекста и токенов сессии' },
  { cmd: '/tasks', desc: 'Фоновые задачи этой сессии' },
  { cmd: '/mcp', desc: 'Состояние MCP-серверов сессии' },
  { cmd: '/help', desc: 'Список ACP-команд Kimi' },
].map((entry) => ({
  ...entry,
  run: 'none',
  hint: 'Только в режиме ACP Kimi',
}));

/**
 * В режиме хоста Kimi ищет настройки проекта и навыки у ближайшего корня
 * репозитория. Тот же корень используется для поиска старого .mcp.json.
 */
export async function nearestKimiProjectRoot(cwd?: string): Promise<string | null> {
  let current = path.resolve(cwd || process.cwd());

  while (true) {
    try {
      await fs.access(path.join(current, '.git'));

      return current;
    } catch {
      // Вложенная рабочая папка может быть частью родительского репозитория.
    }

    const parent = path.dirname(current);

    if (parent === current) {
      return null;
    }

    current = parent;
  }
}

/**
 * Профиль хоста видит каталог Kimi и проектные навыки. В изоляции вызывающий
 * передаёт только приватный home чата, поскольку .kimi-code проекта скрыт.
 */
export async function readKimiSkills(home: string, cwd?: string) {
  const current = cwd && await fs.realpath(cwd).catch(() => null);
  const root = current && (await nearestKimiProjectRoot(current) ?? current);
  const [project, user] = await Promise.all([
    root ? readSkillBundles(path.join(root, '.kimi-code', 'skills'), root) : [],
    readSkillBundles(path.join(home, 'skills')),
  ]);
  const reserved = new Set(KIMI_ACP_COMMANDS.map((command) => command.cmd));
  const result = [];

  for (const skill of [...project, ...user]) {
    if (!reserved.has(skill.cmd)) {
      reserved.add(skill.cmd);
      result.push(skill);
    }
  }

  return result;
}
