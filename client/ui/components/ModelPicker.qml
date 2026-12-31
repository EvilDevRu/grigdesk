pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../theme"

Item {
    id: view
    required property var desk
    required property string currentKey
    property bool untrustedOnly: false
    readonly property var labels: desk.labels
    readonly property bool compact: width < Skin.limits.modelColumns
    readonly property bool multiple: picker.multiple
    readonly property bool quick: multiple && picker.active === "quick"
    readonly property bool showHint: quick && !picker.pins.length
    readonly property real naturalHeight: {
        const groups = picker.providers.length
        const list = picker.models.length * Skin.sizes.modelRow + groups * Skin.sizes.group
        const menu = compact && multiple ? Skin.sizes.optionHeader : 0
        const side = multiple && !compact ? (groups + 2) * Skin.sizes.modelRow + Skin.space.xxl : 0
        const body = Math.max(list + menu, side, Skin.sizes.modelRow * 3)
        const limit = compact && multiple
            ? Skin.sizes.modelDetailRow * 6 + Skin.sizes.optionHeader * 2 + Skin.sizes.group * 2
                + Skin.space.section
            : Skin.sizes.modelPickerHeight
        return Math.min(limit, Skin.sizes.optionHeader + body + Skin.space.section)
    }

    signal selected(string key)
    signal dismissed()

    ModelPickerState {
        id: picker
        labels: view.labels
        catalog: view.desk.catalog
        favorites: view.desk.modelHistory.favorites
        recent: view.desk.modelHistory.recent
        currentKey: view.currentKey
        untrustedOnly: view.untrustedOnly
    }

    /**
     * Переход к выбору прав оставляет список в памяти. Сбрасываем поиск
     * и позицию только при новом открытии панели из редактора сообщения.
     */
    function reset() {
        search.clear()
        picker.reset()
        nav.positionViewAtBeginning()
        results.positionViewAtBeginning()
        results.currentIndex = -1
    }

    function focusSearch() {
        if (!Skin.touch) {
            search.forceActiveFocus()
        }
    }

    /**
     * Модель списка может ещё не создать строчку за краем области просмотра.
     * Перемещаем её в видимую часть до передачи фокуса клавиатуры.
     */
    function highlight(index) {
        if (index < 0 || !results.count) {
            search.forceActiveFocus()
            return
        }

        results.currentIndex = Math.min(index, results.count - 1)
        results.positionViewAtIndex(results.currentIndex, ListView.Contain)
        const row = results.currentItem as ModelPickerRow
        row?.focusModel()
    }

    function chooseGroup(key) {
        search.clear()
        picker.group = key
        results.positionViewAtBeginning()
    }

    Keys.onEscapePressed: event => {
        if (search.text) {
            search.clear()
            view.focusSearch()
        } else {
            view.dismissed()
        }
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.optionHeader
            Layout.leftMargin: Skin.space.sm
            Layout.rightMargin: Skin.space.md
            spacing: Skin.space.xs
            Search {
                id: search
                objectName: "modelSearch"
                Layout.fillWidth: true
                placeholderText: view.multiple && !view.compact ? view.labels.modelSearch
                    : view.labels.modelSearchShort
                font.pixelSize: Skin.text.label
                clearLabel: view.labels.modelClear
                clearOnEscape: false
                background: Item {}
                onTextChanged: {
                    picker.query = text
                    results.positionViewAtBeginning()
                }
                onAccepted: {
                    if (picker.rows.length) {
                        view.selected(picker.rows[0].key)
                    }
                }
                Keys.onDownPressed: view.highlight(0)
                Keys.onUpPressed: view.highlight(results.count - 1)
            }
            DeskButton {
                objectName: "closeModels"
                symbol: "close"
                description: view.labels.close
                flatStyle: true
                onClicked: view.dismissed()
            }
        }
        Separator {
            Layout.fillWidth: true
        }

        GridLayout {
            Layout.fillWidth: true
            Layout.fillHeight: true
            columns: view.compact ? 1 : 2
            columnSpacing: 0
            rowSpacing: 0
            Item {
                visible: view.multiple
                Layout.fillWidth: view.compact
                Layout.fillHeight: !view.compact
                Layout.preferredWidth: view.compact ? 0 : Skin.sizes.modelGroupWidth
                Layout.preferredHeight: view.compact ? Skin.sizes.optionHeader : 0
                Rectangle {
                    anchors.fill: parent
                    anchors.bottomMargin: view.compact ? 0 : Skin.radius.menu
                    color: Skin.colors.side
                }
                ModelGroups {
                    id: nav
                    anchors.fill: parent
                    anchors.margins: Skin.space.md
                    compact: view.compact
                    picker: picker
                    onChosen: key => view.chooseGroup(key)
                }
                Separator {
                    vertical: !view.compact
                    anchors.right: parent.right
                    anchors.bottom: parent.bottom
                    width: vertical ? Skin.sizes.border : parent.width
                    height: vertical ? parent.height : Skin.sizes.border
                }
            }

            ListView {
                id: results
                objectName: "modelResults"
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.margins: Skin.space.md
                clip: true
                boundsBehavior: Flickable.StopAtBounds
                currentIndex: -1
                keyNavigationEnabled: false
                model: picker.rows
                ScrollBar.vertical: ScrollBar {}
                header: Caption {
                    visible: view.showHint
                    width: results.width
                    height: visible ? implicitHeight : 0
                    text: view.labels.modelFavoriteHint
                    padding: Skin.space.row
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    color: Skin.colors.muted
                }
                delegate: ModelPickerRow {
                    width: results.width - Skin.space.tiny
                    picker: picker
                    onPicked: view.selected(modelData.key)
                    onStarred: view.desk.modelHistory.toggle(modelData.key)
                    onMove: direction => view.highlight(index + direction)
                }

                ColumnLayout {
                    visible: !results.count && !view.showHint
                    anchors.centerIn: parent
                    width: parent.width - Skin.space.xxl
                    spacing: Skin.space.lg
                    Caption {
                        Layout.fillWidth: true
                        text: picker.catalog.fetching && !picker.models.length ? view.labels.loading
                            : picker.searching ? view.labels.modelNotFound
                            : view.labels[picker.catalog.modelProblem] || view.labels.noModel
                        color: Skin.colors.muted
                        horizontalAlignment: Text.AlignHCenter
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                    }
                    DeskButton {
                        objectName: "modelRetry"
                        Layout.alignment: Qt.AlignHCenter
                        visible: picker.searching || !picker.catalog.fetching
                        text: picker.searching ? view.labels.modelClear : view.labels.reload
                        onClicked: {
                            if (picker.searching) {
                                search.clear()
                                view.focusSearch()
                            } else {
                                picker.catalog.refreshModels()
                            }
                        }
                    }
                }
            }
        }
    }
}
