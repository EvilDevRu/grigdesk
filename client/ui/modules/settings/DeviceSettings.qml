pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import GrigDesk.Notifications
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property var catalog: pane.desk.catalog
    readonly property string section: pane.section
    readonly property int tab: pane.tab
    readonly property bool paint: section === "appearance" && tab === 0
    readonly property bool chat: section === "messages"
    readonly property bool alert: section === "alerts" && tab === 0
    readonly property bool about: section === "about"

    spacing: Skin.space.md

    // У всех вкладок раздела один образец. Его положение и раскрытие
    // не зависят от числа полей на выбранной странице.
    Loader {
        active: view.chat || view.section === "appearance"
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.bottomMargin: Skin.space.sm
        sourceComponent: SettingsPreview { pane: view.pane }
    }
    Loader {
        active: view.paint
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: SettingsAppearance { pane: view.pane }
    }
    Loader {
        active: view.section === "sidebars"
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: RailEditor {
            nav: view.pane.nav
            draft: view.pane.draft
            side: view.tab === 0 ? "left" : "right"
            onChange: (key, value) => view.pane.change(key, value)
        }
    }
    SettingsRows {
        pane: view.pane
        fields: pane.fields.filter(item => !["tiles", "tint", "accent", "order"].includes(item.type))
    }
    SettingsHint {
        visible: view.chat && view.tab === 0 && (!view.catalog.models.length || !!view.catalog.error)
        text: view.catalog.fetching ? view.labels.loading
            : view.labels[view.catalog.error] || view.labels.noModel
        ink: Skin.colors.pending
    }
    RowLayout {
        visible: view.chat && view.tab === 0
        Layout.fillWidth: true
        spacing: Skin.space.md
        DeskButton {
            symbol: "refresh"
            flatStyle: true
            description: view.labels.reload
            text: view.width < Skin.limits.usageStack ? "" : description
            enabled: !view.catalog.fetching
            onClicked: view.catalog.refreshModels()
        }
        Item { Layout.fillWidth: true }
        DeskButton {
            text: view.labels.agents + "   ›"
            ink: Skin.colors.accent
            flatStyle: true
            onClicked: view.pane.go("agents", 2)
        }
    }
    SettingsCard {
        visible: view.section === "shortcuts"
        Repeater {
            model: view.tab === 0 ? ["find", "newLine", "send", "navKeys"] : []
            SettingsDetail {
                required property string modelData
                title: view.labels[modelData]
                value: Commands.display(modelData, view.pane.draft.ctrl)
                ink: Skin.colors.accent
            }
        }
        Caption {
            visible: view.tab === 0
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: Commands.toolList(view.labels)
            color: Skin.colors.muted
        }
        Repeater {
            model: view.tab === 0 ? [] : [
                [view.labels.editorFind, Commands.display("find", false)],
                [view.labels.editorReplace, Commands.replaceText],
                [view.labels.editorGo, Commands.goToLine],
                [view.labels.editorDefinition, Commands.definition],
                [view.labels.editorUsages, Commands.usages]
            ]
            SettingsDetail {
                required property var modelData
                title: modelData[0]
                value: modelData[1]
                ink: Skin.colors.accent
            }
        }
    }
    DeskButton {
        visible: view.alert
        Layout.topMargin: Skin.space.md
        Layout.maximumWidth: view.width
        text: view.labels.prefTestAlert
        symbol: "bell"
        onClicked: {
            view.pane.message = view.labels.prefBusy
            const desk = view.pane.desk
            desk.readers.settingsAction.notify(NotificationEvent.TestNotification, desk.language,
                view.pane.draft.notifySound)
        }
    }
    Connections {
        target: view.pane.desk.readers.settingsAction
        function onNotificationTested(accepted) {
            if (view.alert) {
                view.pane.message = accepted ? view.labels.prefSent : view.labels.prefNotifyUnavailable
            }
        }
    }
    SettingsCard {
        visible: view.about && view.tab === 0
        spacing: Skin.space.xl
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.lg
            GrigDeskMark {
                Layout.preferredWidth: Skin.sizes.shortRow
                Layout.preferredHeight: Skin.sizes.shortRow
            }
            ColumnLayout {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Caption {
                    objectName: "clientVersion"
                    Layout.fillWidth: true
                    text: Qt.application.displayName + "  " + Qt.application.version
                    font.pixelSize: Skin.text.panelTitle
                    font.weight: Skin.text.strong
                    wrapMode: Text.Wrap
                }
                Caption {
                    Layout.fillWidth: true
                    text: view.labels.technicalBuild
                    color: Skin.colors.muted
                }
            }
        }
        Caption {
            Layout.fillWidth: true
            text: view.labels.aboutQt
            color: Skin.colors.soft
            wrapMode: Text.Wrap
        }
        Caption {
            visible: Skin.touch
            Layout.fillWidth: true
            text: view.labels.mobilePrivacy
            color: Skin.colors.soft
            wrapMode: Text.Wrap
        }
        PrivacyButton {
            visible: Skin.touch
            language: view.pane.desk.language
            Layout.maximumWidth: view.width
            labels: view.labels
        }
        DeskButton {
            visible: !!view.pane.desk.androidReleases
            Layout.maximumWidth: view.width
            text: view.labels.androidReleases
            flatStyle: true
            onClicked: {
                if (!Qt.openUrlExternally(view.pane.desk.androidReleases)) {
                    view.pane.message = view.pane.desk.androidReleases
                }
            }
        }
        Loader {
            active: view.about && view.tab === 0 && !!view.pane.desk.androidLicenses?.length
            visible: active
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            sourceComponent: AndroidLicenses {
                labels: view.labels
                licenses: view.pane.desk.androidLicenses
            }
        }
    }
    SettingsCard {
        visible: view.about && view.tab === 1
        SettingsDetail {
            title: view.labels.system
            value: Qt.platform.os
        }
        SettingsDetail {
            title: view.labels.prefServer
            value: view.pane.machine
        }
        SettingsDetail {
            title: view.labels.prefConnection
            value: view.pane.desk.connected ? view.labels.onlineState : view.labels.offlineState
            ink: view.pane.desk.connected ? Skin.colors.ok : Skin.colors.warn
        }
        SettingsDetail {
            title: view.labels.prefModels
            value: String(view.catalog.models.length)
        }
        SettingsDetail {
            title: view.labels.scale
            value: Math.round(Skin.zoom * 100) + "%"
        }
    }
    Loader {
        active: view.about && view.tab === 2
        visible: active
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        sourceComponent: UiKit {
            draft: view.pane.draft
            labels: view.labels
            onChange: (key, value) => view.pane.change(key, value)
            onReveal: element => Qt.callLater(view.pane.reveal, element)
        }
    }
}
