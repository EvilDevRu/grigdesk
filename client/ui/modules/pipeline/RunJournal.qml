pragma ComponentBehavior: Bound
import QtQuick
import "../../components"
import "../../theme"

RunScroll {
    id: page
    objectName: "pipeline-journal"
    readonly property var log: feed.journal
    readonly property var actions: log?.live.actions || []
    readonly property var events: log?.tail || []

    RunFact {
        label: page.labels.pipeRoute
        value: page.feed.card?.route || ""
    }
    RunFact {
        label: page.labels.pipeWork
        value: page.fmt.work(page.feed.card?.timing)
    }
    RunFact {
        label: page.labels.pipeWaitTime
        value: page.fmt.duration(page.feed.card?.timing?.gateWaitSec)
    }

    ReadProblem {
        panel: page.panel
        channel: page.feed.activity
        onAgain: page.feed.loadExtras(true)
    }
    RunText {
        heading: true
        text: page.labels.pipeLogTail
    }
    RunText {
        visible: !!page.log && !page.events.length
        text: page.labels.pipeNoEvents
        color: Skin.colors.muted
    }
    Repeater {
        model: page.events
        Row {
            id: row
            required property var modelData
            width: parent.width
            spacing: Skin.space.lg
            Caption {
                id: time
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
                font.family: Skin.text.mono
                text: page.pane.small ? row.modelData.ts.slice(-8) : row.modelData.ts
            }
            RunText {
                width: row.width - time.width - row.spacing
                text: row.modelData.event
                compact: true
            }
        }
    }
    Separator {
        width: parent.width
        visible: !!page.actions.length
    }
    RunText {
        visible: !!page.actions.length
        heading: true
        text: [page.labels.pipeLive, page.log?.live.model].filter(Boolean).join(" · ")
    }
    Repeater {
        model: page.actions
        Column {
            required property var modelData
            width: parent.width
            spacing: Skin.space.xs
            RunText {
                compact: true
                color: Skin.colors.accent
                text: [parent.modelData.ts, parent.modelData.name || parent.modelData.type,
                    parent.modelData.status].filter(Boolean).join(" · ")
            }
            RunText {
                compact: true
                visible: !!text
                text: parent.modelData.desc || parent.modelData.text || ""
            }
        }
    }
}
