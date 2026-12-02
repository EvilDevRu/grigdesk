import { computed, ref, watch } from 'vue';
import type { Ref } from 'vue';

import { isRecord } from '../../../../shared/lib/objects.ts';
import { parseRouteEditorIssue } from '../../../../shared/pipeline/routesEditorContracts.ts';
import type {
  RouteCompareReport, RouteDraft, RouteDraftValidationReport, RouteEditorIssue,
  RouteEditorInfo, RoutePublication,
} from '../../../../shared/pipeline/routesEditorContracts.ts';
import { ApiError, failureText } from '../../shared/apiClient.ts';
import { routesApi } from '../../shared/routesApi.ts';
import { t } from '../../ui';

const operationKey = (profile: string) => `grigdesk:routes:publication:${profile}`;

/**
 * Связывает одну проверенную ревизию с действием сохранения. Сравнение используется для чтения.
 * Квитанция проверяется независимо от черновика, даже если публикация уже закрыла его.
 */
export function useRoutePublication(profile: Ref<string>, draft: Ref<RouteDraft | null>,
  current: Ref<string | null>, onCommitted: () => void) {
  const validation = ref<RouteDraftValidationReport | null>(null);
  const editor = ref<RouteEditorInfo | null>(null);
  const summary = ref<RouteCompareReport | null>(null);
  const rejected = ref<RouteEditorIssue[]>([]);
  const notice = ref('');
  const noticeError = ref(false);
  const operationId = ref('');
  const saving = ref(false);
  let generation = 0;
  const issues = computed(() => [...(validation.value?.issues ?? []), ...rejected.value]);
  const canSave = computed(() => Boolean(draft.value?.state === 'editing' && editor.value
    && editor.value.profile === profile.value && editor.value.currentCatalogHash === current.value
    && validation.value?.draftId === draft.value.id && validation.value.draftRevision === draft.value.revision
    && validation.value.capabilitiesHash
    && validation.value.capabilitiesHash === editor.value.capabilitiesHash
    && !issues.value.some((issue) => issue.severity === 'error')
    && !operationId.value && !saving.value));

  watch(profile, (id) => {
    generation += 1;
    validation.value = null;
    editor.value = null;
    summary.value = null;
    rejected.value = [];
    notice.value = '';
    saving.value = false;
    operationId.value = window.sessionStorage.getItem(operationKey(id)) || '';
  }, { flush: 'sync' });

  /**
   * Держит отчёт только для показанной ревизии. Сбой сравнения оставляет проверку доступной.
   * Переход проекта отменяет право старого запроса обновить сводку или проблемы.
   */
  async function inspectDraft(): Promise<void> {
    const request = ++generation;
    const opened = draft.value;

    validation.value = null;
    summary.value = null;
    rejected.value = [];

    if (opened?.state !== 'editing') {
      return;
    }

    const [source, report, comparison] = await Promise.allSettled([
      routesApi.editor(opened.profile),
      routesApi.validateDraft(opened.profile, opened.id, opened.revision),
      routesApi.compareDraft(opened.profile, opened.id),
    ]);

    if (generation !== request) {
      return;
    }
    if (source.status === 'fulfilled') {
      editor.value = source.value;
    }
    if (report.status === 'fulfilled') {
      validation.value = report.value;
    } else {
      notice.value = failureText(report.reason);
      noticeError.value = true;
    }
    if (comparison.status === 'fulfilled' && comparison.value.draftRevision === opened.revision) {
      summary.value = comparison.value;
    }
  }

  /**
   * Завершает операцию по сохранённой квитанции и обновляет каталог после commit.
   * Переключённый профиль получит результат при следующем открытии по ключу операции.
   */
  function acceptReceipt(id: string, receipt: RoutePublication): void {
    window.sessionStorage.removeItem(operationKey(id));

    if (profile.value === id) {
      operationId.value = '';
      noticeError.value = receipt.state !== 'committed';
      notice.value = noticeError.value
        ? t('core.publishPublicationWasNotCompleted') : t('core.routeOpublikovan');

      if (receipt.state === 'committed') {
        onCommitted();
      }
    }
  }

  /**
   * Читает результат операции без повторной записи. До получения квитанции ключ сохраняется.
   * Повторная проверка возможна и после перезагрузки страницы.
   */
  async function checkPublication(): Promise<void> {
    const id = profile.value;
    const operation = operationId.value;

    if (!id || !operation || saving.value) {
      return;
    }

    saving.value = true;

    try {
      acceptReceipt(id, await routesApi.publicationStatus(id, operation));
    } catch {
      if (profile.value === id) {
        notice.value = t('core.loadDraftThePublicationOutcomeIsStillUnknownCheck');
        noticeError.value = true;
      }
    } finally {
      if (profile.value === id) {
        saving.value = false;
      }
    }
  }

  /**
   * После клика сверяет отчёт и отправляет единственную мутацию с ожиданиями CAS.
   * При сетевом обрыве пользователь может прочитать квитанцию по заранее записанному UUID.
   */
  async function publish(): Promise<void> {
    const source = editor.value;
    const opened = draft.value;

    if (!canSave.value || !source || !opened) {
      return;
    }

    const id = opened.profile;

    saving.value = true;
    notice.value = '';

    try {
      const report = await routesApi.validateDraft(id, opened.id, opened.revision);

      if (profile.value !== id || draft.value?.id !== opened.id || draft.value.revision !== opened.revision) {
        return;
      }

      validation.value = report;

      if (!report.capabilitiesHash || report.issues.some((issue) => issue.severity === 'error')) {
        return;
      }

      const operation = crypto.randomUUID();

      window.sessionStorage.setItem(operationKey(id), operation);
      operationId.value = operation;

      const receipt = await routesApi.publishDraft(id, opened.id, {
        expectedRevision: opened.revision,
        expectedCatalogHash: source.currentCatalogHash,
        expectedSourceRevision: source.source.revision,
        operationId: operation,
        ...(source.source.mode === 'profile-script' ? { sourceMode: 'profile-script' } : {}),
      });

      acceptReceipt(id, receipt);
    } catch (failure) {
      if (failure instanceof ApiError && failure.status < 500) {
        window.sessionStorage.removeItem(operationKey(id));
      }
      if (profile.value === id) {
        if (failure instanceof ApiError && failure.status < 500) {
          operationId.value = '';

          const details = isRecord(failure.data) ? failure.data.issues : null;

          rejected.value = Array.isArray(details) ? details.flatMap((issue) => {
            try {
              return [parseRouteEditorIssue(issue)];
            } catch {
              return [];
            }
          }) : [];
        }

        notice.value = failureText(failure);
        noticeError.value = true;
      }
    } finally {
      if (profile.value === id) {
        saving.value = false;
      }
    }
  }

  return {
    summary,
    issues,
    canSave,
    notice,
    noticeError,
    operationId,
    saving,
    checkPublication,
    publish,
    inspectDraft,
  };
}
