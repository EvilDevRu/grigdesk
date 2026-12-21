pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

AbstractButton {
    id: card
    required property ShowcaseSession studio
    required property var modelData
    required property bool compact
    readonly property var labels: studio.labels
    readonly property string stateName: modelData.state
    readonly property color tone: stateName === "done" ? Skin.colors.ok
        : stateName === "blocked" ? Skin.colors.warn
        : stateName === "draft" ? Skin.colors.pending : Skin.colors.accent
    readonly property string status: ({
        draft: labels.filmDraft,
        ready: labels.filmReady,
        building: labels.filmRunning,
        blocked: labels.filmBlocked,
        done: labels.filmFinal
    })[stateName] || labels.filmDraft
    readonly property string sceneCount: labels.filmScenes.replace("{count}", modelData.sceneCount)

    padding: Skin.space.lg
    enabled: !studio.busy && !studio.failed
    Accessible.name: [modelData.title, modelData.targetLabel, status, sceneCount].join(" · ")
    onClicked: studio.open(modelData.id)
    background: ActionSurface {
        control: card
        idle: Skin.colors.side
        radius: Skin.radius.lg
    }

    contentItem: GridLayout {
        columns: card.compact ? 2 : 1
        rowSpacing: Skin.space.lg
        columnSpacing: Skin.space.lg

        Rectangle {
            Layout.fillWidth: !card.compact
            Layout.fillHeight: true
            Layout.preferredWidth: card.compact ? Skin.sizes.timerReference : -1
            color: Qt.tint(Skin.colors.rail, Qt.alpha(card.tone, 0.1))
            radius: Skin.radius.card
            clip: true

            // У сводки нет миниатюр. Обложка показывает состояние и число
            // сцен, не запрашивая по одному полному проекту на каждую плитку.
            Row {
                id: sceneMarkers
                visible: !card.compact && card.modelData.sceneCount > 0
                anchors.left: parent.left
                anchors.right: parent.right
                anchors.bottom: parent.bottom
                anchors.margins: Skin.space.md
                spacing: Skin.space.tiny
                Repeater {
                    id: strip
                    model: Math.min(card.modelData.sceneCount, 16)
                    delegate: Rectangle {
                        width: (sceneMarkers.width + Skin.space.tiny) / Math.max(strip.count, 1)
                            - Skin.space.tiny
                        height: Skin.sizes.mark
                        radius: Skin.radius.xs
                        color: Qt.alpha(card.tone, 0.55)
                    }
                }
            }
            Rectangle {
                anchors.centerIn: parent
                width: card.compact ? Skin.sizes.button : Skin.sizes.row
                height: width
                radius: width / 2
                color: Qt.alpha(card.tone, card.hovered ? 0.22 : 0.12)
                Glyph {
                    anchors.centerIn: parent
                    name: card.stateName === "done" ? "play" : card.stateName === "building" ? "pulse"
                        : card.stateName === "blocked" ? "alert"
                        : card.modelData.sceneCount ? "video" : "edit"
                    size: card.compact ? Skin.sizes.iconTitle : Skin.sizes.machineIcon
                    ink: card.tone
                }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.xs
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: card.modelData.title
                font.pixelSize: card.compact ? Skin.text.label : Skin.text.brand
                font.weight: Skin.text.strong
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: [card.modelData.targetLabel || card.labels.filmNoTarget, card.sceneCount].join("  ·  ")
                color: Skin.colors.muted
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.sm
                Dot { color: card.tone }
                Caption {
                    text: card.status
                    color: card.tone
                    font.pixelSize: Skin.text.caption
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: card.modelData.updatedAt ? Format.date(card.modelData.updatedAt) : ""
                    horizontalAlignment: Text.AlignRight
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
            }
        }
    }
}
