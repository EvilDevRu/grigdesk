import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: button
    required property var desk
    required property bool brief
    readonly property string usage: desk.session.threshold
        ? (desk.selected?.contextIsEstimate ? "≈" : "") + Math.round(desk.session.usage * 100) + "%" : "—"
    readonly property color tone: desk.session.usage >= 0.8 ? Skin.warn : Skin.ok
    objectName: "context"
    implicitHeight: Skin.button
    horizontalPadding: brief ? 4 : 8
    Accessible.name: desk.labels.context + " " + usage
    ToolTip.text: Accessible.name
    ToolTip.visible: hovered
    ToolTip.delay: 450
    onClicked: desk.options("context")
    background: Rectangle {
        color: button.hovered || button.down ? Skin.hover : "transparent"
        border.color: button.visualFocus ? Skin.accent : "transparent"
        radius: 8
    }
    contentItem: RowLayout {
        spacing: 5
        Canvas {
            id: meter
            readonly property real fraction: button.desk.session.usage
            readonly property color track: Skin.line
            readonly property color stroke: button.tone
            implicitWidth: 18
            implicitHeight: 18
            onFractionChanged: requestPaint()
            onTrackChanged: requestPaint()
            onStrokeChanged: requestPaint()
            onPaint: {
                const ctx = getContext("2d")
                ctx.clearRect(0, 0, width, height)
                ctx.lineWidth = 2.3
                ctx.beginPath()
                ctx.arc(9, 9, 6, 0, 2 * Math.PI)
                ctx.strokeStyle = track
                ctx.stroke()
                if (fraction) {
                    ctx.beginPath()
                    ctx.arc(9, 9, 6, -Math.PI / 2, (2 * fraction - 0.5) * Math.PI)
                    ctx.strokeStyle = stroke
                    ctx.stroke()
                }
            }
        }
        Caption {
            font.pixelSize: 12
            text: (button.brief ? "" : button.desk.labels.context + " ") + button.usage
            color: button.desk.session.usage >= 0.8 ? Skin.warn : Skin.muted
        }
    }
}
