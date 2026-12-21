pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Flickable {
    id: view
    required property var page
    readonly property var labels: page.labels
    readonly property var session: page.session
    readonly property var links: session.dependencies
    readonly property bool archive: session.archive
    readonly property bool allowed: !!links && (archive ? links.deletable : links.archivable)
    clip: true
    contentHeight: body.implicitHeight + 2 * page.inset
    boundsBehavior: Flickable.StopAtBounds
    ScrollBar.vertical: ScrollBar {}

    /**
     * У известных владельцев есть локализованная подпись. Новые виды связей
     * показываем текстом сервера и не используем их имена как маршруты.
     */
    function label(row) {
        switch (row.kind) {
        case "routes":
            return labels.projectRoutes
        case "factory":
            return labels.projectRuns
        case "ssh":
            return labels.projectSsh
        case "db":
            return labels.projectDb
        case "showcase":
            return labels.projectShowcase
        case "telegram":
            return labels.projectTelegram
        case "github":
            return labels.projectGithub
        default:
            return row.label || row.kind
        }
    }

    ColumnLayout {
        id: body
        width: Math.max(0, view.width - 2 * view.page.inset)
        x: view.page.inset
        y: view.page.inset
        spacing: Skin.space.xl
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: view.labels.projectDependencies
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "project-links-refresh"
                flatStyle: true
                enabled: !view.session.links.busy && !view.session.writing
                text: view.page.mobile ? "" : view.labels.reload
                description: view.labels.reload
                symbol: "refresh"
                onClicked: view.session.readTab()
            }
        }
        StateMessage {
            Layout.fillWidth: true
            visible: !view.links || !view.links.items.length
            labels: view.labels
            busy: view.session.links.busy
            failure: view.session.linkFailure
            emptyText: labels.projectNoLinks
        }
        Rectangle {
            visible: !!view.links
            Layout.fillWidth: true
            implicitHeight: summary.implicitHeight + 2 * Skin.space.xl
            color: Qt.alpha(view.allowed ? Skin.colors.ok : Skin.colors.pending, 0.09)
            radius: Skin.radius.card
            RowLayout {
                id: summary
                anchors.fill: parent
                anchors.margins: Skin.space.xl
                spacing: Skin.space.lg
                Glyph {
                    name: view.allowed ? "finished" : "lock"
                    ink: view.allowed ? Skin.colors.ok : Skin.colors.pending
                }
                Caption {
                    Layout.fillWidth: true
                    text: view.archive ? (view.allowed ? view.labels.projectCanDelete
                        : view.labels.projectCannotDelete) : (view.allowed ? view.labels.projectCanArchive
                        : view.labels.projectCannotArchive)
                    wrapMode: Text.Wrap
                    font.weight: Skin.text.strong
                }
            }
        }
        Caption {
            Layout.fillWidth: true
            text: (view.links?.reasons || []).join("\n")
            visible: !!text
            color: Skin.colors.pending
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        Repeater {
            model: view.links?.items || []
            delegate: ColumnLayout {
                id: row
                required property var modelData
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.sm
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.lg
                    Glyph {
                        ink: Skin.colors.muted
                        name: ["routes", "ssh", "db", "showcase", "telegram", "github"]
                            .includes(row.modelData.kind) ? row.modelData.kind : "pipeline"
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: view.label(row.modelData)
                        font.pixelSize: Skin.text.label
                        font.weight: Skin.text.strong
                        wrapMode: Text.Wrap
                    }
                    Badge {
                        labelText: String(row.modelData.count)
                    }
                    DeskButton {
                        objectName: "project-link-" + row.modelData.kind
                        visible: view.page.hasTarget(row.modelData.kind)
                            && !(view.archive && row.modelData.kind === "routes")
                        flatStyle: true
                        symbol: "right"
                        description: view.label(row.modelData)
                        onClicked: view.page.follow(row.modelData.kind)
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.leftMargin: Skin.sizes.icon + Skin.space.lg
                    color: Skin.colors.muted
                    visible: !!text
                    text: (row.modelData.items || []).join("  ·  ")
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
                Separator {
                    Layout.fillWidth: true
                    Layout.topMargin: Skin.space.sm
                }
            }
        }
        Caption {
            Layout.fillWidth: true
            visible: !!view.links
            text: view.session.dirty ? view.labels.projectSaveFirst
                : view.archive ? view.labels.projectDeleteHint : view.labels.projectArchiveHint
            color: Skin.colors.muted
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        DeskButton {
            objectName: "project-lifecycle"
            visible: !!view.links
            enabled: view.allowed && !view.session.dirty && !view.session.writing
            text: view.archive ? view.labels.projectDelete : view.labels.toArchive
            symbol: view.archive ? "minus" : "archive"
            ink: Skin.colors.warn
            onClicked: view.session.lifecycle(view.archive ? "delete" : "archive")
        }
    }
}
