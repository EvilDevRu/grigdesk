pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: dialog

    required property AgentInstaller flow
    readonly property var labels: flow.labels
    readonly property var agent: flow.agent
    readonly property var plan: flow.preview
    readonly property var result: flow.result()
    readonly property string problem: flow.problem || flow.readError
    readonly property bool preparing: flow.request === "prepare"
    readonly property bool succeeded: flow.upToDate || !problem && result?.status === "succeeded"
    readonly property bool waiting: !problem && (preparing || flow.tracking)
    readonly property var warningLabels: new Map([
        ["android_confirmation", labels.prefAgentAndroidConfirm],
        ["distribution_shared", labels.prefAgentSharedHarness],
        ["distribution_switch_managed", labels.prefAgentSwitchHarness],
        ["bundled_provider_node", labels.prefAgentUsesBundled],
        ["npm_prefix_fallback", labels.prefAgentUserPrefix]
    ])
    readonly property string versions: {
        const from = plan?.fromVersion || agent?.version || ""
        const latest = ["install", "update"].includes(flow.operation) ? agent?.latest : ""
        const to = flow.upToDate ? "" : plan?.targetVersion || latest
        return [from, to !== from ? to : ""].filter(Boolean).join("  →  ")
    }

    objectName: "agentInstallDialog"
    targetWidth: Skin.sizes.usageWidth
    targetHeight: body.implicitHeight + 2 * padding
    onClosed: flow.dismiss()

    // При открытии плана или возврате к свёрнутому заданию ставим фокус
    // на безопасное действие, чтобы Enter не запустил установку случайно.
    function showPlan() {
        if (!visible) {
            open()
        }

        scroll.contentY = 0
        dismiss.forceActiveFocus()
    }

    // Пути, правки оболочки и предупреждения относятся к конкретному плану.
    // Выводим их обычным текстом без интерпретации содержимого команды.
    function changes(info) {
        const parts = []

        if (info.prefix) {
            parts.push(info.prefix)
        }
        if (info.footprint?.length) {
            parts.push(labels.prefAgentPaths + "\n" + info.footprint.map(entry =>
                entry.action + "  " + entry.path).join("\n"))
        }

        for (const item of info.shellChanges || []) {
            parts.push(labels.prefAgentShell + " · " + item.action + "  " + item.file + "\n" + item.block)
        }

        return parts.join("\n\n")
    }

    contentItem: ColumnLayout {
        id: body
        spacing: Skin.space.xl

        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.lg
            ProviderIcon {
                provider: dialog.agent?.id || ""
                providerColor: dialog.agent?.color || ""
                size: Skin.sizes.avatarRow
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.xs
                Caption {
                    objectName: "agentInstallTitle"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: dialog.flow.verb + " · " + dialog.flow.name
                    font.pixelSize: Skin.text.panelTitle
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                    maximumLineCount: 2
                }
                Caption {
                    visible: !!text && !dialog.result
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: dialog.versions
                    color: Skin.colors.soft
                }
            }
        }

        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: content.implicitHeight
            contentHeight: content.implicitHeight
            contentWidth: width
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}

            ColumnLayout {
                id: content
                width: scroll.width
                spacing: Skin.space.lg

                SettingsHint {
                    objectName: "agentInstallResult"
                    visible: !dialog.plan && !dialog.waiting
                    title: dialog.flow.upToDate ? dialog.labels.prefAgentCurrent
                        : dialog.problem ? "" : dialog.flow.statusText(dialog.result)
                    text: dialog.problem ? dialog.labels[dialog.problem] || dialog.labels.invalid
                        : dialog.labels[dialog.result?.failure] || dialog.result?.after || ""
                    ink: dialog.succeeded ? Skin.colors.ok : Skin.colors.warn
                    symbol: dialog.succeeded ? "check" : "alert"
                }
                SettingsHint {
                    visible: !!text && !dialog.problem && !dialog.waiting
                    text: dialog.flow.warnings(dialog.result)
                    ink: Skin.colors.pending
                    symbol: "alert"
                }
                Caption {
                    objectName: "agentInstallStage"
                    visible: dialog.waiting
                    Layout.fillWidth: true
                    wrapMode: Text.Wrap
                    text: dialog.preparing ? dialog.labels.prefAgentPreparing : dialog.flow.active
                        ? dialog.flow.statusText(dialog.flow.active) : dialog.labels.prefAgentStarting
                }
                ProgressTrack {
                    Layout.fillWidth: true
                    visible: dialog.waiting
                    value: 0
                    indeterminate: true
                    description: dialog.labels.prefBusy
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!dialog.plan
                    text: dialog.labels.prefAgentInstallNote
                    wrapMode: Text.Wrap
                    color: Skin.colors.soft
                }
                SettingsHint {
                    objectName: "agentInstallAffected"
                    visible: (dialog.plan?.affectedProviderIds || []).some(id => id !== dialog.agent?.id)
                    title: dialog.labels.prefAgentAffects
                    text: (dialog.plan?.affectedProviderIds || [])
                        .map(id => dialog.flow.providerName(dialog.agent, id))
                        .join(", ")
                    subtle: true
                }
                Repeater {
                    objectName: "agentInstallWarnings"
                    model: dialog.plan?.warnings || []
                    SettingsHint {
                        required property var modelData
                        text: dialog.warningLabels.get(modelData.code) || modelData.message || ""
                        visible: text.trim().length > 0
                        ink: Skin.colors.pending
                        symbol: "alert"
                    }
                }
                SettingsCard {
                    visible: !!dialog.plan
                    spacing: Skin.space.md
                    Caption {
                        text: dialog.plan?.warnings?.some(item => item.code === "android_confirmation")
                            ? dialog.labels.prefAgentPackage : dialog.labels.prefAgentCommand
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                    }
                    Caption {
                        objectName: "agentInstallCommand"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: dialog.plan?.command || ""
                        font.family: Skin.text.mono
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    visible: !!text
                    text: dialog.plan ? dialog.changes(dialog.plan) : ""
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    color: Skin.colors.soft
                    font.pixelSize: Skin.text.caption
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                id: dismiss
                objectName: "agentInstallDismiss"
                text: dialog.plan || dialog.preparing ? dialog.labels.cancel
                    : dialog.waiting ? dialog.labels.prefAgentHide : dialog.labels.close
                onClicked: dialog.close()
            }
            DeskButton {
                objectName: "agentInstallConfirm"
                visible: !!dialog.plan
                enabled: dialog.flow.available && !dialog.flow.request
                Layout.maximumWidth: dialog.availableWidth - dismiss.width - Skin.space.md
                text: dialog.flow.verb
                primary: true
                onClicked: dialog.flow.confirm()
            }
            DeskButton {
                objectName: "agentInstallRetry"
                visible: !!dialog.flow.readError || !dialog.waiting && !dialog.plan
                    && (dialog.flow.retryPlan || dialog.result?.status === "failed")
                enabled: !dialog.flow.request && dialog.flow.available
                text: dialog.labels.retry
                onClicked: dialog.flow.readError ? dialog.flow.inspect() : dialog.flow.retry()
            }
        }
    }
}
