<template>
  <div
    class="settings-provider" data-ui-settings-provider
    :data-provider-page="selected?.id"
    :data-ready="ready"
  >
    <ProviderQuotaPreferences :active="active" class="settings-provider-general" />
    <p v-if="error" role="alert">{{ resolveUiText(error) }}</p>
    <ProviderSettingsLoading v-if="!showCatalog && catalogState === 'loading'"
      :show-quota="false" class="settings-provider-general" />
    <UiInlineMessage v-else-if="!showCatalog" class="settings-provider-general" tone="warning"
      :heading="t('settings.providerRegistryFailure')">
      <p v-if="catalogError">{{ catalogError }}</p>
      <template #actions>
        <UiButton @click="loadCatalog">{{ t('settings.retryLoading') }}</UiButton>
      </template>
    </UiInlineMessage>
    <aside v-else class="settings-provider-sidebar" :aria-label="t('settings.providerSelection')">
      <div class="settings-provider-picker">
        <UiSelect
          :model-value="selected?.id || ''"
          :aria-label="t('settings.selectAProvider')"
          @update:model-value="selectProvider(String($event))"
        >
          <optgroup v-for="group in groups" :key="group.id" :label="group.label">
            <option v-for="entry in group.providers" :key="entry.id" :value="entry.id">
              {{ entry.name }} · {{ entry.availability.label }}
            </option>
          </optgroup>
        </UiSelect>
      </div>
      <div class="settings-provider-list">
        <SettingsSection
          v-for="group in groups"
          :key="group.id"
          :data-executor-type="group.id"
          :heading="group.label"
        >
          <div class="settings-provider-options">
            <UiButton
              v-for="entry in group.providers"
              :key="entry.id"
              :data-select-provider="entry.id"
              :pressed="selected?.id === entry.id"
              data-ui-settings-catalog data-context="provider-entry"
              @click="selectProvider(entry.id)"
            >
              <template #leading><ProviderIcon :provider="entry" :size="20" /></template>
              <span class="ui-settings-catalog-copy">
                <span class="ui-settings-catalog-title">{{ entry.name }}</span>
                <span class="ui-settings-catalog-status"
                  :data-available="entry.availability.available">
                  {{ entry.availability.label }}
                  <span v-if="entry.updateAvailable"> {{ t('settings.updateAvailable') }}</span>
                  <span v-if="dirtyProvider(entry.id)"> {{ t('settings.notApplied') }}</span>
                </span>
              </span>
            </UiButton>
          </div>
        </SettingsSection>
      </div>
      <div class="settings-provider-actions">
        <UiButton
          data-ui-settings-sidebar-action
          :disabled="refreshing"
          @click="refreshRegistry"
        >
          {{ t('settings.recheck') }}
        </UiButton>
        <UiButton
          data-ui-settings-sidebar-action
          :disabled="checking"
          @click="checkUpdates"
        >
          {{ t('settings.checkForUpdates') }}
        </UiButton>
      </div>
    </aside>
    <section v-if="showCatalog" class="settings-provider-editor"
      :aria-label="t('settings.selectedProviderSettings')">
      <template v-if="selected">
        <div class="settings-provider-title">
          <ProviderIcon :provider="selected" :size="22" />
          <h4>{{ selected.name }}</h4>
          <span class="settings-provider-status">
            {{ selected.availability.label }}
          </span>
        </div>
        <UiTabs
          data-ui-settings-tabs
          :model-value="tab"
          :label="t('settings.providerParameters')"
          @update:model-value="selectTab"
        >
          <UiTab
            v-for="item in tabs"
            :key="item.id"
            :value="item.id"
          >
            {{ item.label }}
          </UiTab>
        </UiTabs>
        <UiInlineMessage
          v-if="selected.chatReadiness && (accessDirty || !selected.chatReadiness.available)"
          data-provider-chat-notice
          tone="warning"
          :heading="accessDirty ? t('settings.providerAccessPending') : selected.chatReadiness.label"
        >
          <p v-if="accessDirty">{{ t('settings.providerAccessPendingHint') }}</p>
          <template v-else>
            <p>{{ selected.chatReadiness.message }}</p>
            <p>{{ t('settings.providerChatUnavailableHint') }}</p>
          </template>
          <template #actions>
            <UiButton v-if="accessDirty" data-provider-apply-access
              :disabled="settings.snapshot.applying" @click="settings.apply()">
              {{ t('settings.apply') }}
            </UiButton>
            <UiButton v-else :disabled="refreshing" @click="refreshRegistry">
              {{ t('settings.recheck') }}
            </UiButton>
            <UiButton v-if="!accessDirty && tab !== 'access' && selected.installed !== false"
              @click="selectTab('access')">
              {{ t('settings.providerChatConfigureAccess') }}
            </UiButton>
            <UiButton v-if="!accessDirty && tab !== 'overview'" @click="selectTab('overview')">
              {{ t('settings.overview') }}
            </UiButton>
          </template>
        </UiInlineMessage>
        <AccessProfilePanel v-if="tab === 'access' && selected.accessProfiles?.supported"
          :provider-id="selected.id" />
        <p v-else-if="!ready">{{ t('settings.loading') }}</p>
        <template v-else-if="tab === 'access'">
          <UiButton v-if="selected.browserCredentials" :disabled="accessDirty"
            @click="browserConnectionOpen = true">
            {{ t('settings.browserCredentialsTitle', { provider: selected.browserCredentials.name }) }}
          </UiButton>
          <ProviderBrowserConnection v-if="browserConnectionOpen && selected.browserCredentials"
            :key="selected.id"
            :provider-id="selected.id"
            :capability="selected.browserCredentials"
            @saved="browserConnected(selected.id)"
            @close="browserConnectionOpen = false"
          />
          <SettingsScope>{{ t('settings.keysAndAccessModeChangeAfterApply') }}</SettingsScope>
          <div v-for="field in visibleCredentials" :key="field.env">
            <SettingsField :address="fieldAddress('credentials', field.env)">
              <template v-if="field.kind === 'secret'">
                <UiPasswordInput
                  :model-value="credentialText(field.env)"
                  autocomplete="new-password"
                  :aria-label="field.label"
                  :placeholder="credentialPlaceholder(field)"
                  @update:model-value="editCredential(field.env, $event)"
                />
                <p v-if="field.set && field.inFile === false">{{ t('settings.theKeyIsConfiguredOutsideTheService') }}</p>
                <UiButton data-context="workspace-form-wrap"
                  v-if="field.inFile === true"
                  data-delete-key
                  @click="deleteKey(field)"
                >
                  {{ t('settings.removeKey') }}
                </UiButton>
                <p v-if="secretRemoval(field.env)">{{ t('settings.theKeyWillBeRemovedAfterApply') }}</p>
              </template>
              <UiSegmentedControl
                v-else-if="(field.options?.length ?? 0) <= 4 && !field.options?.some((option) => option.group)"
                :model-value="credentialText(field.env)"
                :options="field.options"
                :label="field.label"
                @update:model-value="editCredential(field.env, $event)"
              />
              <UiSelect
                v-else
                :model-value="credentialText(field.env)"
                :aria-label="field.label"
                :group-navigation="field.options?.some((option) => option.group)"
                @update:model-value="editCredential(field.env, $event)"
              >
                <template v-for="group in credentialOptionGroups(field)" :key="group.key">
                  <optgroup v-if="group.label" :label="group.label" :data-group-key="group.id">
                    <option v-for="option in group.options" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </optgroup>
                  <template v-else>
                    <option v-for="option in group.options" :key="option.value" :value="option.value">
                      {{ option.label }}
                    </option>
                  </template>
                </template>
                <template #value="{ option, value }">
                  {{ option?.groupLabel
                    ? `${option.groupLabel} — ${option.label}`
                    : option?.label ?? (value || t('core.select')) }}
                </template>
              </UiSelect>
              <p v-if="field.kind === 'choice'">
                {{ field.options?.find((item) => item.value === credentialText(field.env))?.hint }}
              </p>
            </SettingsField>
          </div>
          <div v-for="field in hiddenCredentialDrafts" :key="field.env">
            <SettingsField :address="fieldAddress('credentials', field.env)">
              <p>{{ t('settings.theFieldIsHiddenByTheSelected') }}</p>
              <UiButton data-context="workspace-form-wrap" @click="settings.discardField(credentialsId, field.env)">{{ t('settings.discardEdit') }}</UiButton>
            </SettingsField>
          </div>
          <p v-if="!selected.credentials?.length">{{ t('settings.thisProviderHasNoEditableAccessKeys') }}</p>
        </template>
        <template v-else-if="ready && tab === 'parameters'">
          <SettingsScope :scope="t('settings.forFutureRuns')" />
          <SettingsField
            v-for="field in selected.settings ?? []"
            :key="field.id"
            :address="fieldAddress('settings', field.id)"
            :data-ordinary="field.id"
          >
            <UiSwitch
              v-if="field.kind === 'toggle'"
              :model-value="ordinaryValue(field.id) === true"
              :disabled="field.disabled || confirming === field.id"
              :aria-label="field.label"
              @update:model-value="editOrdinary(field, $event)"
            />
            <UiInput
              v-else-if="field.kind === 'text'"
              :model-value="String(ordinaryValue(field.id) ?? '')"
              :disabled="field.disabled"
              :aria-label="field.label"
              @update:model-value="editOrdinary(field, $event)"
            />
            <UiRange
              v-else-if="field.kind === 'range' && typeof field.max === 'number'"
              :model-value="Number(ordinaryNumber(field.id))"
              :min="field.min ?? 0"
              :max="field.max"
              :step="field.step ?? 1"
              :disabled="field.disabled"
              :aria-label="field.label"
              @update:model-value="editOrdinary(field, $event)"
            />
            <UiNumberInput
              v-else
              :model-value="ordinaryNumber(field.id)"
              :min="field.min"
              :max="field.max"
              :step="field.step ?? 'any'"
              :disabled="field.disabled"
              :aria-label="field.label"
              @update:model-value="editOrdinary(field, $event)"
            />
            <p v-if="field.note">{{ field.note }}</p>
          </SettingsField>
          <template v-if="selected.settingsCatalog">
            <UiDisclosureButton v-model:open="showNative" :controls="nativePanelId">
              {{ t('settings.advancedParameters') }}
            </UiDisclosureButton>
            <section
              v-if="showNative"
              :id="nativePanelId"
              class="settings-native-panel"
            >
              <UiLoadingState v-if="nativeState.loading" :label="t('settings.loadingCatalog')"
                variant="document" :failed="Boolean(nativeState.error)" >
                <UiSkeletonLayout layout="form" :header="false" />
              </UiLoadingState>
              <p v-if="nativeState.error" role="alert">{{ nativeState.error }}</p>
              <template v-if="nativeState.catalog">
                <p>{{ nativeState.catalog.scope.label }} {{ t('settings.savedForTheNextRun') }}</p>
                <div class="settings-native-tools">
                  <UiInput
                    v-model="nativeQuery"
                    type="search"
                    :aria-label="t('settings.findAnAdvancedParameter')"
                    :placeholder="t('settings.findAnAdvancedParameter')"
                  />
                  <UiButton data-context="workspace-form-wrap" :disabled="nativeState.loading" @click="reloadNative">
                    {{ t('settings.recheckCatalog') }}
                  </UiButton>
                </div>
                <SettingsNativeEditor
                  v-for="field in nativeView.editable"
                  :key="field.id"
                  :field="field"
                  :provider-id="selected.id"
                  :expand="Boolean(nativeQuery)"
                />
                <p v-if="!nativeView.editableCount">{{ t('settings.noAvailableParametersMatchThisQuery') }}</p>
                <SettingsField
                  v-for="field in nativeState.catalog.inactiveOverrides"
                  :key="field.id"
                  :address="fieldAddress('native', field.path)"
                >
                  <p>{{ field.reason }}</p>
                  <UiButton data-context="workspace-form-wrap" @click="settings.unsetField(nativeId, field.id)">{{ t('settings.clearSelection') }}</UiButton>
                </SettingsField>
              </template>
            </section>
          </template>
        </template>
        <template v-else-if="ready && tab === 'overview'">
          <UiInlineMessage
            v-if="selected.distribution?.managed && selected.distribution.canInstall === false"
            tone="warning"
            :heading="t('settings.providerDistributionExternalTitle')"
          >
            <p>{{ distributionLifecycle
              ? t('settings.providerDistributionExternalInstallHint')
              : t('settings.providerDistributionExternalHint') }}</p>
          </UiInlineMessage>
          <div class="settings-provider-install-actions">
            <UiButton
              v-if="!distributionLifecycle && selected.distribution?.canInstall && !selected.distribution.installedVersion
                && !selected.distribution.ready"
              :disabled="Boolean(distributionInstalling)"
              @click="installDistribution(selected.id, { action: 'install' })"
            >{{ t('settings.providerInstallationInstall') }}</UiButton>
            <UiButton
              v-if="!distributionLifecycle && selected.distribution?.canInstall && selected.distribution.installedVersion"
              :disabled="Boolean(distributionInstalling)
                || !selected.distribution.availableVersion || !selected.distribution.availableTag"
              @click="confirmDistribution(selected, 'update')"
            >
              {{ selected.distribution.availableVersion ? t('settings.providerDistributionUpdate', {
                version: selected.distribution.availableVersion,
              }) : t('settings.updateCLI') }}
            </UiButton>
            <UiButton
              v-if="selected.distribution?.canRollback && selected.distribution.rollbackVersion"
              :disabled="Boolean(distributionInstalling) || installation.busy"
              @click="confirmDistribution(selected, 'rollback')"
            >
              {{ t('settings.providerDistributionRollback', {
                version: selected.distribution.rollbackVersion,
              }) }}
            </UiButton>
            <UiButton
              v-if="(!selected.installed || distributionLifecycle) && selected.installation?.canInstall"
              :disabled="installation.busy || Boolean(distributionInstalling)"
              @click="installation.requestInstall(selected.id, 'install')"
            >{{ t('settings.providerInstallationInstall') }}</UiButton>
            <UiButton
              v-if="servicingSelected"
              @click="installation.show(selected.id)"
            >{{ t('settings.providerInstallationRunning') }}</UiButton>
            <UiButton
              v-if="!servicingSelected && (distributionLifecycle ? selected.installation?.canUpdate : cliActions.canUpdate)"
              :disabled="installation.busy || Boolean(distributionInstalling)"
              @click="providers.updateCli(selected.id)"
            >{{ t('settings.updateCLI') }}</UiButton>
            <UiButton
              v-if="selected.installation?.lifecycleProtocol === 2 && selected.installation.canReinstall"
              :disabled="installation.busy || Boolean(distributionInstalling)"
              @click="installation.requestInstall(selected.id, 'reinstall')"
            >{{ t('settings.providerLifecycleReinstall') }}</UiButton>
            <UiButton
              v-if="selected.installation?.lifecycleProtocol === 2 && selected.installation.canUninstall"
              variant="solid"
              tone="danger"
              :disabled="installation.busy || Boolean(distributionInstalling)"
              @click="installation.requestInstall(selected.id, 'uninstall')"
            >{{ t('settings.providerLifecycleUninstall') }}</UiButton>
            <UiButton
              v-if="!distributionLifecycle && selected.distribution?.canUninstall"
              variant="solid"
              tone="danger"
              :disabled="Boolean(distributionInstalling)"
              @click="confirmDistributionRemoval(selected.id)"
            >{{ t('settings.providerLifecycleUninstall') }}</UiButton>
          </div>
          <p v-if="distributionInstalling === selected.id" role="status">
            {{ t('settings.providerDistributionWorking') }}
          </p>
          <p v-else-if="distributionFailure?.id === selected.id" role="alert">
            {{ distributionFailure.unadmitted
              ? t('settings.providerDistributionGlmUnadmitted')
              : t('settings.providerDistributionActionFailed') }}
          </p>
          <p v-else-if="distributionRemoved === selected.id" role="status">
            {{ t('settings.providerDistributionRemoved') }}
          </p>
          <p v-if="distributionMemoryReset && selected.distribution?.managed" role="status">
            {{ t('settings.providerDistributionMemoryReset') }}
          </p>
          <dl class="settings-provider-facts">
            <div>
              <dt>{{ t('settings.connection') }}</dt>
              <dd>{{ selected.kind === 'api' ? 'API' : t('settings.commandLine') }}</dd>
            </div>
            <div v-if="selected.vendor">
              <dt>{{ t('settings.developer') }}</dt>
              <dd>{{ selected.vendor }}</dd>
            </div>
            <div v-if="selected.version">
              <dt>{{ t('settings.version') }}</dt>
              <dd>{{ selected.version }}</dd>
            </div>
            <div v-if="selected.distribution?.installedVersion">
              <dt>{{ t('settings.providerDistributionInstalledVersion') }}</dt>
              <dd>{{ selected.distribution.installedVersion }}</dd>
            </div>
            <div>
              <dt>{{ t('settings.access') }}</dt>
              <dd>{{ selected.authLabel || (selected.available ? t('settings.available') : t('settings.setupRequired')) }}</dd>
            </div>
          </dl>
          <p v-if="normalizeExecutorType(selected.type) === 'universal' && selected.chatEnabled === false">
            {{ t('settings.installationIsAvailableConnectionToChatsIs') }}
          </p>
          <p v-if="selected.distribution">
            {{ selected.distribution.label }} ·
            {{ selected.distribution.ready || selected.distribution.installedVersion
              ? t('settings.buildReady') : t('settings.buildUnavailable') }}
          </p>
          <p v-if="selected.distribution?.authHint && selected.installed && !selected.available">
            {{ t('settings.authentication') }} {{ selected.distribution.authHint }}
          </p>
          <div v-if="selected.distribution?.problem && !selected.distribution.ready">
            <p>{{ selected.distribution.error === 'glm_runtime_not_admitted'
              ? t('settings.providerDistributionGlmUnadmitted') : selected.distribution.problem.message }}</p>
            <UiCommandButton
              v-if="!distributionLifecycle && selected.distribution.problem.command
                && selected.distribution.canInstall !== false"
              @click="terminal(selected.distribution.problem.command)"
            >
              {{ selected.distribution.problem.command }}
            </UiCommandButton>
          </div>
          <UiCommandButton
            v-if="!selected.available && (selected.installed || !selected.installation)
              && (selected.setupCommand || selected.install)"
            @click="terminal(selected.setupCommand || selected.install || '')"
          >
            {{ selected.installed ? t('settings.authentication2') : t('settings.installation') }}:
            {{ selected.setupCommand || selected.install }}
          </UiCommandButton>
          <section v-if="resources.length" data-provider-usage>
            <h4>{{ t('settings.providerResources') }}</h4>
            <ProviderUsageResources :provider-id="selected.id" :resources="resources" />
          </section>
          <template v-if="selected.distribution?.managed !== true">
            <p v-if="removalResult" data-provider-removal-result>{{ removalResult }}</p>
            <p v-else-if="updateResult">{{ updateResult.text }}</p>
          </template>
        </template>
        <template v-else-if="ready && tab === 'models'">
          <p v-if="selected.models?.length">{{ t('settings.providerCatalogReadOnlySharedVisibilityIs') }}</p>
          <div v-for="model in selected.models ?? []" :key="model.id" class="settings-provider-model">
            <strong>{{ model.name }}</strong>
            <code>{{ model.id }}</code>
            <span v-if="!providers.showAllModels && (model.extra || model.hidden)">
              {{ t('settings.hiddenFromTheShortlist') }}
            </span>
            <span v-if="model.unknown">{{ t('settings.unknownToCLI') }}</span>
            <span v-if="model.efforts?.length">{{ t('settings.effort3') }} {{ model.efforts.join(', ') }}</span>
          </div>
        </template>
        <ProviderMcpStatus
          v-else-if="ready && tab === 'mcp' && selected.mcp && selected.installed"
          :provider-id="selected.id"
          :provider-name="selected.name"
          :status="mcpStatus"
          @refresh="providers.loadMcp(selected.id, true)"
        />
        <p v-else-if="ready">{{ t('settings.theProviderDoesNotDeclareThisCapability') }}</p>
      </template>
      <p v-else-if="settings.entityId && registry.length">
        {{ t('settings.theProviderIsNoLongerAvailableIn') }}
      </p>
      <div v-else class="settings-provider-empty">
        <h4>{{ t('settings.noProvidersFound') }}</h4>
        <p>{{ t('settings.clickRecheckToGetTheListOf') }}</p>
      </div>
      <div v-for="item in orphaned" :key="`${item.resourceId}:${item.field.key}`">
        <SettingsField :address="item.field.address">
          <p>{{ item.field.unavailable }}</p>
          <UiButton data-context="workspace-form-wrap"
            v-if="item.resourceId === nativeId"
            @click="settings.unsetField(item.resourceId, item.field.key)"
          >
            {{ t('settings.reset') }}
          </UiButton>
          <UiButton data-context="workspace-form-wrap" @click="settings.discardField(item.resourceId, item.field.key)">{{ t('settings.discardEdit') }}</UiButton>
        </SettingsField>
      </div>
    </section>
  </div>
  <UiDialog
    :open="Boolean(distributionConfirmation)"
    :title="distributionActionLabel"
    :close-label="t('core.close')"
    size="compact"
    mobile-sheet
    @close="distributionConfirmation = null"
  >
    <p v-if="distributionConfirmation">
      {{ t('settings.providerDistributionConfirm', { version: distributionConfirmation.version }) }}
    </p>
    <template #footer>
      <UiButton @click="distributionConfirmation = null">{{ t('core.cancel') }}</UiButton>
      <UiButton variant="solid" tone="accent" @click="submitDistribution">
        {{ distributionActionLabel }}
      </UiButton>
    </template>
  </UiDialog>

</template>

<script setup lang="ts">
import { UiSkeletonLayout } from '../../../ui';

import {
  t,
  uiLocale,
  messageRef,
  resolveUiText,
  type UiText,
  UiLoadingState,
} from '../../../ui.ts';

import { computed, ref, useId, watch } from 'vue';
import ProviderIcon from '../../../shared/ProviderIcon.vue';
import SettingsSection from '../SettingsSection.vue';
import SettingsScope from '../SettingsScope.vue';
import ProviderSettingsLoading from '../ProviderSettingsLoading.vue';
import {
  UiTabs,
  UiTab,
  UiSwitch,
  UiInput,
  UiSelect,
  UiNumberInput,
  UiRange,
  UiPasswordInput,
  UiButton,
  UiInlineMessage,
  UiDisclosureButton,
  UiSegmentedControl,
  UiCommandButton,
  UiDialog,
  confirmDialog,
} from '../../../ui.ts';
import type { ProviderSettingNode, JsonValue } from '../../../../../shared/chat/providerSettingsContracts.ts';
import type {
  ProviderEntry,
  ProviderDistributionRequest,
  ProviderCredentialEntry,
  ProviderSettingEntry,
} from '../../../../../shared/chat/providersContracts.ts';
import { useSettingsStore } from '../../../stores/settings.ts';
import { useProvidersStore } from '../../../stores/providers.ts';
import { providerInstallAffects, useProviderInstallStore } from '../../../stores/providerInstall.ts';
import { useProviderSettingsStore } from '../../../stores/providerSettings.ts';
import {
  localizeProviderMetadata, localizeNativeMetadata, localizeExecutorType,
  providerSettingConfirmation,
} from '../../../features/settings/metadataLocale.ts';
import { createProviderEditor } from '../../../features/settings/providerEditor.ts';
import {
  credentialVisible,
  nativeLeaves,
  type ProviderStorePort,
} from '../../../features/settings/resources/providers.ts';
import { nativeSettingsFields } from '../nativeSettingsFields.ts';
import { executorTypeGroups, normalizeExecutorType } from '../../../../../shared/chat/executorTypes.ts';
import { createSettingsActions } from '../../../features/settings/actions.ts';
import { useToolLauncher } from '../../../shared/tools/launcher.ts';
import ProviderMcpStatus from '../ProviderMcpStatus.vue';
import ProviderUsageResources from '../../../features/providers/ProviderUsageResources.vue';
import { providerCliActions } from '../../../features/providers/providerCliActions.ts';
import { providerAvailability, providerChatReadiness } from '../../../features/providers/providerLocale.ts';
import { isRecord } from '../../../../../shared/lib/objects.ts';
import { api, ApiError, failureText } from '../../../shared/apiClient.ts';
import type { FieldAddress } from '../../../features/settings/contracts.ts';
import ProviderQuotaPreferences from '../ProviderQuotaPreferences.vue';
import ProviderBrowserConnection from '../ProviderBrowserConnection.vue';
import SettingsField from '../SettingsField.vue';
import AccessProfilePanel from '../../../shared/AccessProfilePanel.vue';
import SettingsNativeEditor from './SettingsNativeEditor.vue';

const props = defineProps<{ active: boolean }>();
const settings = useSettingsStore();
const providers = useProvidersStore();
const installation = useProviderInstallStore();
const distributionInstalling = ref('');
const distributionMemoryReset = ref(false);
const distributionRemoved = ref('');
const distributionConfirmation = ref<{
  id: string;
  action: 'update' | 'rollback';
  version: string;
  tag: string;
} | null>(null);
const distributionActionLabel = computed(() => {
  const confirmation = distributionConfirmation.value;

  if (!confirmation) {
    return '';
  }

  const params = { version: confirmation.version };

  return confirmation.action === 'update' ? t('settings.providerDistributionUpdate', params)
    : t('settings.providerDistributionRollback', params);
});
const browserConnectionOpen = ref(false);
const distributionFailure = ref<{ id: string; unadmitted: boolean } | null>(null);
const native = useProviderSettingsStore();
const registry = computed(() => (providers.providers as ProviderEntry[]).map((entry) => ({
  ...localizeProviderMetadata(entry, uiLocale.value),
  availability: providerChatReadiness(entry, uiLocale) ?? providerAvailability(entry, uiLocale),
  chatReadiness: providerChatReadiness(localizeProviderMetadata(entry, uiLocale.value), uiLocale),
})));
const selected = computed(() => registry.value.find((entry) => entry.id === settings.entityId));
const distributionLifecycle = computed(() =>
  selected.value?.distribution?.managed && selected.value.installation?.lifecycleProtocol === 2);
const servicingSelected = computed(() =>
  providerInstallAffects(installation.snapshot.active, selected.value?.id ?? ''));
const activePage = computed(() => props.active && settings.isOpen && settings.pageId === 'agents.providers');
const catalogState = ref<'loading' | 'ready' | 'failed'>('loading');
const catalogError = ref('');
const showCatalog = computed(() => registry.value.length > 0 || catalogState.value === 'ready');
let catalogRead: Promise<void> | null = null;
const cliActions = computed(() => selected.value ? providerCliActions(selected.value) : {
  selectedCopy: undefined,
  canUpdate: false,
});
const removalResult = computed(() => {
  const provider = selected.value;
  const job = provider && installation.snapshot.recent[provider.id];

  if (!provider?.installed || job?.status !== 'succeeded' || job.outcome !== 'uninstalled') {
    return '';
  }

  return t('settings.providerLifecycleAnotherCopy', {
    removedVersion: job.before || '?',
    currentVersion: provider.version || '?',
  });
});
const ready = ref(false);
const showNative = ref(false);
const nativeQuery = ref('');
const error = ref<UiText>('');
const refreshing = ref(false);
const checking = ref(false);
const groups = computed(() => executorTypeGroups(registry.value).map((group) => ({
  ...group,
  label: localizeExecutorType(group, uiLocale.value).label,
})));
const launcher = useToolLauncher();
const actions = createSettingsActions({
  requestAction: settings.requestAction,
  notify: (text) => {
    error.value = text;
  },
  openTerminal: launcher.openTerminal,
  openChat: async () => false,
}, uiLocale);
const resources = computed(() => providers.usage[
  settings.entityId ?? ''
]?.resources ?? []);
const updateResult = computed(() => (providers.updateResults as Record<string, { text: string }>)[
  settings.entityId ?? ''
]);
const mcpStatus = computed(() => (providers.mcp as Record<string,
  InstanceType<typeof ProviderMcpStatus>['$props']['status']>)[settings.entityId ?? ''] ?? null);
const confirming = ref('');
const nativePanelId = `settings-native-${useId()}`;
const tab = computed(() => settings.tabId ?? 'overview');
const credentialsId = computed(() => `providerCredentials:${settings.entityId}`);
const accessDirty = computed(() => settings.snapshot.resources.find((resource) =>
  resource.id === credentialsId.value)?.fields.some((field) => field.dirty) === true);
const ordinaryId = computed(() => `providerSettings:${settings.entityId}`);
const nativeId = computed(() => `providerNative:${settings.entityId}`);
const nativeState = computed(() => {
  const panel = native.panel(settings.entityId ?? '');

  return {
    ...panel,
    catalog: panel.catalog ? localizeNativeMetadata(panel.catalog, uiLocale.value) : null,
  };
});
const tabs = [
  { id: 'overview', get label() {
    return t('settings.overview');
  } },
  { id: 'access', get label() {
    return t('settings.access');
  } },
  { id: 'parameters', get label() {
    return t('settings.parameters');
  } },
  { id: 'models', get label() {
    return t('settings.models');
  } },
  { id: 'mcp', label: 'MCP' },
];
let editor: ReturnType<typeof createProviderEditor> | null = null;

const credentialChoices = computed(() => Object.fromEntries((selected.value?.credentials ?? [])
  .filter((field) => field.kind === 'choice').map((field) => [field.env, credentialText(field.env)])));
const visibleCredentials = computed(() => (selected.value?.credentials ?? [])
  .filter((field) => credentialVisible(field, credentialChoices.value)));
const hiddenCredentialDrafts = computed(() => (selected.value?.credentials ?? [])
  .filter((field) => !credentialVisible(field, credentialChoices.value)
    && settings.snapshot.resources.find((resource) => resource.id === credentialsId.value)
      ?.fields.some((item) => item.key === field.env && item.dirty)));
const nativeView = computed(() => {
  const state = settings.snapshot.resources.find((resource) => resource.id === nativeId.value);
  const drafts = Object.fromEntries((state?.fields ?? []).filter((field) => field.intent?.op === 'set')
    .map((field) => [field.key, field.intent?.op === 'set' ? field.intent.value : null]));
  const errors = Object.fromEntries((state?.fields ?? []).filter((field) => field.error)
    .map((field) => [field.key, field.error!]));
  const catalog = nativeState.value.catalog;
  const available = Boolean(catalog && ['ready', 'partial'].includes(catalog.state)
    && catalog.schemaRevision !== null);

  return nativeSettingsFields(
    projectNative(catalog?.fields ?? [], available), nativeQuery.value, drafts, errors,
  );
});
const orphaned = computed(() => {
  const knownOrdinary = new Set(selected.value?.settings?.map((field) => field.id));
  const knownCredentials = new Set(selected.value?.credentials?.map((field) => field.env));
  const catalog = nativeState.value.catalog;
  const knownNative = new Set([
    ...nativeLeaves(catalog?.fields ?? []).map((field) => field.id),
    ...catalog?.inactiveOverrides.map((field) => field.id) ?? [],
  ]);

  return settings.snapshot.resources.flatMap((resource) => resource.fields.filter((field) =>
    field.address.entityId === settings.entityId && field.dirty && field.unavailable
    && !(resource.id === ordinaryId.value ? knownOrdinary : resource.id === credentialsId.value
      ? knownCredentials : knownNative).has(field.key)).map((field) => ({ resourceId: resource.id, field })));
});

function selectProvider(id: string): void {
  settings.selectPage('agents.providers', id, tab.value);
}

function dirtyProvider(id: string): boolean {
  return settings.snapshot.resources.some((resource) => resource.fields.some((field) =>
    field.address.entityId === id && field.dirty));
}

function terminal(command: string): void {
  void actions.openTerminal(command);
}

/**
 * Сервер сам выбирает проверенную поставку и каталог. Обновление реестра
 * публикует состояние установки сразу после ответа и сохраняет черновик доступа.
 */
async function installDistribution(id: string, request: ProviderDistributionRequest): Promise<void> {
  if (distributionInstalling.value) {
    return;
  }

  distributionInstalling.value = id;
  distributionFailure.value = null;
  distributionMemoryReset.value = false;
  distributionRemoved.value = '';

  try {
    const result = await api.post(`/api/providers/${encodeURIComponent(id)}/install-distribution`, request);

    distributionMemoryReset.value = isRecord(result) && result.memory === 'resets';
    distributionRemoved.value = request.action === 'uninstall' ? id : '';
    await refreshRegistry();
  } catch (cause) {
    const unadmitted = cause instanceof ApiError && isRecord(cause.data)
      && cause.data.error === 'deepseek_glm_unadmitted';

    distributionFailure.value = { id, unadmitted };
    await refreshRegistry();
  } finally {
    distributionInstalling.value = '';
  }
}

/**
 * Подтверждение привязано к исходной карточке, даже если обновится реестр.
 * В тексте перечислены все исполнители, использующие удаляемый Harness.
 */
async function confirmDistributionRemoval(id: string): Promise<void> {
  const title = t('settings.providerLifecycleUninstall');
  const accepted = await confirmDialog(messageRef('settings.providerDistributionUninstallConfirm'), {
    title,
    okText: title,
    danger: true,
    icon: 'trash',
  });

  if (accepted) {
    await installDistribution(id, { action: 'uninstall' });
  }
}

/**
 * Сохраняет точный выпуск или резерв, который увидел человек.
 * Подтверждение не переключается на другую строку при обновлении реестра.
 */
function confirmDistribution(provider: ProviderEntry, action: 'update' | 'rollback'): void {
  const delivery = provider.distribution;
  const version = action === 'update' ? delivery?.availableVersion : delivery?.rollbackVersion;
  const tag = action === 'update' ? delivery?.availableTag : delivery?.rollbackTag;

  if (version && tag) {
    distributionConfirmation.value = {
      id: provider.id,
      action,
      version,
      tag,
    };
  }
}

/**
 * Закрывает подтверждение и передаёт выбранную поставку серверу.
 * На карточке остаётся индикатор операции и появляется сообщение о результате.
 */
function submitDistribution(): void {
  const request = distributionConfirmation.value;

  if (request) {
    distributionConfirmation.value = null;
    void installDistribution(request.id, { action: request.action, tag: request.tag });
  }
}

/**
 * Проверка реестра не применяет параметры формы и не сбрасывает её intents.
 * Ошибка остаётся рядом с операцией, а флаг занятости снимается при любом исходе.
 */
async function refreshRegistry(): Promise<void> {
  refreshing.value = true;

  try {
    if (editor) {
      await editor.refresh();
    } else {
      await providers.load(true);
    }

    const state = await providers.whenRegistryReady();

    error.value = state.ok ? '' : state.message || t('settings.providerRegistryFailure');
  } catch (cause) {
    error.value = failureText(cause);
  } finally {
    refreshing.value = false;
  }
}

/**
 * Мастер применил доступ на сервере. Просим реестр и окно квот
 * перечитать сохранённое подключение той же командой, что ручное обновление.
 */
function browserConnected(providerId: string): void {
  browserConnectionOpen.value = false;
  void refreshRegistry();
  void providers.refreshUsage(providerId);
}

/**
 * Холодный пустой снимок ещё не подтверждает отсутствие исполнителей.
 * Запрос делится с другими читателями и не сбрасывает кэш сервера.
 */
function loadCatalog(): Promise<void> {
  if (catalogRead) {
    return catalogRead;
  }

  catalogState.value = 'loading';
  catalogError.value = '';
  catalogRead = providers.ensureRegistry().then((status) => {
    catalogState.value = status.ok ? 'ready' : 'failed';
    catalogError.value = status.message || '';
  }).finally(() => {
    catalogRead = null;
  });

  return catalogRead;
}

/**
 * Проверка версий является отдельной немедленной операцией, а не Apply.
 * Актуальные capability и индикаторы приходят из общего реестра после ответа.
 */
async function checkUpdates(): Promise<void> {
  checking.value = true;

  try {
    await api.post('/api/providers/check-updates', {});
    await refreshRegistry();
  } catch (cause) {
    error.value = failureText(cause);
  } finally {
    checking.value = false;
  }
}

/**
 * Недоступный источник не открывает новые controls из последней схемы.
 * Сохранённый выбор, dirty и ошибка остаются видимыми с действием сброса.
 */
function projectNative(fields: ProviderSettingNode[], available: boolean): ProviderSettingNode[] {
  return fields.map((field) => ({
    ...field,
    writable: field.writable && available,
    ...field.children ? { children: projectNative(field.children, available) } : {},
  }));
}

/**
 * Адрес хранит исходные сегменты ключа без разбора точек и слешей.
 * Подвкладка определяется ресурсом, а entity остаётся выбранным исполнителем.
 */
function fieldAddress(section: string, key: string | string[]): FieldAddress {
  return {
    pageId: 'agents.providers',
    entityId: settings.entityId,
    tabId: section === 'credentials' ? 'access' : 'parameters',
    fieldPath: [section, ...Array.isArray(key) ? key : [key]],
  };
}

function selectTab(value: string | number): void {
  settings.selectPage('agents.providers', settings.entityId, String(value));
}

function ordinaryValue(key: string): JsonValue | undefined {
  settings.snapshot;

  return settings.getValue(ordinaryId.value, key);
}

function ordinaryNumber(key: string): number | '' {
  const value = ordinaryValue(key);

  return typeof value === 'number' ? value : '';
}

/**
 * Подтверждение относится к конкретному изменению черновика, а не повторяется при Apply.
 * Возврат к baseline не запрашивает согласие и снимает confirmed через сессию.
 */
async function editOrdinary(field: ProviderSettingEntry, value: JsonValue): Promise<void> {
  const opening = settings.snapshot.sessionId;
  const resourceId = ordinaryId.value;
  const baseline = settings.getBaseline(resourceId)[field.id];
  const confirmation = providerSettingConfirmation(selected.value?.id ?? '', field, value, uiLocale);
  let confirmed: true | undefined;

  if (JSON.stringify(value) !== JSON.stringify(baseline) && confirmation) {
    confirming.value = field.id;

    const accepted = await confirmDialog(confirmation.text, {
      okText: confirmation.label ?? field.label,
      danger: confirmation.danger === true,
    });

    confirming.value = '';

    if (!accepted) {
      return;
    }

    confirmed = true;
  }

  if (settings.isOpen && settings.snapshot.sessionId === opening && !settings.snapshot.applying) {
    settings.setField(resourceId, field.id, value, confirmed);
  }
}

function credentialText(key: string): string {
  settings.snapshot;

  return String(settings.getValue(credentialsId.value, key) ?? '');
}

/**
 * Собирает соседние варианты одного сервиса для UiSelect, сохраняя порядок
 * декларации. Одиночные подключения остаются на верхнем уровне списка.
 */
function credentialOptionGroups(field: ProviderCredentialEntry) {
  const groups: Array<{
    key: string;
    id?: string;
    label?: string;
    options: NonNullable<ProviderCredentialEntry['options']>;
  }> = [];

  for (const option of field.options ?? []) {
    const previous = groups.at(-1);

    if (previous && previous.id === option.group?.id) {
      previous.options.push(option);
    } else {
      groups.push({
        key: option.value,
        ...option.group,
        options: [option],
      });
    }
  }

  return groups;
}

function editCredential(key: string, value: unknown): void {
  const field = selected.value?.credentials?.find((entry) => entry.env === key);

  if (field?.kind === 'secret' && value === '') {
    settings.discardField(credentialsId.value, key);
  } else {
    settings.setField(credentialsId.value, key, String(value ?? ''));
  }
}

/**
 * Подсказка показывает только короткую серверную маску.
 * Даже при некорректном DTO полное сохранённое значение не выводится.
 */
function credentialPlaceholder(field: ProviderCredentialEntry): string {
  const preview = field.preview?.startsWith('…') && field.preview.length <= 8 ? field.preview : '';

  return field.set ? t('settings.setLeaveEmptyToKeep', { preview: preview }) : t('settings.enterKey');
}

function secretRemoval(key: string): boolean {
  settings.snapshot;

  return settings.getIntent(credentialsId.value, key)?.op === 'set'
    && settings.getValue(credentialsId.value, key) === null;
}

/**
 * Удаление ключа — подтверждённое намерение null, сетевой вызов остаётся у Apply.
 * Позднее согласие закрытого открытия не восстанавливает секретный черновик.
 */
async function deleteKey(field: ProviderCredentialEntry): Promise<void> {
  const opening = settings.snapshot.sessionId;
  const resourceId = credentialsId.value;
  const accepted = await confirmDialog(messageRef('settings.keyWillBeRemovedAfterApply'), {
    okText: messageRef('settings.removeAfterApplying'),
    danger: true,
  });

  if (accepted && settings.isOpen && settings.snapshot.sessionId === opening && !settings.snapshot.applying) {
    settings.setField(resourceId, field.env, null, true);
  }
}

/**
 * Перепроверка обновляет каталог, не сохраняя черновик формы.
 * Отказ чтения остаётся видимым на странице без unhandled rejection.
 */
async function reloadNative(): Promise<void> {
  try {
    await editor?.loadNative(true);
  } catch (cause) {
    error.value = failureText(cause);
  }
}

/**
 * Выбранный ресурс загружается лениво; смена вкладки не пересоздаёт его адаптер.
 * Открытие закрытой сессии не запускает чтение и не восстанавливает прежний ввод.
 */
async function load(): Promise<void> {
  if (!activePage.value || !selected.value) {
    ready.value = false;

    return;
  }

  const id = selected.value.id;
  const opening = settings.snapshot.sessionId;

  ready.value = false;
  editor = settings.sessionService(`provider-editor:${id}`, () =>
    createProviderEditor(id, settings, providers as unknown as ProviderStorePort, native));

  try {
    if (tab.value === 'overview') {
      await providers.loadUsage();
    } else if (tab.value === 'mcp' && selected.value?.mcp && selected.value.installed) {
      await providers.loadMcp(id);
    } else if (tab.value === 'access') {
      await editor.loadAccess();
    } else if (tab.value === 'parameters') {
      await editor.loadParameters();

      if (settings.revealTarget?.entityId === id
          && ['native', 'native-catalog'].includes(settings.revealTarget.fieldPath[0] ?? '')) {
        showNative.value = true;
        nativeQuery.value = '';
        await editor.loadNative();
      }
    }

    if (settings.isOpen && settings.entityId === id && settings.snapshot.sessionId === opening) {
      ready.value = true;

      if (settings.revealTarget?.fieldPath[0] === 'native-catalog') {
        settings.revealTarget = null;
      }
    }
  } catch (cause) {
    error.value = failureText(cause);
  }
}

watch([() => props.active, () => settings.isOpen, () => providers.providers], () => {
  if (props.active && settings.isOpen) {
    for (const entry of registry.value) {
      settings.sessionService(`provider-editor:${entry.id}`, () =>
        createProviderEditor(entry.id, settings, providers as unknown as ProviderStorePort, native));
    }
  }
}, { immediate: true });
watch([activePage, () => registry.value.length > 0], ([active, hasEntries]) => {
  if (active && !hasEntries) {
    void loadCatalog();
  }
}, { immediate: true });
watch([activePage, () => registry.value[0]?.id, () => settings.entityId], ([active, first, entity]) => {
  if (active && first && !entity && !settings.navigationError) {
    settings.selectPage('agents.providers', first, settings.tabId);
  }
}, { immediate: true });
watch([activePage, () => selected.value?.id, () => settings.tabId, () => settings.snapshot.sessionId],
  load, { immediate: true });
watch(() => settings.entityId, () => {
  showNative.value = false;
  nativeQuery.value = '';
});
watch([activePage, tab, () => settings.entityId, () => settings.snapshot.sessionId], () => {
  browserConnectionOpen.value = false;
});
watch(() => settings.revealTarget, (target) => {
  if (target && target.entityId === settings.entityId && tab.value === 'parameters'
      && ['native', 'native-catalog'].includes(target.fieldPath[0] ?? '')) {
    void load();
  }
});
watch(showNative, async (open) => {
  if (open && props.active && tab.value === 'parameters') {
    try {
      await editor?.loadNative();
    } catch (cause) {
      error.value = failureText(cause);
    }
  }
});
</script>

<style scoped>
.settings-provider > [role='alert'] {
  margin: 0;
}
/* Группы каталога подписаны тихо, как группы плагинов: это не разделы формы. */
.settings-provider-list :deep(.settings-section-heading) {
  padding-top: 0;
}
.settings-provider-list :deep(.settings-section-heading h4) {
  color: var(--ink-mid);
  font-size: 12px;
}
.settings-provider-install-actions {
  display: grid;
  grid-auto-flow: column;
  grid-auto-columns: max-content;
  align-items: center;
  justify-content: start;
  gap: 8px;
  min-width: 0;
  overflow-x: auto;
}
.settings-provider-install-actions:empty {
  display: none;
}
.settings-provider-editor > [data-settings-field] + [data-settings-field] {
  margin-top: -16px;
}
.settings-provider-editor > p {
  margin: 0;
  color: var(--ink-mid);
  font-size: 12px;
  line-height: 1.6;
}
.settings-provider-empty {
  display: grid;
  gap: 10px;
  padding-block: 16px;
}
.settings-provider-empty h4 {
  margin: 0;
  font-size: 14px;
  font-weight: 500;
}
.settings-provider-empty p {
  margin: 0;
  color: var(--ink-mid);
  font-size: 12px;
  line-height: 1.6;
}
.settings-provider-title h4 {
  flex: 1 1 140px;
  margin: 0;
  font-size: 14px;
  font-weight: 600;
  line-height: 1.4;
}
.settings-provider-status {
  color: var(--ink-mid);
  font-size: 12px;
}
.settings-provider-facts dt {
  color: var(--ink-mid);
}
.settings-provider-facts dd {
  margin: 0;
  overflow-wrap: anywhere;
}
.settings-native-tools {
  display: grid;
  grid-template-columns: minmax(0, 1fr) auto;
  gap: 8px;
  align-items: start;
}
.settings-native-panel {
  display: grid;
  gap: 12px;
  min-width: 0;
  padding-top: 16px;
  border-top: 1px solid var(--line);
}
.settings-provider-model {
  display: grid;
  gap: 6px;
  padding: 12px 0;
  border-bottom: 1px solid var(--line);
  font-size: 12px;
  line-height: 1.5;
  overflow-wrap: anywhere;
}
.settings-provider-model strong {
  font-size: 12px;
  font-weight: 500;
}
.settings-provider-model code, .settings-provider-model span {
  color: var(--ink-mid);
}
@container settings-page (max-width: 400px) {
  .settings-native-tools { grid-template-columns: minmax(0, 1fr); }
  .settings-native-tools > :last-child { justify-self: start; }
}
</style>
