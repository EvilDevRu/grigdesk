pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Rectangle {
    id: row

    required property var rowData
    required property int index
    required property SoundSession studio
    required property AudioPreview preview

    readonly property bool chosen: studio.chosen?.id === rowData.id
    readonly property bool compact: width < Skin.limits.form
    readonly property var labels: studio.labels
    readonly property string source: rowData.engine === "qwen-token" ? labels.soundTokenShort
        : rowData.engine === "qwen-studio" ? labels.soundStudioShort : studio.serviceName(rowData.engine)
    readonly property string number: labels.soundTakeNumber.replace("{number}", studio.matches.length - index)
    readonly property string title: rowData.title.replace(/\s+/g, " ").trim()
    readonly property string when: Format.time(rowData.createdAt)
    readonly property string pace: rowData.pace === "normal" ? ""
        : studio.paces.find(item => item.id === rowData.pace)?.label || ""
    readonly property var category: studio.categories.find(item => item.id === rowData.kind)
    readonly property string details: [source, rowData.voice, pace].filter(Boolean)
        .join(compact ? " · " : "  ·  ")
    readonly property alias anchorLayout: content
    readonly property int inset: compact ? Skin.space.lg : Skin.space.xl

    objectName: "sound-take-" + index
    implicitHeight: content.implicitHeight + 2 * inset
    color: chosen ? Qt.tint(Skin.colors.base, Skin.colors.active)
        : hovered.hovered ? Skin.colors.hover : Skin.colors.base
    radius: Skin.radius.composer
    border.width: Skin.sizes.border
    border.color: chosen ? Qt.alpha(Skin.colors.accent, 0.62) : Skin.colors.line

    HoverHandler {
        id: hovered
    }
    TapHandler {
        onTapped: row.studio.selected = row.rowData.id
    }

    ColumnLayout {
        id: content

        anchors.fill: parent
        anchors.margins: row.inset
        spacing: Skin.space.sm

        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md

            Glyph {
                visible: row.studio.library
                name: row.category?.icon || "sound"
                ink: row.chosen ? Skin.colors.accent : Skin.colors.muted
            }
            Caption {
                Layout.minimumWidth: 0
                text: row.studio.library ? row.category?.label || "" : row.number
                color: row.chosen ? Skin.colors.accent : Skin.colors.ink
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
            }
            Glyph {
                visible: row.rowData.saved
                name: "star"
                size: Skin.sizes.iconSmall
                ink: Skin.colors.accent
                filled: true
            }
            Item {
                Layout.fillWidth: true
            }
            Caption {
                text: row.when
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            DeskButton {
                objectName: "sound-select-" + row.index
                symbol: row.chosen ? "check" : "circle"
                description: row.labels.soundSelect + " · " + row.title
                flatStyle: true
                selected: row.chosen
                Accessible.selected: selected
                onClicked: row.studio.selected = row.rowData.id
            }
        }

        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: row.title
            font.pixelSize: Skin.text.brand
            font.weight: Skin.text.medium
            wrapMode: Text.Wrap
            maximumLineCount: 2
            ToolTip.visible: hovered.hovered && truncated
            ToolTip.delay: Skin.motion.hint
            ToolTip.text: Format.tooltip(row.title + "\n" + row.details)
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            font.pixelSize: row.compact ? Skin.text.caption : Skin.text.body
            color: Skin.colors.muted
            wrapMode: Text.Wrap
            maximumLineCount: 2
            text: row.details
        }
        AudioPlayer {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.topMargin: Skin.space.md
            spacing: Skin.space.lg
            session: row.preview
            trackId: row.rowData.id
            title: row.title
            labels: row.labels
            language: row.studio.nav.desk.language
            durationMs: row.rowData.durationMs
            peaks: row.rowData.peaks
            primary: row.chosen
            ink: row.chosen ? Skin.colors.accent : Skin.colors.soft
            enabled: row.studio.available
            toggleName: "sound-play-" + row.index
            trackName: "sound-wave-" + row.index
            onRequested: seconds => {
                row.studio.selected = row.rowData.id
                row.studio.notice = ""
                row.preview.play(row.rowData.id, seconds)
            }
        }
    }
}
