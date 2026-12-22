import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

AbstractButton {
    id: button
    required property var desk
    required property bool brief
    property bool iconOnly: false
    readonly property string usage: desk.session.threshold
        ? (desk.selected?.contextIsEstimate ? "≈" : "") + Math.round(desk.session.usage * 100) + "%" : "—"
    readonly property color tone: desk.session.nearLimit ? Skin.colors.warn : Skin.colors.ok
    objectName: "context"
    implicitHeight: Skin.sizes.button
    horizontalPadding: brief ? Skin.space.xs : Skin.space.md
    Accessible.name: desk.labels.context + " " + usage
    ToolTip.text: Accessible.name
    ToolTip.visible: hovered
    ToolTip.delay: Skin.motion.hint
    onClicked: desk.options("context")
    background: ActionSurface {
        control: button
        radius: Skin.radius.choice
    }
    contentItem: RowLayout {
        spacing: Skin.space.tool
        Canvas {
            id: meter
            readonly property real fraction: button.desk.session.usage
            readonly property color track: Skin.colors.line
            readonly property color stroke: button.tone
            implicitWidth: Skin.sizes.icon
            implicitHeight: Skin.sizes.icon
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
            visible: !button.iconOnly
            font.pixelSize: Skin.text.caption
            text: (button.brief ? "" : button.desk.labels.context + " ") + button.usage
            color: button.desk.session.nearLimit ? Skin.colors.warn : Skin.colors.muted
        }
    }
}
