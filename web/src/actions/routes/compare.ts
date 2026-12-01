import { failureText } from '../../shared/apiClient.ts';
import { useRoutesStore } from '../../stores/routes.ts';
import { runtimeOf } from './routesRuntime.ts';
import { saveDraft } from './save.ts';
import { localeTranslator } from '../../../../shared/i18n/catalogs.ts';
import { uiLocalePort } from '../../shared/uiLocalePort.ts';

const translateUi = localeTranslator(uiLocalePort);


/**
 * Получает разницу черновика с текущим опубликованным каталогом.
 * Сравнение относится к сохранённой ревизии, а не к незаписанному вводу.
 */
export async function compareDraft(): Promise<boolean> {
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
    const report = await runtime.api.compareDraft(opened.profile, opened.draftId);

    if (identity !== runtime.openRequest || generation !== store.editGeneration
      || store.opened?.draftId !== opened.draftId || store.opened.profile !== opened.profile
      || report.draftId !== opened.draftId || report.draftRevision !== baseline.revision) {
      return false;
    }

    store.compareReport = structuredClone(report);
    store.compareGeneration = generation;

    return true;
  } catch (error) {
    if (identity === runtime.openRequest) {
      store.error = failureText(error, translateUi('core.compareCouldNotCompareTheDraftWithThe'));
    }

    return false;
  }
}
