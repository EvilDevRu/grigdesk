pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: check
    required property var panel
    readonly property var labels: panel.labels
    readonly property var view: panel.view
    readonly property var feed: panel.feed
    readonly property bool needed: !feed.environment || feed.environment.stand === "none" && view.browser
    readonly property bool own: choice === "other"
    readonly property bool site: choice === "ready"
    readonly property var selected: view.commands.find(cmd => "cmd:" + cmd.id === choice)
    readonly property var choices: [
        {id: "ready", label: labels.routeAlready, icon: "browser"},
        {id: "self", label: labels.routeSelf, icon: "person"}
    ].concat(view.commands.map(cmd => ({
        id: "cmd:" + cmd.id,
        label: labels.routeCheckCommand + " · " + (cmd.label || cmd.id),
        icon: "terminal"
    }))).concat([
        {id: "none", label: labels.routeWithoutStand, icon: "check"},
        {id: "other", label: labels.routeOther, icon: "edit"}
    ])
    readonly property string instruction: criteria()
    property string choice: ""
    spacing: Skin.space.md
    visible: needed

    // Сохраняем в критериях только адрес без данных входа и параметров.
    // Допускаем локальные имена и литералы IPv6 с портом в допустимом диапазоне.
    function validAddress(url) {
        if (url.length > 2048 || /[\s\\?#\u0000-\u001f]/.test(url)) {
            return false
        }
        const match = /^https?:\/\/(\[[a-f0-9:.]+\]|[^/:@%]+)(?::(\d{1,5}))?(?:\/.*)?$/i.exec(url)
        if (!match || match[2] && (Number(match[2]) < 1 || Number(match[2]) > 65535)) {
            return false
        }
        try {
            const parsed = new URL(url)
            return !!parsed.hostname && !parsed.username && !parsed.password
        } catch (error) {
            return false
        }
    }

    // Существующий стенд не становится командой запуска. Строка попадает
    // в критерии как обычный текст, без перехода по ссылке из приложения.
    function criteria() {
        if (!needed) {
            return ""
        }
        if (site) {
            const url = address.text.trim()
            return validAddress(url) ? labels.routeReadyText.replace("{address}", () => url) : ""
        }
        if (choice === "self") {
            return labels.routeManualText
        }
        if (choice === "none") {
            return labels.routeWithoutStandText
        }
        if (selected) {
            return labels.routeCommandText.replace("{name}", selected.label || selected.id)
        }
        return own ? custom.text.trim() : ""
    }

    Paragraph {
        text: check.labels.routeHowCheck
        color: Skin.colors.ink
        font.pixelSize: Skin.text.title
        font.weight: Skin.text.bold
    }
    Paragraph { text: check.labels.routeHowNote }
    Repeater {
        model: check.needed ? check.choices : []
        delegate: DeskButton {
            required property var modelData
            objectName: "route-check-" + modelData.id
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: modelData.label
            symbol: modelData.icon
            alignLeft: true
            selected: check.choice === modelData.id
            onClicked: check.choice = modelData.id
        }
    }
    Search {
        id: address
        objectName: "route-check-address"
        visible: check.site
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        maximumLength: 2048
        searchIcon: false
        clearLabel: check.labels.clear
        fullHint: check.labels.routeAddress
        invalid: !!text.trim() && !check.instruction
    }
    Paragraph {
        visible: check.site && !!address.text.trim() && !check.instruction
        text: check.labels.routeAddressHint
        color: Skin.colors.warn
    }
    MultilineInput {
        id: custom
        visible: check.own
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.preferredHeight: Skin.sizes.routePrompt
        label: check.labels.routeCheckPlaceholder
        fieldName: "route-check-custom"
    }
    Paragraph {
        visible: !!text && !check.own
        text: check.instruction
        color: Skin.colors.accent
    }
}
