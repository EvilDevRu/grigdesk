pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import QtQuick.Dialogs
import "../../components"
import "../../theme"

Rectangle {
    id: panel

    required property var session
    required property bool narrow
    readonly property var labels: session.labels
    readonly property var clock: session.clock
    readonly property int inset: narrow ? Skin.space.lg : Skin.space.section
    readonly property bool shortView: height < Skin.limits.videoShort
    property bool finding: !!clock.filter
    property bool options: false
    property string notice: ""
    color: Skin.colors.side

    // Без фильтра индекс реплики совпадает с позицией в списке. Во время
    // поиска не уводим человека от его текущей выдачи при воспроизведении.
    function centerCue() {
        if (clock.plain || !clock.follow || clock.filter || clock.index < 0 || !visible) {
            return
        }
        if (shortView) {
            list.positionViewAtIndex(clock.index, ListView.Center)
        } else {
            const before = Math.max(1, Math.floor(list.height / (Skin.sizes.taskRow * 2)) - 1)
            list.positionViewAtIndex(Math.max(0, clock.index - before), ListView.Beginning)
        }
    }

    function copy() {
        session.readers.videoFiles.copy(clock.fullText)
        notice = labels.copied
        resetNotice.restart()
    }

    Component.onCompleted: Qt.callLater(centerCue)
    onHeightChanged: Qt.callLater(centerCue)
    onVisibleChanged: Qt.callLater(centerCue)
    Connections {
        target: panel.clock
        function onIndexChanged() {
            if (panel.clock.follow && !list.moving) {
                Qt.callLater(panel.centerCue)
            }
        }
        function onFollowChanged() {
            Qt.callLater(panel.centerCue)
        }
        function onFilterChanged() {
            Qt.callLater(panel.centerCue)
        }
        function onPlainChanged() {
            Qt.callLater(panel.centerCue)
        }
    }
    Timer {
        id: resetNotice
        interval: Skin.motion.copied
        onTriggered: panel.notice = ""
    }

    FileDialog {
        id: save
        title: panel.labels.videoExport
        fileMode: FileDialog.SaveFile
        defaultSuffix: "txt"
        nameFilters: ["TXT (*.txt)"]
        onAccepted: {
            panel.session.readers.videoFiles.fetch({
                module: "video",
                kind: "export",
                url: selectedFile.toString(),
                text: panel.clock.fullText
            })
        }
    }

    Separator {
        visible: !panel.narrow
        vertical: true
        height: parent.height
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.leftMargin: panel.inset
        anchors.rightMargin: panel.inset
        spacing: 0

        RowLayout {
            Layout.fillWidth: true
            Layout.preferredHeight: panel.narrow ? Skin.sizes.navigation : Skin.sizes.heading
            spacing: Skin.space.sm
            Caption {
                Layout.maximumWidth: panel.width * 0.6
                text: panel.labels.videoTranscript
                font.pixelSize: panel.narrow ? Skin.text.compactTitle : Skin.text.title
                font.weight: Skin.text.bold
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                color: Skin.colors.muted
                text: panel.clock.filter ? panel.clock.results.length + " / " + panel.clock.cues.length
                    : panel.narrow ? panel.clock.cues.length
                    : panel.session.countText(panel.clock.cues.length,
                        panel.labels.videoCueOne, panel.labels.videoCueFew, panel.labels.videoCueMany)
            }
            DeskButton {
                visible: panel.narrow
                flatStyle: true
                symbol: panel.finding ? "close" : "search"
                description: panel.finding ? panel.labels.videoCloseSearch : panel.labels.videoFind
                onClicked: {
                    panel.finding = !panel.finding
                    panel.options = false
                    if (panel.finding) {
                        search.forceActiveFocus()
                    } else {
                        panel.clock.filter = ""
                    }
                }
            }
            DeskButton {
                objectName: "videoCopy"
                visible: !panel.narrow
                flatStyle: true
                symbol: "copy"
                enabled: !!panel.clock.fullText
                description: panel.labels.videoCopy
                onClicked: panel.copy()
            }
            DeskButton {
                flatStyle: true
                symbol: panel.narrow ? "more" : "download"
                description: panel.narrow ? panel.labels.boardMore : panel.labels.videoExport
                enabled: panel.narrow || !!panel.clock.fullText
                onClicked: {
                    if (panel.narrow) {
                        panel.options = !panel.options
                    } else {
                        save.open()
                    }
                }
            }
        }

        Search {
            id: search
            objectName: "videoSearch"
            Layout.fillWidth: true
            Layout.bottomMargin: Skin.space.sm
            visible: !panel.narrow || panel.finding
            clearLabel: panel.labels.clear
            placeholderText: panel.labels.videoFind
            text: panel.clock.filter
            onTextChanged: panel.clock.filter = text
        }
        RowLayout {
            Layout.fillWidth: true
            visible: !panel.narrow || panel.options
            spacing: Skin.space.sm
            Repeater {
                model: [panel.labels.videoCues, panel.labels.videoPlain]
                DeskButton {
                    required property int index
                    required property string modelData
                    objectName: "videoTab" + index
                    Layout.minimumWidth: 0
                    flatStyle: true
                    tabStyle: true
                    selected: panel.clock.plain === !!index
                    text: modelData
                    onClicked: {
                        panel.clock.plain = !!index
                        panel.options = false
                    }
                }
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                visible: panel.narrow
                flatStyle: true
                symbol: "copy"
                enabled: !!panel.clock.fullText
                description: panel.labels.videoCopy
                onClicked: panel.copy()
            }
            DeskButton {
                visible: panel.narrow
                flatStyle: true
                symbol: "download"
                enabled: !!panel.clock.fullText
                description: panel.labels.videoExport
                onClicked: save.open()
            }
        }
        Separator {
            Layout.fillWidth: true
            visible: !panel.narrow || panel.options
        }

        Caption {
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.sm
            visible: !!text
            text: panel.notice || (!panel.narrow ? "" : panel.session.planError
                ? panel.session.message(panel.session.planError)
                : panel.session.truncated ? panel.labels.videoTruncated : "")
            wrapMode: Text.Wrap
            color: panel.notice ? Skin.colors.accent : Skin.colors.pending
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.topMargin: Skin.space.sm
            Layout.bottomMargin: Skin.space.sm
            Caption {
                anchors.centerIn: parent
                width: parent.width
                visible: !panel.clock.results.length
                text: panel.clock.filter ? panel.labels.videoNoMatch : panel.labels.videoNoSpeech
                color: Skin.colors.muted
                wrapMode: Text.Wrap
                horizontalAlignment: Text.AlignHCenter
            }
            ListView {
                id: list
                objectName: "videoCues"
                visible: !panel.clock.plain
                readonly property int edge: panel.narrow ? Skin.space.sm : Skin.space.lg
                x: -edge
                width: parent.width + edge * 2
                height: parent.height
                clip: true
                spacing: Skin.space.xs
                model: panel.clock.results
                boundsBehavior: Flickable.StopAtBounds
                ScrollBar.vertical: ScrollBar {}
                delegate: TranscriptRow {
                    width: list.width
                    session: panel.session
                    narrow: panel.narrow
                }
            }

            ScrollView {
                id: plain
                anchors.fill: parent
                visible: panel.clock.plain
                clip: true
                contentWidth: availableWidth
                TextArea {
                    objectName: "videoFullText"
                    text: panel.clock.plain ? panel.clock.visibleText : ""
                    color: Skin.colors.soft
                    readOnly: true
                    selectByMouse: true
                    textFormat: TextEdit.PlainText
                    wrapMode: TextEdit.Wrap
                    font.pixelSize: Skin.text.label
                    background: Item {}
                }
            }
        }

        Separator {
            Layout.fillWidth: true
            visible: footer.visible
        }
        RowLayout {
            id: footer
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.formRow
            visible: (!panel.shortView || panel.options) && !panel.clock.plain
            spacing: Skin.space.sm
            Glyph {
                name: "follow"
                ink: Skin.colors.muted
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: panel.labels.videoFollow
                color: Skin.colors.soft
            }
            DeskToggle {
                objectName: "videoFollow"
                label: panel.labels.videoFollow
                checked: panel.clock.follow
                onClicked: panel.clock.follow = !panel.clock.follow
            }
        }
    }

    Connections {
        target: panel.session.readers.videoFiles
        function onReceived(page) {
            if (page.saved !== undefined) {
                panel.notice = page.saved ? panel.labels.videoSaved : panel.labels.videoSaveError
                resetNotice.restart()
            }
        }
    }
}
