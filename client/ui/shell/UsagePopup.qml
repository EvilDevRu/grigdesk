pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../components"
import "../theme"

Popup {
    id: popup

    required property Item trigger
    required property real anchorLeft
    required property var desk
    required property var providers

    readonly property var labels: desk.labels
    readonly property var feed: desk.usageFeed
    readonly property bool small: width < Skin.limits.usageStack
    readonly property bool tiny: width < Skin.limits.narrowBar
    readonly property int inset: small ? Skin.space.panel : Skin.space.xl
    readonly property int edge: Skin.space.md
    readonly property int first: small ? inset : Skin.sizes.usageProvider
    readonly property int end: width - inset - (small ? 0 : Skin.sizes.button + Skin.space.sm)
    readonly property int resetStart: end - Skin.sizes.usageReset + (tiny ? Skin.space.lg : 0)
    readonly property int barEnd: resetStart - (tiny ? Skin.space.md : Skin.space.xl)
    readonly property int barStart: first + Skin.sizes.usagePeriod - (tiny ? Skin.space.lg : 0)
    readonly property bool showRows: feed.ready || providers.some(p => desk.agentInstaller.canUpdate(p))
    readonly property int statusHeight: feed.loading || feed.failed ? Skin.sizes.row : 0
    readonly property real naturalHeight: header.height + statusHeight + (showRows ? rows.height : 0)
        + Skin.space.sm

    parent: Overlay.overlay
    modal: true
    focus: true
    padding: 0
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    width: Math.min(Skin.sizes.usageWidth, parent.width / scale - edge * 2)
    height: Math.min(naturalHeight, (parent.height - y) / scale - edge)
    x: Math.max(edge, Math.min(anchorLeft, parent.width / scale - width - edge)) * scale
    y: (Skin.sizes.bar + Skin.space.sm) * scale
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutside
    background: PopupSurface {}
    Overlay.modal: Rectangle {
        color: Skin.colors.menuShade
    }

    /**
     * При обходе с клавиатуры поднимаем в область просмотра всю строку.
     * Панель удерживает заголовок на месте и не прокручивает открытый чат.
     */
    function reveal(row) {
        const bottom = row.y + row.height - view.height
        const target = Math.min(row.y, Math.max(view.contentY, bottom))
        view.contentY = Math.max(0, Math.min(target, view.contentHeight - view.height))
    }

    function updateAgent(provider) {
        close()
        desk.agentInstaller.begin(provider, "update")
    }

    function openAccess(id) {
        close()
        desk.showAgentAccess(id)
    }

    onOpened: {
        view.contentY = 0
        closeButton.forceActiveFocus()
    }

    onClosed: {
        if (trigger.visible) {
            trigger.forceActiveFocus()
        }
    }

    contentItem: Item {
        objectName: "usagePanel"

        Item {
            id: header
            width: parent.width
            height: title.height + headings.height

            Caption {
                id: title
                x: popup.inset
                width: Math.min(Math.ceil(implicitWidth),
                    Math.max(0, closeButton.x - settingsButton.width - x))
                height: Skin.sizes.button + Skin.space.panel
                text: popup.labels.usageTitle
                font.pixelSize: Skin.text.compactTitle
                font.weight: Skin.text.strong
            }

            DeskButton {
                id: settingsButton
                objectName: "usageSettings"
                anchors.left: title.right
                anchors.verticalCenter: title.verticalCenter
                symbol: "settingsSmall"
                iconSize: Skin.sizes.iconSmall
                description: popup.labels.settings + " → " + popup.labels.agents
                flatStyle: true
                hoverColor: "transparent"
                ink: hovered || down ? Skin.colors.accent : Skin.colors.muted
                opacity: hovered || down || visualFocus ? 1 : 0.55

                onClicked: {
                    popup.close()
                    popup.desk.settings("agents")
                }
            }

            DeskButton {
                id: closeButton
                objectName: "usageClose"
                anchors.right: parent.right
                anchors.rightMargin: Skin.space.md
                anchors.verticalCenter: title.verticalCenter
                flatStyle: true
                description: popup.labels.close
                symbol: "close"
                onClicked: popup.close()
            }

            Rectangle {
                id: headings
                x: Skin.sizes.border
                y: title.height
                width: parent.width - x * 2
                height: Skin.sizes.group - Skin.space.xs
                color: Qt.alpha(Skin.colors.hover, 0.6)

                component Heading: Caption {
                    height: parent.height
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.meta
                    font.weight: Skin.text.medium
                }

                Heading {
                    x: popup.inset - headings.x
                    visible: !popup.small
                    text: popup.labels.usageProvider
                }

                Heading {
                    x: popup.first - headings.x
                    text: popup.labels.usagePeriod
                }

                // Полосы растут вправо от этого края, поэтому заголовок выровнен слева.
                Heading {
                    x: popup.barStart - headings.x
                    width: popup.barEnd - popup.barStart
                    text: popup.labels.usageUsed
                }

                Heading {
                    x: popup.resetStart - headings.x
                    width: popup.end - popup.resetStart
                    horizontalAlignment: Text.AlignRight
                    text: popup.labels.usageReset
                }
            }
        }

        Item {
            id: status
            visible: height > 0
            y: header.height
            width: parent.width
            height: popup.statusHeight

            Caption {
                x: popup.inset
                width: parent.width - x * 2 - (retry.visible ? retry.width : 0)
                height: parent.height
                wrapMode: Text.Wrap
                color: popup.feed.failed ? Skin.colors.warn : Skin.colors.muted
                text: popup.feed.failed ? popup.labels.usageError : popup.labels.loading
            }

            DeskButton {
                id: retry
                objectName: "usageRetry"
                visible: popup.feed.failed
                anchors.right: parent.right
                anchors.rightMargin: popup.inset
                anchors.verticalCenter: parent.verticalCenter
                symbol: "refresh"
                description: popup.labels.retry
                onClicked: popup.feed.load()
            }
        }

        Flickable {
            id: view
            objectName: "usageList"
            // Сведения о версиях приходят с каталогом моделей. Даже при
            // недоступном замере можно обновить исполнителя из его строки.
            visible: popup.showRows
            anchors.top: header.bottom
            anchors.topMargin: popup.statusHeight
            anchors.bottom: parent.bottom
            anchors.bottomMargin: Skin.space.sm
            width: parent.width
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            contentHeight: rows.height
            ScrollBar.vertical: ScrollBar {}

            Column {
                id: rows
                width: view.width

                Repeater {
                    model: popup.showRows ? popup.providers.length : 0

                    delegate: UsageRow {
                        required property int index
                        width: rows.width
                        panel: popup
                        provider: popup.providers[index] ?? ({id: "", name: "", color: ""})
                        divided: index > 0
                    }
                }
            }
        }
    }
}
