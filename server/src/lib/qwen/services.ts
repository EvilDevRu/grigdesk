export const QWEN_SERVICE_ENV = 'GRIGDESK_QWEN_SERVICE';
export const DEFAULT_QWEN_SERVICE = 'dashscope-intl';
export const QWENCLOUD_QUOTA_TOKEN = 'QWENCLOUD_QUOTA_ACCESS_TOKEN';
export const ALIBABA_QUOTA_TOKEN = 'ALIBABA_QUOTA_CONSOLE_TOKEN';
export const QWENCLOUD_PLAN_EDITION = 'GRIGDESK_QWENCLOUD_PLAN_EDITION';

export const qwenQuotaCredentials = [
  {
    env: QWENCLOUD_PLAN_EDITION,
    kind: 'choice',
    label: 'Вид QwenCloud Token Plan',
    hint: 'Используется при подключении QwenCloud Token Plan. По умолчанию Individual.',
    options: [
      { value: 'individual', label: 'Individual' },
      { value: 'team', label: 'Team' },
    ],
  },
  {
    env: QWENCLOUD_QUOTA_TOKEN,
    kind: 'secret',
    label: 'Токен кабинета QwenCloud',
    hint: 'OAuth access token того же аккаунта для чтения квоты Individual.',
  },
  {
    env: ALIBABA_QUOTA_TOKEN,
    kind: 'secret',
    label: 'Токен кабинета Alibaba Cloud',
    hint: 'Console token того же аккаунта и региона для чтения квоты Alibaba.',
  },
];

const SERVICE_GROUPS = {
  'qwencloud-api': 'QwenCloud с оплатой по API',
  'model-studio': 'Alibaba Model Studio',
  'coding-plan': 'Alibaba Coding Plan',
};

// Старое значение qwencloud-intl продолжает означать Сингапур.
// ID остальных регионов QwenCloud совпадают с IDs в официальном адресе API.
const QWENCLOUD_API_REGIONS = [
  { id: 'ap-southeast-1', label: 'Сингапур' },
  { id: 'cn-beijing', label: 'Пекин' },
  { id: 'eu-central-1', label: 'Франкфурт' },
  { id: 'cn-hongkong', label: 'Гонконг' },
  { id: 'ap-northeast-1', label: 'Токио' },
  { id: 'us-east-1', label: 'Виргиния' },
];

// Зарегистрированный вариант закрепляет адрес получения каталога и отправки ключа.
// Отказ авторизации не разрешает перебирать другие сервисы или регионы.
export const QWEN_SERVICES = [
  {
    value: 'qwencloud-token',
    modelsDev: { provider: 'alibaba-token-plan' },
    label: 'QwenCloud Token Plan',
    hint: 'Individual Plan и Team Plan на qwencloud.com. Регион API — Сингапур.',
    baseUrl: 'https://token-plan.maas.qwencloudapi.com/compatible-mode/v1',
  },
  ...QWENCLOUD_API_REGIONS.map(({ id, label }) => ({
    value: id === 'ap-southeast-1' ? 'qwencloud-intl' : `qwencloud-${id}`,
    label,
    group: 'qwencloud-api' as const,
    baseUrl: `https://${id}.maas.qwencloudapi.com/compatible-mode/v1`,
  })),
  {
    value: 'dashscope-intl',
    modelsDev: { provider: 'alibaba' },
    label: 'Сингапур (по умолчанию)',
    group: 'model-studio',
    baseUrl: 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1',
  },
  {
    value: 'dashscope-china',
    modelsDev: { provider: 'alibaba-cn' },
    label: 'Китай',
    group: 'model-studio',
    baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
  },
  {
    value: 'dashscope-us',
    label: 'США',
    group: 'model-studio',
    baseUrl: 'https://dashscope-us.aliyuncs.com/compatible-mode/v1',
  },
  {
    value: 'coding-intl',
    modelsDev: { provider: 'alibaba-coding-plan', limitsOnly: true },
    label: 'Международный',
    group: 'coding-plan',
    hint: 'Подписка Alibaba Cloud. Для Individual Plan на qwencloud.com выберите QwenCloud Token Plan.',
    baseUrl: 'https://coding-intl.dashscope.aliyuncs.com/v1',
  },
  {
    value: 'coding-china',
    modelsDev: { provider: 'alibaba-coding-plan-cn', limitsOnly: true },
    label: 'Китай',
    group: 'coding-plan',
    hint: 'Подписка Alibaba Cloud. Для Individual Plan на qwencloud.com выберите QwenCloud Token Plan.',
    baseUrl: 'https://coding.dashscope.aliyuncs.com/v1',
  },
  {
    value: 'openrouter',
    modelsDev: { provider: 'openrouter', limitsOnly: true },
    label: 'OpenRouter',
    baseUrl: 'https://openrouter.ai/api/v1',
  },
] as const;

/**
 * Без выбора используется прежний сервис переменной DASHSCOPE_API_KEY.
 * Неизвестное сохранённое значение останавливает discovery до передачи секрета.
 */
export function selectedQwenService() {
  const id = process.env[QWEN_SERVICE_ENV] || DEFAULT_QWEN_SERVICE;
  const service = QWEN_SERVICES.find((entry) => entry.value === id);

  if (!service) {
    throw new Error('Qwen: выберите сервис API в карточке исполнителя');
  }

  return 'group' in service
    ? { ...service, label: `${SERVICE_GROUPS[service.group]} — ${service.label}` }
    : service;
}

/**
 * Общая форма доступа сохраняет сервис вместе с ключом без отдельного мастера.
 * Значение по умолчанию объясняется подписью, даже пока переменная ещё не записана.
 */
export function qwenServiceCredential() {
  return {
    env: QWEN_SERVICE_ENV,
    kind: 'choice',
    label: 'Сервис API и регион',
    hint: 'Выберите сервис и, если нужен регион, укажите регион выпуска ключа. '
      + 'По умолчанию Alibaba Model Studio в Сингапуре.',
    options: QWEN_SERVICES.map((service) => ({
      value: service.value,
      label: service.label,
      ...'hint' in service ? { hint: service.hint } : {},
      ...'group' in service ? { group: { id: service.group, label: SERVICE_GROUPS[service.group] } } : {},
    })),
  };
}
