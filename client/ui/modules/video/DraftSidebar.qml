pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: pane
    required property var page
    readonly property var session: page.session
    readonly property var labels: session.labels
    readonly property var destination: session.target
    color: Skin.colors.side
    clip: true

    Separator {
        anchors.right: parent.right
        vertical: true
        height: parent.height
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.leftMargin: Skin.space.lg
        anchors.rightMargin: Skin.space.lg
        spacing: Skin.space.sm

        RowLayout {
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.sizes.heading
            Layout.leftMargin: Skin.space.row
            Caption {
                Layout.fillWidth: true
                text: pane.labels.videoDrafts + "  ·  " + pane.session.drafts.length
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "videoAddDraft"
                symbol: "plus"
                flatStyle: true
                description: pane.labels.videoNewDraft
                enabled: !pane.destination.writing
                onClicked: pane.session.add(null)
            }
        }

        Caption {
            Layout.fillWidth: true
            Layout.leftMargin: Skin.space.row
            Layout.bottomMargin: Skin.space.lg
            text: pane.session.name
            color: Skin.colors.muted
        }

        ListView {
            id: list
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            clip: true
            model: pane.session.drafts
            currentIndex: pane.session.selected
            spacing: Skin.space.md
            ScrollBar.vertical: ScrollBar {}
            delegate: AbstractButton {
                id: entry
                required property int index
                required property var modelData
                readonly property bool active: pane.session.selected === index
                objectName: "videoDraft" + index
                width: list.width
                height: details.implicitHeight + Skin.space.gutter
                padding: Skin.space.lg
                Accessible.name: modelData.title
                onClicked: pane.session.select(index)
                background: ActionSurface {
                    control: entry
                    selected: entry.active
                    Rectangle {
                        visible: entry.active
                        y: Skin.space.sm
                        height: parent.height - y * 2
                        width: Skin.sizes.mark
                        radius: Skin.radius.mark
                        color: Skin.colors.accent
                    }
                }
                contentItem: ColumnLayout {
                    id: details
                    spacing: Skin.space.row
                    RowLayout {
                        Layout.fillWidth: true
                        Glyph {
                            name: entry.modelData.created ? "check" : entry.modelData.at < 0 ? "edit" : "play"
                            size: Skin.sizes.iconDetail
                            ink: entry.active ? Skin.colors.accent : Skin.colors.muted
                        }
                        Caption {
                            Layout.fillWidth: true
                            color: entry.active ? Skin.colors.accent : Skin.colors.muted
                            font.weight: Skin.text.strong
                            text: entry.modelData.created ? "#" + entry.modelData.created
                                : entry.modelData.at >= 0 ? pane.session.clock.time(entry.modelData.at)
                                : pane.labels.videoNewDraft
                        }
                        Glyph {
                            name: "alert"
                            visible: !!entry.modelData.error
                            ink: Skin.colors.warn
                        }
                        Glyph {
                            visible: count.visible
                            name: "clip"
                            size: Skin.sizes.iconSmall
                            ink: Skin.colors.muted
                        }
                        Caption {
                            id: count
                            readonly property int files: (entry.modelData.includeFrame ? 1 : 0)
                                + (entry.modelData.includeClip ? 1 : 0)
                            visible: files > 0 && pane.destination.attachments
                            text: files
                            color: Skin.colors.muted
                        }
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: entry.modelData.title || pane.labels.videoNewDraft
                        maximumLineCount: 3
                        wrapMode: Text.Wrap
                        lineHeight: Skin.text.reading
                        color: entry.active ? Skin.colors.ink : Skin.colors.soft
                        font.pixelSize: Skin.text.label
                        font.weight: entry.active ? Skin.text.strong : Skin.text.regular
                    }
                }
            }
        }

        DeskButton {
            Layout.fillWidth: true
            enabled: pane.page.editable && pane.destination.ready && pane.session.remaining.length > 1
            flatStyle: true
            text: pane.labels.videoApplyAll
            symbol: "options"
            onClicked: pane.page.prompt.ask("assign")
        }
        Separator { Layout.fillWidth: true }
        DeskButton {
            objectName: "videoBatch"
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.xl
            enabled: pane.page.batchReady
            symbol: "task"
            text: pane.labels.videoAll + " (" + pane.session.remaining.length + ")"
            onClicked: pane.page.prompt.ask("all")
        }
    }
}
