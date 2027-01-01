pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: code
    required property var desk
    required property string messageSource
    property string searchTerm: ""
    required property var part
    readonly property string source: part.source
    readonly property string tag: part.language.split(/\s+/)[0]
    readonly property string caption: part.language.slice(tag.length).trim()
    readonly property bool diff: /^(diff|patch)$/i.test(tag)
    readonly property var diagram: tag.toLowerCase() === "mermaid" ? parseChain(source) : null
    readonly property bool matching: !!searchTerm && source.toLowerCase().includes(searchTerm.toLowerCase())
    readonly property bool graph: !!diagram && !showSource && !matching
    property bool showSource: false
    readonly property var lines: source.split("\n")
    readonly property bool longBlock: lines.length > 24
    readonly property int pad: Skin.space.lg
    readonly property int size: Math.max(Skin.text.caption, desk.appearance.size - 1)
    readonly property bool light: Skin.colors.light
    property string language: ""
    property bool expanded: false
    signal interacted()

    objectName: "messageCode"
    color: Skin.colors.rail
    border.color: Skin.colors.line
    radius: Skin.radius.card
    implicitHeight: contents.implicitHeight + 2 * Skin.sizes.border

    /**
     * Строки заголовка диффа подписывают файлы. Считаем и окрашиваем
     * только содержимое добавленных и удалённых строк.
     */
    function change(line) {
        if (/^(\+\+\+|---)(\s|$)/.test(line)) {
            return 0
        }
        return line.startsWith("+") ? 1 : line.startsWith("-") ? -1 : 0
    }

    /**
     * Без сценариев и сети рисуем только однозначную цепочку прямоугольников.
     * Ветвления, циклы, команды, нестандартные формы и стили остаются исходником.
     */
    function parseChain(text) {
        const header = /^(?:graph|flowchart)\s+(LR|TD|TB)(?:\s*;|\s+)([\s\S]+)$/.exec(text.trim())
        if (!header || text.length > 2000) {
            return null
        }
        const parts = header[2].replace(/;$/, "").split("-->")
        if (parts.length < 2 || parts.length > 12) {
            return null
        }

        const ids = new Set()
        const nodes = []
        for (const token of parts) {
            const node = /^([a-zA-Z]\w*)(?:\[([^\[\]<>;\n]{1,96})\])?$/.exec(token.trim())
            if (!node || ids.has(node[1])) {
                return null
            }
            ids.add(node[1])
            nodes.push((node[2] || node[1]).replace(/^"([^"]+)"$/, "$1"))
        }
        return {
            nodes,
            vertical: header[1] !== "LR"
        }
    }

    function highlight() {
        language = desk.markdown.highlightCode(snippet.textDocument, tag, light)
        if (matching) {
            snippet.updateMatches()
        }
    }

    /**
     * Доводим раскладку внутренней колонки до первого позиционирования строки:
     * без этого высота блока кода оставалась нулевой до следующего кадра.
     */
    function prepareLayout() {
        contents.forceLayout()
    }

    Component.onCompleted: highlight()
    onLightChanged: Qt.callLater(highlight)

    Column {
        id: contents
        x: Skin.sizes.border
        y: x
        width: Math.max(0, parent.width - x * 2)

        Rectangle {
            width: parent.width
            height: Math.max(Skin.sizes.button, header.implicitHeight + Skin.space.md)
            topLeftRadius: code.radius
            topRightRadius: code.radius
            color: Skin.colors.panel

            RowLayout {
                id: header
                anchors.fill: parent
                anchors.leftMargin: code.pad
                anchors.rightMargin: Skin.space.sm
                spacing: Skin.space.md
                Glyph {
                    name: code.diagram ? "pipeline" : code.diff ? "split" : "code"
                    size: Skin.sizes.iconSmall
                    ink: Skin.colors.muted
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    font.pixelSize: Skin.text.caption
                    font.weight: Skin.text.medium
                    elide: Text.ElideMiddle
                    text: code.diagram ? "Mermaid"
                        : code.caption || code.language || code.desk.labels.chatCode
                    color: Skin.colors.soft
                }
                Caption {
                    visible: !!code.caption && !code.diff && !!code.language
                    Layout.maximumWidth: header.width / 3
                    text: code.language
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
                Caption {
                    visible: code.diff
                    font.family: Skin.text.mono
                    font.pixelSize: Skin.text.caption
                    text: visible ? "+" + code.lines.filter(line => code.change(line) > 0).length : ""
                    color: Skin.colors.ok
                }
                Caption {
                    visible: code.diff
                    font.family: Skin.text.mono
                    font.pixelSize: Skin.text.caption
                    text: visible ? "−" + code.lines.filter(line => code.change(line) < 0).length : ""
                    color: Skin.colors.warn
                }
                DeskButton {
                    objectName: "toggleDiagram"
                    visible: !!code.diagram
                    flatStyle: true
                    symbol: code.graph ? "code" : "pipeline"
                    iconSize: Skin.sizes.iconSmall
                    description: code.graph ? code.desk.labels.chatShowCode : code.desk.labels.chatShowDiagram
                    text: code.width < Skin.limits.textTools ? "" : description
                    font.pixelSize: Skin.text.caption
                    onClicked: {
                        code.interacted()
                        code.showSource = !code.showSource
                    }
                }
                MessageCopy {
                    objectName: "copyCode"
                    desk: code.desk
                    source: code.source
                    label: code.desk.labels.chatCodeCopy
                }
            }
        }
        Separator {
            width: parent.width
        }
        Loader {
            active: code.graph
            visible: active
            width: parent.width
            sourceComponent: MessageDiagram {
                nodes: code.diagram.nodes
                vertical: code.diagram.vertical
            }
        }

        Flickable {
            id: viewport
            visible: !code.graph
            width: parent.width
            readonly property bool overflow: contentWidth > width
            readonly property real lineSize: snippet.implicitHeight / Math.max(1, code.lines.length)
            readonly property real shown: code.longBlock && !code.expanded && !code.matching
                ? Math.floor(lineSize * 16) : snippet.implicitHeight
            height: shown + code.pad * 2
            contentHeight: height
            contentWidth: Math.max(width, snippet.x + snippet.implicitWidth + code.pad)
            flickableDirection: Flickable.HorizontalFlick
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            interactive: overflow
            ScrollBar.horizontal: ScrollBar {
                policy: viewport.overflow ? ScrollBar.AlwaysOn : ScrollBar.AlwaysOff
            }

            Item {
                y: code.pad
                width: viewport.contentWidth
                height: viewport.shown
                clip: true
                Repeater {
                    model: code.diff && code.lines.length <= 256 ? code.lines : []
                    delegate: Rectangle {
                        required property string modelData
                        required property int index
                        readonly property int edit: code.change(modelData)
                        visible: !!edit
                        y: index * viewport.lineSize
                        width: parent.width
                        height: viewport.lineSize
                        color: Qt.alpha(edit > 0 ? Skin.colors.ok : Skin.colors.warn, 0.1)
                    }
                }
                Caption {
                    id: numbers
                    x: code.pad
                    visible: !code.diff
                    horizontalAlignment: Text.AlignRight
                    font.family: Skin.text.mono
                    font.pixelSize: code.size
                    color: Skin.colors.muted
                    text: visible ? code.lines.map((line, i) => i + 1).join("\n") : ""
                    elide: Text.ElideNone
                }
                MessageText {
                    id: snippet
                    objectName: "codeSource"
                    x: code.diff ? code.pad : numbers.x + numbers.implicitWidth + Skin.space.xl
                    desk: code.desk
                    searchTerm: code.searchTerm
                    messageSource: code.messageSource
                    blockLabel: code.desk.labels.chatCodeCopy
                    font.family: Skin.text.mono
                    font.pixelSize: code.size
                    wrapMode: TextEdit.NoWrap
                    text: code.source
                }
            }
        }
        DeskButton {
            objectName: "expandCode"
            visible: code.longBlock && !code.graph && !code.matching
            anchors.horizontalCenter: parent.horizontalCenter
            flatStyle: true
            symbol: code.expanded ? "up" : "down"
            text: code.expanded ? code.desk.labels.chatCodeCollapse : code.desk.labels.chatCodeExpand
            font.pixelSize: Skin.text.caption
            onClicked: {
                code.interacted()
                code.expanded = !code.expanded
            }
        }
    }
}
