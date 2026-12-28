import { isRecord, recordOrEmpty as record } from '../../../../shared/lib/objects.ts';

import { isolatedFetch } from '../isolatedFetch.ts';
import { usagePercentOrNull, type UsageBar, type UsageResource } from '../providerUsage.ts';
import { decodeQwenCloudQuotaToken } from './cloudQuotaToken.ts';
import { resolveQwenSnapshot } from './discovery.ts';
import { readQwenSnapshot } from './settings.ts';
import {
  ALIBABA_QUOTA_TOKEN, QWENCLOUD_PLAN_EDITION, QWENCLOUD_QUOTA_TOKEN, selectedQwenService,
} from './services.ts';

const SINGAPORE = 'ap-southeast-1';
const QWENCLOUD = 'https://ap-southeast-1-cs-data.qwencloud.com';
const QWENCLOUD_CATALOG = 'zeldaHttp.dashscopeModel./zelda/api/v1/modelCenter/listTokenPlanModels';
const CLOCK_RANGE = /\b((?:[01]\d|2[0-3]):[0-5]\d)\s*[-–]\s*((?:[01]\d|2[0-3]):[0-5]\d)\b/u;

type Fetcher = typeof isolatedFetch;
type Usage = {
  state: string;
  bars?: UsageBar[];
  resources?: UsageResource[];
  message?: string
};

class QuotaError extends Error {
  readonly state: string;

  constructor(state: string) {
    super(state);
    this.state = state;
  }
}

/**
 * Токен отправляется только на закреплённый адрес без перехода по редиректу.
 * Текст внешнего отказа может содержать чувствительные данные и остаётся у транспорта.
 */
async function request(fetcher: Fetcher, url: string | URL, options: RequestInit) {
  const result = await fetcher(url, { ...options, redirect: 'error' });

  if (!result.ok) {
    throw new QuotaError(result.status === 401 || result.status === 403 ? 'auth_required'
      : result.status === 429 ? 'rate_limited' : 'unavailable');
  }

  const response = record(await result.json());

  // При HTTP 200 и обмен сессии, и шлюз квот могут потребовать нового входа.
  // Остальные ошибки сервиса не должны отправлять пользователя за новым токеном.
  if (response.code === 'ConsoleNeedLogin') {
    throw new QuotaError('auth_required');
  }

  return response;
}

/**
 * Оба кабинета используют оболочку sfm_bailian со своим сайтом и регионом.
 * Публичный каталог QwenCloud читается через отдельный путь без токена.
 */
function gateway(fetcher: Fetcher, options: {
  origin: string;
  region: string;
  international: boolean;
  qwenCloud: boolean;
  token?: string;
  api: string;
  data: Record<string, unknown>;
  signal?: AbortSignal;
}) {
  const { origin, region, international, qwenCloud, token, api, data, signal } = options;
  const url = new URL(qwenCloud && !token ? '/data/api.json' : '/cli/api.json', origin);

  url.search = new URLSearchParams({
    action: international ? 'IntlBroadScopeAspnGateway' : 'BroadScopeAspnGateway',
    product: 'sfm_bailian',
    api,
  }).toString();

  return request(fetcher, url, {
    method: 'POST',
    signal,
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      ...token ? { Authorization: `Bearer ${token}` } : {},
    },
    body: new URLSearchParams({
      region,
      ...qwenCloud && !token ? { sec_token: '' } : {},
      params: JSON.stringify({
        Api: api,
        V: '1.0',
        Data: {
          ...data,
          cornerstoneParam: {
            protocol: 'V2',
          console: 'ONE_CONSOLE',
          productCode: 'p_efm',
          switchUserType: 3,
            consoleSite: qwenCloud ? 'QWENCLOUD' : 'BAILIAN_ALIYUN',
            ...qwenCloud ? { xsp_lang: 'en-US' } : {},
          },
        },
      }),
    }).toString(),
  });
}

/**
 * Код шлюза, результат метода и полезные поля проверяются отдельно.
 * Индивидуальная квота требует подтверждения успеха на всех уровнях ответа.
 */
function business(response: Record<string, unknown>, code: string, strict: boolean) {
  const envelope = record(response.data);
  const payload = record(envelope.DataV2);
  const body = record(envelope.DataV2 ? payload.data : envelope);
  const ret = Array.isArray(payload.ret) ? payload.ret[0] : null;

  if (typeof envelope.errorCode === 'string' && envelope.errorCode.includes('NotLogined')) {
    throw new QuotaError('auth_required');
  }

  if (response.successResponse === false || envelope.success === false || body.success === false
    || (strict && (response.code !== '200' || response.successResponse !== true || envelope.success !== true
      || typeof ret !== 'string' || !ret.startsWith('SUCCESS::') || body.code !== code
      || body.success !== true))) {
    throw new QuotaError('unavailable');
  }

  return record(body.data);
}

/**
 * Кабинеты могут прислать число строкой. Ноль сохраняется как показание,
 * отсутствующая величина остаётся пустой.
 */
function number(value: unknown): number | null {
  const numeric = typeof value === 'string' && value.trim() ? Number(value) : value;

  return typeof numeric === 'number' && Number.isFinite(numeric) && numeric >= 0 ? numeric : null;
}

function iso(value: unknown): string | null {
  const time = number(value);

  return time && time <= 8.64e15 ? new Date(time).toISOString() : null;
}

/**
 * Ночной бейдж относится к виду подписки и списку моделей публичного каталога.
 * Расход и следующее окно персонального плана читаются отдельно.
 */
async function promotion(
  fetcher: Fetcher, edition: string, now: number, signal?: AbortSignal,
): Promise<UsageResource[]> {
  const raw = await gateway(fetcher, {
    origin: QWENCLOUD,
    region: SINGAPORE,
    international: true,
    qwenCloud: true,
    api: QWENCLOUD_CATALOG,
    data: { input: {
      pageNo: 1,
      pageSize: 100,
      edition
    } },
    signal,
  });
  const list = business(raw, '200', false).list;
  const windows = new Map<string, {
    start: string;
    end: string;
    models: Set<string>;
  }>();

  for (const entry of Array.isArray(list) ? list.filter(isRecord) : []) {
    const id = entry.modelId;
    const range = CLOCK_RANGE.exec(String(entry.badgeDescription || ''));
    const label = String(entry.badgeLabel || '');

    if (!range || !/\bnights?\b/iu.test(label) || typeof id !== 'string' || !/^[\w./:-]{1,160}$/u.test(id)) {
      continue;
    }

    const start = range[1]!;
    const end = range[2]!;
    const key = `qwencloud-night-${start.replace(':', '')}-${end.replace(':', '')}`;
    const window = windows.get(key) || {
      start,
      end,
      models: new Set<string>(),
    };

    window.models.add(id);
    windows.set(key, window);
  }

  const clock = new Date(now + 8 * 3600_000).toISOString().slice(11, 16);

  return Array.from(windows, ([key, { start, end, models }]) => {
    const active = start < end ? clock >= start && clock < end : clock >= start || clock < end;

    return {
      key,
      label: 'Ночная скидка QwenCloud',
      summary: `${active ? 'Сейчас действует' : 'Ежедневно'} · ${start}–${end} UTC+8`,
      note: [...models].join(', '),
      tone: active ? 'ok' : 'muted',
      controls: [{
        id: 'qwencloud-tariffs',
        kind: 'link',
        label: 'Условия тарифа',
        href: 'https://docs.qwencloud.com/token-plan/token-plan-usage-quota#night-discount',
      }],
    };
  });
}

/**
 * OAuth-сессию принимает только issuer. Запрос квоты использует производный
 * токен шлюза и поле текущего окна Individual, подтверждённое кабинетом.
 */
async function readIndividual(fetcher: Fetcher, session: string, signal?: AbortSignal): Promise<UsageBar[]> {
  const issued = await request(fetcher, 'https://cli.qwencloud.com/data/v2/api.json', {
    method: 'POST',
    signal,
    headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${session}` },
    body: JSON.stringify({
      product: 'ModelStudioRegional',
      action: 'GenerateCLIAccessToken',
      version: '2026-02-10',
      region: SINGAPORE,
      params: {},
    }),
  });
  const token = record(issued.data).cliAccessToken;

  if (issued.code !== '200' || issued.successResponse !== true
    || typeof token !== 'string' || !token || token === session) {
    throw new QuotaError('unavailable');
  }

  const response = await gateway(fetcher, {
    origin: QWENCLOUD,
    region: SINGAPORE,
    international: true,
    qwenCloud: true,
    token,
    api: 'zeldaHttp.apikeyMgr./tokenplan/personal/api/v2/usage',
    data: {},
    signal,
  });
  const data = business(response, 'SUCCESS', true);
  const week = data.per1WeekPercentage != null;
  const ratio = week ? data.per1WeekPercentage : data.per1MonthPercentage;

  if (typeof ratio !== 'number' || !Number.isFinite(ratio) || ratio < 0 || ratio > 1) {
    return [];
  }

  return [{
    key: week ? 'qwencloud-week' : 'qwencloud-month',
    group: 'QwenCloud Individual',
    label: week ? 'Неделя' : 'Месяц',
    pct: usagePercentOrNull(ratio * 100)!,
    resetsAt: iso(week ? data.per1WeekResetTime : data.per1MonthResetTime),
    ...week ? { windowMinutes: 10_080 } : {},
  }];
}

/**
 * Coding Plan возвращает окна запросов по подписке. Model Studio сообщает
 * пробные токены по моделям региона и срок их действия.
 */
async function readAlibaba(config: unknown, service: string, token: string, fetcher: Fetcher,
  now: number, signal?: AbortSignal): Promise<Usage> {
  const coding = service.startsWith('coding-');
  const intl = service.endsWith('-intl');
  const singapore = service === 'dashscope-intl';
  const origin = singapore ? 'https://bailian-singapore-cs.alibabacloud.com'
    : intl ? 'https://bailian-cs.console.alibabacloud.com' : 'https://bailian-cs.console.aliyun.com';
  const requestOptions = {
    origin,
    region: singapore ? SINGAPORE : 'cn-beijing',
    international: singapore,
    qwenCloud: false,
    token,
    signal,
  };

  if (coding) {
    const response = await gateway(fetcher, {
      ...requestOptions,
      api: 'zeldaEasy.broadscope-bailian.codingPlan.queryCodingPlanInstanceInfoV2',
      data: { queryCodingPlanInstanceInfoRequest: {
        commodityCode: intl ? 'sfm_codingplan_public_intl' : 'sfm_codingplan_public_cn',
        onlyLatestOne: true,
      } },
    });
    const instances = business(response, 'SUCCESS', false).codingPlanInstanceInfos;
    const instance = Array.isArray(instances) ? instances.filter(isRecord)
      .find((entry) => entry.status === 'VALID') : undefined;
    const quota = record(instance?.codingPlanQuotaInfo);
    const bars = ([
      ['per5Hour', '5 часов', 300], ['perWeek', 'Неделя', 10_080], ['perBillMonth', 'Месяц', null],
    ] as const).flatMap(([key, label, windowMinutes]) => {
      const used = number(quota[`${key}UsedQuota`]);
      const total = number(quota[`${key}TotalQuota`]);
      const pct = used !== null && total ? usagePercentOrNull(used / total * 100) : null;

      return pct === null ? [] : [{
        key: `alibaba-${key}`,
        label,
        group: 'Alibaba Coding Plan',
        pct,
        windowMinutes,
        resetsAt: iso(quota[`${key}QuotaNextRefreshTime`]),
      }];
    });

    return bars.length ? { state: 'ok', bars } : {
      state: 'unavailable', message: 'Кабинет Alibaba не вернул активную квоту Coding Plan.',
    };
  }

  const snapshot = await resolveQwenSnapshot(config, { signal, fetch: fetcher });
  const models = snapshot.models.filter((model) => !model.nonChat)
    .slice(0, 100).map((model) => model.entry.id);

  if (!models.length) {
    return { state: 'unavailable', message: 'Каталог Alibaba недоступен.' };
  }

  const response = await gateway(fetcher, {
    ...requestOptions,
    api: 'zeldaEasy.bailian-commerce.freeTrial.queryFreeTierQuota',
    data: { queryFreeTierQuotaRequest: { models } },
  });
  const quotas = business(response, 'SUCCESS', false).freeTierQuotas;

  if (!Array.isArray(quotas)) {
    throw new QuotaError('unavailable');
  }

  const resources: UsageResource[] = quotas.filter(isRecord).slice(0, 100).flatMap((quota, index) => {
    const expiry = number(quota.quotaValidityPeriod);
    const remaining = number(quota.quotaTotal);
    const initial = number(quota.quotaInitTotal);

    if (quota.quotaStatus !== 'VALID' || !models.includes(quota.model) || remaining === null
      || !initial || (expiry && expiry <= now)) {
      return [];
    }

    return [{
      key: `alibaba-free-${index}`,
      label: String(quota.model),
      summary: `${remaining.toLocaleString('ru-RU')} из ${initial.toLocaleString('ru-RU')} токенов`,
      note: expiry ? `До ${iso(expiry)}` : '',
      tone: 'muted',
      controls: [],
    }];
  });

  return {
    state: 'ok',
    resources,
    ...resources.length ? {} : { message: 'Активной пробной квоты нет.' }
  };
}

/**
 * Сервер выбирает источник квоты по сервису текущего подключения.
 * Модельный ключ разрешён только OpenRouter и каталогу моделей.
 */
export async function qwenUsage(config: unknown, {
  fetchImpl = isolatedFetch,
  signal,
  now = Date.now,
}: {
  fetchImpl?: Fetcher;
  signal?: AbortSignal;
  now?: () => number
} = {}): Promise<Usage> {
  if (!readQwenSnapshot(config).automatic) {
    return { state: 'unsupported', message: 'Квота ручного маршрута доступна в кабинете его сервиса.' };
  }

  const service = selectedQwenService().value;
  const key = process.env.DASHSCOPE_API_KEY;

  if (!key) {
    return { state: 'auth_required', message: 'Настройте ключ выбранного сервиса Qwen.' };
  }

  try {
    if (service === 'openrouter') {
      const result = await request(fetchImpl, 'https://openrouter.ai/api/v1/key', {
        headers: { Authorization: `Bearer ${key}` }, signal,
      });
      const data = record(result.data);
      const limit = number(data.limit);
      const remaining = number(data.limit_remaining);
      const pct = limit && remaining !== null
        ? usagePercentOrNull(Math.max(0, 1 - remaining / limit) * 100) : null;

      return pct !== null ? {
        state: 'ok', bars: [{
          key: 'openrouter-key',
          label: 'Лимит ключа OpenRouter',
          pct,
        }],
      } : { state: 'ok', message: 'Для этого ключа OpenRouter не вернул денежный лимит.' };
    }

    if (service === 'qwencloud-token') {
      const edition = process.env[QWENCLOUD_PLAN_EDITION] === 'team' ? 'TEAM' : 'PERSONAL';
      const resources = await promotion(fetchImpl, edition, now(), signal).catch(() => []);
      const token = decodeQwenCloudQuotaToken(process.env[QWENCLOUD_QUOTA_TOKEN]);

      if (edition === 'TEAM') {
        return {
          state: 'unsupported',
          resources,
          message: 'Квота места QwenCloud Team доступна в кабинете.',
        };
      }
      if (!token) {
        return {
          state: 'auth_required',
          resources,
          message: 'Для квоты Individual добавьте токен кабинета QwenCloud.',
        };
      }

      try {
        const bars = await readIndividual(fetchImpl, token, signal);

        return bars.length ? {
          state: 'ok',
          resources,
          bars,
        } : {
          state: 'unavailable',
          resources,
          message: 'Кабинет QwenCloud не вернул окно квоты Individual.',
        };
      } catch (error) {
        const failure = unavailable(error);

        if (failure.state === 'auth_required') {
          failure.message = 'Для замера квоты снова войдите в QwenCloud на вкладке «Доступ».';
        }

        return { ...failure, resources };
      }
    }

    if (service.startsWith('coding-') || service === 'dashscope-intl' || service === 'dashscope-china') {
      const token = process.env[ALIBABA_QUOTA_TOKEN];

      return token ? await readAlibaba(config, service, token, fetchImpl, now(), signal) : {
        state: 'auth_required', message: 'Для квоты добавьте токен кабинета Alibaba Cloud.',
      };
    }

    return { state: 'unsupported', message: 'Квота этого подключения доступна в кабинете сервиса.' };
  } catch (error) {
    return unavailable(error);
  }
}

/**
 * В ответ UI попадает известный статус без содержимого кабинета.
 * Отказ авторизации объясняет, какой доступ нужно обновить.
 */
function unavailable(error: unknown): Usage {
  const state = error instanceof QuotaError ? error.state : 'unavailable';

  return { state, message: state === 'auth_required' ? 'Токен для чтения квоты отклонён. Проверьте доступ.'
    : 'Не удалось прочитать квоту выбранного подключения.' };
}
