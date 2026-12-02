import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

import type { RouteDraft, RouteDraftContent, RoutePublication }
  from '../../../../shared/pipeline/routesEditorContracts.ts';
import { listProjects } from '../../lib/profiles.ts';
import type { FactoryCommands } from '../../lib/factoryRuntime.ts';
import type { ProjectsPrefsPort } from '../../lib/profiles.ts';

import { DraftStore, RoutesEditorStoreError } from './draftStore.ts';
import { readRouteAuthoringSnapshot } from './authoringSnapshot.ts';
import { readEditorCapabilities } from './editorCapabilities.ts';
import { assertProfileId } from './schema.ts';
import { RoutesStore } from './store.ts';
import { RoutesPublicationCoordinator } from './publicationCoordinator.ts';
import type { EditorPublishInput } from './publicationCoordinator.ts';
import { buildProfileScriptCatalog } from './api.ts';

export interface RoutesEditorServiceOptions {
  routesStore: RoutesStore;
  draftStore: DraftStore;
  profilesDir: string;
  prefs: ProjectsPrefsPort;
  runtime?: FactoryCommands;
}

export class RoutesEditorService {
  readonly routesStore: RoutesStore;

  readonly draftStore: DraftStore;

  readonly profilesDir: string;

  readonly prefs: ProjectsPrefsPort;

  readonly publication: RoutesPublicationCoordinator;

  readonly runtime?: FactoryCommands;

  constructor({ routesStore, draftStore, profilesDir, prefs, runtime }: RoutesEditorServiceOptions) {
    this.routesStore = routesStore;
    this.draftStore = draftStore;
    this.profilesDir = profilesDir;
    this.prefs = prefs;
    this.runtime = runtime;
    this.publication = new RoutesPublicationCoordinator(routesStore, draftStore, profilesDir, runtime);
  }

  /**
   * Проверяет существование проекта в общем реестре фабрики и GrigDesk.
   * Чтение маршрутов не создаёт паспорт или каталог профиля.
   */
  async ensureProject(profile: string): Promise<void> {
    try {
      assertProfileId(profile);
    } catch {
      throw new RoutesEditorStoreError('routes_bad_request', 'Недопустимый профиль');
    }

    const projects = await listProjects({ profilesDir: this.profilesDir }, this.prefs, 'all');

    if (!projects.includes(profile)) {
      throw new RoutesEditorStoreError('routes_project_not_found', 'Проект не найден');
    }
  }

  /**
   * Отдаёт декларативные возможности профиля без исполнения его shell.
   * Источник управления и текущий каталог дополняются в D2.
   */
  async info(profile: string) {
    await this.ensureProject(profile);

    const snapshot = await readEditorCapabilities(profile, {
      profilesDir: this.profilesDir, runtime: this.runtime,
    });
    const current = await this.routesStore.readCurrent(profile);
    const source = await this.publication.source(profile);
    return {
      profile,
      source,
      currentCatalogHash: current?.catalogHash ?? null,
      capabilitiesHash: snapshot.capabilitiesHash,
      capabilities: snapshot.capabilities,
      issues: snapshot.issues,
    };
  }

  /** Изменение writer-а сверяет обе версии под общим замком профиля. */
  async switchSource(profile: string, options: {
    mode: 'profile-script' | 'editor';
    expectedSourceRevision: number;
    expectedCatalogHash: string | null;
  }) {
    await this.ensureProject(profile);
    await this.publication.switchSource(profile, options);
    return this.info(profile);
  }

  async publish(profile: string, input: EditorPublishInput,
    onCommitted?: (receipt: RoutePublication) => void) {
    await this.ensureProject(profile);

    return this.publication.publish(profile, input, {
      onCommitted,
      ...(input.sourceMode === 'profile-script' ? {
        scriptHash: () => this.compileProfileScript(profile),
      } : {}),
    });
  }

  /**
   * Загружает полную точную ревизию: исходником являются immutable route bundles,
   * а не просмотровая проекция графа.
   */
  async fromCatalog(profile: string, catalogHash: string): Promise<RouteDraftContent> {
    return readRouteAuthoringSnapshot(this.routesStore, profile, catalogHash);
  }

  /**
   * Собирает файловый профиль в отдельном хранилище и возвращает хеш каталога.
   * Временные бандлы удаляются при любом исходе, live current скрипту не передаётся.
   */
  async compileProfileScript(profile: string) {
    const directory = await mkdtemp(path.join(os.tmpdir(), 'grigdesk-route-profile-'));

    try {
      const routesStore = new RoutesStore({ baseDir: directory });

      return await buildProfileScriptCatalog(profile, this.profilesDir, routesStore);
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  }

  /**
   * Создаёт полный черновик из одного из четырёх закрытых источников.
   * Профильный агент продолжает текущий документ даже при параллельном запросе.
   */
  async create(profile: string, body: Record<string, unknown>, reuseOpen = false): Promise<RouteDraft> {
    await this.ensureProject(profile);
    const { kind, title } = body;
    if (typeof title !== 'string') {
      throw new RoutesEditorStoreError('routes_bad_request', 'Нужно название черновика');
    }

    if (kind === 'empty') {
      return this.draftStore.create(profile, {
        reuseOpen,
        title,
        baseCatalogHash: null,
        baseSourceRevision: 0,
        document: {
          routes: {},
          bootstrap: {
            schema: 2,
            kind: 'bootstrap',
            profile,
            id: 'scout',
            entry: null,
            sequence: { bootstrap: [] },
            nodes: [],
            escalation: [],
          },
          bootstrapPrompts: {},
          presentation: {},
          provenance: {},
        },
      });
    }
    if (kind === 'catalog') {
      if (typeof body.catalogHash !== 'string') {
        throw new RoutesEditorStoreError('routes_bad_request', 'Нужен catalogHash');
      }

      return this.draftStore.create(profile, {
        reuseOpen,
        title,
        baseCatalogHash: body.catalogHash,
        baseSourceRevision: 0,
        document: await this.fromCatalog(profile, body.catalogHash),
      });
    }
    if (kind === 'draft') {
      if (typeof body.draftId !== 'string') {
        throw new RoutesEditorStoreError('routes_bad_request', 'Нужен draftId');
      }
      const source = await this.draftStore.read(profile, body.draftId);

      return this.draftStore.create(profile, {
        reuseOpen,
        title,
        baseCatalogHash: source.baseCatalogHash,
        baseSourceRevision: source.baseSourceRevision,
        document: {
          routes: source.routes,
          bootstrap: source.bootstrap,
          bootstrapPrompts: source.bootstrapPrompts,
          presentation: source.presentation,
          provenance: source.provenance,
        },
      });
    }
    if (kind === 'document') {
      if (body.baseCatalogHash !== null && typeof body.baseCatalogHash !== 'string') {
        throw new RoutesEditorStoreError('routes_bad_request', 'Недопустимый baseCatalogHash');
      }
      if (!Number.isInteger(body.baseSourceRevision) || Number(body.baseSourceRevision) < 0) {
        throw new RoutesEditorStoreError('routes_bad_request', 'Недопустимая baseSourceRevision');
      }
      if (body.baseCatalogHash !== null) {
        await this.routesStore.readCatalog(profile, body.baseCatalogHash as string);
      }

      return this.draftStore.create(profile, {
        reuseOpen,
        title,
        baseCatalogHash: body.baseCatalogHash as string | null,
        baseSourceRevision: body.baseSourceRevision as number,
        document: body.document as RouteDraftContent,
      });
    }
    throw new RoutesEditorStoreError('routes_bad_request', 'Неизвестный способ создания');
  }
}
