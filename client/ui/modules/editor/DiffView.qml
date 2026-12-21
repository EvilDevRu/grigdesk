pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: review
    required property var session
    readonly property var git: session.git
    readonly property var labels: session.labels
    readonly property var viewer: git.viewer
    readonly property var delta: viewer.data
    readonly property bool columns: width >= Skin.limits.editorTabs && !unified
    readonly property int gutter: width < Skin.limits.form ? Skin.space.gutter : Skin.sizes.shortRow
    readonly property int codeSize: session.desk.appearance.editorSize || session.desk.appearance.size
    readonly property int lineHeightPx: codeSize + Skin.space.row
    readonly property string family: session.desk.appearance.editorFont || mapping.oldLines.family
    readonly property real character: metrics.averageCharacterWidth
    property bool unified: false
    spacing: 0
    objectName: "editor-diff"

    /**
     * Для каждой раскладки у блока своё смещение. Оставляем несколько
     * предыдущих строк на экране, чтобы было видно контекст изменения.
     */
    function jump() {
        const row = mapping.mapping.offsets[viewer.index] || 0
        if (list.count) {
            list.positionViewAtIndex(Math.max(0, row - 4), ListView.Beginning)
        }
    }

    function openLine(line) {
        const path = delta.path
        git.endReview()
        session.files.open(path, line)
    }

    FontMetrics {
        id: metrics
        font.family: review.family
        font.pixelSize: review.codeSize
    }
    DiffRows {
        id: mapping
        data: review.delta
        columns: review.columns
    }
    Connections {
        target: review.viewer
        function onJump() {
            Qt.callLater(review.jump)
        }
    }
    onColumnsChanged: Qt.callLater(jump)
    onDeltaChanged: scroll.position = 0
    DiffHeader {
        Layout.fillWidth: true
        Layout.preferredWidth: 0
        Layout.minimumWidth: 0
        review: review
    }
    Separator { Layout.fillWidth: true }
    RowLayout {
        visible: !!review.viewer.conflict
        Layout.fillWidth: true
        Layout.margins: Skin.space.sm
        spacing: Skin.space.md
        Repeater {
            model: ["origin", "target"]
            Choice {
                required property string modelData
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                label: review.labels.editorConflict
                items: ["editorBase", "editorOurs", "editorTheirs", "editorWork"]
                    .map(id => ({id, label: review.labels[id]}))
                value: review.viewer[modelData]
                onPicked: id => {
                    review.viewer[modelData] = id
                    review.viewer.versions()
                }
            }
        }
    }
    Rectangle {
        Layout.fillWidth: true
        visible: review.columns && !review.viewer.conflict
        implicitHeight: Skin.sizes.fileRow
        color: Skin.colors.panel
        Repeater {
            model: 2
            Caption {
                required property int index
                readonly property bool disk: review.delta?.group === "disk"
                x: index * review.width / 2 + Skin.space.lg
                height: parent.height
                font.pixelSize: Skin.text.caption
                color: Skin.colors.muted
                text: index ? disk ? review.labels.editorLocal : review.labels.editorNew
                    : disk ? review.labels.editorRemote : review.labels.editorOld
            }
        }
    }
    Item {
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        StateMessage {
            anchors.centerIn: parent
            width: parent.width
            visible: !list.count
            labels: review.labels
            emptyText: labels.editorNoText
        }
        ListView {
            id: list
            objectName: "editor-diff-lines"
            anchors.fill: parent
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            model: mapping.count
            reuseItems: true
            ScrollBar.vertical: ScrollBar {}
            delegate: Item {
                id: row
                required property int index
                readonly property var line: mapping.at(index)
                readonly property bool changed: line.piece >= 0
                readonly property bool selected: changed && line.piece === review.viewer.index
                width: list.width
                height: review.lineHeightPx
                TapHandler {
                    onTapped: {
                        if (row.changed) {
                            review.viewer.index = row.line.piece
                        }
                    }
                    onDoubleTapped: {
                        if (row.line.right) {
                            review.openLine(row.line.right)
                        }
                    }
                }
                Repeater {
                    model: review.columns ? 2 : 1
                    Rectangle {
                        id: side
                        required property int index
                        readonly property bool old: review.columns ? index === 0 : !row.line.right
                        readonly property int number: old ? row.line.left : row.line.right
                        readonly property int opposite: !row.changed ? 0
                            : !review.columns ? row.line.pair || 0
                            : old ? row.line.right : row.line.left
                        readonly property var value: mapping.formatted(old, number, opposite)
                        readonly property color ink: old ? Skin.colors.warn : Skin.colors.ok
                        width: review.columns ? row.width / 2 : row.width
                        height: row.height
                        x: index * width
                        clip: true
                        color: row.changed ? number ? Qt.alpha(ink, row.selected ? 0.19 : 0.11)
                            : Skin.colors.side : "transparent"
                        Caption {
                            width: review.gutter - Skin.space.sm
                            height: parent.height
                            horizontalAlignment: Text.AlignRight
                            text: (review.columns ? side.number : row.line.left) || ""
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                        }
                        Caption {
                            visible: !review.columns
                            x: review.gutter
                            width: review.gutter - Skin.space.sm
                            height: parent.height
                            horizontalAlignment: Text.AlignRight
                            text: row.line.right || ""
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                        }
                        Caption {
                            id: sign
                            x: review.gutter * (review.columns ? 1 : 2)
                            height: parent.height
                            width: Skin.space.xl
                            color: side.ink
                            text: row.changed && side.number ? side.old ? "−" : "+" : ""
                        }
                        Item {
                            anchors.left: sign.right
                            anchors.right: parent.right
                            height: parent.height
                            clip: true
                            Rectangle {
                                visible: side.value.start !== undefined
                                x: code.x + (side.value.start || 0) * review.character
                                width: Math.max(Skin.sizes.emphasis,
                                    (side.value.length || 0) * review.character)
                                height: parent.height
                                color: Qt.alpha(side.ink, 0.35)
                            }
                            Caption {
                                id: code
                                objectName: "editor-preview-" + side.index + "-" + side.number
                                x: -scroll.position * scroll.extent
                                height: parent.height
                                color: row.changed ? Skin.colors.ink : Skin.colors.soft
                                font.family: review.family
                                font.pixelSize: review.codeSize
                                font.preferShaping: false
                                textFormat: Text.StyledText
                                text: side.value.text
                                elide: Text.ElideNone
                            }
                            Caption {
                                visible: !!side.value.noEnd
                                x: code.x + code.implicitWidth + Skin.space.md
                                height: parent.height
                                text: review.labels.editorNoNewline
                                color: Skin.colors.pending
                                font.pixelSize: Skin.text.caption
                            }
                        }
                        Rectangle {
                            visible: row.selected
                            width: Skin.sizes.mark
                            height: parent.height
                            color: side.ink
                        }
                    }
                }
            }
        }
        Separator {
            visible: review.columns
            vertical: true
            height: parent.height
            x: parent.width / 2
        }
        DragHandler {
            enabled: scroll.size < 1
            target: null
            yAxis.enabled: false
            property real start: 0
            onActiveChanged: start = scroll.position
            onActiveTranslationChanged: {
                if (active) {
                    scroll.moveTo(start - activeTranslation.x / scroll.extent)
                }
            }
        }
        WheelHandler {
            enabled: scroll.size < 1
            target: null
            acceptedModifiers: Qt.ShiftModifier
            onWheel: event => {
                const delta = event.pixelDelta.x || event.pixelDelta.y || event.angleDelta.x
                    || event.angleDelta.y
                scroll.moveTo(scroll.position - delta / scroll.extent)
                event.accepted = true
            }
        }
        ScrollBar {
            id: scroll
            readonly property int span: Math.max(1, list.width / (review.columns ? 2 : 1)
                - review.gutter * (review.columns ? 1 : 2) - Skin.space.xl)
            readonly property int suffix: mapping.before.noEnd || mapping.after.noEnd
                ? metrics.advanceWidth(review.labels.editorNoNewline) : 0
            readonly property int extent: Math.ceil(mapping.longest * review.character)
                + Skin.space.xl + suffix
            function moveTo(value) {
                position = Math.max(0, Math.min(1 - size, value))
            }
            orientation: Qt.Horizontal
            anchors.bottom: parent.bottom
            width: parent.width
            size: Math.min(1, span / extent)
            onSizeChanged: moveTo(position)
            policy: size < 1 ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
        }
    }
}
