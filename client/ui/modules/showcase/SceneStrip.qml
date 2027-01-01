pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: strip
    required property ShowcaseSession studio
    required property bool compact
    readonly property var labels: studio.labels
    readonly property int count: studio.scenes.length
    readonly property string position: labels.filmPosition.replace("{number}", studio.index + 1)
        .replace("{count}", count)
    readonly property int minimum: compact ? Skin.sizes.narrowField : Skin.sizes.choiceWidth

    spacing: Skin.space.sm
    Separator {
        Layout.fillWidth: true
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: strip.position
            font.weight: Skin.text.strong
            color: Skin.colors.soft
        }
        Caption {
            objectName: "film-scene-voice"
            visible: !strip.compact && strip.count > 0
            Layout.maximumWidth: Skin.sizes.agentWidth
            color: Skin.colors.muted
            text: strip.studio.sceneVoice
            font.pixelSize: Skin.text.caption
        }
        DeskButton {
            objectName: "film-prev"
            symbol: "back"
            flatStyle: true
            description: strip.labels.filmPrev
            enabled: strip.studio.index > 0
            onClicked: strip.studio.selected = strip.studio.scenes[strip.studio.index - 1].id
        }
        DeskButton {
            objectName: "film-next"
            symbol: "right"
            flatStyle: true
            description: strip.labels.filmNext
            enabled: strip.studio.index + 1 < strip.count
            onClicked: strip.studio.selected = strip.studio.scenes[strip.studio.index + 1].id
        }
    }

    ListView {
        id: list
        objectName: "film-scenes"
        Layout.fillWidth: true
        Layout.preferredHeight: strip.compact ? Skin.sizes.shortRow : Skin.sizes.taskRow + Skin.space.lg
        spacing: Skin.space.md
        clip: true
        orientation: ListView.Horizontal
        boundsBehavior: Flickable.StopAtBounds
        currentIndex: strip.studio.index
        model: strip.studio.scenes
        ScrollBar.horizontal: ScrollBar {}
        onCurrentIndexChanged: {
            if (currentIndex >= 0) {
                positionViewAtIndex(currentIndex, ListView.Contain)
            }
        }
        delegate: AbstractButton {
            id: clipButton
            required property int index
            required property var modelData
            readonly property bool active: strip.studio.index === index
            readonly property int time: modelData.timing?.totalMs || 0
            objectName: "film-scene-" + index
            width: Math.max(strip.minimum, Math.floor((list.width + list.spacing)
                / Math.max(strip.count, 1)) - list.spacing)
            height: list.height - Skin.space.xs
            padding: Skin.space.md
            Accessible.name: (index + 1) + " · " + modelData.title
            onClicked: strip.studio.selected = modelData.id
            background: ActionSurface {
                control: clipButton
                idle: Skin.colors.panel
                selected: clipButton.active
                focused: clipButton.active || clipButton.visualFocus
                radius: Skin.radius.card
            }
            contentItem: ColumnLayout {
                spacing: Skin.space.xs
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.md
                    Caption {
                        text: String(clipButton.index + 1).padStart(2, "0")
                        color: clipButton.active ? Skin.colors.accent : Skin.colors.muted
                        font.weight: Skin.text.strong
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: clipButton.modelData.title
                        font.weight: Skin.text.medium
                        color: clipButton.active ? Skin.colors.accent : Skin.colors.ink
                    }
                }
                RowLayout {
                    visible: !strip.compact
                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    Glyph {
                        size: Skin.sizes.iconDetail
                        name: clipButton.modelData.continuesPrevious ? "branch" : "browser"
                        ink: Skin.colors.muted
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: clipButton.modelData.continuesPrevious ? strip.labels.filmContinues
                            : clipButton.modelData.screenId
                        color: Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                    }
                    Caption {
                        visible: clipButton.time > 0
                        text: strip.studio.clock(clipButton.time)
                        font.pixelSize: Skin.text.caption
                        color: Skin.colors.muted
                    }
                }
            }
        }
    }
}
