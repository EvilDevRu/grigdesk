import { leftCanvasNeighbour } from './routeCanvasGeometry.ts';
import { buildRouteGraph } from '../../../../shared/pipeline/routeGraphView.ts';
import type { RouteGraphDef, RouteMachine } from '../../../../shared/pipeline/routeGraphView.ts';
import type {
  DraftMachine,
  DraftNode,
  RouteTransitionDoc,
} from '../../../../shared/pipeline/routeDefinition.ts';
import type { RouteDraft, RouteEditorInfo } from '../../../../shared/pipeline/routesEditorContracts.ts';
import { stagePromptLimitExceeded } from '../../../../shared/pipeline/routeStageWizardContracts.ts';
import { localeTranslator } from '../../../../shared/i18n/catalogs.ts';
import { uiLocalePort } from '../../shared/uiLocalePort.ts';
import { stageExecutorKeys } from './routeLabels.ts';
import type { StageExecutor } from './routeLabels.ts';
import {
  stageFailureFields, stageFailureManagedByLoop, stageFailurePreset, stageRewind,
  stageRightsFields, stageRightsPreset,
} from './routeNodePresets.ts';
import type { StageFailure, StageRights } from './routeNodePresets.ts';

const t = localeTranslator(uiLocalePort);

export type RouteCommandScope = { kind: 'route'; routeId: string } | { kind: 'bootstrap' };
export type RunKeyFactory = (suggested: string, used: ReadonlySet<string>) => string;
export type NewExecutor = 'agent' | 'command' | 'gate' | 'status';

interface StageInput {
  executor: StageExecutor;
  work: string;
  returnTargetId?: string;
}

export interface RouteCommandIssue {
  code: string;
  message: string;
  path?: string;
}

export interface RouteCommandResult {
  draft: RouteDraft;
  issues: RouteCommandIssue[];
  createdNodeIds: string[];
}

export interface AddNodeOptions {
  ownerId?: string;
  template?: Record<string, unknown>;
}

/**
 * Выбирает граф и набор промптов для области редактирования.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
function documentAt(draft: RouteDraft, scope: RouteCommandScope): {
  machine: DraftMachine;
  prompts: Record<string, string>;
} | null {
  if (scope.kind === 'bootstrap') {
    return { machine: draft.bootstrap, prompts: draft.bootstrapPrompts };
  }

  const bundle = draft.routes[scope.routeId];

  return bundle ? { machine: bundle.route, prompts: bundle.prompts } : null;
}

/**
 * Собирает общий исполняемый порядок для основной части, завершения и разведки.
 * Порядок массива узлов не участвует в вычислении диапазона возврата.
 */
export function routeStageOrder(machine: DraftMachine): string[] {
  return [
    ...(machine.sequence.bootstrap ?? []),
    ...(machine.sequence.main ?? []),
    ...(machine.sequence.tail ?? []),
  ];
}

function unchanged(draft: RouteDraft, code: string, message: string): RouteCommandResult {
  return {
    draft,
    issues: [{ code, message }],
    createdNodeIds: []
  };
}

/**
 * Переносит только поддерживаемые поля подписи из шаблона.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
function safeDisplay(template: Record<string, unknown> | undefined):
  Pick<DraftNode, 'label' | 'description'> {
  const display: Pick<DraftNode, 'label' | 'description'> = {};

  if (typeof template?.label === 'string') {
    display.label = template.label;
  }
  if (typeof template?.description === 'string') {
    display.description = template.description;
  }

  return display;
}

function safeExecutionFields() {
  return {
    policy: {
      filesystem: 'state-only',
      browser: 'forbid',
      timeoutClass: 'standard',
      budgetClass: 'standard'
    },
    fanout: {
      mode: 'single',
      maxExecutors: 1,
      degrade: 'forbid'
    },
    retry: {
      noResult: 0,
      productFailure: 0,
      providerFailure: { attempts: 0, strategy: 'none' }
    },
  };
}

function emptyOutcomes(): Record<string, null> {
  return {
    done: null,
    skipped: null,
    failed: null,
    exhausted: null
  };
}

/**
 * Добавляет узел указанного типа с безопасным ключом запуска.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function addNode(draft: RouteDraft, scope: RouteCommandScope, executor: NewExecutor,
  allocateRunKey: RunKeyFactory, options: AddNodeOptions = {}): RouteCommandResult {
  const copy = structuredClone(draft);
  const document = documentAt(copy, scope);

  if (!document) {
    return unchanged(draft, 'route_missing', t('core.routeMarshrutOtsutstvuetVChernovike'));
  }

  const { machine, prompts } = document;
  const used = new Set(machine.nodes.map((node) => node.runKey ?? node.key ?? ''));
  const runKey = allocateRunKey(executor.toUpperCase(), used);
  const id = runKey.toLowerCase();

  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(runKey)
    || machine.nodes.some((node) => node.id === id || node.runKey === runKey || node.key === runKey)) {
    return unchanged(draft, 'node_id_conflict', t('core.routeKlyuchEtapaUzheZanyat'));
  }

  let phase: 'bootstrap' | 'main' | 'tail' = scope.kind === 'bootstrap' ? 'bootstrap' : 'main';
  let node: DraftNode;

  if (executor === 'agent') {
    const file = `${scope.kind === 'bootstrap' ? 'bootstrap/' : ''}prompts/${id}.base.md`;

    node = {
      id,
      executor,
      phase,
      runKey,
      emits: [],
      prompt: { blocks: [{ file }], requiredContext: ['task'] },
      ...safeExecutionFields(),
      on: emptyOutcomes(),
      ...safeDisplay(options.template)
    };
    prompts[file] = '';
  } else if (executor === 'command') {
    node = {
      id,
      executor,
      phase,
      runKey,
      commandId: '',
      emits: [],
      ...safeExecutionFields(),
      on: emptyOutcomes(),
      ...safeDisplay(options.template)
    };
  } else if (executor === 'gate') {
    node = {
      id,
      executor,
      phase,
      runKey,
      emits: [],
      on: { approved: null, rejected: null },
      ...safeDisplay(options.template)
    };
  } else if (executor === 'status') {
    const owner = machine.nodes.find((candidate) => candidate.id === options.ownerId
      && candidate.executor !== 'status');

    if (!owner) {
      return unchanged(draft, 'owner_required', t('core.routeVyberiteIspolnyaemyyEtapVladelets'));
    }

    phase = owner.phase as 'bootstrap' | 'main' | 'tail';
    node = {
      id,
      executor,
      phase,
      key: runKey,
      owner: owner.id,
      ...safeDisplay(options.template)
    };
    owner.emits = [...(owner.emits ?? []), id];
  } else {
    return unchanged(draft, 'executor_unavailable', t('core.routeEtotTipEtapaPoka'));
  }

  machine.nodes.push(node);

  if (executor !== 'status') {
    machine.sequence[phase] ??= [];
    machine.sequence[phase]?.push(id);

    if (machine.entry === null) {
      machine.entry = id;
    }
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: [id]
  };
}

/**
 * Создаёт независимые копии выбранных узлов.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function cloneNodes(draft: RouteDraft, _scope: RouteCommandScope, _nodeIds: string[],
  _allocateRunKey: RunKeyFactory): RouteCommandResult {
  const copy = structuredClone(draft);
  const document = documentAt(copy, _scope);

  if (!document) {
    return unchanged(draft, 'route_missing', t('core.routeMarshrutOtsutstvuetVChernovike'));
  }

  const { machine, prompts } = document;
  const selected = _nodeIds.map((id) => machine.nodes.find((node) => node.id === id));

  if (selected.some((node) => !node) || new Set(_nodeIds).size !== _nodeIds.length) {
    return unchanged(draft, 'node_missing', t('core.routeOdinIzVybrannyhEtapov'));
  }

  const usedKeys = new Set(machine.nodes.map((node) => node.runKey ?? node.key ?? ''));
  const usedIds = new Set(machine.nodes.map((node) => node.id));
  const ids = new Map<string, { id: string; key: string }>();

  for (const node of selected as DraftNode[]) {
    const key = _allocateRunKey(node.runKey ?? node.key ?? node.id.toUpperCase(), usedKeys);
    const id = key.toLowerCase();

    if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(key) || usedKeys.has(key) || usedIds.has(id)) {
      return unchanged(draft, 'node_id_conflict', t('core.routeKlyuchKopiiUzheZanyat'));
    }

    usedKeys.add(key);
    usedIds.add(id);
    ids.set(node.id, { id, key });
  }

  const issues: RouteCommandIssue[] = [];
  const copiedPromptFiles = new Map<string, string>();
  const cloned: DraftNode[] = [];
  const external = (path: string, target: string): void => {
    issues.push({
      code: 'external_reference',
      message: t('core.routeSvyazSEtapomTarget', { target }),
      path
    });
  };

  for (const source of selected as DraftNode[]) {
    const target = ids.get(source.id)!;
    const node = structuredClone(source);

    node.id = target.id;

    if (node.executor === 'status') {
      node.key = target.key;
    }
    else {
      node.runKey = target.key;
    }
    if (node.owner) {
      if (ids.has(node.owner)) {
        node.owner = ids.get(node.owner)!.id;
      }
      else {
        external(`nodes.${node.id}.owner`, node.owner);
      }
    }

    node.emits = node.emits?.map((id) => {
      if (ids.has(id)) {
        return ids.get(id)!.id;
      }

      external(`nodes.${node.id}.emits`, id);

      return id;
    });

    for (const [groupName, group] of [['on', node.on], ['onFailure', node.onFailure]] as const) {
      if (!group) {
        continue;
      }

      for (const [outcome, transition] of Object.entries(group)) {
        if (!transition) {
          continue;
        }

        const path = `nodes.${node.id}.${groupName}.${outcome}`;

        for (const field of ['next', 'rewind'] as const) {
          const targetId = transition[field];

          if (!targetId) {
            continue;
          }
          if (ids.has(targetId)) {
            transition[field] = ids.get(targetId)!.id;
          }
          else {
            external(`${path}.${field}`, targetId);
          }
        }

        if (transition.reset) {
          transition.reset = transition.reset.map((id) => {
          if (ids.has(id)) {
            return ids.get(id)!.id;
          }

          external(`${path}.reset`, id);

          return id;
        });
        }
      }
    }
    for (let index = 0; index < (node.prompt?.blocks.length ?? 0); index++) {
      const block = node.prompt!.blocks[index];

      if (!block) {
        continue;
      }

      let newFile = copiedPromptFiles.get(block.file);

      if (!newFile) {
        const prefix = _scope.kind === 'bootstrap' ? 'bootstrap/prompts/' : 'prompts/';
        const name = block.file.split('/').at(-1) ?? '';
        const suffix = name.startsWith(`${source.id}.`) ? name.slice(source.id.length + 1)
          : `block${index + 1}.md`;

        newFile = `${prefix}${node.id}.${suffix}`;

        let counter = 2;

        while (Object.hasOwn(prompts, newFile)) {
          newFile = `${prefix}${node.id}.${counter}.${suffix}`;
          counter += 1;
        }

        copiedPromptFiles.set(block.file, newFile);
        prompts[newFile] = prompts[block.file] ?? '';
      }

      block.file = newFile;
    }

    cloned.push(node);
  }
  for (const node of cloned) {
    machine.nodes.push(node);

    if (node.executor !== 'status') {
      const phase = node.phase as 'bootstrap' | 'main' | 'tail';

      machine.sequence[phase] ??= [];
      machine.sequence[phase]?.push(node.id);
    }
  }
  for (const record of [...machine.escalation]) {
    const target = ids.get(record.from);

    if (target) {
      machine.escalation.push({ ...record, from: target.id });
    }
  }

  return {
    draft: copy,
    issues,
    createdNodeIds: cloned.map((node) => node.id)
  };
}

/**
 * Меняет тип узла с контролем несовместимых полей.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function changeNodeExecutor(draft: RouteDraft, scope: RouteCommandScope,
  nodeId: string, executor: NewExecutor, acceptLoss = false): RouteCommandResult {
  const source = documentAt(draft, scope)?.machine.nodes.find((node) => node.id === nodeId);

  if (!source) {
    return unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }
  if (source.executor === executor) {
    return {
      draft,
      issues: [],
      createdNodeIds: []
    };
  }
  if (source.executor !== 'agent' || executor !== 'command') {
    return unchanged(draft, 'executor_change_unavailable', t('core.routeSmenaEtogoTipaEtapa'));
  }

  const prompts = documentAt(draft, scope)!.prompts;
  const text = source.prompt?.blocks.map((block) => prompts[block.file] ?? '').join('\n') ?? '';
  const issues: RouteCommandIssue[] = [{
    code: 'text_loss',
    path: `nodes.${nodeId}.prompt`,
    message: t('core.routeInstruktsiyaBudetOtsoedinenaOt', { text })
  }];
  const defaults = safeExecutionFields();

  if (source.fanout && JSON.stringify(source.fanout) !== JSON.stringify(defaults.fanout)) {
    issues.push({
      code: 'fanout_reset',
      path: `nodes.${nodeId}.fanout`,
      message: t('core.routeParallelIPrezhnieNastroyki')
    });
  }
  if (source.retry && JSON.stringify(source.retry) !== JSON.stringify(defaults.retry)) {
    issues.push({
      code: 'retry_reset',
      path: `nodes.${nodeId}.retry`,
      message: t('core.routePovtoryBudutSbroshenyCommand')
    });
  }
  if (source.policy?.filesystem === 'transactional-write') {
    issues.push({
      code: 'policy_reset',
      path: `nodes.${nodeId}.policy.filesystem`,
      message: t('core.routeFaylovayaPolitikaTransactionalWrite')
    });
  }
  if (!acceptLoss) {
    return {
      draft,
      issues,
      createdNodeIds: []
    };
  }

  const copy = structuredClone(draft);
  const machine = documentAt(copy, scope)!.machine;
  const index = machine.nodes.findIndex((node) => node.id === nodeId);
  const node = machine.nodes[index]!;

  machine.nodes[index] = {
    id: node.id,
    executor: 'command',
    phase: node.phase,
    runKey: node.runKey,
    ...(node.label !== undefined ? { label: node.label } : {}),
    ...(node.description !== undefined ? { description: node.description } : {}),
    commandId: '',
    emits: node.emits,
    policy: node.policy?.filesystem === 'transactional-write'
      ? { ...node.policy, filesystem: 'state-only' } : node.policy,
    fanout: defaults.fanout,
    retry: defaults.retry,
    on: node.on,
    ...(node.onFailure ? { onFailure: node.onFailure } : {}),
  };

  return {
    draft: copy,
    issues,
    createdNodeIds: []
  };
}

/**
 * Меняет идентификатор узла и связанные ссылки.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function renameNode(draft: RouteDraft, _scope: RouteCommandScope,
  _nodeId: string, _nextId: string): RouteCommandResult {
  const copy = structuredClone(draft);
  const machine = documentAt(copy, _scope)?.machine;

  if (!machine) {
    return unchanged(draft, 'route_missing', t('core.routeMarshrutOtsutstvuetVChernovike'));
  }

  const node = machine.nodes.find((candidate) => candidate.id === _nodeId);

  if (!node) {
    return unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }
  if (_nodeId === _nextId) {
    return {
      draft,
      issues: [],
      createdNodeIds: []
    };
  }
  if (!/^[a-z0-9][a-z0-9_-]{0,40}$/.test(_nextId) || _nextId === 'catalog'
    || machine.nodes.some((candidate) => candidate.id === _nextId)) {
    return unchanged(draft, 'node_id_conflict', t('core.routeNovyyIdEtapaZanyat'));
  }

  const special = new Set(['ship', 'instrument', 'proof']);

  if (special.has(_nodeId) || special.has(_nextId)) {
    return unchanged(draft, 'semantic_node_id', t('core.routeOsobyyIdEtapaNelzya'));
  }

  node.id = _nextId;

  if (node.executor === 'status') {
    node.key = _nextId.toUpperCase();
  }
  else {
    node.runKey = _nextId.toUpperCase();
  }

  eachNodeReference(machine, (reference) => {
    if (reference.target === _nodeId) {
      reference.set(_nextId);
    }
  });

  const oldPosition = _scope.kind === 'bootstrap'
    ? `b:${_nodeId}` : `r:${_scope.routeId}:${_nodeId}`;
  const newPosition = _scope.kind === 'bootstrap'
    ? `b:${_nextId}` : `r:${_scope.routeId}:${_nextId}`;

  if (Object.hasOwn(copy.presentation, oldPosition)) {
    copy.presentation[newPosition] = copy.presentation[oldPosition];
    delete copy.presentation[oldPosition];
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: []
  };
}

/**
 * Обновляет краткую подпись узла в допустимом размере.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function setNodeLabel(draft: RouteDraft, scope: RouteCommandScope,
  nodeId: string, label: string): RouteCommandResult {
  if (label.length > 500) {
    return unchanged(draft, 'label_too_long', t('core.routeNazvanieEtapaSlishkomDlinnoe'));
  }

  const copy = structuredClone(draft);
  const node = documentAt(copy, scope)?.machine.nodes.find((candidate) => candidate.id === nodeId);

  if (!node) {
    return unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }

  if (label) {
    node.label = label;
  } else {
    delete node.label;
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: []
  };
}

/**
 * Обновляет подробное описание узла в допустимом размере.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function setNodeDescription(draft: RouteDraft, scope: RouteCommandScope,
  nodeId: string, description: string): RouteCommandResult {
  if (description.length > 4000) {
    return unchanged(draft, 'description_too_long', t('core.routeOpisanieEtapaSlishkomDlinnoe'));
  }

  const copy = structuredClone(draft);
  const node = documentAt(copy, scope)?.machine.nodes.find((item) => item.id === nodeId);

  if (!node) {
    return unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }
  if (description) {
    node.description = description;
  }
  else {
    delete node.description;
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: []
  };
}

/**
 * Показывает основную инструкцию в простой форме.
 * Остальные блоки и условия остаются частью исходной инструкции.
 */
export function stageInstruction(draft: RouteDraft, scope: RouteCommandScope, nodeId: string): string {
  const document = documentAt(draft, scope);
  const node = document?.machine.nodes.find((candidate) => candidate.id === nodeId);
  const block = node?.prompt?.blocks.find((item) => !item.when);

  return block ? document?.prompts[block.file] ?? '' : '';
}

/**
 * Записывает основную инструкцию, сохраняя остальные блоки и прежний контекст.
 * Общие файлы разъединяются при записи, поэтому соседние этапы сохраняют прежний текст.
 */
export function setStageInstruction(
  draft: RouteDraft, scope: RouteCommandScope, nodeId: string, text: string,
): RouteCommandResult {
  const copy = structuredClone(draft);
  const document = documentAt(copy, scope);
  const node = document?.machine.nodes.find((item) => item.id === nodeId);

  if (!document || node?.executor !== 'agent') {
    return unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }

  const { machine, prompts } = document;
  const prompt = node.prompt ?? (node.prompt = { blocks: [], requiredContext: ['task'] });
  const block = prompt.blocks.find((item) => !item.when);
  const consumers = machine.nodes.flatMap((item) => item.prompt?.blocks ?? []);
  let file = block?.file ?? '';

  if (!file || consumers.some((item) => item !== block && item.file === file)) {
    const directory = scope.kind === 'bootstrap' ? 'bootstrap/prompts' : 'prompts';
    const base = `${directory}/${nodeId}`;
    let suffix = 1;

    file = `${base}.md`;

    while (Object.hasOwn(prompts, file) || consumers.some((item) => item.file === file)) {
      file = `${base}.${++suffix}.md`;
    }
  }
  if (block) {
    block.file = file;
  } else {
    prompt.blocks.unshift({ file });
  }

  prompts[file] = text;

  if (stagePromptLimitExceeded(prompts)) {
    return unchanged(draft, 'prompt_limit_exceeded', t('core.stageWizardReason_prompt_limit_exceeded'));
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: [],
  };
}

/**
 * Записывает объявленную команду профиля. При смене типа освобождает её бывшие
 * инструкции, только если на них больше не ссылается ни один этап.
 */
export function setStageCommand(
  draft: RouteDraft, scope: RouteCommandScope, nodeId: string,
  command: RouteEditorInfo['capabilities']['commands'][number], changeType = false,
): RouteCommandResult {
  const files = changeType ? inspectNodeReferences(draft, scope, [nodeId]).promptFiles : [];
  const changed = changeType ? changeNodeExecutor(draft, scope, nodeId, 'command', true) : null;
  const copy = changed?.draft ?? structuredClone(draft);
  const document = documentAt(copy, scope);
  const node = document?.machine.nodes.find((item) => item.id === nodeId);

  if (!document || node?.executor !== 'command' || copy === draft) {
    return changed ?? unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }
  if (!command.filesystem.length) {
    return unchanged(draft, 'command_unavailable', t('core.routeKomandaNedostupnaVProfile'));
  }

  node.commandId = command.id;

  if (node.policy && (changeType || stageRightsPreset(node.policy, node.fanout))
    && (!command.filesystem.includes(node.policy.filesystem) || node.policy.browser === 'allow')) {
    const mode = command.filesystem.includes('state-only') ? 'read' : 'write';

    node.policy = stageRightsFields(mode, 1, node.policy).policy;
  }

  for (const file of files) {
    if (!file.otherUsers.length) {
      delete document.prompts[file.file];
    }
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: [],
  };
}

/**
 * Применяет права отдельно от переходов, сохраняя настроенное время и бюджет.
 * Стенд требует класса времени браузера и раздела контекста сервисов.
 */
export function setStageRights(
  draft: RouteDraft, scope: RouteCommandScope, nodeId: string, rights: StageRights,
): RouteCommandResult {
  const copy = structuredClone(draft);
  const machine = documentAt(copy, scope)?.machine;
  const node = machine?.nodes.find((item) => item.id === nodeId);

  if (!machine || !node || !['agent', 'command'].includes(node.executor)) {
    return unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }

  const executors = node.executor === 'command' ? 1 : rights.executors;
  const fields = stageRightsFields(rights.preset, executors, node.policy);
  const wasStand = node.policy?.browser === 'allow';

  if (fields.policy.filesystem !== 'workspace-write' && node.retry
    && stageFailurePreset(node, routeStageOrder(machine))?.preset === 'self-fix') {
    node.retry.productFailure = 0;
  }

  Object.assign(node, fields);

  if (rights.preset === 'stand' && node.prompt && !node.prompt.requiredContext.includes('services')) {
    node.prompt.requiredContext.push('services');
  } else if (wasStand && rights.preset !== 'stand' && node.prompt
    && !node.prompt.blocks.some((block) => block.when?.context.split('.')[0] === 'services')) {
    node.prompt.requiredContext = node.prompt.requiredContext.filter((section) => section !== 'services');
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: [],
  };
}

/**
 * Записывает правило для всех причин одной командой.
 * Для ворот меняется только отклонение, для агента повтор выключается при возврате.
 */
export function setStageFailure(
  draft: RouteDraft, scope: RouteCommandScope, nodeId: string, rule: StageFailure,
): RouteCommandResult {
  const copy = structuredClone(draft);
  const machine = documentAt(copy, scope)?.machine;
  const node = machine?.nodes.find((item) => item.id === nodeId);

  if (!machine || !node?.on || node.executor === 'status') {
    return unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }
  if (stageFailureManagedByLoop(machine.loop, nodeId)) {
    return unchanged(draft, 'loop_failure_managed', t('core.routeStageLoopFailure'));
  }

  const gate = node.executor === 'gate';

  if (rule.preset === 'self-fix' && (machine.loop || node.executor !== 'agent' || !node.retry
    || node.policy?.filesystem !== 'workspace-write')) {
    return unchanged(draft, 'self_fix_unavailable', t('core.routeStageSelfFixUnavailable'));
  }
  if (rule.preset === 'return' && ((machine.loop && !gate)
    || !stageReturnTargets(machine, nodeId).some((target) => target.id === rule.targetId))) {
    return unchanged(draft, 'rewind_target_invalid', t('core.routeTselVozvrataDolzhnaByt'));
  }

  const fields = stageFailureFields(rule, routeStageOrder(machine), node)!;

  node.on[gate ? 'rejected' : 'failed'] = fields.action;

  if (fields.onFailure) {
    node.onFailure = fields.onFailure;
  }
  if (node.retry) {
    node.retry.productFailure = fields.productFailure;
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: [],
  };
}

/**
 * Меняет ключ запуска узла с проверкой уникальности.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function setNodeRunKey(draft: RouteDraft, scope: RouteCommandScope,
  nodeId: string, runKey: string): RouteCommandResult {
  const copy = structuredClone(draft);
  const machine = documentAt(copy, scope)?.machine;
  const node = machine?.nodes.find((item) => item.id === nodeId);

  if (!node) {
    return unchanged(draft, 'node_missing', t('core.routeEtapOtsutstvuetVChernovike'));
  }
  if (!/^[A-Z][A-Z0-9_]{0,63}$/.test(runKey)
    || machine?.nodes.some((item) => item.id !== nodeId
      && (item.runKey === runKey || item.key === runKey))) {
    return unchanged(draft, 'run_key_invalid', t('core.routeKlyuchZapuskaNedopustimIli'));
  }
  if (node.executor === 'status') {
    node.key = runKey;
  }
  else {
    node.runKey = runKey;
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: []
  };
}

/**
 * Удаляет связь со status из исходов узла.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function removeEmitReference(draft: RouteDraft, scope: RouteCommandScope,
  nodeId: string, statusId: string): RouteCommandResult {
  const copy = structuredClone(draft);
  const machine = documentAt(copy, scope)?.machine;
  const node = machine?.nodes.find((item) => item.id === nodeId);

  if (!node || node.executor === 'status' || !node.emits?.includes(statusId)) {
    return unchanged(draft, 'emit_missing', t('core.routeSsylkaNaStatusOtsutstvuet'));
  }
  if (machine?.nodes.some((item) => item.id === statusId && item.owner === nodeId)) {
    return unchanged(draft, 'status_still_owned',
      t('core.routeZhivoyStatusPrinadlezhitEtomu'));
  }

  node.emits = node.emits.filter((id) => id !== statusId);

  return {
    draft: copy,
    issues: [],
    createdNodeIds: []
  };
}

type NodeReference = {
  target: string;
  relation: 'entry' | 'sequence' | 'transition' | 'reset' | 'owner' | 'emits' | 'escalation' | 'loop';
  path: string;
  sourceId?: string;
  set: (value: string) => void;
};

/**
 * Обходит входящие и внутренние ссылки на узлы графа.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
function eachNodeReference(machine: DraftMachine, visit: (reference: NodeReference) => void): void {
  if (machine.entry) {
    visit({
      target: machine.entry,
      relation: 'entry',
      path: 'entry',
      set: (value) => {
         machine.entry = value;
      }
    });
  }

  // Роли цикла — такие же ссылки на этапы: переименование обязано их перенести,
  // а удаление ведущего или исполнителя без новой цели — назвать висячую связь.
  const loop = machine.loop;

  if (loop) {
    for (const role of ['lead', 'worker'] as const) {
      visit({
        target: loop[role],
        relation: 'loop',
        path: `loop.${role}`,
        set: (value) => {
          loop[role] = value;
        }
      });
    }
  }

  for (const phase of ['bootstrap', 'main', 'tail'] as const) {
    const sequence = machine.sequence[phase];

    sequence?.forEach((target, index) => visit({
      target,
      relation: 'sequence',
      path: `sequence.${phase}.${index}`,
      set: (value) => {
         sequence[index] = value;
      }
    }));
  }
  for (const node of machine.nodes) {
    if (node.owner) {
      visit({
        target: node.owner,
        relation: 'owner',
        sourceId: node.id,
      path: `nodes.${node.id}.owner`,
        set: (value) => {
         node.owner = value;
      }
      });
    }

    node.emits?.forEach((target, index) => visit({
      target,
      relation: 'emits',
      sourceId: node.id,
      path: `nodes.${node.id}.emits.${index}`,
      set: (value) => {
         node.emits![index] = value;
      }
    }));

    for (const groupName of ['on', 'onFailure'] as const) {
      const group = node[groupName];

      if (!group) {
        continue;
      }

      for (const [outcome, transition] of Object.entries(group)) {
        if (!transition) {
          continue;
        }

        const prefix = `nodes.${node.id}.${groupName}.${outcome}`;

        for (const field of ['next', 'rewind'] as const) {
          const target = transition[field];

          if (!target) {
            continue;
          }

          visit({
            target,
            relation: 'transition',
            sourceId: node.id,
            path: `${prefix}.${field}`,
            set: (value) => {
               transition[field] = value;
            }
          });
        }

        transition.reset?.forEach((target, index) => visit({
          target,
          relation: 'reset',
          sourceId: node.id,
          path: `${prefix}.reset.${index}`,
          set: (value) => {
             transition.reset![index] = value;
          }
        }));
      }
    }
  }

  machine.escalation.forEach((record, index) => visit({
    target: record.from,
    relation: 'escalation',
    path: `escalation.${index}.from`,
    set: (value) => {
       record.from = value;
    }
  }));
}

export interface NodeReferenceInfo {
  target: string;
  relation: NodeReference['relation'];
  path: string;
  sourceId?: string;
}

export interface PromptReferenceInfo {
  file: string;
  selectedUsers: string[];
  otherUsers: string[];
}

export interface NodeInspection {
  references: NodeReferenceInfo[];
  promptFiles: PromptReferenceInfo[];
}

/**
 * Показывает зависимости перед удалением узлов.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function inspectNodeReferences(draft: RouteDraft, scope: RouteCommandScope,
  nodeIds: string[]): NodeInspection {
  const document = documentAt(draft, scope);

  if (!document) {
    return { references: [], promptFiles: [] };
  }

  const selected = new Set(nodeIds);
  const references: NodeReferenceInfo[] = [];

  eachNodeReference(document.machine, ({ set: _set, ...reference }) => {
    if (selected.has(reference.target)) {
      references.push(reference);
    }
  });

  const users = new Map<string, { selectedUsers: string[]; otherUsers: string[] }>();

  for (const node of document.machine.nodes) {
    for (const block of node.prompt?.blocks ?? []) {
      const item = users.get(block.file) ?? { selectedUsers: [], otherUsers: [] };
      const list = selected.has(node.id) ? item.selectedUsers : item.otherUsers;

      if (!list.includes(node.id)) {
        list.push(node.id);
      }

      users.set(block.file, item);
    }
  }

  const promptFiles = [...users].filter(([, item]) => item.selectedUsers.length > 0)
    .map(([file, item]) => ({ file, ...item }));

  return { references, promptFiles };
}

export interface RemoveNodesOptions {
  retarget?: Record<string, string>;
  deletePromptFiles?: string[];
}

/**
 * Удаляет узлы, разрешая или сообщая о затронутых ссылках.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function removeNodes(draft: RouteDraft, scope: RouteCommandScope,
  nodeIds: string[], options: RemoveNodesOptions = {}): RouteCommandResult {
  const copy = structuredClone(draft);
  const document = documentAt(copy, scope);

  if (!document) {
    return unchanged(draft, 'route_missing', t('core.routeMarshrutOtsutstvuetVChernovike'));
  }

  const { machine, prompts } = document;
  const selected = new Set(nodeIds);

  if (selected.size !== nodeIds.length
    || nodeIds.some((id) => !machine.nodes.some((node) => node.id === id))) {
    return unchanged(draft, 'node_missing', t('core.routeOdinIzVybrannyhEtapov'));
  }

  for (const target of Object.values(options.retarget ?? {})) {
    if (selected.has(target) || !machine.nodes.some((node) => node.id === target)) {
      return unchanged(draft, 'retarget_invalid', t('core.routeNovayaTselDolzhnaSuschestvovat'));
    }
  }

  const inspection = inspectNodeReferences(copy, scope, nodeIds);

  machine.nodes = machine.nodes.filter((node) => !selected.has(node.id));

  for (const phase of ['bootstrap', 'main', 'tail'] as const) {
    if (machine.sequence[phase]) {
      machine.sequence[phase] = machine.sequence[phase]!.filter((id) => !selected.has(id));
    }
  }

  if (machine.entry && selected.has(machine.entry)) {
    machine.entry = options.retarget?.[machine.entry] ?? null;
  }

  const issues: RouteCommandIssue[] = [];

  eachNodeReference(machine, (reference) => {
    if (!selected.has(reference.target)) {
      return;
    }

    const replacement = options.retarget?.[reference.target];

    if (replacement) {
      reference.set(replacement);
    }
    else {
      issues.push({
        code: 'dangling_reference',
        path: reference.path,
      message: t('core.routeSvyazSUdalennymEtapom', { target: reference.target })
      });
    }
  });

  for (const file of options.deletePromptFiles ?? []) {
    const info = inspection.promptFiles.find((item) => item.file === file);

    if (!info || info.otherUsers.length > 0) {
      issues.push({
        code: 'prompt_shared',
        path: file,
        message: t('core.routeFaylFileIspolzuetsyaDrugim', { file })
      });
      continue;
    }

    delete prompts[file];
  }

  return {
    draft: copy,
    issues,
    createdNodeIds: []
  };
}

/**
 * Меняет действие для выбранного исхода узла.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function setTransition(draft: RouteDraft, scope: RouteCommandScope,
  nodeId: string, outcome: string, transition: RouteTransitionDoc | null,
  group: 'on' | 'onFailure' = 'on'): RouteCommandResult {
  if (transition !== null) {
    const modes = ['next', 'rewind', 'stop', 'escalate'].filter((key) =>
      Object.hasOwn(transition, key));
    const expected = modes[0] === 'rewind' ? ['rewind', 'reset'] : modes;

    if (modes.length !== 1 || Object.keys(transition).some((key) => !expected.includes(key))) {
      return unchanged(draft, 'transition_action_invalid', t('core.routeVyberiteRovnoOdnoDeystvie'));
    }
    if (transition.stop !== undefined
      && !['human', 'failed', 'done'].includes(transition.stop)) {
      return unchanged(draft, 'transition_action_invalid', t('core.routeNedopustimyyVidOstanovki'));
    }
  }

  const copy = structuredClone(draft);
  const machine = documentAt(copy, scope)?.machine;

  if (!machine) {
    return unchanged(draft, 'route_missing', t('core.routeMarshrutOtsutstvuetVChernovike'));
  }

  const node = machine.nodes.find((candidate) => candidate.id === nodeId);

  if (!node || node.executor === 'status' || !node[group]
    || !Object.hasOwn(node[group], outcome)) {
    return unchanged(draft, 'outcome_missing', t('core.routeIshodOtsutstvuetUVybrannogo'));
  }

  let next = transition === null ? null : structuredClone(transition);

  if (next?.next !== undefined && next.next !== '') {
    const target = machine.nodes.find((candidate) => candidate.id === next!.next);

    if (!target || target.executor === 'status') {
      return unchanged(draft, target ? 'status_target' : 'target_missing',
        t('core.routeTselPerehodaDolzhnaByt'));
    }
  }
  if (next?.escalate !== undefined) {
    const allowed = machine.escalation.find((record) => record.from === nodeId)?.allowedRoutes ?? [];
    const routes = next.escalate.routes;

    if (!Array.isArray(routes) || new Set(routes).size !== routes.length
      || routes.some((routeId) => !allowed.includes(routeId))) {
      return unchanged(draft, 'escalation_route_unavailable',
        t('core.routeTselSmenyMarshrutaDolzhna'));
    }
  }
  if (next?.rewind !== undefined && next.rewind !== '') {
    const rewind = stageRewind(routeStageOrder(machine), nodeId, next.rewind);

    if (!rewind) {
      return unchanged(draft, 'rewind_target_invalid',
        t('core.routeTselVozvrataDolzhnaByt'));
    }

    next = rewind;
  }

  node[group]![outcome] = next;

  return {
    draft: copy,
    issues: [],
    createdNodeIds: []
  };
}

/**
 * Переставляет стадию и согласует порядок графа.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function moveStage(draft: RouteDraft, scope: RouteCommandScope,
  nodeId: string, phase: 'bootstrap' | 'main' | 'tail', index: number): RouteCommandResult {
  if ((scope.kind === 'bootstrap' && phase !== 'bootstrap')
    || (scope.kind === 'route' && phase === 'bootstrap') || !Number.isInteger(index)) {
    return unchanged(draft, 'phase_invalid', t('core.routeNedopustimayaFazaIliPozitsiya'));
  }

  const copy = structuredClone(draft);
  const machine = documentAt(copy, scope)?.machine;

  if (!machine) {
    return unchanged(draft, 'route_missing', t('core.routeMarshrutOtsutstvuetVChernovike'));
  }

  const node = machine.nodes.find((candidate) => candidate.id === nodeId);

  if (!node || node.executor === 'status') {
    return unchanged(draft, 'node_missing', t('core.routeIspolnyaemyyEtapOtsutstvuet'));
  }

  for (const key of ['bootstrap', 'main', 'tail'] as const) {
    if (machine.sequence[key]) {
      machine.sequence[key] = machine.sequence[key]!.filter((id) => id !== nodeId);
    }
  }

  node.phase = phase;

  for (const status of machine.nodes.filter((candidate) => candidate.owner === nodeId)) {
    status.phase = phase;
  }

  const destination = machine.sequence[phase] ?? [];

  destination.splice(Math.max(0, Math.min(index, destination.length)), 0, nodeId);
  machine.sequence[phase] = destination;

  const order = [
    ...(machine.sequence.bootstrap ?? []),
    ...(machine.sequence.main ?? []),
    ...(machine.sequence.tail ?? []),
  ];
  const issues: RouteCommandIssue[] = [];

  for (const source of machine.nodes) {
    for (const groupName of ['on', 'onFailure'] as const) {
      for (const [outcome, transition] of Object.entries(source[groupName] ?? {})) {
        if (!transition) {
          continue;
        }

        const prefix = `nodes.${source.id}.${groupName}.${outcome}`;
        const from = order.indexOf(source.id);

        if (transition.next !== undefined && order.indexOf(transition.next) <= from) {
          issues.push({
            code: 'next_backwards',
            path: `${prefix}.next`,
            message: t('core.routePerehodOutcomeTeperNapravlen', { outcome })
          });
        }
        if (transition.rewind !== undefined) {
          const to = order.indexOf(transition.rewind);

          if (to < 0 || from < 0 || to >= from) {
            issues.push({
              code: 'rewind_target_invalid',
              path: `${prefix}.rewind`,
              message: t('core.routePoslePerestanovkiTselVozvrata')
            });
          } else {
            transition.reset = order.slice(to, from + 1);
          }
        }
      }
    }
  }

  return {
    draft: copy,
    issues,
    createdNodeIds: []
  };
}

/**
 * Включает или выключает маршрутизацию при ошибке.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function setFailureRoutes(draft: RouteDraft, scope: RouteCommandScope,
  nodeId: string, enabled: boolean): RouteCommandResult {
  const copy = structuredClone(draft);
  const node = documentAt(copy, scope)?.machine.nodes.find((candidate) => candidate.id === nodeId);

  if (!node || (node.executor !== 'agent' && node.executor !== 'command')) {
    return unchanged(draft, 'node_missing', t('core.routeVetkiOtkazovPodderzhivaetTolko'));
  }
  if (enabled) {
    node.onFailure = Object.fromEntries([
      'build', 'tests', 'environment', 'plan', 'human',
    ].map((owner) => [owner, node.onFailure?.[owner] ?? null]));
  } else {
    delete node.onFailure;
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: []
  };
}

/**
 * Настраивает переход к маршрутам и решение человека при пине.
 * Команда возвращает снимок и проблемы, не мутируя входной черновик.
 */
export function setEscalation(draft: RouteDraft, scope: RouteCommandScope,
  from: string, allowedRoutes: string[], requiresHumanWhenPinned: boolean): RouteCommandResult {
  const copy = structuredClone(draft);
  const machine = documentAt(copy, scope)?.machine;

  if (!machine || !machine.nodes.some((node) => node.id === from && node.executor !== 'status')) {
    return unchanged(draft, 'node_missing', t('core.routeIstochnikSmenyMarshrutaDolzhen'));
  }
  if (new Set(allowedRoutes).size !== allowedRoutes.length
    || allowedRoutes.some((routeId) => !Object.hasOwn(copy.routes, routeId))) {
    return unchanged(draft, 'escalation_route_unavailable',
      t('core.routeRazreshennyyMarshrutDolzhenSuschestvovat'));
  }

  const record = {
    from,
    allowedRoutes: [...allowedRoutes],
    requiresHumanWhenPinned
  };
  const index = machine.escalation.findIndex((candidate) => candidate.from === from);

  if (index < 0) {
    machine.escalation.push(record);
  }
  else {
    machine.escalation[index] = record;
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: []
  };
}

/**
 * Готовит поля одного этапа по введённой работе и возможностям проекта.
 * Только агент получает Markdown, команда берёт файловый доступ из декларации.
 */
function prepareNewStage(
  stage: StageInput, capabilities: RouteEditorInfo['capabilities'],
): DraftNode | RouteCommandIssue {
  const { executor, work } = stage;
  const defaultLabel = t(stageExecutorKeys[executor]);
  const firstLine = work.split(/\r\n?|\n/, 1)[0]?.trim() ?? '';
  const label = Array.from(firstLine).slice(0, 80).join('') || defaultLabel;
  const node: DraftNode = {
    id: 'custom',
    runKey: 'CUSTOM',
    label,
    executor,
    phase: 'main',
    emits: [],
  };

  if (executor === 'command') {
    const command = capabilities.commands.find((item) => item.id === work && item.filesystem.length);

    if (!command) {
      return { code: 'command_unavailable', message: t('core.routeKomandaNedostupnaVProfile') };
    }

    const normalized = command.id.replaceAll('-', '_');
    const id = (/^[a-z]/.test(normalized) ? normalized : `command_${normalized}`).slice(0, 41);
    const fields = safeExecutionFields();

    fields.policy.filesystem = command.filesystem.includes('state-only')
      ? 'state-only' : command.filesystem[0]!;

    return {
      ...node,
      ...fields,
      id,
      runKey: id.toUpperCase(),
      label: command.label || defaultLabel,
      commandId: command.id,
    };
  }

  const description = work.trim();

  if (executor === 'agent' && !capabilities.filesystem.includes('state-only')) {
    return { code: 'filesystem_unavailable', message: t('core.routeStageReadUnavailable') };
  }
  if (!description) {
    return { code: 'description_required', message: t('core.routeStageWorkRequired') };
  }
  if (executor === 'gate') {
    if (description.length > 500) {
      return { code: 'description_too_long', message: t('core.routeStageQuestionTooLong') };
    }

    return {
      ...node,
      id: 'human',
      runKey: 'HUMAN',
      description,
    };
  }
  if (stagePromptLimitExceeded({ instruction: work })) {
    return { code: 'prompt_limit_exceeded', message: t('core.stageWizardReason_prompt_limit_exceeded') };
  }

  const fields = safeExecutionFields();

  fields.retry.noResult = 1;
  fields.retry.providerFailure = { attempts: 1, strategy: 'runner-failover' };

  return {
    ...node,
    ...fields,
    description: work.slice(0, 500).replace(/[\uD800-\uDBFF]$/u, ''),
  };
}

/**
 * Предлагает исполняемые цели в порядке маршрута, начиная с ближайшей.
 * При вставке сам опорный этап окажется перед новым и тоже подходит.
 */
export function stageReturnTargets(
  machine: DraftMachine, anchorId: string, includeAnchor = false,
): DraftNode[] {
  const order = routeStageOrder(machine);
  const index = order.indexOf(anchorId);

  if (index < 0) {
    return [];
  }

  const nodes = new Map(machine.nodes.filter((node) => node.executor !== 'status')
    .map((node) => [node.id, node]));

  return order.slice(0, index + Number(includeAnchor)).reverse()
    .map((id) => nodes.get(id)).filter((node) => node !== undefined);
}

/**
 * Вставляет этап и сохраняет прежнее успешное продолжение после него.
 * Выбор места защищает сдачу и пару цикла, а возвраты согласуются с новым порядком.
 */
function insertStageAfter(
  draft: RouteDraft, scope: { kind: 'route'; routeId: string }, afterId: string | null,
  node: DraftNode, { work, returnTargetId }: StageInput,
): RouteCommandResult {
  const copy = structuredClone(draft);
  const { route: machine, prompts } = copy.routes[scope.routeId]!;
  const empty = afterId === null && machine.nodes.length === 0;

  if (afterId === null && (!empty || machine.loop
    || (machine.sequence.main?.length ?? 0) > 0 || (machine.sequence.tail?.length ?? 0) > 0)) {
    return unchanged(draft, 'empty_scope_invalid', t('core.routePustoyMarshrutNekorrekten'));
  }

  const after = machine.nodes.find((candidate) => candidate.id === afterId);
  const outcome = after?.executor === 'gate' ? 'approved' : 'done';
  const success = after?.on?.[outcome];

  if (!empty) {
    const order = [...(machine.sequence.main ?? []), ...(machine.sequence.tail ?? [])];
    const ship = order.indexOf('ship');

    if (!after || after.executor === 'status' || after.id === 'ship'
      || (ship >= 0 && order.indexOf(after.id) >= ship)) {
      return unchanged(draft, 'after_delivery', t('core.stageWizardReason_after_delivery'));
    }
    if (machine.loop?.worker === after.id) {
      return unchanged(draft, 'loop_pair', t('core.stageWizardReason_loop_pair'));
    }
    if (!success || (!success.next && success.stop !== 'done')) {
      return unchanged(draft, 'success_required', t('core.stageWizardReason_success_required'));
    }
  }

  const base = node.id;
  let suffix = 1;

  while (machine.nodes.some((item) => item.id === node.id || (item.runKey ?? item.key) === node.runKey)) {
    const ending = `_${++suffix}`;

    node.id = `${base.slice(0, 41 - ending.length)}${ending}`;
    node.runKey = node.id.toUpperCase();
  }

  const phase = after ? after.phase as 'main' | 'tail' : 'main';
  const sequence = machine.sequence[phase] ?? (machine.sequence[phase] = []);
  const position = after ? sequence.indexOf(after.id) + 1 : 0;

  node.phase = phase;
  machine.nodes.push(node);
  sequence.splice(position, 0, node.id);

  const gate = node.executor === 'gate';
  const failure = stageFailureFields({
    preset: returnTargetId ? 'return' : 'ask',
    targetId: returnTargetId,
  }, routeStageOrder(machine), node);

  if (!failure || (returnTargetId && ((machine.loop && !gate)
    || !machine.nodes.some((item) => item.id === returnTargetId && item.executor !== 'status')))) {
    return unchanged(draft, 'rewind_target_invalid', t('core.routeTselVozvrataDolzhnaByt'));
  }

  const done = success ?? { stop: 'done' };

  node.on = gate ? { approved: done, rejected: failure.action } : {
    done,
    skipped: { stop: 'human' },
    failed: failure.action,
    exhausted: { stop: 'human' },
  };

  if (failure.onFailure) {
    node.onFailure = failure.onFailure;
  }

  if (node.executor === 'agent') {
    const name = `prompts/${node.id}`;
    let file = `${name}.md`;
    let fileSuffix = 1;

    while (Object.hasOwn(prompts, file)) {
      file = `${name}.${++fileSuffix}.md`;
    }

    node.prompt = { blocks: [{ file }], requiredContext: ['task'] };
    prompts[file] = work;
  }

  if (stagePromptLimitExceeded(prompts)) {
    return unchanged(draft, 'prompt_limit_exceeded', t('core.stageWizardReason_prompt_limit_exceeded'));
  }

  if (after?.on) {
    after.on[outcome] = { next: node.id };
  } else {
    machine.entry = node.id;
  }

  const recalculated = moveStage(copy, scope, node.id, phase, position);

  if (recalculated.issues.length) {
    return {
      draft,
      issues: recalculated.issues,
      createdNodeIds: [],
    };
  }

  return { ...recalculated, createdNodeIds: [node.id] };
}


// Точка холста в натуральных координатах схемы. Хранится в представлении черновика,
// а не в машине: на исполняемый маршрут, проверку и публикацию она не влияет.
export interface NodeCanvasPoint {
  x: number;
  y: number;
}

/**
 * Ключ координат узла в presentation черновика. Формат ключей уже переносится
 * командами переименования узла и маршрута, поэтому новый формат не заводится.
 */
export function nodePositionKey(scope: RouteCommandScope, nodeId: string): string {
  return scope.kind === 'bootstrap' ? `b:${nodeId}` : `r:${scope.routeId}:${nodeId}`;
}

/**
 * Переносит узел холста в новую точку. Отказывает для неизвестного и status-узла:
 * у служебных узлов нет своего места на схеме. Повторная запись той же точки
 * не меняет черновик и не занимает шаг истории.
 */
export function moveNodePosition(
  draft: RouteDraft,
  scope: RouteCommandScope,
  nodeId: string,
  point: NodeCanvasPoint,
): RouteCommandResult {
  const machine = documentAt(draft, scope)?.machine;
  const node = machine?.nodes.find((candidate) => candidate.id === nodeId);

  if (!machine || !node || node.executor === 'status') {
    return unchanged(draft, 'node_missing', t('core.routeEtapNeNayden'));
  }

  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)
    || point.x < 0 || point.y < 0 || point.x > 100000 || point.y > 100000) {
    return unchanged(draft, 'position_invalid', t('core.routeNedopustimayaTochkaShemy'));
  }

  const key = nodePositionKey(scope, nodeId);
  const rounded = { x: Math.round(point.x), y: Math.round(point.y) };
  const current = draft.presentation[key];

  if (current && typeof current === 'object' && !Array.isArray(current)
    && (current as NodeCanvasPoint).x === rounded.x
    && (current as NodeCanvasPoint).y === rounded.y) {
    return unchanged(draft, 'position_same', t('core.routePozitsiyaNeIzmenilas'));
  }

  const copy = structuredClone(draft);

  copy.presentation[key] = rounded;

  return {
    draft: copy,
    issues: [],
    createdNodeIds: [],
  };
}

/**
 * Снимает ручные координаты одной области (маршрута или разведки): схема
 * возвращается к автоматической змейке. Остальные области не затрагиваются.
 */
export function resetScopeLayout(draft: RouteDraft, scope: RouteCommandScope): RouteCommandResult {
  const prefix = scope.kind === 'bootstrap' ? 'b:' : `r:${scope.routeId}:`;
  const keys = Object.keys(draft.presentation).filter((candidate) => candidate.startsWith(prefix));

  if (!keys.length) {
    return unchanged(draft, 'layout_auto', t('core.routeRaskladkaUzheAvtomaticheskaya'));
  }

  const copy = structuredClone(draft);

  for (const key of keys) {
    delete copy.presentation[key];
  }

  return {
    draft: copy,
    issues: [],
    createdNodeIds: [],
  };
}

/**
 * Читает координаты существующих исполняемых узлов одной области.
 * Неполный или повреждённый presentation не меняет автоматическую раскладку.
 */
export function readNodePositions(
  draft: RouteDraft,
  scope: RouteCommandScope,
): Record<string, [number, number]> {
  const result: Record<string, [number, number]> = {};
  const machine = documentAt(draft, scope)?.machine;

  for (const node of machine?.nodes ?? []) {
    const raw = draft.presentation[nodePositionKey(scope, node.id)];

    if (node.executor === 'status' || !raw || typeof raw !== 'object' || Array.isArray(raw)) {
      continue;
    }

    const point = raw as Partial<NodeCanvasPoint>;

    if (typeof point.x === 'number' && typeof point.y === 'number'
      && Number.isFinite(point.x) && Number.isFinite(point.y)
      && point.x >= 0 && point.y >= 0 && point.x <= 100000 && point.y <= 100000) {
      result[node.id] = [point.x, point.y];
    }
  }

  return result;
}

/**
 * Единственная проекция черновика в показанную схему редактора.
 * Временная точка drag перекрывает сохранённую; порядок runtime не меняется.
 */
export function canvasGraph(
  draft: RouteDraft,
  scope: RouteCommandScope,
  preview: Record<string, [number, number]> = {},
): RouteGraphDef | null {
  const source = documentAt(draft, scope)?.machine;

  if (!source) {
    return null;
  }

  const bootstrap = scope.kind === 'bootstrap';
  const machine: RouteMachine = {
    entry: source.entry ?? undefined,
    loop: bootstrap ? undefined : source.loop,
    sequence: {
      main: (bootstrap ? source.sequence.bootstrap : source.sequence.main) ?? [],
      tail: bootstrap ? [] : source.sequence.tail ?? [],
    },
    nodes: source.nodes,
  };

  return buildRouteGraph(machine, scope.kind === 'route' ? scope.routeId : 'bootstrap', {
    workspaceMode: 'shared',
    outcomeLabels: bootstrap ? 'minimal' : 'all',
    routeChoices: bootstrap,
    nodeIds: true,
    positions: { ...readNodePositions(draft, scope), ...preview },
  });
}

/**
 * Добавляет один этап в указанной точке и возвращает цельный снимок для истории.
 * Ошибка места, инструкции или перехода оставляет исходный черновик.
 */
export function addNodeAtPoint(
  draft: RouteDraft,
  scope: RouteCommandScope,
  point: NodeCanvasPoint,
  stage: StageInput,
  capabilities: RouteEditorInfo['capabilities'],
  anchorId?: string,
): RouteCommandResult {
  if (scope.kind !== 'route') {
    return unchanged(draft, 'scope_unsupported', t('core.routeRazvedkaDobavlyaetsyaSpiskom'));
  }
  if (!Number.isFinite(point.x) || !Number.isFinite(point.y)
    || point.x < 0 || point.y < 0 || point.x > 100000 || point.y > 100000) {
    return unchanged(draft, 'position_invalid', t('core.routeNedopustimayaTochkaShemy'));
  }

  const bundle = draft.routes[scope.routeId];

  if (!bundle) {
    return unchanged(draft, 'route_missing', t('core.stageWizardReason_route_missing'));
  }

  const prepared = prepareNewStage(stage, capabilities);

  if ('code' in prepared) {
    return unchanged(draft, prepared.code, prepared.message);
  }

  const empty = bundle.route.nodes.length === 0;
  const graph = !anchorId && !empty ? canvasGraph(draft, scope) : null;
  const afterId = anchorId ?? (graph ? leftCanvasNeighbour(graph, point) : null);

  if (!empty && !afterId) {
    return unchanged(draft, 'left_neighbor_missing', t('core.routeNetEtapaSleva'));
  }

  const inserted = insertStageAfter(draft, scope, afterId, prepared, stage);

  if (inserted.issues.length) {
    return inserted;
  }

  const placed = moveNodePosition(inserted.draft, scope, prepared.id, point);

  if (placed.issues.length && placed.issues[0]?.code !== 'position_same') {
    return {
      draft,
      issues: placed.issues,
      createdNodeIds: [],
    };
  }

  return { ...inserted, draft: placed.draft };
}
