pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

AbstractButton {
    id: field

    required property var source
    readonly property var pane: source.pane
    readonly property var desk: pane.desk
    readonly property bool nested: source.kind === "model"
    readonly property bool restricted: source.field.requiresCapability === "untrustedText"
        || source.resource === "prefs" && source.key === "chatTitleModel"
    readonly property string value: nested ? desk.catalog.key(source.value) : String(source.value ?? "")
    readonly property var entry: desk.catalog.modelByKey(value)
    readonly property string displayText: entry?.name || entry?.id || value
        || pane.book.modelEmpty(source.key)
    readonly property string description: entry
        ? (entry.providerName || entry.provider) + " · " + displayText : displayText

    objectName: "pref-" + source.key
    implicitHeight: Skin.sizes.field
    implicitWidth: Skin.sizes.choiceWidth
    horizontalPadding: Skin.space.lg
    Accessible.name: source.field.title + " · " + description
    Accessible.description: source.hint
    ToolTip.visible: hovered && (!!entry || name.truncated)
    ToolTip.text: Format.tooltip(description)
    ToolTip.delay: Skin.motion.hint
    onClicked: menu.open()
    Keys.onReturnPressed: menu.open()
    Keys.onEnterPressed: menu.open()
    Keys.onDownPressed: menu.open()

    /**
     * Закрытый выбор может пережить исчезновение модели из каталога.
     * Повторный выбор той же пары сохраняет уже настроенные параметры плагина.
     */
    function select(key) {
        const model = desk.catalog.selectable.find(item => desk.catalog.key(item) === key)
        if (key && (!model || (restricted && !model.untrustedText))) {
            return
        }

        menu.close()
        if (key !== value && source.allowed) {
            const ref = model ? {provider: model.provider, model: model.id} : null
            source.put(nested ? ref : key)
        }
    }

    background: FieldSurface {
        radius: Skin.radius.choice
        focused: field.visualFocus || menu.opened
        highlighted: field.hovered
        invalid: field.source.invalid
    }
    contentItem: RowLayout {
        spacing: Skin.space.inlineGap
        ProviderIcon {
            visible: !!field.entry
            provider: field.entry?.provider || ""
            providerColor: field.entry?.providerColor || ""
            size: Skin.sizes.icon
        }
        Caption {
            id: name
            Layout.fillWidth: true
            text: field.displayText
            color: field.enabled ? Skin.colors.ink : Skin.colors.muted
        }
        Glyph {
            name: "arrow"
        }
    }

    Sheet {
        id: menu
        readonly property var actions: field.pane.actions
        signal dismiss()

        targetWidth: picker.multiple ? Skin.sizes.modelPickerWidth : Skin.sizes.accessWidth
        targetHeight: picker.naturalHeight + footer.implicitHeight + Skin.sizes.border
        padding: 0
        closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
        onAboutToShow: {
            actions.dialog = menu
            picker.reset()
        }
        onOpened: picker.focusSearch()
        onDismiss: close()
        onClosed: {
            if (actions.dialog === menu) {
                actions.dialog = null
            }
        }
        Shortcut {
            sequences: Commands.back
            enabled: menu.visible
            onActivated: menu.close()
        }
        contentItem: ColumnLayout {
            objectName: "settingsModelPicker"
            spacing: 0

            ModelPicker {
                id: picker
                Layout.fillWidth: true
                Layout.fillHeight: true
                desk: field.desk
                currentKey: field.value
                untrustedOnly: field.restricted
                onSelected: key => field.select(key)
                onDismissed: menu.close()
            }
            Separator {
                Layout.fillWidth: true
            }
            RowLayout {
                id: footer
                Layout.fillWidth: true
                spacing: 0
                DeskButton {
                    objectName: "resetModel"
                    Layout.margins: Skin.space.md
                    Layout.fillWidth: true
                    alignLeft: true
                    flatStyle: true
                    symbol: "undo"
                    text: field.nested || field.source.key === "arbiterModel"
                        ? field.pane.labels.prefClearModel : field.pane.book.modelEmpty(field.source.key)
                    enabled: !!field.value
                    onClicked: field.select("")
                }
            }
        }
    }
}
