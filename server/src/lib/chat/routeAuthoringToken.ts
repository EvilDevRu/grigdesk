import { createHmac, timingSafeEqual } from 'node:crypto';

import { PROFILE_RE } from '../profiles.ts';

const routes = new Set([
  'GET /api/routes/:profile/editor',
  'GET /api/routes/:profile/revisions',
  'GET /api/routes/:profile/editor/catalog/:catalogHash',
  'GET /api/routes/:profile/routes/:routeId/:routeHash',
  'GET /api/routes/:profile/drafts',
  'GET /api/routes/:profile/drafts/:draftId',
  'POST /api/routes/:profile/drafts',
  'PATCH /api/routes/:profile/drafts/:draftId',
  'POST /api/routes/:profile/drafts/:draftId/validate',
  'GET /api/profiles/:profile/config',
]);

/**
 * Выдаёт CLI отдельный токен профиля из секрета текущего процесса.
 * Токен не даёт доступ к публикации, смене источника или другим разделам.
 */
export function routeAuthoringToken(secret: string, profile: string): string {
  return createHmac('sha256', secret).update(`route-editor:${profile}`).digest('hex');
}

/**
 * Матченный шаблон и имя профиля проверяются до передачи запроса модулю.
 * Полный пользовательский CLI остаётся отдельным видом авторизации.
 */
export function allowsRouteAuthoring(secret: string, method: string, route: string,
  profile: unknown, value: unknown): boolean {
  if (!routes.has(`${method} ${route}`) || typeof profile !== 'string' || !PROFILE_RE.test(profile)
    || typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) {
    return false;
  }

  return timingSafeEqual(Buffer.from(routeAuthoringToken(secret, profile)), Buffer.from(value));
}

/**
 * Выдаёт permission MCP одно назначение в пределах конкретного чата.
 * Секрет сервера остаётся у родителя и может подписывать другие виды операций.
 */
export function routePermissionToken(secret: string, chatKey: string): string {
  const mac = createHmac('sha256', secret).update(`route-question:${chatKey}`).digest('hex');

  return `${chatKey}:${mac}`;
}

/**
 * Проверяет подпись до парсинга тела permission-request.
 * Обработчик отдельно сверяет chatKey с заявленной здесь областью.
 */
export function routePermissionScope(secret: string, value: unknown): string | null {
  const matches = typeof value === 'string' && /^([a-z0-9-]{1,64}):[a-f0-9]{64}$/u.exec(value);

  if (!matches) {
    return null;
  }

  const token = matches[0];
  const chatKey = matches[1]!;

  return timingSafeEqual(Buffer.from(token), Buffer.from(routePermissionToken(secret, chatKey)))
    ? chatKey : null;
}
