pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

/**
 * Заголовок остаётся на месте, пока список прокручивается. У репозиториев и
 * ворктри разные позиции прокрутки, но общие поиск и клавиатурная навигация.
 */
Item {
    id: section

    required property var picker
    required property var entries
    required property string listName
    required property string title
    required property int rowHeight
    property string ownerLabel: ""
    property string emptyText: ""
    property string busyText: picker.labels.loading
    property bool loading: false
    readonly property bool moving: list.moving || list.dragging
    readonly property alias view: list
    readonly property int count: rows.count
    readonly property int headerHeight: title ? Skin.sizes.workspaceHeader : 0
    property bool scrolled: false

    /**
     * Переставляем существующие строки по ключу, чтобы ответ каталога не
     * уничтожал делегат под указателем и не переключал выбранную ветку.
     */
    function reconcile(reset, reveal) {
        const previous = list.currentIndex >= 0 ? rows.get(list.currentIndex)?.rowKey : ""

        for (let i = 0; i < entries.length; ++i) {
            const entry = entries[i]
            let index = i

            while (index < rows.count && rows.get(index).rowKey !== entry.rowKey) {
                ++index
            }

            if (index === rows.count) {
                rows.insert(i, entry)
            } else {
                if (index !== i) {
                    rows.move(index, i, 1)
                }

                rows.set(i, entry)
            }
        }

        if (rows.count > entries.length) {
            rows.remove(entries.length, rows.count - entries.length)
        }

        if (reset) {
            scrolled = false
            list.positionViewAtBeginning()
        }

        const current = entries.findIndex(entry => entry.rowCurrent)
        const saved = reset ? -1 : entries.findIndex(entry => entry.rowKey === previous)
        const initial = reveal && current >= 0 ? current : saved

        list.currentIndex = initial >= 0 ? initial : nextIndex(-1, 1)

        if (!scrolled) {
            Qt.callLater(ensureVisible)
        }
    }

    /**
     * При смене размера или приходе веток выделенная строка может переехать
     * за край. Ручная прокрутка имеет приоритет над автоматической.
     */
    function ensureVisible() {
        if (visible && !scrolled && list.currentIndex >= 0 && !moving) {
            list.forceLayout()

            if ((list.currentIndex + 1) * rowHeight <= list.height) {
                list.positionViewAtBeginning()
            } else {
                list.positionViewAtIndex(list.currentIndex, ListView.Contain)
            }
        }
    }

    /**
     * Возвращаем отрицательный индекс у границы. Выбор продолжится в соседнем
     * списке без захода на пустые строки или недоступные при задаче ворктри.
     */
    function nextIndex(start, delta) {
        for (let i = start + delta; i >= 0 && i < rows.count; i += delta) {
            const row = rows.get(i)

            if (row.rowEnabled && row.rowType !== "empty") {
                return i
            }
        }

        return -1
    }

    /**
     * Стрелки снова привязывают прокрутку к курсору. У скрытой группы
     * нет видимой строки, поэтому переводить в неё фокус нельзя.
     */
    function focusIndex(index) {
        if (index < 0 || !visible) {
            return false
        }

        scrolled = false
        list.currentIndex = index
        list.forceActiveFocus()
        ensureVisible()

        return true
    }

    function choose(index) {
        if (index >= 0 && index < rows.count) {
            scrolled = false
            list.currentIndex = index
            picker.activateRow(rows.get(index))
        }
    }

    RowLayout {
        visible: !!section.title
        anchors.left: parent.left
        anchors.right: parent.right
        anchors.margins: Skin.space.md
        height: section.headerHeight
        spacing: Skin.space.md

        Caption {
            text: section.title
            color: Skin.colors.soft
            font.weight: Skin.text.strong
        }
        Badge {
            objectName: section.listName + "-count"
            labelText: String(section.count)
            tone: Skin.colors.muted
            subtle: true
        }
        Item {
            Layout.fillWidth: true
        }
        Caption {
            objectName: section.listName + "-owner"
            visible: !!section.ownerLabel
            Layout.minimumWidth: 0
            text: section.ownerLabel
            elide: Text.ElideMiddle
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
            ToolTip.visible: truncated && hover.hovered
            ToolTip.text: Format.tooltip(text)
            ToolTip.delay: Skin.motion.hint
            HoverHandler {
                id: hover
            }
        }
    }

    ListView {
        id: list
        objectName: section.listName
        Accessible.name: section.title || section.picker.searchPlaceholder
        anchors.fill: parent
        anchors.topMargin: section.headerHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        snapMode: ListView.SnapToItem
        cacheBuffer: 0
        activeFocusOnTab: count > 0
        keyNavigationEnabled: false
        highlightMoveDuration: 0

        model: ListModel {
            id: rows
        }

        onHeightChanged: Qt.callLater(section.ensureVisible)
        onMovementStarted: section.scrolled = true
        onMovementEnded: section.picker.resumeReconcile()
        onDraggingChanged: section.picker.resumeReconcile()
        Keys.onDownPressed: section.picker.moveSelection(section, 1)
        Keys.onUpPressed: section.picker.moveSelection(section, -1)
        Keys.onRightPressed: section.picker.focusColumn(1)
        Keys.onLeftPressed: section.picker.focusColumn(-1)
        Keys.onReturnPressed: section.choose(currentIndex)
        Keys.onEnterPressed: section.choose(currentIndex)

        ScrollBar.vertical: ScrollBar {
            id: scroll
            policy: size < 1 ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
            padding: Skin.space.hairline
            contentItem: Rectangle {
                implicitWidth: Skin.space.xs
                radius: Skin.radius.sm
                color: scroll.pressed ? Skin.colors.accent : Skin.colors.muted
                opacity: scroll.hovered || scroll.pressed ? 1 : 0.5
            }
        }
        delegate: WorkspaceRow {
            picker: section.picker
            width: list.width - (scroll.visible ? scroll.width : 0)
            height: section.rowHeight
            onChosen: section.choose(index)
        }
    }

    StateMessage {
        objectName: section.listName + "-state"
        anchors.fill: list
        anchors.margins: Skin.space.md
        visible: !section.count
        labels: section.picker.labels
        busy: section.loading
        busyText: section.busyText
        filtered: !!section.picker.activeQuery.trim()
        emptyText: section.emptyText
    }
}
