import QtQuick
import QtQuick.Layouts
import ".."
import "../../theme"

// Одинаковая подпись в ленте, списке и на карте. Даже при длинном имени
// сокращаем только текст, а значок исполнителя и ускорение остаются видны.
RowLayout {
    id: row

    required property string prefix
    required property var stage
    required property var fmt
    property bool plan: false
    property bool multiline: false
    readonly property string runner: fmt.runner(stage)
    readonly property var agent: plan ? null : fmt.stageModel(stage)
    readonly property string label: agent?.name || (plan ? stage.order + "  ·  " : "") + fmt.executor(stage)
    readonly property string modelTitle: !agent ? ""
        : agent.planned ? fmt.labels.pipeModelPlanned : fmt.labels.pipeModelUsed
    readonly property string description: agent
        ? [fmt.executor(stage), modelTitle, label, agent.boost].filter(Boolean).join(" · ") : label

    spacing: Skin.space.xs
    ProviderIcon {
        objectName: row.prefix + "-provider"
        visible: !!row.runner
        provider: row.runner
        size: Skin.sizes.iconDetail
    }
    Caption {
        objectName: row.prefix + "-caption"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        font.pixelSize: Skin.text.caption
        text: row.label
        wrapMode: row.multiline ? Text.Wrap : Text.NoWrap
        elide: row.multiline ? Text.ElideNone : Text.ElideRight
        color: Skin.colors.muted
    }
    Glyph {
        objectName: row.prefix + "-boost"
        visible: !!row.agent?.boost
        name: "bolt"
        filled: true
        size: Skin.sizes.iconDetail
        ink: Skin.colors.pending
    }
}
