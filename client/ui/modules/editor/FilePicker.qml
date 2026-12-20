pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: dialog
    required property var session
    readonly property var labels: session.labels
    property bool creating: false
    property var rows: []
    property string failure: ""
    targetWidth: Skin.limits.sheet
    targetHeight: creating ? Skin.sizes.formField : Skin.limits.shortSheet

    /**
     * Единое поле обслуживает поиск и создание по относительному пути.
     * При создании курсор ставим после уже выбранного каталога.
     */
    function show(create, prefix) {
        creating = create
        failure = ""
        input.text = prefix
        lookup()
        open()
        input.forceActiveFocus()
        input.cursorPosition = input.length
    }

    /**
     * Пустой запрос показывает открытые вкладки. Смена строки отзывает
     * прошлый поиск, чтобы Enter не открыл результат для старого ввода.
     */
    function lookup() {
        if (creating) {
            return
        }
        session.palette.reset()
        failure = ""
        const text = input.text.trim()
        if (!text) {
            rows = session.files.tabs.map(tab => tab.path).reverse()
            list.currentIndex = 0
            return
        }
        rows = []
        session.request(session.palette, "quick-open", {search: text}, data => {
            rows = data
            list.currentIndex = 0
        }, reason => failure = reason)
    }

    /**
     * Подтверждение пустого результата оставляет поле открытым. Режим
     * создания всегда использует отдельную операцию без перезаписи.
     */
    function choose(path) {
        if (!path) {
            return
        }
        close()
        if (creating) {
            session.files.create(path)
        } else {
            session.files.open(path)
        }
    }

    onClosed: {
        session.palette.reset()
        delay.stop()
    }
    Timer {
        id: delay
        interval: 140
        onTriggered: dialog.lookup()
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.md
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Caption {
                Layout.fillWidth: true
                text: dialog.creating ? dialog.labels.editorCreate : dialog.labels.editorQuick
                font.weight: Skin.text.strong
                font.pixelSize: Skin.text.title
            }
            DeskButton {
                symbol: "close"
                description: dialog.labels.close
                flatStyle: true
                onClicked: dialog.close()
            }
        }
        Search {
            id: input
            objectName: "editor-picker-input"
            Layout.fillWidth: true
            maximumLength: dialog.creating ? 1024 : 200
            clearLabel: dialog.labels.clear
            searchIcon: !dialog.creating
            clearOnEscape: false
            placeholderText: dialog.creating ? dialog.labels.editorPath : dialog.labels.editorPalette
            onTextChanged: {
                if (dialog.visible && !dialog.creating) {
                    dialog.session.palette.reset()
                    dialog.rows = []
                    delay.restart()
                }
            }
            onAccepted: dialog.choose(dialog.creating ? text.trim() : dialog.rows[list.currentIndex])
            Keys.onDownPressed: list.incrementCurrentIndex()
            Keys.onUpPressed: list.decrementCurrentIndex()
        }
        ListView {
            id: list
            visible: !dialog.creating
            Layout.fillHeight: true
            Layout.fillWidth: true
            clip: true
            model: dialog.rows
            ScrollBar.vertical: ScrollBar {}
            StateMessage {
                anchors.centerIn: parent
                width: parent.width
                visible: !list.count
                labels: dialog.labels
                busy: dialog.session.palette.busy || delay.running
                failure: dialog.failure
                emptyText: input.text ? dialog.labels.noMatch : dialog.labels.editorPalette
            }
            delegate: ItemDelegate {
                id: row
                required property int index
                required property string modelData
                objectName: "editor-quick-" + modelData
                width: list.width
                height: Skin.sizes.shortRow
                Accessible.name: modelData
                onClicked: dialog.choose(modelData)
                background: ActionSurface {
                    control: row
                    selected: row.index === list.currentIndex
                }
                contentItem: RowLayout {
                    spacing: Skin.space.md
                    FileBadge { path: row.modelData }
                    Caption {
                        Layout.maximumWidth: row.width / 2
                        text: row.modelData.split("/").pop()
                        font.weight: Skin.text.strong
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: row.modelData.split("/").slice(0, -1).join("/")
                        elide: Text.ElideLeft
                        color: Skin.colors.muted
                    }
                }
            }
        }
        Item {
            visible: dialog.creating
            Layout.fillHeight: true
        }
        DeskButton {
            objectName: "editor-create-confirm"
            visible: dialog.creating
            Layout.alignment: Qt.AlignRight
            text: dialog.labels.editorCreate
            primary: true
            enabled: !!input.text.trim() && !dialog.session.writing
            onClicked: dialog.choose(input.text.trim())
        }
    }
}
