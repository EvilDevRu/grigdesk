pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: hint
    required property var pane
    readonly property var labels: pane.labels
    readonly property var session: pane.board.host.nav.desk.routes
    readonly property var reader: pane.feed.readers.routeOptions
    readonly property var entry: pane.detail
    readonly property bool supported: !!session && !!entry && !pane.done && !pane.readonlyMode
        && !pane.failure && pane.driver.id !== "own" && /^[1-9][0-9]{0,18}$/.test(entry.id)
    readonly property var address: supported ? {
        id: entry.id,
        source: pane.driver.source,
        driver: pane.driver.id,
        generation: pane.driver.generation,
        title: entry.title,
        description: entry.description || "",
        groupId: entry.groupId || ""
    } : null
    readonly property bool listed: !!address && !!pane.board.view.runFor(pane.task)
    readonly property string key: JSON.stringify([address, listed])
    readonly property string route: session?.suggestion(address, options) || ""
    readonly property bool saved: !!session?.choices.get(session.scope(address, options))
    readonly property bool started: listed || !!options?.onConveyor || !!options?.running
    readonly property string note: started ? labels.routeOnPipeline
        : options?.error === "no_catalog" ? labels.routeNoCatalog
        : saved ? labels.routeSavedSuggestion : options?.routeSuggestion?.reason || labels.routeNoReason
    property string requested: ""
    property var options: null
    property bool mounted: false
    visible: supported && (started || !!options && (!options.error || options.error === "no_catalog"))
    spacing: Skin.space.md

    // Читаем только подтверждённую карточку. Если пользователь сменил
    // источник или перешёл на соседнюю задачу, отменяем прежнюю подсказку.
    function refresh() {
        reader.reset()
        options = null
        requested = key
        if (supported && !listed) {
            reader.fetch({module: "routes", kind: "options", task: address})
        }
    }

    Component.onCompleted: {
        mounted = true
        refresh()
    }
    onKeyChanged: {
        if (mounted) {
            refresh()
        }
    }
    Connections {
        target: hint.reader
        function onReceived(reply) {
            if (hint.supported && !hint.listed && hint.requested === hint.key
                    && reply.options?.task === hint.entry.id
                    && reply.options.source === hint.address.source) {
                hint.options = reply.options
            }
        }
    }

    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        visible: !hint.listed
        Layout.fillWidth: true
        spacing: Skin.space.md
        Glyph {
            name: "pipeline"
            ink: Skin.colors.accent
        }
        Caption {
            objectName: "task-route-title"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: hint.started ? hint.labels.pipeline
                : hint.options?.routeOptions?.[hint.route]?.title || hint.route || hint.labels.routes
            font.weight: Skin.text.strong
            font.pixelSize: Skin.text.label
        }
        Badge {
            visible: !!hint.route && !hint.started
            labelText: hint.saved ? hint.labels.routeChosen
                : hint.options?.routeSuggestion ? hint.labels.routeSuggested : hint.labels.routeDefault
        }
    }
    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: !hint.listed
        text: hint.note
        maximumLineCount: 3
        wrapMode: Text.Wrap
        lineHeight: Skin.text.reading
        color: Skin.colors.soft
    }
    DeskButton {
        objectName: "task-route-preview"
        Layout.fillWidth: true
        enabled: hint.pane.writable && !hint.session?.running
        selected: true
        symbol: hint.started ? "pipeline" : "routes"
        text: hint.started ? hint.labels.routeToPipeline
            : hint.route ? hint.labels.routePreview : hint.labels.routeToCatalog
        onClicked: {
            if (hint.started) {
                hint.session.pipeline({task: hint.address, profile: ""}, {})
            } else {
                hint.session.preview(hint.address, hint.options)
            }
        }
    }
}
