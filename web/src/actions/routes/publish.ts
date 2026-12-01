import { failureText } from '../../shared/apiClient.ts';
import { useRoutesStore } from '../../stores/routes.ts';
import { runtimeOf } from './routesRuntime.ts';
import { localeTranslator } from '../../../../shared/i18n/catalogs.ts';
import { uiLocalePort } from '../../shared/uiLocalePort.ts';
import { compareDraft } from './compare.ts';
import { validateDraft } from './validate.ts';

const translateUi = localeTranslator(uiLocalePort);

/**
 * Готовит подтверждение только для того черновика и поколения, с которых началась проверка.
 * При ошибках оставляет адресные замечания в store для панели проблем.
 */
export async function requestPublish(): Promise<boolean> {
  const store = useRoutesStore();
  const runtime = runtimeOf(store);
  const opened = store.opened;
  const identity = runtime.openRequest;
  const generation = store.editGeneration;

  if (!opened?.draftId || opened.readOnly || store.loading || store.conflict || store.pendingOperationId
    || store.jsonBuffer?.dirty) {
    return false;
  }

  const isCurrent = () => identity === runtime.openRequest && generation === store.editGeneration
    && store.opened?.draftId === opened.draftId && store.opened?.profile === opened.profile;

  store.validatedGeneration = null;
  store.compareGeneration = null;
  store.compareReport = null;
  store.publishDialogOpen = false;

  if (!await validateDraft() || !isCurrent() || !store.canPublish) {
    return false;
  }

  if (!await compareDraft() || !isCurrent()) {
    return false;
  }
  if (!store.canConfirmPublish) {
    store.saveError = translateUi('core.routePublishCompareChanged');
  }

  store.publishDialogOpen = store.canConfirmPublish;

  return store.publishDialogOpen;
}

function uncertain(error: unknown): boolean {
  const name = (error as { name?: unknown } | null)?.name;

  return name === 'TimeoutError' || name === 'AbortError' || name === 'TypeError';
}

/**
 * Создаёт устойчивый ключ операции для пары профиль и черновик.
 * Идентификатор операции сохраняется для выяснения исхода после потери ответа.
 */
export function publicationDraftKey(profile: string, draftId: string): string {
  return JSON.stringify([profile, draftId]);
}

/**
 * Выясняет фактический исход публикации по её идентификатору.
 * Идентификатор операции сохраняется для выяснения исхода после потери ответа.
 */
export async function checkPublicationOutcome(): Promise<void> {
  const store = useRoutesStore();
  const opened = store.opened;
  const operationId = store.pendingOperationId;

  if (!opened?.draftId || !operationId) {
    return;
  }

  const key = publicationDraftKey(opened.profile, opened.draftId);

  if (store.pendingOperations[key] !== operationId) {
    return;
  }

  const runtime = runtimeOf(store);
  const identity = runtime.openRequest;

  try {
    const receipt = await runtime.api.publicationStatus(opened.profile, operationId);

    if (identity !== runtime.openRequest || store.opened?.draftId !== opened.draftId
      || store.pendingOperationId !== operationId) {
      return;
    }

    store.receipt = receipt;
    store.pendingOperationId = null;
    delete store.pendingOperations[key];
    store.publicationOutcome = receipt.state;
    store.publicationError = receipt.state === 'committed'
      ? ''
      : translateUi('core.publishPublicationWasNotCompleted');

    if (receipt.state === 'committed') {
      store.opened = { ...opened, readOnly: true };
    }
  } catch (error) {
    if (identity !== runtime.openRequest || store.opened?.draftId !== opened.draftId) {
      return;
    }

    store.publicationOutcome = 'unknown';
    store.publicationError = translateUi('core.loadDraftThePublicationOutcomeIsStillUnknownCheck');
  }
}

/**
 * Публикует только предварительно сравнённую и сохранённую ревизию.
 * Идентификатор операции сохраняется для выяснения исхода после потери ответа.
 */
export async function publishComparedDraft(comment = ''): Promise<void> {
  const store = useRoutesStore();
  const runtime = runtimeOf(store);

  if (runtime.publishPromise) {
    return runtime.publishPromise;
  }

  const opened = store.opened;
  const draft = store.serverSnapshot;
  const report = store.compareReport;

  if (!opened?.draftId || !draft || !report || !store.canConfirmPublish) {
    return;
  }

  const publicationComment = comment.trim();

  if (new TextEncoder().encode(publicationComment).length > 2000) {
    store.publicationError = translateUi('core.publishThePublicationCommentIsTooLongMaximum');

    return;
  }

  const key = publicationDraftKey(opened.profile, opened.draftId);
  const operationId = store.pendingOperations[key] ?? runtime.operationId();
  const identity = runtime.openRequest;

  store.pendingOperationId = operationId;
  store.pendingOperations[key] = operationId;
  store.publicationError = '';
  store.publicationOutcome = 'pending';

  let request!: Promise<void>;

  request = (async () => {
    try {
      const receipt = await runtime.api.publishDraft(opened.profile, opened.draftId!, {
        expectedRevision: report.draftRevision,
        expectedCatalogHash: report.currentCatalogHash,
        expectedSourceRevision: report.sourceRevision,
        operationId,
        ...(publicationComment ? { comment: publicationComment } : {}),
      });

      if (identity !== runtime.openRequest || store.opened?.draftId !== opened.draftId) {
        return;
      }

      store.receipt = receipt;
      store.pendingOperationId = null;
      delete store.pendingOperations[key];
      store.publicationOutcome = receipt.state;

      if (receipt.state === 'committed') {
        store.opened = { ...opened, readOnly: true };
      } else {
        store.publicationError = translateUi('core.publishPublicationWasNotCompleted');
      }
    } catch (error) {
      if (identity === runtime.openRequest) {
        if (uncertain(error)) {
          await checkPublicationOutcome();
        } else {
          store.publicationError = failureText(error, translateUi('core.publishPublicationWasNotCompleted'));
          store.pendingOperationId = null;
          delete store.pendingOperations[key];

          if ((error as { status?: unknown } | null)?.status === 409) {
            store.publicationOutcome = 'conflict';
            store.compareGeneration = null;
          } else {
            store.publicationOutcome = 'idle';
          }
        }
      }
    } finally {
      if (runtime.publishPromise === request) {
        runtime.publishPromise = null;
      }
    }
  })();
  runtime.publishPromise = request;
  await request;
}
