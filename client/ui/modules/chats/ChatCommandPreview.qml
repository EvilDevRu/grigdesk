pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

// Подсветка и номера строк меняют только представление. Для выделения
// весь исходник остаётся одним документом без разметки и ссылок.
FieldSurface {
    id: preview

    required property var desk
    required property string source
    required property string prefix

    readonly property bool light: Skin.colors.light
    readonly property int pad: width < Skin.limits.narrowBar ? Skin.space.sm : Skin.space.md
    readonly property int lineHeight: Math.max(Skin.text.body, code.cursorRectangle.height)
    readonly property real inset: Math.min(pad,
        Math.max(0, Math.floor((height - 2 * Skin.sizes.border - lineHeight) / 2)))
    readonly property var offsets: lineOffsets(source.replace(/\r\n/g, "\n"))
    readonly property real gutter: offsets.length ? digits.advanceWidth + 2 * pad : 0

    color: Skin.colors.rail
    focused: code.activeFocus
    implicitHeight: code.implicitHeight + 2 * (pad + Skin.sizes.border)

    /**
     * Номера относятся к исходным строкам, без учёта переносов по ширине.
     * В документе Qt перевод строки CRLF занимает одну позицию.
     */
    function lineOffsets(text) {
        const offsets = [0]

        for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) {
            offsets.push(i + 1)
        }

        return offsets.length > 1 ? offsets : []
    }

    /**
     * Находим строку верхнего символа по готовому индексу. При прокрутке
     * длинного скрипта обновляем только те номера, что помещаются на экране.
     */
    function firstLine(position) {
        let left = 0
        let right = offsets.length

        while (left + 1 < right) {
            const middle = Math.floor((left + right) / 2)

            if (offsets[middle] <= position) {
                left = middle
            } else {
                right = middle
            }
        }

        return left
    }

    function highlight() {
        desk.readers.history.highlightCode(code.textDocument, "sh", light)
    }

    Component.onCompleted: highlight()
    onLightChanged: Qt.callLater(highlight)

    TextMetrics {
        id: digits
        font: code.font
        text: String(preview.offsets.length)
    }
    Separator {
        visible: preview.gutter > 0
        vertical: true
        x: preview.gutter + Skin.sizes.border
        anchors.top: parent.top
        anchors.bottom: parent.bottom
    }

    Flickable {
        id: scroll

        readonly property int first: code.width > 0 && contentY > 0
            ? preview.firstLine(code.positionAt(0, contentY)) : 0

        objectName: preview.prefix ? "requestScroll" : "requestDetailsScroll"
        anchors.fill: parent
        anchors.margins: Skin.sizes.border
        anchors.topMargin: Skin.sizes.border + preview.inset
        anchors.bottomMargin: anchors.topMargin
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        contentWidth: width
        contentHeight: code.implicitHeight
        ChatWheelHandler {
            viewport: scroll
        }
        ScrollBar.vertical: ScrollBar {
            policy: scroll.contentHeight > scroll.height ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
            opacity: active || hovered ? 1 : Skin.sizes.disabled
        }

        Repeater {
            model: scroll.height > 0
                ? Math.min(preview.offsets.length, Math.ceil(scroll.height / preview.lineHeight) + 1) : 0
            delegate: Caption {
                required property int index
                readonly property int line: scroll.first + index
                readonly property int start: preview.offsets[line] ?? -1

                // Изменение ширины пересчитывает координаты после мягкого переноса.
                objectName: preview.prefix + "commandLine-" + (line + 1)
                visible: start >= 0
                y: code.width > 0 && start >= 0 ? code.positionToRectangle(start).y : 0
                width: preview.gutter - preview.pad
                horizontalAlignment: Text.AlignRight
                text: line + 1
                font: code.font
                color: Skin.colors.muted
                Accessible.ignored: true
            }
        }
        MessageText {
            id: code

            objectName: preview.prefix + "requestBody"
            desk: preview.desk
            x: preview.gutter + preview.pad
            width: Math.max(0, scroll.width - x - Skin.space.lg)
            font.family: Skin.text.mono
            font.pixelSize: Skin.text.body
            text: preview.source
            selectByMouse: !finger.active
            activeFocusOnTab: true

            // Определяем касание до того, как TextEdit захватит жест для выделения.
            // На гибридном экране палец листает, а мышь по-прежнему выделяет текст.
            Item {
                anchors.fill: parent
                PointHandler {
                    id: finger
                    acceptedDevices: PointerDevice.TouchScreen
                }
            }

            Keys.onPressed: event => {
                if (event.modifiers !== Qt.NoModifier) {
                    return
                }

                const end = Math.max(0, scroll.contentHeight - scroll.height)
                const page = Math.max(preview.lineHeight, scroll.height - preview.lineHeight)

                if (event.key === Qt.Key_Down) {
                    scroll.contentY = Math.min(end, scroll.contentY + preview.lineHeight)
                } else if (event.key === Qt.Key_Up) {
                    scroll.contentY = Math.max(0, scroll.contentY - preview.lineHeight)
                } else if (event.key === Qt.Key_PageDown) {
                    scroll.contentY = Math.min(end, scroll.contentY + page)
                } else if (event.key === Qt.Key_PageUp) {
                    scroll.contentY = Math.max(0, scroll.contentY - page)
                } else if (event.key === Qt.Key_Home) {
                    scroll.contentY = 0
                } else if (event.key === Qt.Key_End) {
                    scroll.contentY = end
                } else {
                    return
                }

                event.accepted = true
            }
        }
    }
}
