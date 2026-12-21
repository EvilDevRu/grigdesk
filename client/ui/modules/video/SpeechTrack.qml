pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

Item {
    id: track
    required property var session
    required property real start
    required property real end
    required property real position
    property bool compact: false
    readonly property real length: Math.max(0, end - start)
    readonly property real progress: Math.max(0, Math.min(1, (position - start) / (length || 1)))
    readonly property real cursor: drag.pressed ? drag.fraction : progress
    readonly property int cells: Math.max(1, Math.floor(width / Skin.space.xs))
    readonly property var levels: distribution(session.clock.cues, cells)
    signal seek(real at)

    implicitHeight: Skin.sizes.videoTimeline
    Accessible.role: Accessible.Slider
    Accessible.name: session.labels.videoSeek
    Accessible.description: session.clock.time(position)
    activeFocusOnTab: true
    Keys.onLeftPressed: seek(Math.max(start, position - 5))
    Keys.onRightPressed: seek(Math.min(end, position + 5))

    // Высота штрихов показывает плотность текста на каждом участке.
    // Молчание остаётся пустым, исходная звуковая дорожка не декодируется.
    function distribution(cues, count) {
        if (compact || !length) {
            return []
        }
        const sizes = new Array(count).fill(0)
        const bin = length / count
        for (const cue of cues) {
            const from = (cue.start - start) / bin
            const to = (cue.end - start) / bin
            const letters = cue.text.length / Math.max(1, cue.end - cue.start)
            for (let i = Math.max(0, Math.floor(from)); i < Math.min(to, count); i++) {
                const fraction = Math.min(i + 1, to) - Math.max(i, from)
                sizes[i] += fraction * letters
            }
        }
        return sizes.map(size => Math.min(1, size / 16))
    }

    Rectangle {
        visible: track.compact
        height: Skin.sizes.mark
        radius: height / 2
        anchors.verticalCenter: parent.verticalCenter
        width: parent.width
        color: Skin.colors.line
        Rectangle {
            height: parent.height
            width: parent.width * track.cursor
            color: Skin.colors.accent
            radius: parent.radius
        }
    }
    Repeater {
        model: track.levels
        Rectangle {
            required property real modelData
            required property int index
            anchors.verticalCenter: parent.verticalCenter
            x: index * track.width / track.cells
            width: Skin.sizes.emphasis
            height: Skin.sizes.mark + modelData * (track.height - Skin.space.lg)
            radius: width / 2
            color: x <= track.width * track.cursor ? Skin.colors.accent : Qt.alpha(Skin.colors.muted, 0.6)
        }
    }

    Repeater {
        model: track.compact ? [] : track.session.drafts
        Glyph {
            required property var modelData
            visible: modelData.at >= track.start && modelData.at <= track.end
            x: (modelData.at - track.start) * track.width / (track.length || 1) - width / 2
            y: 0
            name: "arrow"
            size: Skin.sizes.iconArrow
            ink: Skin.colors.accent
        }
    }
    Rectangle {
        anchors.verticalCenter: parent.verticalCenter
        x: track.width * track.cursor - width / 2
        height: track.compact ? Skin.sizes.dot : track.height - Skin.space.xs
        width: track.compact ? height : Skin.sizes.emphasis
        radius: width / 2
        color: track.activeFocus ? Skin.colors.accent : Skin.colors.ink
        Rectangle {
            anchors.horizontalCenter: parent.horizontalCenter
            width: Skin.sizes.dot
            height: width
            color: parent.color
            radius: width / 2
        }
    }

    MouseArea {
        id: drag
        anchors.fill: parent
        enabled: !!track.length
        hoverEnabled: true
        cursorShape: Qt.PointingHandCursor
        preventStealing: true
        readonly property real fraction: Math.min(1, Math.max(0, mouseX / (width || 1)))
        onReleased: track.seek(track.start + fraction * track.length)
        ToolTip.visible: containsMouse || pressed
        ToolTip.text: track.session.clock.time(track.start + fraction * track.length)
    }
}
