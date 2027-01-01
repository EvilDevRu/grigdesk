import { randomUUID } from 'node:crypto';
import { routePathArgs, runRouteEngine } from './factoryRouteCli.ts';
import type { RouteConfig, RouteFailure } from './factoryRouteCli.ts';
import {
  decodeStageRunnerApply, decodeStageRunnerIdentity, decodeStageRunnerOptions, stageRunnerSelectionError,
} from '../../../shared/pipeline/stageRunnerSettings.ts';
import type {
  StageRunnerApply, StageRunnerIdentity, StageRunnerOptions,
} from '../../../shared/pipeline/stageRunnerSettings.ts';

const PROVIDER_RE = /^[a-z][a-z0-9_-]*$/;
const catalogLifetimeMs = 60_000;
const catalogLimit = 16;

export class RunnerControlInputError extends Error {}

export class StageRunnerCommandError extends Error {
  readonly code: number;

  readonly timedOut: boolean;

  readonly failure: RouteFailure | null;

  constructor(code: number, message: string, timedOut = false, failure: RouteFailure | null = null) {
    super(message);
    this.code = code;
    this.timedOut = timedOut;
    this.failure = failure;
  }
}

export interface RunnerControlResult {
  ok: boolean;
  output: string;
}

/**
 * Убирает поля скорости из ответа для клиента с прежней закрытой схемой.
 * Авторитетный каталог и selection остаются доступны для проверок внутри сервера.
 */
export function legacyStageRunnerOptions(options: StageRunnerOptions): StageRunnerOptions {
  const { speed: _selection, ...selection } = options.selection;
  const { speed: _sources, ...sources } = options.sources;
  const { speed: _effective, speedIssue: _effectiveIssue, ...effective } = options.effective;
  let inherited: StageRunnerOptions['inherited'];
  let actual: StageRunnerOptions['actual'] = null;

  if (options.inherited) {
    const { speed: _speed, speedIssue: _issue, ...rest } = options.inherited;

    inherited = rest;
  }

  if (options.actual) {
    const { speed: _speed, speedWarning: _warning, ...rest } = options.actual;

    actual = rest;
  }

  return {
    ...options,
    selection,
    sources,
    effective,
    actual,
    models: options.models.map(({ speedModes: _speed, ...model }) => model),
    ...(inherited ? { inherited } : {}),
  };
}

export class FactoryRunnerControl {
  readonly routeConfig: RouteConfig;

  private readonly catalogs = new Map<string, {
    expires: number;
    view: StageRunnerOptions;
  }>();

  constructor(routeConfig: RouteConfig) {
    this.routeConfig = routeConfig;
  }

  private catalogKey(id: StageRunnerIdentity, provider: string, speedWire: boolean) {
    return JSON.stringify([id.task, id.profile, id.attempt, id.node, id.stage, provider, speedWire]);
  }

  /**
   * Оставляем только последние полные ответы для предварительной проверки записи.
   * При просмотре другого исполнителя selection всё ещё указывает на сохранённого.
   */
  private rememberCatalog(view: StageRunnerOptions, provider: string, speedWire: boolean) {
    const key = this.catalogKey(view.identity, provider, speedWire);

    this.catalogs.delete(key);

    if (view.models.length && view.catalogRevision) {
      const oldest = this.catalogs.keys().next();

      if (this.catalogs.size >= catalogLimit && !oldest.done) {
        this.catalogs.delete(oldest.value);
      }

      this.catalogs.set(key, {
        expires: Date.now() + catalogLifetimeMs,
        view,
      });
    }

    return view;
  }

  /**
   * Снимок годится на одну попытку с теми же версиями и запуском. Он никогда
   * не заменяет чтение для окна или проверку живого каталога самим apply.
   */
  private takeCatalog(payload: StageRunnerApply, speedWire: boolean) {
    const key = this.catalogKey(payload.identity, payload.selection.parametersFor, speedWire);
    const saved = this.catalogs.get(key);

    if (!saved) {
      return;
    }

    this.catalogs.delete(key);

    const { view, expires } = saved;

    if (Date.now() < expires && view.revision === payload.expectedRevision
      && view.catalogRevision === payload.catalogRevision
      && view.actual?.run.id === payload.expectedRun?.id
      && view.actual?.run.epoch === payload.expectedRun?.epoch) {
      return view;
    }
  }

  /**
   * Настройки запускаются с полным контекстом попытки и проверкой выбранного поколения.
   * Журнал изменяет только Go-движок.
   */
  async settingsCommand(
    operation: 'options' | 'apply' | 'show', identity: StageRunnerIdentity, extra: string[] = [],
    speedWire = false,
  ): Promise<StageRunnerOptions> {
    identity = decodeStageRunnerIdentity(identity);

    const args = [identity.task, 'runner', 'settings', operation,
      '--profile', identity.profile, '--attempt', identity.attempt,
      '--node', identity.node, '--stage', identity.stage, ...extra,
      ...(speedWire ? ['--speed-v1', '1'] : []), ...routePathArgs(this.routeConfig)];
    const result = await runRouteEngine(this.routeConfig, args);

    if (!result.ok) {
      throw new StageRunnerCommandError(result.code, result.stderr || result.message, result.timedOut, result.failure);
    }

    return decodeStageRunnerOptions(JSON.parse(result.stdout));
  }

  /**
   * Без provider читается сохранённый выбор точного узла, независимо от graph primary.
   * Явный provider открывает его каталог без нормализации недопустимых символов.
   */
  async settingsOptions({ identity, provider, speedWire = false }: {
    identity: StageRunnerIdentity;
    provider?: string;
    speedWire?: boolean;
  }): Promise<StageRunnerOptions> {
    if (provider !== undefined && !PROVIDER_RE.test(provider)) {
      throw new RunnerControlInputError('Некорректный исполнитель.');
    }

    const view = provider === undefined
      ? await this.settingsCommand('show', identity, [], speedWire)
      : await this.settingsCommand('options', identity, ['--provider', provider], speedWire);

    return this.rememberCatalog(view, provider ?? view.selection.parametersFor, speedWire);
  }

  /**
   * Передаёт целый apply без per-field мутаций; CAS повторно проверяет сам движок.
   * Неопределённый исход команды восстанавливается чтением receipt того же запроса.
   */
  async applySettings(input: StageRunnerApply, speedWire = false): Promise<StageRunnerOptions> {
    const payload = decodeStageRunnerApply(input);
    let options;

    try {
      options = this.takeCatalog(payload, speedWire) ?? await this.settingsOptions({
        identity: payload.identity,
        provider: payload.selection.parametersFor,
        speedWire,
      });
    } catch (error) {
      const current = await this.settingsCommand('show', payload.identity, [], speedWire);

      if (current.receipt?.requestId !== payload.requestId) {
        throw error;
      }

      options = current;
    }

    if (options.receipt?.requestId !== payload.requestId) {
      const invalid = stageRunnerSelectionError(payload.selection, options);

      if (invalid) {
        if (invalid.startsWith('speed_unavailable:') && !Object.hasOwn(payload.selection, 'speed')
          && options.selection.parametersFor === payload.selection.parametersFor && options.selection.speed) {
          throw new StageRunnerCommandError(75,
            'speed_unavailable: Откройте обновлённый редактор скорости или выберите совместимую модель');
        }

        throw new StageRunnerCommandError(75, invalid);
      }
    }

    try {
      const saved = await this.settingsCommand('apply', payload.identity,
        ['--payload', JSON.stringify(payload)], speedWire);

      return this.rememberCatalog(saved, saved.selection.parametersFor, speedWire);
    } catch (error) {
      if (error instanceof StageRunnerCommandError && error.timedOut) {
        const current = await this.settingsCommand('show', payload.identity, [], speedWire);

        if (current.receipt?.requestId === payload.requestId) {
          return current;
        }
      }

      throw error;
    }
  }

  /**
   * Действие без полей модели переносится в exact контракт движка.
   * Пара сохранённой модели остаётся только у того провайдера, которому принадлежит.
   */
  async changeStageProvider(
    identity: StageRunnerIdentity, primary: string | null, mode: StageRunnerApply['mode'], speedWire = false,
  ): Promise<RunnerControlResult> {
    const selected = await this.settingsOptions({
      identity,
      provider: primary ?? undefined,
      speedWire,
    });
    const provider = primary ?? selected.inherited?.primary ?? selected.effective.primary;
    const canReuseCatalog = primary !== null
      || (selected.selection.parametersFor === provider && selected.models.length > 0);
    const options = canReuseCatalog ? selected : await this.settingsOptions({
      identity,
      provider,
      speedWire,
    });
    const own = options.selection.parametersFor === provider;

    if (mode === 'restart' && !options.actual) {
      throw new StageRunnerCommandError(75, 'identity_conflict: этап уже завершил запуск');
    }

    const result = await this.applySettings({
      identity,
      mode,
      expectedRevision: options.revision,
      expectedRun: options.actual?.run ?? null,
      catalogRevision: options.catalogRevision,
      requestId: randomUUID(),
      selection: {
        primary,
        parametersFor: provider,
        model: own ? options.selection.model : null,
        effort: own ? options.selection.effort : null,
      },
    }, speedWire);

    return {
      ok: true,
      output: JSON.stringify(legacyStageRunnerOptions(result)),
    };
  }
}
