pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

RunScroll {
    id: page
    objectName: "pipeline-runners"
    readonly property var runner: feed.node?.runner
    readonly property var attempts: runner?.attempts || []

    RunText {
        heading: true
        text: page.feed.node?.label || ""
    }
    RunFact {
        label: page.labels.pipePrimary
        value: page.fmt.provider(page.runner?.primary)
    }
    RunFact {
        label: page.labels.pipeActual
        value: page.fmt.provider(page.runner?.actual)
        tone: Skin.colors.accent
    }
    RunFact {
        label: page.labels.pipeModel
        value: page.runner?.model || ""
        multiline: true
    }
    RunFact {
        label: page.labels.pipeChain
        value: (page.runner?.chain || []).map(id => page.fmt.provider(id)).join(" → ")
        multiline: true
    }
    RunFact {
        label: page.labels.pipeSwitch
        value: page.runner?.switched && page.runner?.reason || ""
        multiline: true
    }
    Separator {
        width: parent.width
    }
    RunText {
        heading: true
        text: page.labels.pipeAttempts
    }
    RunText {
        visible: !page.attempts.length
        text: page.labels.pipeNoAttempts
        color: Skin.colors.muted
    }
    Repeater {
        model: page.attempts
        Column {
            required property var modelData
            width: parent.width
            spacing: Skin.space.xs
            RunText {
                heading: true
                compact: true
                text: [page.fmt.provider(parent.modelData.runner), parent.modelData.model,
                    parent.modelData.effort].filter(Boolean).join(" · ")
            }
            RunText {
                compact: true
                visible: !!text
                text: [parent.modelData.result, parent.modelData.reason,
                    parent.modelData.rc == null ? "" : "RC " + parent.modelData.rc]
                    .filter(Boolean).join(" · ")
            }
        }
    }
}
