<template>
  <div v-if="rows.length" class="steps" :class="{ live, section }">
    <!-- Сохранённая лента свёрнута: сначала ответ, детали — по клику -->
    <UiDisclosureButton
      v-if="!live"
      class="summary-disclosure"
      data-context="chat-activity-summary"
      density="compact"
      :open="open"
      :controls="`${baseId}-list`"
      :aria-label="section ? t('core.chatDeystviyaAgentaSummary', { summary }) : undefined"
      @update:open="open = $event"
    >
      <span v-if="section" class="head activity-summary">
        <svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none"
             stroke="currentColor" stroke-width="1.5" stroke-linecap="round" aria-hidden="true">
          <path d="M4 6h16M4 12h16M4 18h10" />
        </svg>
        <span class="sum">{{ summary }}</span>
      </span>
      <span v-else class="sum">{{ t('core.chatHodAgenta') }} {{ summary }}</span>
    </UiDisclosureButton>
    <div v-if="open || live" :id="`${baseId}-list`" class="list">
      <div v-for="r in rows" :key="r.rowKey" class="step" :class="[r.k, isNested(r) ? 'nested' : '']">
        <!-- Размышление -->
        <template v-if="r.k === 'think'">
          <UiDisclosureButton
            class="step-disclosure"
            data-context="chat-step"
            density="compact"
            :open="Boolean(expanded[r.rowKey])"
            :controls="`${baseId}-${r.rowKey}`"
            :disabled="!hasBody(r)"
            @update:open="toggle(r)"
          >
            <span class="head think">
              <span class="ico">✻</span>
              <span class="ttl"> {{ t('core.chatRazmyshlenie') }}<template v-if="r.secs"> · {{ r.secs }} {{ t('core.chatS') }}</template>
              </span>
            </span>
          </UiDisclosureButton>
          <pre v-if="expanded[r.rowKey]" :id="`${baseId}-${r.rowKey}`" class="body">{{ r.text }}</pre>
        </template>

        <!-- Промежуточный текст агента -->
        <div v-else-if="r.k === 'text'" class="say">{{ r.text }}</div>

        <!-- Вызов инструмента + его результат -->
        <template v-else-if="r.k === 'tool'">
          <UiDisclosureButton
            class="step-disclosure"
            data-context="chat-step"
            density="compact"
            :open="Boolean(expanded[r.rowKey])"
            :controls="`${baseId}-${r.rowKey}`"
            :disabled="!hasBody(r)"
            @update:open="toggle(r)"
          >
            <span class="head" :class="kindOf(r).cls">
              <svg class="ico" width="15" height="15" viewBox="0 0 24 24" fill="none"
                   stroke="currentColor" stroke-width="1.5" stroke-linecap="round"
                   stroke-linejoin="round" aria-hidden="true">
                <path :d="kindOf(r).ico" />
              </svg>
              <span class="nm">{{ toolLabel(r.name) }}</span>
              <span class="ttl">{{ r.title }}</span>
              <span v-if="r.diff || hasRichDiff(r)" class="stat">{{ diffStat(r) }}</span>
              <span v-else-if="r.lines" class="stat">{{ r.lines }} {{ t('core.chatStr') }}</span>
              <span v-if="r.res" class="mark" :class="{ bad: !r.res!.ok }">
                {{ r.res.ok ? '✓' : '✕' }}
              </span>
              <span v-else-if="live" class="mark run">…</span>
              <span v-if="r.res?.ok === false" class="ttl step-failure"
                    :class="{ 'command-failure': r.name === 'Bash' }">
                {{ failureLine(r.res, r.name) }}
              </span>
            </span>
          </UiDisclosureButton>
          <div v-if="expanded[r.rowKey]" :id="`${baseId}-${r.rowKey}`" class="body-wrap">
            <div v-if="pathOf(r)" class="path">{{ pathOf(r) }}</div>
            <!-- Рассмотренная картинка идёт через защищённый маршрут рабочей папки чата.
                 Обычный щелчок по ней перехватывает чат и открывает общий просмотрщик. -->
            <template v-if="imageOf(r)">
              <div v-if="brokenImages.has(imageOf(r))" class="step-image-missing">{{ t('core.chatIzobrazhenieNedostupno') }}</div>
              <a v-else class="step-image" :href="imageOf(r)" target="_blank" rel="noopener">
                <img :src="imageOf(r)" :alt="r.title || t('core.chatIzobrazhenie')" loading="lazy"
                     @error="brokenImages.add(imageOf(r))" />
              </a>
            </template>
            <!-- В компактной строке команда сокращена; в раскрытии видны начало и конец. -->
            <!-- Заголовок называет только имена записанных файлов — полные пути лежат здесь. -->
            <pre
              v-if="r.name === 'Bash' && Array.isArray(r.files) && r.files.length"
              class="body files"
            >{{ r.files.join('\n') }}</pre>
            <pre v-if="r.command" class="body command">{{ r.command }}</pre>
            <!-- Один вызов инструмента может изменить несколько файлов. -->
            <div v-if="changesOf(r).length" class="changes">
              <div v-for="(change, c) in changesOf(r)" :key="`${change.path || ''}:${c}`" class="change">
                <div v-if="change.path" class="path">{{ change.path }}</div>
                <div v-if="hasChangeDiff(change)" class="diff">
                  <div class="dhead"><span>{{ t('core.chatBylo') }}</span><span>{{ t('core.chatStalo') }}</span></div>
                  <div v-for="(d, k) in splitChangeOf(change)" :key="k" class="drow">
                    <div class="dcell" :class="d.l?.t || 'nil'">{{ d.l ? d.l.text || ' ' : '' }}</div>
                    <div class="dcell" :class="d.r?.t || 'nil'">{{ d.r ? d.r.text || ' ' : '' }}</div>
                  </div>
                </div>
              </div>
            </div>
            <!-- Дифф правки в две колонки: слева убранное, справа добавленное -->
            <div v-if="r.diff && !hasRichDiff(r)" class="diff">
              <div class="dhead"><span>{{ t('core.chatBylo') }}</span><span>{{ t('core.chatStalo') }}</span></div>
              <div v-for="(d, k) in splitOf(r)" :key="k" class="drow">
                <div class="dcell" :class="d.l?.t || 'nil'">{{ d.l ? d.l.text || ' ' : '' }}</div>
                <div class="dcell" :class="d.r?.t || 'nil'">{{ d.r ? d.r.text || ' ' : '' }}</div>
              </div>
            </div>
            <pre v-if="r.preview" class="body">{{ r.preview }}</pre>
            <pre v-if="resTextOf(r)" class="body res"
                 :class="{ bad: !r.res!.ok && r.name !== 'Bash' }">{{ resTextOf(r) }}</pre>
            <pre v-if="r.res?.jobDetail" class="body">{{ r.res.jobDetail }}</pre>
          </div>
        </template>

        <!-- Итог вызова, чья строка не дожила до этой ленты -->
        <template v-else-if="r.k === 'res'">
          <UiDisclosureButton
            class="step-disclosure"
            data-context="chat-step"
            density="compact"
            :open="Boolean(expanded[r.rowKey])"
            :controls="`${baseId}-${r.rowKey}`"
            :disabled="!r.text"
            @update:open="toggle(r)"
          >
            <span class="head other">
              <span class="ico">•</span>
              <span class="nm">{{ t('core.chatItog') }}</span>
              <span class="ttl">{{ t('core.chatDeystvieVytesnenoIzLenty') }}</span>
              <span v-if="r.lines" class="stat">{{ r.lines }} {{ t('core.chatStr') }}</span>
              <span class="mark" :class="{ bad: !r.ok }">{{ r.ok ? '✓' : '✕' }}</span>
              <span v-if="r.ok === false" class="ttl step-failure"
                    :class="{ 'command-failure': r.name === 'Bash' }">{{ failureLine(r) }}</span>
            </span>
          </UiDisclosureButton>
          <pre
            v-if="expanded[r.rowKey] && r.text"
            :id="`${baseId}-${r.rowKey}`"
            class="body res"
            :class="{ bad: !r.ok && r.name !== 'Bash' }"
          >{{ r.text }}</pre>
        </template>

        <!-- Служебное: старт хода, ретраи, сжатие контекста -->
        <div v-else-if="r.k === 'start'" class="note start"> {{ t('core.chatStartModel') }} <b>{{ modelLabel(r.model) || '?' }}</b><template v-if="r.mode"> {{ t('core.chatRezhim') }} {{ r.mode }}</template>
        </div>
        <div v-else-if="r.k === 'note'" class="note" :class="r.level">
          {{ noteText(r) }}<template v-if="r.times! > 1"> ×{{ r.times }}</template>
        </div>
      </div>
    </div>
  </div>
</template>

<script setup lang="ts">
import type { PropType } from 'vue';
import type { ChatStep, ChatChange } from '../../shared/chatContracts.ts';

import { ref, reactive, computed, useId, watch } from 'vue';
import { STEP_IMAGE_TEXT } from '../../../../shared/chat/chatSteps.ts';
import { lineDiff, splitRows, unifiedDiff } from '../../shared/diff.ts';
import { api } from '../../shared/apiClient.ts';
import { NAV_ICONS } from '../../shared/navIcons.ts';
import { UiDisclosureButton, t } from '../../ui';
import { chatWorkdirImageHref } from './chatImages.ts';
import { foldChatSteps, nestChatStepRows } from './chatStepRows.ts';
import type { StepRow } from './chatStepRows.ts';

/**
 * В строке Bash показываем статус всей команды отдельно от объединённого вывода.
 * Сохранённые шаги без кода получают общую подпись, подробности доступны в раскрытии.
 */
function failureLine(step: ChatStep, name = step.name) {
  if (name === 'Bash') {
    const code = step.exitCode;

    return typeof code === 'number' && code !== 0
      ? t('core.chatCommandExitCode', { code })
      : t('core.chatCommandFailed');
  }

  return step.text?.trim().split('\n', 1)[0]?.slice(0, 180) || t('core.chatToolFailed');
}

/**
 * Служебные статусы переводятся по известной метке и причине.
 * Сохранённые и внешние заметки без известного кода отображаются как есть.
 */
function noteText(row: StepRow) {
  if (row.label === 'commandPolicy') {
    switch (row.reasonCode) {
      case 'unrequested': return t('core.chatCommandPolicyUnrequested', { provider: row.name || '' });
      case 'ssh': return t('core.chatCommandPolicySsh');
      case 'db': return t('core.chatCommandPolicyDb');
      case 'unparsed': return t('core.chatCommandPolicyUnparsed');
      default: return row.text;
    }
  }

  const progress = { round: Number(row.round) || 0, total: Number(row.total) || 0 };

  if (row.label === 'goalRound') {
    return t('core.chatGoalRound', progress);
  }
  if (row.label === 'goalWaitingStopped') {
    return t('core.chatGoalWaitingStopped');
  }
  if (row.label !== 'goalState') {
    return row.text;
  }

  switch (row.phase) {
    case 'active': return t('core.chatGoalActive', progress);
    case 'paused': return t('core.chatGoalPaused', progress);
    case 'complete': return t('core.chatGoalComplete', progress);
    case 'blocked': return t('core.chatGoalBlocked', {
      ...progress,
      reason: row.reasonCode === 'round-limit' ? t('core.chatGoalLimitReached') : row.text || '',
    });
    default: return t('core.chatGoalCleared');
  }
}

// Лента хода агента: размышления, вызовы инструментов и их результаты —
// то же, что видно в чате VS Code. Живая (пока агент работает) и сохранённая
// (в истории сообщения) ленты рисуются одним компонентом.
const props = defineProps({
  legacyTextDeltas: { type: Boolean, default: false },
  steps: { type: Array as PropType<ChatStep[]>, default: () => [] },
  live: { type: Boolean, default: false }, // ход идёт прямо сейчас
  section: { type: Boolean, default: false }, // участок общей ленты между репликами
  displayedAssistantIds: { type: Array as PropType<string[]>, default: () => [] },
  // Подпись модели в шаге «старт»: id → имя из каталога. Реестр знает чат, а не лента,
  // поэтому функция приходит снаружи; без неё показывается id как есть.
  modelLabel: {
    type: Function as PropType<(id?: string) => unknown>,
    default: (id: string | undefined) => id,
  },
  // Разговор, из рабочей папки которого сервер отдаёт рассмотренные агентом картинки.
  chatId: { type: String, default: '' },
});

// Свёрнутая по умолчанию сохранённая лента (в живой всё видно сразу).
const open = ref(props.live);
const expanded = ref<Record<string, boolean>>({}); // устойчивый ключ строки → раскрыта ли
// Адреса, которые сервер или браузер не отдали. Ключ — адрес, а не номер строки: окно
// ленты сдвигает номера, а повторное раскрытие не перезапрашивает уже битый файл.
const brokenImages = reactive(new Set<string>());
const baseId = `chat-steps-${useId().replaceAll(':', '')}`;

// После финала тот же участок становится свёрнутой историей.
// Его стабильный ключ сохраняет место, но не прежнюю высоту живой ленты.
watch(() => props.live, (live) => {
  open.value = live;
});

// Склейка и длительности используют порядок прихода, а показ собирает детей под вызовом.
// История остаётся неизменной; ключи раскрытия не зависят от позиции в готовом списке.
const rows = computed(() => nestChatStepRows(foldChatSteps(
  props.steps || [],
  new Set(props.displayedAssistantIds),
  props.legacyTextDeltas,
)));

const toolCount = computed(() => rows.value.filter((r) => r.k === 'tool').length);
const summary = computed(() => {
  const think = rows.value.filter((r) => r.k === 'think').length;
  const parts = [];

  if (toolCount.value) {
    parts.push(t('core.chatToolcountDeystv', { toolCount: toolCount.value }));
  }
  if (think) {
    parts.push(t('core.chatThinkRazmyshl', { think: think }));
  }

  return parts.join(' · ') || t('core.chatLengthShag', { length: rows.value.length });
});

// Дифф правки считаем лениво — только для раскрытого шага.
function diffOf(row: StepRow) {
  return lineDiff(row.diff?.old, row.diff?.new);
}

function changesOf(row: StepRow) {
  return Array.isArray(row.changes)
    ? row.changes.filter((change) => change && typeof change === 'object')
    : [];
}

function changeDiffOf(change: ChatChange) {
  if (typeof change.diff === 'string') {
    return unifiedDiff(change.diff, change.kind);
  }

  return lineDiff(change.diff?.old, change.diff?.new);
}
// Пары строк для показа в две колонки (слева убрано, справа добавлено).
function splitOf(row: StepRow) {
  return splitRows(diffOf(row).rows);
}

function splitChangeOf(change: ChatChange) {
  return splitRows(changeDiffOf(change).rows);
}

function hasChangeDiff(change: ChatChange) {
  return typeof change?.diff === 'string'
    || (change?.diff && typeof change.diff === 'object');
}

function hasRichDiff(row: StepRow) {
  return changesOf(row).some(hasChangeDiff);
}

function diffStat(row: StepRow) {
  if (hasRichDiff(row)) {
    const stat = changesOf(row).reduce((sum, change) => {
      if (!hasChangeDiff(change)) {
        return sum;
      }

      const diff = changeDiffOf(change);

      sum.added += diff.added;
      sum.removed += diff.removed;

      return sum;
    }, { added: 0, removed: 0 });

    return `+${stat.added} −${stat.removed}`;
  }

  const d = diffOf(row);

  return `+${d.added} −${d.removed}`;
}

function toggle(row: StepRow) {
  // Раскрывать есть что только у шагов с телом.
  if (!hasBody(row)) {
    return;
  }

  expanded.value[row.rowKey] = !expanded.value[row.rowKey];
}

function hasBody(row: StepRow) {
  return !!(
    row.text || row.command || row.preview || row.diff || row.res?.text || row.res?.jobDetail
    || pathOf(row) || row.imagePath
    || changesOf(row).length
  );
}

// Подпись шага (путь файла, сервер MCP, пространство имён) — только строка: в сохранённых
// лентах старых ходов `sub` бывает булевым признаком вложенности, показывать его нечего.
function pathOf(row: StepRow) {
  return typeof row.sub === 'string' ? row.sub : '';
}

/**
 * Успешный результат инструмента может нести путь сохранённой картинки отдельно от подписи.
 * Read и GenerateImage сохраняют прежний путь в sub; все миниатюры идут через маршрут чата.
 */
function imageOf(row: StepRow) {
  if (!row.res?.ok) {
    return '';
  }

  const file = typeof row.imagePath === 'string'
    ? row.imagePath
    : IMAGE_STEPS.has(row.name || '') ? pathOf(row) : '';
  const href = chatWorkdirImageHref(file, props.chatId);

  return href ? api.url(href) : '';
}

// Нормализатор заменяет блок картинки в итоге общей заглушкой STEP_IMAGE_TEXT.
// Рядом с самой картинкой или с отметкой о её недоступности эта строка ничего не добавляет.
function resTextOf(row: StepRow) {
  const text = row.res?.text || '';

  return text.trim() === STEP_IMAGE_TEXT && imageOf(row) ? '' : text;
}

// Вложенный шаг — шаг субагента: у него `parent` (id вызова Agent/Task). Старые ленты несли
// вместо него `sub: true` — их читаем так же, чтобы сохранённые ходы не поменяли вид.
function isNested(row: StepRow) {
  return Boolean(row.parent) || row.sub === true;
}

const IMAGE_STEPS = new Set(['Read', 'GenerateImage']);

// Контуры наследуют нейтральный цвет ленты: системный emoji-шрифт не участвует.
// Общие знаки терминала, агента и настроек совпадают с навигацией приложения.
const ICON = {
  bash: NAV_ICONS.terminal,
  read: "M2 12s3-7 10-7 10 7 10 7-3 7-10 7S2 12 2 12z M15 12a3 3 0 1 1-6 0 3 3 0 0 1 6 0",
  image: 'M4 3h16a1 1 0 0 1 1 1v16a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V4a1 1 0 0 1 1-1z '
    + 'M3 16l5-5 5 5 3-3 5 5 M16 7h.01',
  write: "M16 3l5 5-12 12-6 1 1-6L16 3z M13 6l5 5",
  find: "M17 10a7 7 0 1 1-14 0 7 7 0 0 1 14 0 M15 15l6 6",
  task: NAV_ICONS.agents,
  web: 'M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M3 12h18 '
    + 'M12 3c5 5 5 13 0 18-5-5-5-13 0-18z',
  todo: "M9 5h12 M9 12h12 M9 19h12 M3 5l1 1 2-2 M3 12l1 1 2-2 M3 19l1 1 2-2",
  ask: "M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0 M9 9a3 3 0 1 1 5 2c-2 1-2 1-2 3 M12 17h.01",
  plan: "M9 5H5v16h14V5h-4 M9 3h6v4H9z M8 12h8 M8 16h5",
  skill: NAV_ICONS.settings,
  mcp: "M9 3v5 M15 3v5 M6 8h12v3a6 6 0 0 1-12 0V8z M12 17v4",
  other: "M13 12a1 1 0 1 1-2 0 1 1 0 0 1 2 0",
};

// Иконка и вид строки инструмента не зависят от исполнителя или темы окна.
const writeKind = { ico: ICON.write, cls: 'write' };
const KIND: Record<string, { ico: string; cls: string }> = {
  Bash: { ico: ICON.bash, cls: 'bash' },
  Read: { ico: ICON.read, cls: 'read' },
  GenerateImage: { ico: ICON.image, cls: 'read' },
  Write: writeKind,
  Edit: writeKind,
  NotebookEdit: writeKind,
  Glob: { ico: ICON.find, cls: 'find' },
  Grep: { ico: ICON.find, cls: 'find' },
  Agent: { ico: ICON.task, cls: 'task' },
  Task: { ico: ICON.task, cls: 'task' },
  WebFetch: { ico: ICON.web, cls: 'web' },
  WebSearch: { ico: ICON.web, cls: 'web' },
  TodoWrite: { ico: ICON.todo, cls: 'todo' },
  AskUserQuestion: { ico: ICON.ask, cls: 'ask' },
  ExitPlanMode: { ico: ICON.plan, cls: 'plan' },
  Skill: { ico: ICON.skill, cls: 'skill' },
};

/**
 * Имя инструмента выбирает монохромный контур из фиксированного набора.
 * Неизвестный MCP-вызов получает знак подключения, прочие вызовы — нейтральную точку.
 * Bash, записавший файлы (`cat > P <<EOF`, `tee`, `sed -i`), получает знак правки:
 * свёрнутая лента должна показывать запись кода, а не серую команду.
 */
function kindOf(row: StepRow) {
  const name = row.name;

  if (name === 'Bash' && Array.isArray(row.files) && row.files.length) {
    return writeKind;
  }

  const kind = name ? KIND[name] : undefined;

  if (kind) {
    return kind;
  }

  return name?.startsWith('mcp__') ? { ico: ICON.mcp, cls: 'mcp' } : { ico: ICON.other, cls: 'other' };
}

function toolLabel(name: string | undefined) {
  // mcp__playwright__browser_click → playwright · browser_click
  if (name?.startsWith('mcp__')) {
    const [, srv, ...rest] = name.split('__');

    return `${srv} · ${rest.join('__')}`;
  }

  return name;
}
</script>

<style scoped>
.steps { display: flex; flex-direction: column; gap: 2px; font-size: var(--font-md); }
.summary-disclosure {
  align-self: flex-start;
}
.activity-summary { color: var(--ink-low); }

.sum {
  font-size: var(--font-md);
  color: var(--ink-low);
}
.list { display: flex; flex-direction: column; gap: 2px; }
/* Компактные строки технической ленты идут без дополнительного промежутка.
   Вложенные детали остаются внутри своей строки и не меняют площадку её раскрытия. */
@media (max-width: 600px) {
  .steps, .list { gap: 0; }
}
.step.nested { padding-left: 16px; border-left: 1px dashed var(--line); }

.step-disclosure {
  width: 100%;
  min-width: 0;
}

.head {
  display: inline-flex;
  flex: 1;
  align-items: center;
  gap: 7px;
  width: 100%;
  min-width: 0;
  text-align: left;
}
.head .ico {
  flex: none;
  width: 15px;
  color: var(--ink-mid);
  text-align: center;
  font-size: var(--font-md);
}
.head .nm { flex: none; color: var(--ink-mid); font-weight: 500; font-size: var(--font-md); }
.head .ttl { color: var(--ink-low); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; min-width: 0;
  font-family: var(--mono, monospace); font-size: var(--font-sm); }
.head.think .ttl { font-family: inherit; font-size: var(--font-md); }
.head .stat { flex: none; font-size: var(--font-sm); color: var(--ink-mid); opacity: .85; }
.head .mark { flex: none; color: var(--good); font-size: var(--font-sm); }
.head .mark.bad { color: var(--bad); }
.head .mark.run { color: var(--accent); }

.body-wrap { padding: 2px 0 6px 26px; display: flex; flex-direction: column; gap: 4px; }
.path { font-size: var(--font-sm); color: var(--ink-mid); font-family: var(--mono, monospace); word-break: break-all; }
.changes, .change { display: flex; flex-direction: column; gap: 4px; }
.change + .change { margin-top: 4px; }
.body { margin: 0; padding: 7px 10px; background: var(--ground); border: 1px solid var(--line); border-radius: var(--radius-lg);
  font-size: var(--font-sm); line-height: 1.45; color: var(--ink-mid); white-space: pre-wrap; word-break: break-word;
  max-height: 260px; overflow: auto; }
.body.command { color: var(--ink); overflow-wrap: anywhere; }
.step.think .body { margin-left: 26px; }
.body.res.bad { color: var(--bad); border-color: color-mix(in srgb, var(--bad) 35%, var(--line)); }

/* Миниатюра рассмотренной картинки: целиком в рамке, полный размер — в просмотрщике. */
.step-image {
  align-self: flex-start;
  display: block;
  max-width: 100%;
  overflow: hidden;
  background: var(--ground);
  border: 1px solid var(--line);
  border-radius: var(--radius-lg);
  cursor: zoom-in;
}
.step-image img {
  display: block;
  max-width: 100%;
  max-height: 260px;
  object-fit: contain;
}
.step-image-missing {
  font-size: var(--font-sm);
  color: var(--ink-low);
}

/* Дифф правки — две колонки: слева было, справа стало */
.diff { border: 1px solid var(--line); border-radius: var(--radius-lg); overflow: auto; max-height: 320px; background: var(--ground); }
.dhead, .drow { display: grid; grid-template-columns: 1fr 1fr; }
.dhead { position: sticky; top: 0; z-index: 1; background: var(--surface-2); font-size: var(--font-xs);
  text-transform: uppercase; letter-spacing: .04em; color: var(--ink-mid); }
.dhead span { padding: 3px 10px; }
.dhead span + span, .drow .dcell + .dcell { border-left: 1px solid var(--line); }
.dcell { font-family: var(--mono, monospace); font-size: var(--font-sm); line-height: 1.5; padding: 0 10px;
  white-space: pre-wrap; word-break: break-word; color: var(--ink-mid); min-width: 0; }
.dcell.del { background: color-mix(in srgb, var(--bad) 14%, transparent); color: color-mix(in srgb, var(--bad) 85%, var(--ink)); }
.dcell.add { background: color-mix(in srgb, var(--good) 14%, transparent); color: color-mix(in srgb, var(--good) 85%, var(--ink)); }
/* Пустая половина пары — заметная «дыра», чтобы сдвиг строк читался */
.dcell.nil { background: color-mix(in srgb, var(--surface-2) 60%, transparent); }
.dcell.del::before { content: '− '; opacity: .7; }
.dcell.add::before { content: '+ '; opacity: .7; }

.say { padding: 3px 4px 3px 26px; color: var(--ink); white-space: pre-wrap; }
/* Отступ — только у самой строки: внешний .step тоже носит класс вида шага (note),
   и общий селектор давал служебной строке двойной сдвиг относительно соседних. */
.step > .note {
  padding: 2px 4px 2px 26px;
  font-size: var(--font-sm);
  line-height: 1.45;
  color: var(--ink-low);
  white-space: pre-line;
  overflow-wrap: anywhere;
}
.section .step > .note { padding-left: 27px; }
.note.warn { color: var(--warn, #e0a33a); }
.head .step-failure { color: var(--danger, #e46b73); }
.head .command-failure { flex-shrink: 0; max-width: 55%; }
.note.start b { color: var(--ink-mid); font-weight: 500; }
</style>
