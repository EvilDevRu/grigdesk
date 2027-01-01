pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

GridLayout {
    id: bar
    required property var board
    readonly property var labels: board.labels
    readonly property var view: board.view
    readonly property var feed: board.feed
    readonly property bool wide: board.width >= Skin.limits.boardWide
    readonly property bool full: board.width >= Skin.limits.boardTools
    readonly property bool split: board.width < Skin.limits.boardRoles
    readonly property bool phone: board.width < Skin.limits.phone
    readonly property bool iconOnly: board.width < Skin.limits.header || (!timing && !split && !wide)
    readonly property bool timing: view.timersOnly
    readonly property var dialog: [sources, filters, roles.popup, projects.popup].find(p => p.visible) || null
    readonly property var selected: view.chosen
    readonly property string sourceText: !selected.length ? labels.boardNone
        : view.selection === null ? labels.boardAllSources
        : selected.length === 1 ? selected[0].name : labels.boardSources + " · " + selected.length
    readonly property int inset: Skin.space.pageInset

    Layout.leftMargin: inset
    Layout.rightMargin: inset
    Layout.fillHeight: false
    columns: 4
    rowSpacing: 0
    columnSpacing: phone ? Skin.space.md : Skin.space.lg

    function focusSearch() {
        search.forceActiveFocus()
        search.selectAll()
    }

    // На узкой доске роли занимают ряд под поиском. При изменении ширины
    // перемещаем тот же набор кнопок, сохраняя выбор и открытое меню.
    RowLayout {
        visible: !bar.timing || bar.board.width >= Skin.limits.boardCompact
        Layout.row: 0
        Layout.column: 0
        Layout.preferredHeight: Skin.sizes.headingRow
        Layout.fillWidth: bar.split && !bar.timing
        spacing: Skin.space.md
        PanelTitle {
            Layout.fillWidth: bar.split
            title: bar.labels.board
            symbol: "board"
            compact: bar.phone
        }
        Separator {
            visible: !bar.split
            Layout.leftMargin: Skin.space.sm
            vertical: true
        }
    }
    TaskRoles {
        id: roles
        visible: !bar.timing
        Layout.row: bar.split ? 3 : 0
        Layout.column: bar.split ? 0 : 1
        Layout.columnSpan: bar.split ? 4 : 1
        Layout.leftMargin: bar.split ? -roles.inset : 0
        Layout.preferredHeight: bar.split ? Skin.sizes.listTabs : Skin.sizes.button
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        board: bar.board
    }
    RowLayout {
        visible: bar.timing
        Layout.row: 0
        Layout.column: 1
        Layout.preferredHeight: Skin.sizes.headingRow
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: bar.phone ? Skin.space.xs : Skin.space.md
        DeskButton {
            objectName: "board-close-timers"
            Layout.minimumWidth: 0
            symbol: "clock"
            text: bar.labels.boardTiming
            description: bar.labels.boardExitTimers
            selected: true
            rightPadding: Skin.sizes.iconDetail + Skin.space.xl
            onClicked: bar.board.closeTimers()
            Glyph {
                anchors.verticalCenter: parent.verticalCenter
                anchors.right: parent.right
                anchors.rightMargin: Skin.space.md
                name: "close"
                size: Skin.sizes.iconDetail
                ink: Skin.colors.accent
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: !bar.phone
            text: bar.view.timersIncomplete ? bar.labels.boardTimerPartial : bar.labels.boardAllSources
            color: bar.view.timersIncomplete ? Skin.colors.pending : Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Item {
            Layout.fillWidth: true
            visible: bar.phone
        }
        DeskButton {
            objectName: "board-refresh-timers"
            flatStyle: true
            symbol: "refresh"
            ink: bar.view.timersIncomplete ? Skin.colors.pending : Skin.colors.muted
            description: bar.view.timersIncomplete ? bar.labels.boardTimerPartial : bar.labels.reload
            enabled: !bar.feed.showLoading && !bar.feed.writer.running
            onClicked: bar.feed.refresh()
        }
    }
    Rectangle {
        Layout.row: 0
        Layout.column: 2
        implicitWidth: modes.implicitWidth + Skin.space.sm
        implicitHeight: modes.implicitHeight + Skin.space.sm
        radius: Skin.radius.card
        color: Skin.colors.side
        border.color: Skin.colors.line
        RowLayout {
            id: modes
            anchors.centerIn: parent
            spacing: Skin.space.micro
            Repeater {
                model: [bar.labels.boardList, bar.labels.boardKanban]
                delegate: DeskButton {
                    required property int index
                    required property string modelData
                    objectName: index ? "board-kanban" : "board-list"
                    text: bar.iconOnly ? "" : modelData
                    symbol: index ? "kanban" : "allProjects"
                    description: modelData
                    selected: bar.view.kanban === !!index
                    flatStyle: true
                    cornerRadius: Skin.radius.sm
                    onClicked: bar.view.kanban = !!index
                }
            }
        }
    }
    DeskButton {
        objectName: "board-new"
        visible: !bar.timing
        Layout.row: 0
        Layout.column: 3
        enabled: bar.feed.targets.length > 0 && !bar.feed.writer.running
        symbol: "plus"
        text: bar.iconOnly ? "" : bar.labels.boardNew
        description: enabled ? bar.labels.boardNew : bar.labels.boardNoCreate
        primary: true
        onClicked: bar.board.createTask()
    }

    Separator {
        visible: !bar.timing
        Layout.row: 1
        Layout.column: 0
        Layout.columnSpan: 4
        Layout.leftMargin: -bar.inset
        Layout.rightMargin: -bar.inset
        Layout.fillWidth: true
    }
    RowLayout {
        visible: !bar.timing
        Layout.row: 2
        Layout.column: 0
        Layout.columnSpan: 4
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.topMargin: Skin.space.headerGap
        Layout.bottomMargin: bar.split ? Skin.space.md : Skin.space.headerGap
        spacing: Skin.space.sm
        Search {
            id: search
            objectName: "section-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: bar.view.search
            clearLabel: bar.labels.clear
            placeholderText: bar.phone ? bar.labels.boardFind : bar.labels.boardSearch
            onTextChanged: bar.view.search = text
            onAccepted: {
                if (bar.view.rows.length) {
                    bar.board.openTask(bar.view.rows[0])
                }
            }
        }
        AbstractButton {
            id: pick
            objectName: "board-sources"
            Layout.preferredHeight: Skin.sizes.field
            Layout.preferredWidth: bar.phone ? Skin.sizes.icon * 3 + icons.spacing * 2 + Skin.space.xl
                : Skin.sizes.choiceWidth
            leftPadding: Skin.space.md
            rightPadding: leftPadding
            Accessible.name: bar.sourceText
            onClicked: sources.show(pick)
            background: ActionSurface {
                control: pick
                idle: Skin.colors.panel
                selected: bar.view.selection !== null
                border.width: Skin.sizes.border
                border.color: bar.feed.errors.length ? Skin.colors.pending : Skin.colors.line
            }
            contentItem: RowLayout {
                spacing: Skin.space.sm
                Row {
                    id: icons
                    spacing: -Skin.space.micro
                    Repeater {
                        model: Math.min(bar.selected.length, 3)
                        delegate: SourceMark {
                            required property int index
                            sourceInfo: bar.selected[index]
                            size: Skin.sizes.icon
                        }
                    }
                    Glyph {
                        visible: !bar.selected.length
                        name: "board"
                        size: Skin.sizes.iconSmall
                    }
                }
                Caption {
                    visible: !bar.phone
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: bar.sourceText
                    color: Skin.colors.soft
                    font.pixelSize: Skin.text.caption
                }
                Glyph {
                    visible: !bar.phone
                    name: "arrow"
                    size: Skin.sizes.iconArrow
                }
            }
        }
        Choice {
            id: projects
            objectName: "board-project"
            visible: bar.full
            Layout.preferredWidth: Skin.sizes.narrowField
            label: bar.labels.project
            items: bar.view.choices
            value: bar.view.project
            displayText: currentIndex < 0 ? bar.labels.boardProjectLost : currentText
            onPicked: id => bar.view.project = id
        }
        Separator {
            visible: bar.full
            Layout.leftMargin: Skin.space.xs
            vertical: true
        }
        DeskButton {
            objectName: "board-favorites"
            visible: !bar.phone
            symbol: "star"
            description: bar.labels.boardFavorites
            text: bar.full ? description : ""
            enabled: bar.view.canFilterFavorites
            selected: bar.view.favorites
            flatStyle: true
            onClicked: bar.view.favorites = !bar.view.favorites
        }
        DeskButton {
            id: freshButton
            objectName: "board-fresh"
            visible: bar.full
            Layout.preferredWidth: Math.ceil(freshSize.advanceWidth) + leftPadding + rightPadding
            TextMetrics {
                id: freshSize
                font: freshButton.labelFont
                text: bar.labels.boardFresh + "  88888"
            }
            readonly property int count: bar.view.tasks.filter(item =>
                item.fresh && bar.view.includes(item.driver.id)).length
            text: bar.labels.boardFresh + (count ? "  " + count : "")
            alignLeft: true
            flatStyle: true
            leftPadding: Skin.space.xl
            enabled: bar.view.canFilterFresh
            selected: bar.view.fresh
            onClicked: bar.view.fresh = !bar.view.fresh
            Dot {
                anchors.verticalCenter: parent.verticalCenter
                x: Skin.space.xs
            }
        }
        DeskButton {
            id: filterButton
            objectName: "board-filters"
            Layout.preferredHeight: Skin.sizes.field
            symbol: "options"
            description: bar.labels.boardFilters
            selected: bar.view.activeFilters > 0 || bar.view.sort !== "created"
            text: bar.wide ? description : ""
            onClicked: filters.show(filterButton)
        }
        DeskButton {
            id: updateButton
            visible: bar.wide
            Layout.preferredWidth: Math.min(Skin.sizes.narrowField,
                Math.max(implicitWidth, updateSize.advanceWidth + 2 * Skin.space.xl))
            TextMetrics {
                id: updateSize
                font: updateButton.labelFont
                text: bar.labels.loading
            }
            flatStyle: true
            symbol: bar.feed.errors.length ? "info" : ""
            ink: bar.feed.errors.length ? Skin.colors.pending : Skin.colors.muted
            font.pixelSize: Skin.text.caption
            leftPadding: bar.feed.errors.length ? Skin.space.md : Skin.space.xl
            text: bar.feed.errors.length ? bar.labels.boardAvailable + " "
                + (bar.feed.sources.length - bar.feed.errors.length) + "/" + bar.feed.sources.length
                : bar.feed.showLoading ? bar.labels.loading : bar.board.lastTime
            onClicked: sources.show(pick)
            Dot {
                visible: !bar.feed.errors.length && !bar.feed.showLoading
                anchors.verticalCenter: parent.verticalCenter
                x: Skin.space.xs
                color: Skin.colors.ok
            }
        }
        DeskButton {
            objectName: "section-refresh"
            visible: !bar.phone
            symbol: "refresh"
            flatStyle: true
            description: bar.labels.reload
            enabled: !bar.feed.showLoading && !bar.feed.writer.running
            onClicked: bar.feed.refresh()
        }
    }
    SourcePicker {
        id: sources
        board: bar.board
    }
    BoardFilters {
        id: filters
        board: bar.board
    }
}
