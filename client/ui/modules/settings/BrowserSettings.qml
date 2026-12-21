import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: page
    required property var pane
    readonly property var labels: pane.labels
    readonly property var browser: pane.desk.browserSession
    readonly property bool demo: pane.desk.port === 0

    spacing: Skin.space.lg

    // Режим уже имеет серверную проверку прежней цели. Показываем причину
    // немедленного действия и не повторяем команду при смене состояния.
    function request() {
        const previous = browser.target
        const title = browser.server ? labels.browserStopAll : labels.browserStart
        const text = browser.server ? labels.browserDisableHint : labels.prefBrowserServers
        pane.actions.ask(title, text, labels.prefConfirm, () => {
            if (previous !== browser.target || !browser.send("mode")) {
                pane.message = labels.browserModeChanged
            }
        })
    }

    Component.onCompleted: {
        if (!demo) {
            browser.send("status")
        }
    }

    SettingsCard {
        SettingsDetail {
            title: page.labels.prefBrowserMode
            value: page.browser.busy ? page.labels.prefBusy : page.browser.server
                ? page.labels.prefEnabled : page.labels.prefDisabled
        }
        SettingsDetail {
            visible: page.browser.server
            title: page.labels.browserTabs
            value: String(page.browser.tabs.length)
        }
        Caption {
            visible: !!page.browser.failure
            Layout.fillWidth: true
            wrapMode: Text.Wrap
            text: page.labels[page.browser.failure] || page.labels.invalid
            color: Skin.colors.warn
        }
        RowLayout {
            Layout.fillWidth: true
            DeskButton {
                objectName: "settingsBrowser"
                text: page.browser.server ? page.labels.browserDisable : page.labels.browserEnable
                enabled: !page.demo && !page.browser.busy && !!page.browser.target
                onClicked: page.request()
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                enabled: !page.demo && !page.browser.busy
                flatStyle: true
                symbol: "refresh"
                description: page.labels.prefRefresh
                onClicked: page.browser.send("status")
            }
        }
    }
    SettingsHint {
        title: page.demo ? "" : page.labels.prefImmediate
        text: page.demo ? page.labels.settingsDemoOnly : page.browser.server ? page.labels.browserDisableHint
            : page.labels.prefBrowserServers
    }
}
