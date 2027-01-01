pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

SnapshotList {
    id: page
    objectName: "pipeline-journal"
    required property var pane
    readonly property var feed: pane.feed
    readonly property var labels: pane.labels
    readonly property var log: feed.journal
    readonly property var actions: log?.live?.actions || []
    readonly property var events: log?.tail || []
    readonly property real textWidth: Math.max(0, width - 2 * pane.headingInset)
    bottomMargin: pane.inset
    spacing: Skin.space.lg
    ScrollBar.vertical: ScrollBar {}

    // В хвосте журнала нет ID. Узнаём запись по времени и содержимому,
    // чтобы обновление статуса выполняемого действия сохраняло строку.
    rows: [...events, ...actions].map((entry, index) => ({
        group: index < events.length ? "events" : "live",
        entry
    }))
    keyFor: row => {
        const entry = row.entry
        return JSON.stringify([row.group, entry.ts, entry.event, entry.name, entry.type,
            entry.desc, entry.text])
    }

    header: Column {
        x: page.pane.headingInset
        width: page.textWidth
        spacing: page.spacing
        topPadding: page.pane.inset
        bottomPadding: page.spacing
        RunFact {
            label: page.labels.pipeRoute
            value: page.feed.card?.route || ""
        }
        RunFact {
            label: page.labels.pipeWork
            value: page.pane.fmt.work(page.feed.card?.timing)
        }
        RunFact {
            label: page.labels.pipeWaitTime
            value: page.pane.fmt.duration(page.feed.card?.timing?.gateWaitSec)
        }
        ReadProblem {
            panel: page.pane.panel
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
    }
    section.property: "group"
    section.delegate: Loader {
        required property string section
        x: page.pane.headingInset
        width: page.textWidth
        active: section === "live"
        sourceComponent: Column {
            spacing: page.spacing
            bottomPadding: page.spacing
            Separator {
                width: parent.width
            }
            RunText {
                heading: true
                text: [page.labels.pipeLive, page.log?.live?.model].filter(Boolean).join(" · ")
            }
        }
    }
    delegate: Column {
        id: line
        required property var rowData
        readonly property var entry: rowData.entry
        readonly property bool live: rowData.group === "live"
        leftPadding: page.pane.headingInset
        width: page.width
        spacing: Skin.space.xs
        Row {
            id: row
            visible: !line.live
            width: page.textWidth
            spacing: Skin.space.lg
            Caption {
                id: time
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
                font.family: Skin.text.mono
                text: page.pane.small ? line.entry.ts?.slice(-8) || "" : line.entry.ts || ""
            }
            RunText {
                width: row.width - time.width - row.spacing
                text: line.entry.event || ""
                compact: true
            }
        }
        RunText {
            visible: line.live
            width: page.textWidth
            compact: true
            color: Skin.colors.accent
            text: [line.entry.ts, line.entry.name || line.entry.type, line.entry.status]
                .filter(Boolean).join(" · ")
        }
        RunText {
            compact: true
            width: page.textWidth
            visible: line.live && !!text
            text: line.entry.desc || line.entry.text || ""
        }
    }
}
