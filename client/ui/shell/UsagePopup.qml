pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../components"
import "../state"
import "../theme"

Popup {
    id: popup

    required property Item trigger
    required property real anchorLeft
    required property var desk
    required property var providers

    property string confirmed: ""

    readonly property var labels: desk.labels
    readonly property alias feed: usage
    readonly property bool small: width < Skin.limits.usageStack
    readonly property bool tiny: width < Skin.limits.narrowBar
    readonly property int inset: small ? Skin.space.panel : Skin.space.xl
    readonly property int edge: Skin.space.md
    readonly property int first: small ? inset : Skin.sizes.usageProvider
    readonly property int end: width - inset - (small ? 0 : Skin.sizes.button + Skin.space.sm)
    readonly property int resetStart: end - Skin.sizes.usageReset + (tiny ? Skin.space.lg : 0)
    readonly property int numberEnd: resetStart - (tiny ? Skin.space.md : Skin.space.xl)
    readonly property int barStart: first + Skin.sizes.usagePeriod - (tiny ? Skin.space.lg : 0)
    readonly property real naturalHeight: header.height + (usage.loading || usage.failed
        ? status.height : rows.height) + Skin.space.sm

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

    onOpened: {
        view.contentY = 0
        closeButton.forceActiveFocus()
    }

    onClosed: {
        confirmation.stop()
        confirmed = ""
        if (trigger.visible) {
            trigger.forceActiveFocus()
        }
    }

    ProviderUsage {
        id: usage
        reader: popup.desk.readers.usage
        active: popup.visible
        onCheckingChanged: {
            if (checking) {
                popup.confirmed = ""
            }
        }
        onMeasured: provider => {
            popup.confirmed = provider
            confirmation.restart()
        }
    }

    Timer {
        id: confirmation
        interval: Skin.motion.copied
        onTriggered: popup.confirmed = ""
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
                width: parent.width - x - closeButton.width - popup.inset
                height: Skin.sizes.button + Skin.space.panel
                text: popup.labels.usageTitle
                font.pixelSize: Skin.text.compactTitle
                font.weight: Skin.text.strong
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

                Heading {
                    x: popup.barStart - headings.x
                    width: popup.numberEnd - popup.barStart
                    horizontalAlignment: Text.AlignRight
                    text: popup.labels.usageLeft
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
            visible: usage.failed || usage.loading
            y: header.height
            width: parent.width
            height: Skin.sizes.row

            Caption {
                x: popup.inset
                width: parent.width - x * 2 - (retry.visible ? retry.width : 0)
                height: parent.height
                wrapMode: Text.Wrap
                color: usage.failed ? Skin.colors.warn : Skin.colors.muted
                text: usage.failed ? popup.labels.usageError : popup.labels.loading
            }

            DeskButton {
                id: retry
                objectName: "usageRetry"
                visible: usage.failed
                anchors.right: parent.right
                anchors.rightMargin: popup.inset
                anchors.verticalCenter: parent.verticalCenter
                symbol: "refresh"
                description: popup.labels.retry
                onClicked: usage.load()
            }
        }

        Flickable {
            id: view
            objectName: "usageList"
            visible: !usage.loading && !usage.failed
            anchors.top: header.bottom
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
                    model: popup.visible && view.visible ? popup.providers : []

                    delegate: UsageRow {
                        required property int index
                        required property var modelData
                        width: rows.width
                        panel: popup
                        provider: modelData
                        divided: index > 0
                    }
                }
            }
        }
    }
}
