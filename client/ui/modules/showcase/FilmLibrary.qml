pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: library
    required property ShowcaseSession studio
    required property var memory
    readonly property var labels: studio.labels
    readonly property bool compact: width < Skin.limits.phone
    readonly property var filters: [
        {id: "", label: labels.filmAll},
        {id: "draft", label: labels.filmDrafts},
        {id: "building", label: labels.filmRunning},
        {id: "done", label: labels.filmFinished}
    ]
    readonly property string query: search.text.trim().toLowerCase()
    readonly property var matches: studio.movies.filter(item => matchesState(item.state)
        && (item.title + " " + item.targetLabel).toLowerCase().includes(query))
    property string filter: memory.filter || ""
    property bool linear: memory.linear || false

    spacing: Skin.space.lg

    function matchesState(state) {
        if (filter === "draft") {
            return ["draft", "ready", "blocked"].includes(state)
        }
        return !filter || state === filter
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        Search {
            id: search
            objectName: "film-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.maximumWidth: library.compact ? library.width : Skin.sizes.taskDetail
            text: library.memory.search || ""
            placeholderText: library.labels.filmSearch
            clearLabel: library.labels.clear
            onTextChanged: library.memory.search = text
        }
        Item {
            visible: !library.compact
            Layout.fillWidth: true
        }
        DeskButton {
            objectName: "film-create"
            enabled: library.studio.writable && !library.studio.failed
            primary: true
            symbol: "plus"
            text: library.width < Skin.limits.narrowBar ? "" : library.labels.filmNew
            description: library.labels.filmNew
            onClicked: library.studio.start()
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.xs
        Repeater {
            model: library.filters
            delegate: DeskButton {
                required property var modelData
                objectName: "film-filter-" + modelData.id
                Layout.minimumWidth: 0
                Layout.fillWidth: library.compact
                selected: library.filter === modelData.id
                text: modelData.label
                flatStyle: true
                leftPadding: library.compact ? Skin.space.tiny : Skin.space.lg
                rightPadding: leftPadding
                onClicked: {
                    library.filter = modelData.id
                    library.memory.filter = library.filter
                }
            }
        }
        Item {
            visible: !library.compact
            Layout.fillWidth: true
        }
        Caption {
            visible: !library.compact
            text: library.labels.filmCount.replace("{count}", library.matches.length)
            color: Skin.colors.muted
            Layout.rightMargin: Skin.space.lg
        }
        DeskButton {
            visible: !library.compact
            objectName: "film-grid"
            selected: !library.linear
            flatStyle: true
            symbol: "board"
            description: library.labels.filmGrid
            onClicked: {
                library.linear = false
                library.memory.linear = false
            }
        }
        DeskButton {
            visible: !library.compact
            objectName: "film-list"
            selected: library.linear
            flatStyle: true
            symbol: "allProjects"
            description: library.labels.filmList
            onClicked: {
                library.linear = true
                library.memory.linear = true
            }
        }
    }

    GridView {
        id: grid
        objectName: "film-library"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        readonly property bool rows: library.compact || library.linear
        readonly property int columns: rows ? 1 : Math.max(2, Math.floor(width / Skin.sizes.sshDirectory))
        readonly property int gap: rows ? Skin.space.md : Skin.space.xl
        cellWidth: Math.floor(width / columns)
        cellHeight: rows ? Skin.sizes.taskPhone : Skin.sizes.expandedComposer + Skin.space.xxl
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        model: library.matches
        ScrollBar.vertical: ScrollBar {}
        delegate: FilmCard {
            required property int index
            objectName: "film-row-" + index
            studio: library.studio
            compact: grid.rows
            width: grid.cellWidth - grid.gap
            height: grid.cellHeight - grid.gap
        }
        StateMessage {
            anchors.centerIn: parent
            width: parent.width - Skin.space.xl
            visible: !grid.count && !library.studio.listFailure && !library.studio.busy
            labels: library.labels
            busy: library.studio.reading
            filtered: !!library.query || !!library.filter
            emptyText: library.labels.filmEmpty
        }
    }

    Caption {
        visible: library.studio.demo
        Layout.fillWidth: true
        text: library.labels.filmDemo
        color: Skin.colors.muted
        wrapMode: Text.Wrap
        font.pixelSize: Skin.text.caption
    }
}
