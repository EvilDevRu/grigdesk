pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

BoardPopup {
    id: picker
    required property var board
    readonly property var labels: board.labels
    readonly property var feed: board.feed
    readonly property var view: board.view

    contentItem: ColumnLayout {
        spacing: Skin.space.md
        RowLayout {
            Caption {
                Layout.fillWidth: true
                text: picker.labels.boardSources
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "board-select-all"
                text: picker.labels.boardSelectAll
                flatStyle: true
                ink: Skin.colors.accent
                onClicked: picker.view.selection = null
            }
        }
        ListView {
            id: items
            Layout.fillWidth: true
            Layout.fillHeight: true
            implicitHeight: Math.min(count * Skin.sizes.row, Skin.sizes.choicePopupMaxHeight)
            clip: true
            model: picker.feed.sources
            ScrollBar.vertical: ScrollBar {}
            delegate: AbstractButton {
                id: row
                required property var modelData
                objectName: "board-source-" + modelData.id
                width: items.width
                height: Skin.sizes.row
                checked: picker.view.includes(modelData.id)
                Accessible.role: Accessible.CheckBox
                Accessible.name: modelData.name
                Accessible.checked: checked
                onClicked: picker.view.toggleSource(modelData.id)
                background: ActionSurface { control: row }
                contentItem: RowLayout {
                    spacing: Skin.space.md
                    Rectangle {
                        implicitWidth: Skin.sizes.iconButton
                        implicitHeight: implicitWidth
                        radius: Skin.radius.xs
                        color: row.checked ? Skin.colors.accent : "transparent"
                        border.color: row.checked ? Skin.colors.accent : Skin.colors.muted
                        Glyph {
                            visible: row.checked
                            anchors.centerIn: parent
                            size: Skin.sizes.iconDetail
                            name: "check"
                            ink: Skin.colors.accentInk
                        }
                    }
                    SourceMark {
                        sourceInfo: row.modelData
                        size: Skin.sizes.avatarSmall
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: Skin.space.micro
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Skin.space.xs
                            Caption {
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: row.modelData.name
                            }
                            Caption {
                                visible: row.modelData.id === picker.feed.primary
                                text: picker.labels.boardPrimary
                                color: Skin.colors.accent
                                font.pixelSize: Skin.text.meta
                            }
                        }
                        Caption {
                            Layout.fillWidth: true
                            text: picker.view.sourceHint(row.modelData)
                            color: row.modelData.error || !row.modelData.source
                                ? Skin.colors.pending : Skin.colors.muted
                            font.pixelSize: Skin.text.meta
                        }
                    }
                    TaskCount { count: row.modelData.rows.length }
                    DeskButton {
                        objectName: "board-retry-" + row.modelData.id
                        visible: !!row.modelData.error || (!row.modelData.loading && !row.modelData.source)
                        enabled: !row.modelData.loading && !picker.feed.reading && !picker.feed.writer.running
                        symbol: "refresh"
                        flatStyle: true
                        description: picker.labels.boardRetry + " " + row.modelData.name
                        onClicked: picker.feed.retry(row.modelData.id)
                    }
                }
            }
        }
        Separator { Layout.fillWidth: true }
        RowLayout {
            DeskButton {
                symbol: "refresh"
                flatStyle: true
                enabled: !picker.feed.busy
                text: picker.labels.reload
                onClicked: picker.feed.refresh()
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "board-close-sources"
                primary: true
                text: picker.labels.boardApply
                onClicked: picker.close()
            }
        }
    }
}
