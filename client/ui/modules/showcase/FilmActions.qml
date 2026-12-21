pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Flickable {
    id: plan
    required property ShowcaseSession studio
    readonly property var labels: studio.labels
    readonly property var scene: studio.scene
    readonly property var actions: scene?.actions || []
    readonly property var screen: studio.target?.scope?.screens?.find(item => item.id === scene?.screenId)
    readonly property var names: ({
        goto: labels.filmGoto,
        click: labels.filmClick,
        hover: labels.filmHover,
        highlight: labels.filmHighlight,
        waitVisible: labels.filmWaitVisible,
        scroll: labels.filmScroll,
        wait: labels.filmWait
    })

    clip: true
    boundsBehavior: Flickable.StopAtBounds
    contentHeight: body.implicitHeight
    ScrollBar.vertical: ScrollBar {}
    onSceneChanged: contentY = 0

    // Пустая цель прокрутки означает всю страницу. У паузы нет цели,
    // поэтому отдельно показываем её точную продолжительность в миллисекундах.
    function description(action) {
        if (action.kind === "wait") {
            return labels.filmMilliseconds.replace("{time}", action.ms)
        }
        if (action.kind === "scroll") {
            return [action.targetId || labels.filmPage, action.delta + " px"].join("  ·  ")
        }
        return action.targetId || ""
    }

    ColumnLayout {
        id: body
        width: Math.min(Skin.limits.panel, parent.width - Skin.space.xl)
        anchors.horizontalCenter: parent.horizontalCenter
        y: Math.max(0, Math.round((plan.height - implicitHeight) / 2))
        spacing: Skin.space.xl

        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                text: plan.scene?.title || ""
                font.pixelSize: plan.width < Skin.limits.form ? Skin.text.title : Skin.text.resourceValue
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.sm
                Glyph {
                    name: "browser"
                    size: Skin.sizes.iconSmall
                    ink: Skin.colors.muted
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: [plan.studio.targetName, plan.screen?.title || plan.scene?.screenId]
                        .filter(Boolean).join("  ·  ")
                    color: Skin.colors.muted
                    wrapMode: Text.Wrap
                }
            }
        }

        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Repeater {
                model: plan.actions
                delegate: Rectangle {
                    id: step
                    required property var modelData
                    required property int index
                    objectName: "film-action-" + index
                    Layout.fillWidth: true
                    radius: Skin.radius.card
                    color: Skin.colors.panel
                    implicitHeight: row.implicitHeight + Skin.space.lg * 2

                    RowLayout {
                        id: row
                        anchors.fill: parent
                        anchors.margins: Skin.space.lg
                        spacing: Skin.space.lg
                        Rectangle {
                            implicitHeight: Skin.sizes.avatar
                            implicitWidth: implicitHeight
                            radius: width / 2
                            color: Skin.colors.active
                            Caption {
                                anchors.centerIn: parent
                                text: String(step.index + 1).padStart(2, "0")
                                font.weight: Skin.text.strong
                                color: Skin.colors.accent
                            }
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: Skin.space.xs
                            Caption {
                                Layout.fillWidth: true
                                text: plan.names[step.modelData.kind] || step.modelData.kind
                                font.weight: Skin.text.strong
                                font.pixelSize: Skin.text.label
                                wrapMode: Text.Wrap
                            }
                            Caption {
                                Layout.fillWidth: true
                                text: plan.description(step.modelData)
                                visible: !!text
                                color: Skin.colors.soft
                                wrapMode: Text.Wrap
                            }
                        }
                    }
                }
            }
            Caption {
                visible: plan.actions.length === 0
                Layout.fillWidth: true
                text: plan.labels.filmNoActions
                color: Skin.colors.muted
                wrapMode: Text.Wrap
            }
        }
        Caption {
            visible: !!text
            Layout.fillWidth: true
            text: plan.scene?.caption || ""
            color: Skin.colors.accent
            horizontalAlignment: Text.AlignHCenter
            font.pixelSize: Skin.text.brand
            wrapMode: Text.Wrap
        }
    }
}
