import QtQuick
import "../../components"
import "../../theme"

Item {
    id: badge
    required property string path
    readonly property string suffix: path.split(".").pop().toLowerCase()
    readonly property var types: ({
        php: ["php", 0], go: ["Go", 2], js: ["JS", 3], ts: ["TS", 1],
        jsx: ["JSX", 1], tsx: ["TSX", 1], py: ["Py", 1], rb: ["rb", 4],
        rs: ["Rs", 3], java: ["J", 3], c: ["C", 1], cpp: ["C++", 1],
        h: ["H", 0], cs: ["C#", 0], sql: ["SQL", 2], sh: [">_", 2],
        vue: ["V", 2], qml: ["Qt", 2], css: ["#", 0], html: ["<>", 3],
        md: ["M↓", 1], json: ["{}", 3], yml: ["Y", 4], yaml: ["Y", 4],
        toml: ["T", 3], xml: ["<>", 3], kt: ["Kt", 0], swift: ["Sw", 3]
    })
    readonly property var info: Object.hasOwnProperty.call(types, suffix) ? types[suffix] : null
    readonly property color ink: info ? Skin.colors.accents[info[1]] : Skin.colors.muted
    implicitHeight: Skin.sizes.iconSmall
    implicitWidth: Skin.space.section
    Glyph {
        visible: !badge.info
        anchors.centerIn: parent
        name: "file"
        size: Skin.sizes.iconDetail
        ink: badge.ink
    }
    Rectangle {
        anchors.fill: parent
        visible: !!badge.info
        color: Qt.alpha(badge.ink, 0.13)
        radius: Skin.radius.button
        Caption {
            anchors.centerIn: parent
            color: badge.ink
            text: badge.info?.[0] || ""
            font.pixelSize: Skin.text.overline
            font.weight: Skin.text.strong
        }
    }
}
