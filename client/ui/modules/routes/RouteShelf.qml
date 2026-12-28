pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

Rectangle {
    id: shelf
    required property var panel
    readonly property var feed: panel.feed
    readonly property var view: panel.view
    readonly property var labels: panel.labels
    readonly property bool tall: height >= Skin.limits.pipelineShort
    readonly property bool draftAvailable: !!feed.book?.latest && !feed.editing
    color: Skin.colors.side

    ColumnLayout {
        anchors.fill: parent
        anchors.leftMargin: Skin.space.pageInset
        anchors.rightMargin: Skin.space.pageInset
        anchors.topMargin: Skin.space.headerGap
        anchors.bottomMargin: Skin.space.xl
        spacing: 0
        Search {
            objectName: "section-search"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            fullHint: shelf.labels.routeSearch
            clearLabel: shelf.labels.clear
            busy: shelf.feed.busy
            text: shelf.view.search
            onTextEdited: shelf.view.search = text
            onCleared: shelf.view.search = ""
            onAccepted: {
                if (shelf.view.found.length) {
                    shelf.panel.choose(shelf.view.found[0].id)
                }
            }
        }
        DeskButton {
            objectName: "route-open-draft"
            visible: shelf.draftAvailable || shelf.feed.editing || !!shelf.feed.receipt
            Layout.topMargin: Skin.space.md
            Layout.fillWidth: true
            enabled: !shelf.feed.busy
            symbol: shelf.feed.receipt ? "refresh" : shelf.draftAvailable ? "edit" : "back"
            ink: Skin.colors.accent
            text: shelf.feed.receipt ? shelf.labels.routeVerifySave
                : shelf.draftAvailable ? shelf.labels.routeOpenDraft : shelf.labels.routeCloseDraft
            onClicked: {
                if (shelf.feed.receipt) {
                    shelf.panel.session.submit(shelf.feed.receipt)
                } else {
                    shelf.feed.changeDraft(shelf.draftAvailable ? shelf.feed.book.latest.id : "")
                }
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.xxl
            Layout.bottomMargin: Skin.space.md
            text: shelf.labels.routeProjectRoutes.toUpperCase() + "   " + shelf.view.found.length
            color: Skin.colors.muted
            font.pixelSize: Skin.text.meta
            font.weight: Skin.text.strong
        }
        ListView {
            id: list
            objectName: "section-list"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.leftMargin: -Skin.space.inlineGap
            Layout.rightMargin: -Skin.space.inlineGap
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            spacing: Skin.space.xs
            model: shelf.view.found
            ScrollBar.vertical: ScrollBar {}
            delegate: AbstractButton {
                id: entry
                required property int index
                required property var modelData
                readonly property bool chosen: shelf.panel.detail && shelf.panel.screen !== "editor"
                    && shelf.view.route === modelData.id
                objectName: "section-row-" + index
                width: ListView.view.width
                implicitHeight: Skin.sizes.taskRow
                Accessible.name: modelData.title || modelData.id
                Accessible.checked: chosen
                leftPadding: Skin.space.panel
                rightPadding: Skin.space.lg
                onClicked: shelf.panel.choose(modelData.id)
                background: ActionSurface {
                    control: entry
                    selected: entry.chosen
                    Rectangle {
                        visible: entry.chosen
                        anchors.verticalCenter: parent.verticalCenter
                        width: Skin.sizes.mark
                        height: parent.height * 0.55
                        radius: Skin.radius.mark
                        color: Skin.colors.accent
                    }
                    Separator {
                        anchors.bottom: parent.bottom
                        visible: !entry.chosen
                        x: entry.leftPadding
                        width: parent.width - x * 2
                    }
                }
                contentItem: RowLayout {
                    spacing: Skin.space.lg
                    Glyph {
                        name: entry.modelData.id === "debug" ? "inspect"
                            : entry.modelData.id === "small" ? "edit" : "layers"
                        ink: entry.chosen ? Skin.colors.accent : Skin.colors.muted
                        size: Skin.sizes.iconTitle
                    }
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: Skin.space.xs
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: entry.modelData.title || entry.modelData.id
                            font.pixelSize: Skin.text.label
                            font.weight: Skin.text.strong
                            color: entry.chosen ? Skin.colors.accent : Skin.colors.ink
                        }
                        Caption {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            text: shelf.view.count(entry.modelData)
                            font.pixelSize: Skin.text.caption
                            color: Skin.colors.muted
                        }
                    }
                    Dot {
                        visible: shelf.view.changes.some(diff => diff.id === entry.modelData.id)
                        color: Skin.colors.pending
                    }
                }
            }
            StateMessage {
                visible: !list.count && !shelf.feed.busy && (shelf.panel.split || !!shelf.view.search)
                anchors.centerIn: parent
                width: parent.width - Skin.space.section
                labels: shelf.labels
                emptyText: shelf.view.search ? shelf.labels.routeNoMatches : shelf.labels.routeNoCatalog
            }
        }
        RouteEmpty {
            visible: !shelf.panel.split && !shelf.view.found.length && !shelf.view.search
            Layout.fillWidth: true
            Layout.fillHeight: true
            panel: shelf.panel
        }
        Separator {
            Layout.fillWidth: true
            visible: !!shelf.feed.book
        }
        RowLayout {
            visible: !!shelf.feed.book
            Layout.topMargin: Skin.space.lg
            Layout.fillWidth: true
            spacing: Skin.space.md
            Glyph {
                name: "sandboxes"
                ink: Skin.colors.accent
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: shelf.labels.routeEnv
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "route-environment"
                text: shelf.labels.routeDetails
                flatStyle: true
                ink: Skin.colors.accent
                onClicked: shelf.panel.screen = "info"
            }
        }
        Repeater {
            model: shelf.tall && shelf.feed.book ? shelf.view.fields : []
            RowLayout {
                required property var modelData
                Layout.fillWidth: true
                Layout.preferredHeight: Skin.sizes.button - Skin.space.xs
                spacing: Skin.space.sm
                Glyph {
                    name: modelData[0]
                    ink: Skin.colors.muted
                    size: Skin.sizes.iconDetail
                }
                Caption {
                    text: modelData[1]
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: modelData[2]
                    horizontalAlignment: Text.AlignRight
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.soft
                }
            }
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.topMargin: Skin.space.lg
            visible: shelf.tall && !!shelf.feed.book
            text: shelf.view.intro
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
            wrapMode: Text.Wrap
            maximumLineCount: 4
            lineHeight: Skin.text.reading
        }
    }
}
