pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: view
    objectName: "pipeline-changes"
    required property var pane
    readonly property var labels: pane.labels
    readonly property var feed: pane.feed
    readonly property var diff: feed.diff
    readonly property var group: pane.fileGroup
    readonly property var files: group.files
    readonly property var file: files.find(item => group.pathFor(item) === pane.panel.selectedFile)
        || files[0]
    readonly property string fileKey: file ? group.pathFor(file) : ""
    readonly property bool single: width < Skin.limits.pipelineResult
    property bool reading: !!pane.panel.selectedFile
    spacing: 0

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
        RunFiles {
            pane: view.pane
            selectedPath: view.fileKey
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.fillWidth: view.single
            Layout.minimumWidth: 0
            Layout.preferredWidth: Math.min(view.width * 0.38, Skin.sizes.pipelineQueue) + 2 * Skin.space.lg
            visible: !!view.file && (!view.single || !view.reading)
            onPicked: path => {
                view.pane.panel.selectedFile = path
                view.reading = true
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
                    objectName: "pipeline-diff-path"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    elide: Text.ElideMiddle
                    text: (view.file?.repo ? view.file.repo + " / " : "")
                        + [view.file?.oldPath, view.file?.path].filter(Boolean).join(" → ")
                    font.weight: Skin.text.strong
                    ToolTip.visible: pathHover.hovered && truncated
                    ToolTip.text: Format.tooltip(text)
                    ToolTip.delay: Skin.motion.hint
                    HoverHandler {
                        id: pathHover
                    }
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
            ListAnchor {
                id: readingPosition
                view: code
            }
            ListView {
                id: code
                objectName: "pipeline-lines"
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumHeight: 0
                clip: true
                reuseItems: true
                readonly property int total: mapping.count
                onTotalChanged: readingPosition.resize(total)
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
                Connections {
                    target: mapping
                    function onMappingChanged() {
                        code.piece = Math.max(0, Math.min(code.piece, mapping.mapping.offsets.length - 1))
                    }
                }
                Component.onCompleted: {
                    readingPosition.resize(total)
                    Qt.callLater(jump, 0)
                }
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
