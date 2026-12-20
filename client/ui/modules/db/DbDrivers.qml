pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

DbForm {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property var db: pane.db
    readonly property var job: db.job
    readonly property var preview: job?.preview
    readonly property bool ready: job?.status === "ready" && !!preview && !!job.reviewToken
    readonly property bool installing: db.installing || ready
    property bool adding: false

    DbLabel {
        text: view.labels.dbDrivers
    }
    Repeater {
        model: view.db.engines
        delegate: AbstractButton {
            id: row
            required property var modelData
            readonly property bool selected: view.pane.previous === "edit"
                && modelData.id === view.pane.profile.engine
            Layout.fillWidth: true
            implicitHeight: Skin.sizes.row
            objectName: "db-driver-" + modelData.id
            enabled: !modelData.restart && !view.installing
            background: ActionSurface {
                control: row
                idle: Skin.colors.base
                selected: row.selected
            }
            contentItem: RowLayout {
                spacing: Skin.space.lg
                Glyph {
                    Layout.leftMargin: Skin.space.lg
                    name: row.modelData.external ? "cube" : "db"
                    ink: row.modelData.external ? Skin.colors.accent : Skin.colors.accents[1]
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    spacing: Skin.space.tiny
                    Caption {
                        Layout.fillWidth: true
                        text: row.modelData.label
                        font.weight: Skin.text.strong
                        font.pixelSize: Skin.text.label
                    }
                    Caption {
                        readonly property var caps: row.modelData.capabilities
                        Layout.fillWidth: true
                        font.pixelSize: Skin.text.caption
                        color: Skin.colors.muted
                        text: [row.modelData.external ? view.labels.dbExternal : view.labels.dbBuiltin,
                            row.modelData.version, caps.defaultPort || "",
                            row.modelData.restart ? view.labels.dbRestartShort : ""
                        ].filter(Boolean).join(" · ")
                    }
                }
                Glyph {
                    Layout.rightMargin: Skin.space.lg
                    name: row.selected ? "check" : "plus"
                    ink: row.selected ? Skin.colors.accent : Skin.colors.muted
                    size: Skin.sizes.iconSmall
                }
            }
            onClicked: {
                const editing = view.pane.previous === "edit"
                const previous = editing ? view.db.engine(view.pane.profile.engine) : null
                const port = view.pane.profile.port
                if (!editing) {
                    view.pane.edit(null)
                }
                view.pane.profile = Object.assign({}, view.pane.profile, {
                    engine: modelData.id,
                    port: editing && port && Number(port) !== previous?.capabilities.defaultPort
                        ? port : modelData.capabilities.defaultPort || ""
                })
                view.pane.go("edit")
            }
        }
    }
    DbText {
        visible: view.db.broken.length > 0
        color: Skin.colors.warn
        text: view.labels.dbEngineMissing + " " + view.db.broken.join(", ")
    }
    Separator {
        Layout.fillWidth: true
    }
    DbText {
        text: view.db.demo ? view.labels.dbDemo : view.labels.dbDriverRisk
    }
    DeskButton {
        objectName: "db-add-driver"
        visible: !view.adding && !view.installing
        enabled: !view.db.demo
        Layout.fillWidth: true
        text: view.labels.dbInstall
        selected: true
        symbol: "plus"
        onClicked: view.adding = true
    }
    ColumnLayout {
        visible: view.adding && !view.installing
        spacing: Skin.space.md
        DbField {
            id: url
            labels: view.labels
            title: view.labels.dbGit
            editor.objectName: "db-git"
        }
        DbField {
            id: version
            labels: view.labels
            title: view.labels.dbVersion
            hint: "1.0.0"
            editor.objectName: "db-version"
        }
        DeskButton {
            Layout.fillWidth: true
            enabled: !!url.text.trim() && !!version.text.trim()
            text: view.labels.dbPrepare
            onClicked: {
                view.adding = false
                view.db.send("install", {
                    url: url.text.trim(),
                    version: version.text.trim()
                })
            }
        }
    }
    DbText {
        visible: !!view.job
        color: view.job?.error ? Skin.colors.warn : Skin.colors.soft
        text: view.job?.error?.message || (view.db.installing ? view.labels.loading
            : view.ready ? view.labels.dbPreview
            : ["awaiting_restart", "done"].includes(view.job?.status)
                ? view.labels.dbRestart : view.labels.dbStopped)
    }
    ColumnLayout {
        visible: view.ready
        spacing: Skin.space.md
        DbText {
            color: Skin.colors.ink
            text: view.ready ? [view.preview.name + " · " + view.preview.id, view.job.source.url,
                view.preview.target.tag, view.preview.target.sha].join("\n") : ""
        }
        DbText {
            visible: view.ready && view.preview?.replaces.kind !== "none"
            color: Skin.colors.warn
            text: view.labels.dbReplace + " " + (view.preview?.replaces.version || "")
        }
        DbText {
            visible: !!text
            color: Skin.colors.warn
            text: (view.preview?.warnings || []).join("\n")
        }
        DbText {
            visible: !!text
            text: (view.preview?.changes?.files || []).map(file => file.status + "  " + file.path).join("\n")
        }
        DbText {
            visible: !!view.preview?.changes?.sensitive?.length
            color: Skin.colors.warn
            text: view.labels.dbSensitive + " " + (view.preview?.changes?.sensitive || []).join(", ")
        }
        DbText {
            visible: !!view.preview?.changes?.truncated
            text: view.labels.dbTruncated
        }
        DeskButton {
            Layout.fillWidth: true
            text: view.labels.dbApply
            primary: true
            onClicked: view.db.send("apply", {
                id: view.job.id,
                reviewToken: view.job.reviewToken
            })
        }
    }
    DeskButton {
        Layout.fillWidth: true
        visible: view.ready || view.job?.status === "running"
        text: view.labels.cancel
        onClicked: view.db.send("cancelJob", {id: view.job.id})
    }
}
