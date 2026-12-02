import { failureText } from '../../shared/apiClient.ts';
import { useRoutesStore } from '../../stores/routes.ts';
import { runtimeOf } from './routesRuntime.ts';
import { localeTranslator } from '../../../../shared/i18n/catalogs.ts';
import { uiLocalePort } from '../../shared/uiLocalePort.ts';

const translateUi = localeTranslator(uiLocalePort);


export interface RoutePromptPreviewRequest {
  scope: 'route' | 'bootstrap';
  routeId: string | null;
  nodeId: string;
  context: Record<string, unknown>;
}

/**
 * Запрашивает итоговый текст промпта для выбранного узла и контекста.
 * Preview относится к выбранному снимку и не запускает ИИ либо профильные команды.
 */
export async function previewRoutePrompt(request: RoutePromptPreviewRequest): Promise<void> {
  const store = useRoutesStore();
  const opened = store.opened;
  const snapshot = store.serverSnapshot;

  const id = opened?.draftId ?? opened?.catalogHash;

  if (!opened || !id || !snapshot || store.promptPreviewBusy) {
    return;
  }

  const runtime = runtimeOf(store);

  store.promptPreviewBusy = true;
  store.promptPreviewError = '';
  store.promptPreview = null;

  try {
    const result = await runtime.api.previewDraft(opened.profile, id, {
      expectedRevision: snapshot.revision,
      ...request,
    }, Boolean(opened.catalogHash));

    if (store.opened !== opened || result.draftRevision !== snapshot.revision) {
      return;
    }

    store.promptPreview = {
      result,
      nodeId: request.nodeId,
    };
  } catch (error) {
    if (store.opened === opened) {
      store.promptPreviewError = failureText(error, translateUi('core.previewCouldNotShowTheInstructions'));
    }
  } finally {
    if (store.opened === opened) {
      store.promptPreviewBusy = false;
    }
  }
}
