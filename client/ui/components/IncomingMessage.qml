pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../theme"
import "../services"

// Общая карточка сообщения для просмотра и выбора во «Входящих».
// Только обычный текст и метаданные файлов, без загрузки внешних адресов.
Item {
    id: message
    required property var entry
    required property var labels
    property int authorIndex: 0
    readonly property string author: entry.author?.name || labels.tgAuthor
    readonly property color tint: Skin.colors.accents[(authorIndex + 1) % Skin.colors.accents.length]
    readonly property bool compact: width < Skin.limits.form
    readonly property int inset: compact ? Skin.space.lg : Skin.space.xl
    implicitHeight: bubble.height

    // Для некоторых вложений канал передаёт только подпись. Размер
    // добавляем, когда он известен, без дополнительного запроса к файлу.
    function fileLabel(file) {
        const name = file.name || file.displayLabel || labels.tgFile
        if (!file.size) {
            return name
        }
        const kb = file.size / 1024
        const size = kb >= 1024 ? (kb / 1024).toFixed(1) + " " + labels.tgMb
            : Math.max(1, Math.round(kb)) + " " + labels.tgKb
        return name + " · " + size
    }

    Rectangle {
        id: initials
        visible: !message.compact
        width: Skin.sizes.avatar
        height: width
        radius: width / 2
        color: Qt.alpha(message.tint, 0.17)
        Caption {
            anchors.centerIn: parent
            text: message.author.trim().split(/\s+/).slice(0, 2).map(part => part.charAt(0)).join("")
                .toUpperCase()
            font.weight: Skin.text.strong
            color: message.tint
        }
    }

    Rectangle {
        id: bubble
        x: initials.visible ? initials.width + Skin.space.lg : 0
        width: Math.min(Skin.sizes.telegramBubble, Math.max(0, parent.width - x),
            Math.max(Skin.sizes.choiceWidth, body.implicitWidth, header.implicitWidth, files.implicitWidth)
                + message.inset * 2)
        height: content.implicitHeight + message.inset * 2
        color: Skin.colors.panel
        radius: Skin.radius.message
        topLeftRadius: Skin.radius.xs

        ColumnLayout {
            id: content
            x: message.inset
            y: x
            width: parent.width - x * 2
            spacing: Skin.space.sm
            RowLayout {
                id: header
                Layout.fillWidth: true
                spacing: Skin.space.lg
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: message.tint
                    font.weight: Skin.text.strong
                    text: message.author
                }
                Caption {
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                    text: Format.time(message.entry.occurredAt * 1000)
                }
            }
            Caption {
                id: body
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                visible: !!text
                text: message.entry.text || ""
                font.pixelSize: Skin.text.brand
                wrapMode: Text.Wrap
                lineHeight: Skin.text.reading
                elide: Text.ElideNone
            }
            ColumnLayout {
                id: files
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.topMargin: Skin.space.sm
                visible: attachments.count > 0
                spacing: Skin.space.xs
                Repeater {
                    id: attachments
                    model: message.entry.attachments || []
                    delegate: Rectangle {
                        id: file
                        required property var modelData
                        Layout.maximumWidth: files.width
                        implicitHeight: fileLabel.implicitHeight + Skin.space.xl
                        implicitWidth: fileRow.implicitWidth + Skin.space.section
                        color: Skin.colors.base
                        radius: Skin.radius.card
                        RowLayout {
                            id: fileRow
                            anchors.fill: parent
                            anchors.leftMargin: Skin.space.lg
                            anchors.rightMargin: Skin.space.lg
                            spacing: Skin.space.md
                            Glyph {
                                name: "clip"
                                ink: message.tint
                            }
                            Caption {
                                id: fileLabel
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                text: message.fileLabel(file.modelData)
                                color: Skin.colors.soft
                            }
                        }
                    }
                }
            }
            Caption {
                visible: !!message.entry.decision
                Layout.fillWidth: true
                font.pixelSize: Skin.text.caption
                color: Skin.colors.ok
                text: message.entry.decision?.taskId ? "#" + message.entry.decision.taskId
                    : message.labels.inboxSkipped
            }
        }
    }
}
