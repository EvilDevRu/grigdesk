import { failureText } from '../../shared/apiClient.ts';
import { useRoutesStore } from '../../stores/routes.ts';
import { runtimeOf } from './routesRuntime.ts';
import { saveDraft } from './save.ts';
import { localeTranslator } from '../../../../shared/i18n/catalogs.ts';
import { uiLocalePort } from '../../shared/uiLocalePort.ts';

const translateUi = localeTranslator(uiLocalePort);


/**
 * Проверяет сохранённую ревизию черновика перед публикацией.
 * Результат проверки не применяется после новых локальных изменений.
 */
export async function validateDraft(): Promise<boolean> {
  const store = useRoutesStore();
  const runtime = runtimeOf(store);
  const opened = store.opened;
  const identity = runtime.openRequest;
  const generation = store.editGeneration;

  if (store.dirty) {
    await saveDraft();
  }

  const baseline = store.serverSnapshot;

  if (!opened?.draftId || !baseline || store.dirty || store.conflict || store.jsonBuffer?.dirty
    || identity !== runtime.openRequest || generation !== store.editGeneration) {
    return false;
  }

  try {
    const report = await runtime.api.validateDraft(opened.profile, opened.draftId);

    if (identity !== runtime.openRequest || store.editGeneration !== generation
      || store.opened?.draftId !== opened.draftId || store.opened.profile !== opened.profile
      || report.draftId !== opened.draftId || report.draftRevision !== baseline.revision) {
      return false;
    }

    store.validationIssues = report.issues;
    store.validatedRevision = report.draftRevision;
    store.validatedGeneration = generation;
    store.validatedCapabilitiesHash = report.capabilitiesHash;

    return true;
  } catch (error) {
    if (identity === runtime.openRequest) {
      store.saveError = failureText(error, translateUi('core.validateCouldNotValidateTheDraft'));
    }

    return false;
  }
}
