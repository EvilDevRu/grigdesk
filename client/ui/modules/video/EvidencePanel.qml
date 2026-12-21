pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: pane
    required property var page
    readonly property var session: page.session
    readonly property var draft: page.draft
    readonly property var labels: session.labels
    readonly property var clock: session.clock
    readonly property var evidence: session.evidence
    readonly property bool attachments: page.destination.attachments
    readonly property bool cutting: evidence.cutting === draft
    readonly property bool busy: !!evidence.cutting || !page.editable
    readonly property bool compact: !page.columns
    readonly property bool timed: draft.at >= 0
    property bool showFrame: false

    spacing: compact ? Skin.space.lg : Skin.space.xl
    onDraftChanged: showFrame = false

    RowLayout {
        visible: pane.timed
        Layout.fillWidth: true
        Caption {
            Layout.fillWidth: true
            text: pane.labels.videoAt
            font.pixelSize: Skin.text.title
            font.weight: Skin.text.strong
        }
        DeskButton {
            flatStyle: true
            selected: true
            symbol: "play"
            iconSize: Skin.sizes.iconDetail
            implicitHeight: Skin.sizes.smallSwatch
            text: pane.clock.time(pane.draft.at)
            description: pane.labels.videoLink
            onClicked: pane.session.review(pane.draft.at)
        }
    }

    Loader {
        visible: active
        active: pane.timed && !pane.showFrame && (!pane.compact || !!pane.draft.clip)
        Layout.fillWidth: true
        Layout.preferredHeight: width * 9 / 16 + Skin.sizes.button + Skin.space.md
        sourceComponent: MeetingPlayer {
            session: pane.session
            draft: pane.draft
        }
    }

    Image {
        visible: pane.timed && pane.showFrame && !!source.toString()
        Layout.fillWidth: true
        Layout.preferredHeight: width * 9 / 16
        source: pane.showFrame ? (pane.session.demo ? "demo.jpg" : pane.evidence.image) : ""
        fillMode: Image.PreserveAspectFit
        cache: false
    }

    Rectangle {
        Layout.fillWidth: true
        implicitHeight: quote.implicitHeight + Skin.space.xl * 2
        visible: !!phrase.text && !pane.compact
        color: Skin.colors.active
        radius: Skin.radius.card
        Rectangle {
            y: Skin.space.md
            width: Skin.sizes.mark
            height: parent.height - y * 2
            color: Skin.colors.accent
            radius: Skin.radius.mark
        }
        RowLayout {
            id: quote
            anchors.fill: parent
            anchors.margins: Skin.space.xl
            spacing: Skin.space.lg
            Glyph {
                Layout.alignment: Qt.AlignTop
                name: "quote"
                ink: Skin.colors.accent
            }
            Caption {
                id: phrase
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: pane.session.quote(pane.draft)
                wrapMode: Text.Wrap
                lineHeight: Skin.text.reading
                font.pixelSize: Skin.text.label
            }
        }
    }

    DeskButton {
        objectName: "videoShowCue"
        visible: pane.timed && !pane.compact
        text: pane.labels.videoShowCue
        flatStyle: true
        symbol: "forward"
        ink: Skin.colors.accent
        labelWeight: Skin.text.strong
        onClicked: pane.session.review(pane.draft.at)
    }

    Separator {
        Layout.fillWidth: true
        visible: pane.timed
    }

    Caption {
        Layout.fillWidth: true
        visible: pane.timed && pane.attachments
        font.pixelSize: Skin.text.compactTitle
        font.weight: Skin.text.strong
        text: pane.labels.videoAttach
    }

    RowLayout {
        Layout.fillWidth: true
        visible: !!pane.draft.frame && pane.attachments
        ItemDelegate {
            id: frame
            objectName: "videoAttachFrame"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            enabled: pane.page.editable
            checked: pane.draft.includeFrame
            Accessible.name: pane.labels.videoFrame
            onClicked: pane.draft.includeFrame = !pane.draft.includeFrame
            background: ActionSurface { control: frame }
            contentItem: FileOption {
                checked: frame.checked
                text: pane.labels.videoFrame
                stamp: pane.clock.time(pane.draft.frame?.at)
            }
        }
        DeskButton {
            enabled: pane.session.demo || !!pane.evidence.image
            flatStyle: true
            symbol: pane.showFrame ? "video" : "image"
            description: pane.showFrame ? pane.labels.videoPreview : pane.labels.videoShowFrame
            onClicked: pane.showFrame = !pane.showFrame
        }
    }

    Caption {
        visible: !!pane.evidence.error
        Layout.fillWidth: true
        wrapMode: Text.Wrap
        color: Skin.colors.warn
        text: pane.labels.videoFrameFailure
    }

    ItemDelegate {
        id: clip
        objectName: "videoAttachClip"
        Layout.fillWidth: true
        visible: pane.timed && pane.attachments
        enabled: !pane.busy
        checked: pane.draft.includeClip
        Accessible.name: pane.labels.videoClip
        onClicked: {
            if (pane.draft.clip) {
                pane.draft.includeClip = !pane.draft.includeClip
            } else {
                pane.showFrame = false
                pane.evidence.cut(pane.draft, pane.draft.window)
            }
        }
        background: ActionSurface { control: clip }
        contentItem: FileOption {
            checked: clip.checked
            text: pane.cutting ? pane.labels.videoMaking : pane.labels.videoClip
            stamp: pane.draft.clip ? pane.clock.time(pane.draft.clip.from) + " – "
                + pane.clock.time(pane.draft.clip.to) : "±" + pane.clock.time(pane.draft.window)
        }
    }
    Caption {
        visible: !!pane.draft.clipError
        text: pane.session.message(pane.draft.clipError)
        color: Skin.colors.warn
        wrapMode: Text.Wrap
        Layout.fillWidth: true
    }
    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.gutter
        visible: !!pane.draft.clip && pane.attachments && pane.draft.includeClip
        Caption {
            Layout.fillWidth: true
            color: Skin.colors.muted
            text: pane.draft.clip ? pane.clock.time(pane.draft.clip.to - pane.draft.clip.from)
                + "  ·  " + pane.session.size(pane.draft.clip.bytes) : ""
        }
        DeskButton {
            objectName: "videoWider"
            visible: pane.draft.window < 60 && pane.page.editable
            text: pane.labels.videoWider
            symbol: "plus"
            enabled: !pane.busy
            onClicked: pane.evidence.cut(pane.draft, pane.draft.window + 15)
        }
    }
    RowLayout {
        Layout.fillWidth: true
        visible: pane.timed && pane.page.destination.ready
        spacing: Skin.space.lg
        Glyph {
            Layout.alignment: Qt.AlignTop
            name: "info"
            ink: Skin.colors.muted
            size: Skin.sizes.iconSmall
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: pane.attachments ? pane.labels.videoOnly : pane.labels.videoUnsupported
            wrapMode: Text.Wrap
            color: Skin.colors.muted
            lineHeight: Skin.text.reading
            font.pixelSize: Skin.text.caption
        }
    }

    component FileOption: RowLayout {
        id: line
        required property string text
        required property string stamp
        required property bool checked
        spacing: Skin.space.lg
        Rectangle {
            Layout.preferredWidth: Skin.sizes.iconSmall
            Layout.preferredHeight: Skin.sizes.iconSmall
            radius: Skin.radius.xs
            color: line.checked ? Skin.colors.accent : "transparent"
            border.color: line.checked ? Skin.colors.accent : Skin.colors.muted
            Glyph {
                anchors.centerIn: parent
                visible: line.checked
                size: Skin.sizes.iconDetail
                name: "check"
                ink: Skin.colors.accentInk
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            color: Skin.colors.soft
            text: line.text
            font.pixelSize: Skin.text.label
        }
        Caption {
            text: line.stamp
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
    }
}
