pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Item {
    id: empty

    required property SoundSession studio
    readonly property var labels: studio.labels
    readonly property string symbol: studio.library ? "star"
        : studio.categories.find(item => item.id === studio.tab)?.icon || "sound"

    // Декоративные полосы обрамляют значок режима. У них нет шкалы времени
    // и обработчика нажатия, реальные огибающие показывает только AudioPlayer.
    component Bars: Row {
        spacing: Skin.space.xs
        Repeater {
            model: [4, 8, 6, 12, 21, 14, 8, 16, 27, 44, 58, 34, 20, 32, 24, 12, 7]
            delegate: Rectangle {
                required property int index
                required property int modelData

                anchors.verticalCenter: parent.verticalCenter
                width: Skin.sizes.mark
                height: modelData
                radius: width / 2
                color: Qt.alpha(Skin.colors.accent, (index + 3) / 25)
            }
        }
    }

    objectName: "sound-empty"
    clip: true

    ColumnLayout {
        anchors.centerIn: parent
        width: Math.min(parent.width, Skin.sizes.taskDetail)
        spacing: Skin.space.md

        Row {
            Layout.alignment: Qt.AlignHCenter
            Layout.bottomMargin: Skin.space.lg
            visible: empty.height > Skin.sizes.soundText + message.implicitHeight
            spacing: Skin.space.lg
            scale: Math.min(1, empty.width / (implicitWidth + Skin.space.gutter))

            Bars {
                visible: empty.width >= Skin.limits.voiceTools
                anchors.verticalCenter: parent.verticalCenter
            }
            Rectangle {
                width: Skin.sizes.contextRing
                height: width
                radius: width / 2
                color: Qt.alpha(Skin.colors.accent, 0.05)
                border.color: Skin.colors.active

                Rectangle {
                    anchors.centerIn: parent
                    width: parent.width - Skin.space.section
                    height: width
                    radius: width / 2
                    color: Skin.colors.active
                    Glyph {
                        anchors.centerIn: parent
                        name: empty.symbol
                        size: Skin.sizes.avatar
                        ink: Skin.colors.accent
                    }
                }
            }
            Bars {
                visible: empty.width >= Skin.limits.voiceTools
                anchors.verticalCenter: parent.verticalCenter
                layoutDirection: Qt.RightToLeft
            }
        }

        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: empty.height >= implicitHeight + message.implicitHeight + Skin.space.md
            text: empty.studio.library ? empty.labels.soundEmptyLibraryTitle : empty.labels.soundEmptyTitle
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
            horizontalAlignment: Text.AlignHCenter
        }
        StateMessage {
            id: message

            Layout.fillWidth: true
            Layout.minimumWidth: 0
            labels: empty.labels
            emptyText: empty.studio.library ? labels.soundEmptyLibrary
                : empty.studio.viaChat ? labels.soundEmptyChat : labels.soundEmpty
            font.pixelSize: Skin.text.label
        }
    }
}
