import type { ChatStep } from '../../shared/chatContracts.ts';
import { startChatPerformance } from '../../shared/chatPerformance.ts';
import { bashBackgroundJobId } from '../../../../shared/chat/chatSteps.ts';

export interface StepRow extends ChatStep {
  rowKey: string;
  res?: ChatStep;
  secs?: number;
  times?: number;
}

const stepKeys = new WeakMap<ChatStep, string>();
let nextKey = 0;

/**
 * Вызов сохраняет ключ при досылке подробностей, а шаг без id — при перестановке строк.
 * Ключ проекции размышления переносится вместе с заранее рассчитанной длительностью.
 */
export function chatStepKey(step: ChatStep): string {
  if (typeof step.rowKey === 'string') {
    return step.rowKey;
  }
  if (step.k === 'tool' && step.id) {
    return `tool-${step.id}`;
  }

  let key = stepKeys.get(step);

  if (!key) {
    key = `step-${++nextKey}`;
    stepKeys.set(step, key);
  }

  return key;
}

/**
 * В старой истории реестр сохранял команду, состояние и причину в одной строке.
 * Читаем её только рядом с исходным Bash, сверяя идентификатор и сохранённую команду.
 */
function bashJobDetail(note: StepRow, call: StepRow): string | undefined {
  if (note.name === 'Bash') {
    return note.jobDetail;
  }

  const command = call.preview || call.command || '';
  const prefix = command.replace(/…$/u, '');
  const text = note.text || '';
  const marker = ` · ${note.jobStatus}`;
  const offset = text.indexOf(marker, prefix.length);

  if (!prefix || !text.startsWith(prefix) || offset < 0 || (offset !== prefix.length && prefix === command)) {
    return undefined;
  }

  const suffix = text.slice(offset + marker.length);

  return suffix.startsWith(' · ') ? suffix.slice(3) : suffix === '' ? '' : undefined;
}

/**
 * Результат обычного Bash и код процесса принадлежат одной карточке вызова.
 * Передача в фон оставляет отдельный итог, а сиротская запись сохраняет всю подпись.
 */
function keepBashJobNote(note: StepRow, call: StepRow, hadResult: boolean): boolean {
  const detail = bashJobDetail(note, call);

  if (detail === undefined) {
    return true;
  }

  const result = call.res;
  const output = result?.text || '';
  const background = (result?.jobId || bashBackgroundJobId(output)) === note.jobId;
  const uncertain = note.jobDetail === undefined && hadResult && output.endsWith('…');

  if (background || uncertain) {
    note.text = [note.jobStatus, detail].filter(Boolean).join(' · ');

    return true;
  }

  const codeMatch = /^exit code: (\d+)(?:; |$)/u.exec(detail);
  const exitCode = codeMatch ? Number(codeMatch[1]) : result?.exitCode;
  const extra = detail.slice(codeMatch?.[0].length ?? 0);
  const marker = `\n[exit code: ${exitCode}]`;
  const hasExitMarker = exitCode !== undefined && exitCode !== 0 && output.endsWith(marker);

  call.res = {
    ...result,
    k: 'res',
    ok: result?.ok !== false && note.jobStatus === 'completed' && (exitCode === undefined || exitCode === 0),
    exitCode,
    text: hasExitMarker ? output.slice(0, -marker.length) : output,
    jobDetail: extra && !output.includes(extra) ? extra : undefined,
  };

  return false;
}

/**
 * Результаты, обновления вызова и соседние повторы сворачиваются в порядке прихода.
 * Длительность размышления считается здесь, до переноса между участками и группировки.
 */
export function foldChatSteps(
  steps: ChatStep[],
  displayed = new Set<string | undefined>(),
  legacyTextDeltas = false,
): StepRow[] {
  const finish = startChatPerformance('chat.steps.fold', () => ({ steps: steps.length }));
  const out: StepRow[] = [];
  const byId = new Map<string, StepRow>();
  const jobs = new Map<StepRow, { call: StepRow; hadResult: boolean }>();

  for (const step of steps) {
    if (step.k === 'text' && step.id && displayed.has(step.id)) {
      continue;
    }

    const known = step.id ? byId.get(step.id) : undefined;

    if (step.k === 'res' && known) {
      known.res = step;

      continue;
    }
    if (step.k === 'tool' && known) {
      Object.assign(known, step);

      continue;
    }

    const previous = out.at(-1);

    if (legacyTextDeltas && !step.id && !previous?.id
      && (step.k === 'think' || step.k === 'text') && previous?.k === step.k
      && previous.parent === step.parent) {
      previous.text = String(previous.text || '') + String(step.text || '');

      continue;
    }

    if (step.k === 'note' && previous?.k === 'note'
      && !step.jobId && !previous.jobId
      && !step.label && !previous.label && previous.text === step.text && previous.parent === step.parent) {
      previous.times = (previous.times || 1) + 1;

      continue;
    }

    const row: StepRow = { ...step, rowKey: chatStepKey(step) };

    if (step.k === 'tool' && step.id) {
      byId.set(step.id, row);
    }
    if (step.k === 'note' && typeof step.jobId === 'string' && step.jobId.startsWith('bash-')
      && step.jobStatus && step.parent) {
      const call = byId.get(step.parent);

      if (call?.name === 'Bash') {
        jobs.set(row, { call, hadResult: !!call.res });
      }
    }

    out.push(row);
  }

  for (let index = 0; index < out.length; index += 1) {
    const row = out[index]!;
    const previous = out[index - 1]?.at;

    if (row.k === 'think' && row.secs === undefined) {
      row.secs = row.at && previous && row.at > previous
        ? Math.round((row.at - previous) / 1000)
        : 0;
    }
  }

  const rows = jobs.size ? out.filter((row) => {
    const job = jobs.get(row);

    return !job || keepBashJobNote(row, job.call, job.hadResult);
  }) : out;

  finish();

  return rows;
}

/**
 * Дети идут сразу за своим вызовом; внутри каждого блока сохраняется порядок прихода.
 * Без видимого родителя строка остаётся на месте, а защита от циклов не даёт потерять шаги.
 */
export function nestChatStepRows(rows: StepRow[]): StepRow[] {
  const finish = startChatPerformance('chat.steps.nest', () => ({ steps: rows.length }));
  const tools = new Map(rows.filter((row) => row.k === 'tool' && row.id)
    .map((row) => [row.id, row]));
  const children = new Map<StepRow, StepRow[]>();
  const roots: StepRow[] = [];

  for (const row of rows) {
    const parent = row.parent ? tools.get(row.parent) : undefined;

    if (!parent || parent === row) {
      roots.push(row);

      continue;
    }

    const siblings = children.get(parent) || [];

    siblings.push(row);
    children.set(parent, siblings);
  }

  const out: StepRow[] = [];
  const visited = new Set<StepRow>();
  /**
   * Обход добавляет весь блок потомков до следующей корневой строки.
   * Посещённый узел повторно не раскрывается даже при повреждённой связи parent.
   */
  const append = (row: StepRow) => {
    if (visited.has(row)) {
      return;
    }

    visited.add(row);
    out.push(row);

    for (const child of children.get(row) || []) {
      append(child);
    }
  };

  for (const row of roots) {
    append(row);
  }
  for (const row of rows) {
    append(row);
  }

  finish();

  return out;
}
