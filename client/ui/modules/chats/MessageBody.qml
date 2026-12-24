pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../services"
import "../../components"
import "../../theme"

Column {
    id: body
    required property var desk
    required property string source
    required property bool rich
    property string commandKey: ""
    readonly property var commands: commandKey && desk.sshAvailable
        ? Format.excerpts("terminal", source) : []
    readonly property int size: desk.appearance.size
    readonly property var parts: rich && source ? desk.readers.history.markdown(source, {
        size: size,
        space: Skin.space.message,
        leading: Math.round(Skin.text.reading * 100),
        link: Skin.colors.accent,
        code: Skin.colors.hover
    }) : []

    signal interacted()

    spacing: Skin.space.message + Skin.space.sm

    Repeater {
        model: body.parts.length ? body.parts : [{kind: "plain"}]

        delegate: Loader {
            id: block
            required property var modelData
            width: body.width
            sourceComponent: {
                switch (modelData.kind) {
                case "table":
                    return grid
                case "code":
                    return code
                case "image":
                    return picture
                case "visualization":
                    return visualization
                case "quote":
                    return quote
                case "rule":
                    return line
                default:
                    return prose
                }
            }

            Component {
                id: prose
                MessageText {
                    desk: body.desk
                    textFormat: block.modelData.kind === "plain" ? TextEdit.PlainText : TextEdit.RichText
                    text: block.modelData.kind === "plain" ? body.source : block.modelData.html
                }
            }
            Component {
                id: line
                Separator {}
            }
            Component {
                id: quote
                MessageQuote {
                    desk: body.desk
                    part: block.modelData
                }
            }
            Component {
                id: code
                MessageCode {
                    desk: body.desk
                    part: block.modelData
                    onInteracted: body.interacted()
                }
            }
            Component {
                id: picture
                MessageImage {
                    desk: body.desk
                    part: block.modelData
                }
            }
            Component {
                id: visualization
                Row {
                    DeskButton {
                        objectName: "chatOpenVisualization"
                        width: Math.min(implicitWidth, block.width)
                        symbol: "external"
                        text: body.desk.labels.chatOpenVisualization + " · " + block.modelData.name
                        description: text + "\n" + body.desk.labels.chatVisualizationHint
                        enabled: body.desk.preview.available
                        onClicked: body.desk.preview.open(block.modelData.path)
                    }
                }
            }
            Component {
                id: grid
                MessageTable {
                    desk: body.desk
                    part: block.modelData
                    onInteracted: body.interacted()
                }
            }
        }
    }
    Repeater {
        model: body.commands
        delegate: RowLayout {
            id: snippet
            required property int index
            required property string modelData
            width: body.width
            spacing: Skin.space.sm
            DeskButton {
                objectName: "ssh-stage-" + body.commandKey + "-" + snippet.index
                flatStyle: true
                symbol: "ssh"
                text: body.desk.labels.sshStage
                font.pixelSize: Skin.text.caption
                onClicked: body.desk.events.stageCommand(snippet.modelData)
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: body.commands.length > 1 ? snippet.modelData.split("\n")[0] : ""
                font.pixelSize: Skin.text.caption
                font.family: Skin.text.mono
                color: Skin.colors.muted
            }
        }
    }
}
