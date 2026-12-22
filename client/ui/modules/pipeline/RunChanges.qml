pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    objectName: "pipeline-changes"
    required property var pane
    readonly property var labels: pane.labels
    readonly property var feed: pane.feed
    readonly property var diff: feed.diff
    readonly property var files: diff?.files || []
    readonly property var file: files.find(item => key(item) === pane.panel.selectedFile) || files[0]
    readonly property string fileKey: file ? key(file) : ""
    readonly property bool single: width < Skin.limits.pipelineResult
    property bool reading: !!pane.panel.selectedFile
    spacing: 0

    function key(entry) {
        return entry.repo + "/" + entry.path
    }

    // Список файлов заменён сравнением только в узком окне.
    // На широком экране переход на уровень выше обрабатывает карточка.
    function goBack() {
        if (single && reading) {
            reading = false
            return true
        }
        return false
    }

    ReadProblem {
        Layout.fillWidth: true
        Layout.margins: Skin.space.lg
        panel: view.pane.panel
        channel: view.feed.changes
        onAgain: view.feed.loadExtras(true)
    }
    RunText {
        Layout.fillWidth: true
        Layout.margins: Skin.space.lg
        visible: !!view.diff?.failed?.length
        color: Skin.colors.warn
        text: view.labels.pipeMissingRepo.replace("{repo}", view.diff?.failed?.join(", ") || "")
    }
    StateMessage {
        visible: !!view.diff && !view.files.length && !view.diff.failed?.length
        labels: view.labels
        emptyText: labels.pipeNoChanges
        Layout.fillWidth: true
        Layout.margins: Skin.space.xxl
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        spacing: 0
        ListView {
            id: paths
            Layout.fillHeight: true
            Layout.fillWidth: view.single
            Layout.preferredWidth: Math.min(view.width * 0.38, Skin.sizes.pipelineQueue)
            Layout.margins: Skin.space.lg
            visible: !view.single || !view.reading
            model: view.files
            clip: true
            reuseItems: true
            ScrollBar.vertical: ScrollBar {}
            delegate: FileDelta {
                required property var modelData
                required property int index
                objectName: "pipeline-file-" + index
                entry: modelData
                showRepo: true
                selected: !!view.file && view.key(view.file) === view.key(entry)
                width: paths.width
                onClicked: {
                    view.pane.panel.selectedFile = view.key(entry)
                    view.reading = true
                }
            }
        }
        Separator {
            visible: !view.single && !!view.file
            vertical: true
            Layout.fillHeight: true
        }
        ColumnLayout {
            visible: !!view.file && (!view.single || view.reading)
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
            spacing: 0
            RowLayout {
                Layout.fillWidth: true
                Layout.margins: Skin.space.md
                spacing: Skin.space.sm
                DeskButton {
                    objectName: "pipeline-files-back"
                    symbol: "back"
                    description: view.labels.editorFiles
                    flatStyle: true
                    visible: view.single
                    onClicked: view.reading = false
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    elide: Text.ElideMiddle
                    text: [view.file?.oldPath, view.file?.path].filter(Boolean).join(" → ")
                    font.weight: Skin.text.strong
                }
                DeskButton {
                    symbol: "up"
                    description: view.labels.pipePrevDiff
                    flatStyle: true
                    enabled: code.piece > 0
                    onClicked: code.jump(code.piece - 1)
                }
                DeskButton {
                    symbol: "down"
                    description: view.labels.pipeNextDiff
                    flatStyle: true
                    enabled: code.piece + 1 < mapping.mapping.offsets.length
                    onClicked: code.jump(code.piece + 1)
                }
            }
            Separator {
                Layout.fillWidth: true
            }
            StateMessage {
                Layout.fillWidth: true
                Layout.margins: Skin.space.lg
                visible: !code.count
                labels: view.labels
                emptyText: view.file?.binary ? labels.pipeBinary : view.file?.tooBig
                    ? labels.pipeLarge : labels.editorNoText
            }
            DiffRows {
                id: mapping
                data: view.file || null
                columns: false
            }
            ListView {
                id: code
                objectName: "pipeline-lines"
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumHeight: 0
                clip: true
                reuseItems: true
                model: mapping.count
                ScrollBar.vertical: ScrollBar {}
                property int piece: 0

                // На новом файле переходим к первой правке с контекстом.
                // Список сохраняет строки до и после блока для прокрутки.
                function jump(index) {
                    piece = index
                    const row = mapping.mapping.offsets[index] || 0
                    if (count) {
                        positionViewAtIndex(Math.max(0, row - 3), ListView.Beginning)
                    }
                }
                Connections {
                    target: view
                    function onFileKeyChanged() {
                        Qt.callLater(code.jump, 0)
                    }
                }
                Component.onCompleted: Qt.callLater(jump, 0)
                delegate: Rectangle {
                    id: line
                    required property int index
                    readonly property var row: mapping.at(index)
                    readonly property bool old: !row.right
                    readonly property bool changed: row.piece >= 0
                    readonly property color tone: old ? Skin.colors.warn : Skin.colors.ok
                    readonly property var value: mapping.formatted(old, row.right || row.left, row.pair || 0)
                    width: code.width
                    height: Math.max(Skin.sizes.usageLine, content.implicitHeight + Skin.space.sm)
                    color: changed ? Qt.alpha(tone, row.piece === code.piece ? 0.17 : 0.09) : "transparent"
                    RowLayout {
                        id: content
                        anchors.verticalCenter: parent.verticalCenter
                        width: parent.width
                        spacing: Skin.space.sm
                        Caption {
                            Layout.preferredWidth: Skin.sizes.shortRow
                            Layout.alignment: Qt.AlignTop
                            horizontalAlignment: Text.AlignRight
                            text: line.row.right || line.row.left || ""
                            font.pixelSize: Skin.text.caption
                            color: Skin.colors.muted
                        }
                        Caption {
                            Layout.alignment: Qt.AlignTop
                            Layout.preferredWidth: Skin.space.lg
                            text: line.changed ? line.old ? "−" : "+" : ""
                            color: line.tone
                        }
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            Layout.rightMargin: Skin.space.md
                            text: line.value.text + (line.value.noEnd ? " ↵̸" : "")
                            textFormat: Text.StyledText
                            font.family: mapping.family
                            font.pixelSize: Skin.text.body
                            color: line.changed ? line.tone : Skin.colors.soft
                            wrapMode: Text.Wrap
                            elide: Text.ElideNone
                        }
                    }
                }
            }
        }
    }
}
