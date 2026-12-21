pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

AbstractButton {
    id: line
    required property var log
    required property string clock
    required property int uid
    required property double stamp
    required property string stream
    required property string payload
    required property string level
    readonly property bool slim: log.slim
    readonly property bool selected: uid === log.selectedKey
    readonly property bool warning: ["WARN", "WARNING"].includes(level)
    readonly property bool error: stream === "stderr" || ["FATAL", "ERROR"].includes(level)
    readonly property color ink: error ? Skin.colors.warn
        : warning ? Skin.colors.pending : Skin.colors.accents[1]
    readonly property color accent: warning || error ? ink : Skin.colors.accent
    readonly property int inset: log.detail.inset
    readonly property int head: slim ? Skin.sizes.usageLine : 0
    readonly property var request: /^(GET|HEAD|POST|DELETE|PUT|PATCH|OPTIONS) (\S+) (\d{3}) (\d+) ms$/
        .exec(payload)
    readonly property string label: level || stream
    readonly property int levelWidth: Math.max(Skin.sizes.dockerLogLevel,
        severity.implicitWidth + Skin.space.md)

    objectName: "docker-line-" + uid
    Accessible.name: [clock, label, payload].join(" ")
    Accessible.selected: selected
    height: slim ? head + body.implicitHeight + Skin.space.panel
        : Math.max(Skin.sizes.dockerLogLine, body.implicitHeight + Skin.space.xs)
    onClicked: log.mark(selected ? 0 : uid, stamp)
    background: ActionSurface {
        control: line
        radius: 0
        idle: line.selected ? Qt.alpha(line.accent, 0.1) : "transparent"
        Rectangle {
            visible: line.selected
            color: line.accent
            width: Skin.sizes.mark
            height: parent.height
        }
        Separator {
            visible: line.slim
            anchors.bottom: parent.bottom
            width: parent.width
        }
    }

    component Code: Caption {
        font.family: Skin.text.mono
        font.pixelSize: line.slim ? Skin.text.meta : Skin.text.caption
        color: line.selected ? line.accent : Skin.colors.muted
        y: line.slim ? Skin.space.sm : Skin.space.xs
    }

    contentItem: Item {
        Code {
            x: line.inset
            text: line.clock
        }
        Code {
            id: severity
            x: line.inset + Skin.sizes.dockerLogTime
            text: line.label
            color: line.ink
            font.weight: line.warning || line.error ? Skin.text.strong : Skin.text.regular
        }
        Code {
            id: body
            x: line.slim ? line.inset : severity.x + line.levelWidth
            y: line.slim ? line.head : Skin.space.tiny
            width: Math.max(Skin.sizes.icon, (line.request && !line.slim ? code.x - Skin.space.md
                : parent.width - line.inset) - x)
            text: line.request ? line.request[1] + "  " + line.request[2] : line.payload || " "
            color: line.selected ? line.accent : Skin.colors.ink
            font.pixelSize: line.slim ? Skin.text.caption : Skin.text.body
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        Code {
            id: code
            visible: !!line.request
            x: parent.width - line.inset - Skin.sizes.dockerLogTime - width
            text: line.request?.[3] || ""
            color: Number(text) < 400 ? Skin.colors.ok : Skin.colors.warn
        }
        Code {
            visible: !!line.request
            x: parent.width - line.inset - width
            text: (line.request?.[4] || "") + " ms"
            color: Number(line.request?.[4]) > 500 ? Skin.colors.pending : Skin.colors.muted
        }
    }
}
