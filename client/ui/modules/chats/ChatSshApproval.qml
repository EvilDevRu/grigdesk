pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

// Адрес и решение относятся ко всей команде. Держим их за пределами
// прокрутки кода и в чате, и в подробностях под колокольчиком.
ColumnLayout {
    id: view

    required property ChatRequests requests
    required property var labels
    required property var entry
    required property string prefix

    readonly property int inset: prefix ? Skin.space.lg : 0
    readonly property bool compact: width - 2 * inset < Skin.limits.form
    readonly property var desk: ({
        labels,
        markdown: requests.markdown,
        readers: {history: requests.reader}
    })

    spacing: compact ? Skin.space.xs : Skin.space.md

    RowLayout {
        visible: !view.prefix
        spacing: Skin.space.sm

        Glyph {
            name: "shield"
            ink: Skin.colors.pending
        }
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: view.labels.requestSshCommand
            font.pixelSize: Skin.text.label
            font.weight: Skin.text.strong
            color: Skin.colors.pending
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
    }

    // Сначала оставляем место кнопкам и хотя бы одной строке кода.
    // Длинный адрес и подпись вкладки можно дочитать в собственной области.
    Item {
        id: review

        readonly property real targetHeight: Math.min(connection.contentHeight, Skin.sizes.row * 2)
        readonly property int minCode: Skin.sizes.noticeLine + 2 * Skin.sizes.border

        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.minimumWidth: 0
        Layout.minimumHeight: 0
        implicitHeight: targetHeight + view.spacing + command.implicitHeight

        Flickable {
            id: connection

            objectName: view.prefix + "requestConnection"
            width: parent.width
            height: Math.min(review.targetHeight, Math.max(0, review.height - view.spacing - review.minCode))
            contentHeight: target.implicitHeight
            contentWidth: width
            clip: true
            interactive: contentHeight > height
            boundsBehavior: Flickable.StopAtBounds
            ChatWheelHandler {
                viewport: connection
                enabled: connection.interactive
            }
            ScrollBar.vertical: ScrollBar {
                policy: connection.interactive ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
            }

            GridLayout {
                id: target

                width: Math.max(0, connection.width - Skin.space.lg)
                columns: host.implicitWidth + session.implicitWidth + columnSpacing <= width ? 2 : 1
                rowSpacing: Skin.space.xs
                columnSpacing: Skin.space.xl

                RowLayout {
                    id: host

                    Layout.fillWidth: target.columns === 1
                    Layout.minimumWidth: 0
                    spacing: Skin.space.sm
                    Glyph {
                        name: "server"
                        size: Skin.sizes.iconSmall
                        ink: Skin.colors.muted
                    }
                    Caption {
                        objectName: view.prefix + "requestDestination"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: view.entry.destination
                        font.family: Skin.text.mono
                        font.weight: Skin.text.strong
                        wrapMode: Text.WrapAnywhere
                        elide: Text.ElideNone
                    }
                }
                RowLayout {
                    id: session

                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    Glyph {
                        name: "terminal"
                        size: Skin.sizes.iconSmall
                        ink: Skin.colors.muted
                    }
                    Caption {
                        objectName: view.prefix + "requestTab"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: view.entry.tab
                        color: Skin.colors.soft
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                    }
                }
            }
        }

        ChatCommandPreview {
            id: command

            anchors.top: connection.bottom
            anchors.topMargin: view.spacing
            anchors.left: parent.left
            anchors.right: parent.right
            anchors.bottom: parent.bottom
            desk: view.desk
            prefix: view.prefix
            source: view.entry.details
        }
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        spacing: Skin.space.sm

        MessageCopy {
            objectName: view.prefix + "requestCopy"
            desk: view.desk
            source: view.entry.details
            label: view.labels.requestCopyCommand
            withText: view.width >= Skin.limits.conversation
            implicitHeight: Skin.sizes.button
        }
        Item {
            Layout.fillWidth: true
        }
        ChatRequestButtons {
            fullDetails: true
            compact: view.compact
            requests: view.requests
            labels: view.labels
            entry: view.entry
            prefix: view.prefix || "detail-"
        }
    }
}
