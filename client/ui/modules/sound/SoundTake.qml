pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: row
    required property var modelData
    required property int index
    required property SoundSession studio
    required property AudioPreview preview

    readonly property bool chosen: studio.chosen?.id === modelData.id
    readonly property bool compact: width < Skin.limits.conversation
    readonly property var labels: studio.labels
    readonly property string source: modelData.engine === "qwen-token" ? labels.soundTokenShort
        : modelData.engine === "qwen-studio" ? labels.soundStudioShort : studio.serviceName(modelData.engine)
    readonly property string number: labels.soundTakeNumber.replace("{number}", studio.matches.length - index)
    readonly property string title: modelData.title.replace(/\s+/g, " ").trim()
    readonly property string when: Format.time(modelData.createdAt)
    readonly property string pace: studio.paces.find(item => item.id === modelData.pace)?.label || ""
    readonly property string category: studio.tabs.find(item => item.id === modelData.kind)?.label || ""
    readonly property string details: [studio.library ? category : "", source, modelData.voice,
        modelData.pace !== "normal" ? pace : ""].filter(Boolean).join("  ·  ")
    readonly property color ink: chosen ? Skin.colors.accent
        : modelData.engine === "chat" ? Skin.colors.ok : Skin.colors.soft

    objectName: "sound-take-" + index
    implicitHeight: content.implicitHeight + 2 * Skin.space.lg
    color: chosen ? Skin.colors.active : hovered.hovered ? Skin.colors.hover : Skin.colors.side
    radius: Skin.radius.card
    border.width: Skin.sizes.border
    border.color: chosen ? Qt.alpha(Skin.colors.accent, 0.62) : "transparent"

    HoverHandler { id: hovered }
    TapHandler {
        onTapped: row.studio.selected = row.modelData.id
    }

    RowLayout {
        id: content
        anchors.fill: parent
        anchors.margins: Skin.space.lg
        spacing: Skin.space.lg

        AudioPlayer {
            id: player
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.lg
            session: row.preview
            trackId: row.modelData.id
            title: row.title
            labels: row.labels
            language: row.studio.nav.desk.language
            durationMs: row.modelData.durationMs
            peaks: row.modelData.peaks
            primary: row.chosen
            ink: row.ink
            stacked: row.compact
            enabled: row.studio.available
            toggleName: "sound-play-" + row.index
            trackName: "sound-wave-" + row.index
            onRequested: seconds => {
                row.studio.selected = row.modelData.id
                row.studio.notice = ""
                row.preview.play(row.modelData.id, seconds)
            }

            details: [
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    Caption {
                        Layout.fillWidth: row.studio.library
                        Layout.minimumWidth: row.studio.library ? 0 : implicitWidth
                        wrapMode: row.compact && row.studio.library ? Text.Wrap : Text.NoWrap
                        maximumLineCount: 2
                        text: row.studio.library ? row.title : row.number
                        font.pixelSize: Skin.text.label
                        font.weight: Skin.text.strong
                        ToolTip.visible: hovered.hovered && (!row.studio.library || truncated)
                        ToolTip.delay: Skin.motion.hint
                        ToolTip.text: Format.tooltip(row.title + "\n" + row.details + "  ·  " + row.when)
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        visible: !row.studio.library
                        text: row.title
                        font.pixelSize: Skin.text.caption
                        color: Skin.colors.soft
                    }
                    Glyph {
                        visible: row.modelData.saved
                        name: "star"
                        size: Skin.sizes.iconSmall
                        ink: Skin.colors.accent
                    }
                },
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                    wrapMode: row.compact ? Text.Wrap : Text.NoWrap
                    maximumLineCount: 2
                    text: row.details
                }
            ]
        }

        DeskButton {
            objectName: "sound-select-" + row.index
            symbol: row.chosen ? "check" : "circle"
            text: row.compact ? player.clock : ""
            description: row.labels.soundSelect
            flatStyle: true
            selected: row.chosen
            onClicked: row.studio.selected = row.modelData.id
        }
    }
}
