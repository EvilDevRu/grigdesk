import { messageLabels } from '../../../shared/i18n/catalogs.ts';

import { uiLocalePort } from './uiLocalePort.ts';

export const chatSpeedLabels = messageLabels({
  standard: 'core.chatSpeedStandard',
  fast: 'core.chatSpeedFast',
  ultrafast: 'core.chatSpeedUltrafast',
}, uiLocalePort);
