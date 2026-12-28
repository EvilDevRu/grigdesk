pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RouteForm {
    id: review
    readonly property var draft: feed.book?.draft
    readonly property bool multiple: view.changes.length !== 1 || !view.changes[0]?.id
    readonly property bool checking: !!feed.receipt
    heading: labels.routeReadyChanges
    description: labels.routeChangeCatalog
    submitName: "route-publish"
    submitText: checking ? labels.routeVerifySave : multiple ? labels.routeMultiSave : labels.routeSave
    allowed: checking || (feed.canWrite && !!feed.book?.review && !panel.session.agent.turn)
    onAccepted: {
        if (checking) {
            panel.session.submit(feed.receipt)
        } else {
            feed.publish()
        }
    }

    // Публикуется каталог целиком. Для удалённых маршрутов, общих шагов
    // и инструкций показываем отдельные строки без сокращения выдачи.
    function changes(item) {
        const rows = []
        if (item.added?.length) {
            const names = item.id === view.route ? item.added.map(id => view.namedStep(id)) : item.added
            rows.push(labels.routeAdded + " · " + names.join(", "))
        }
        if (item.removed?.length) {
            rows.push(labels.routeRemoved + " · " + item.removed.join(", "))
        }
        if (item.instructions) {
            rows.push(labels.routePrompts)
        }
        if (item.transitions) {
            rows.push(labels.routeArrows)
        }
        return rows.join("\n")
    }

    fields: [
        Paragraph {
            text: (review.feed.catalog.project(review.feed.profile)?.title || review.feed.profile)
                + "   ·   " + review.labels.routeTaskRevision + " " + (review.draft?.revision || "")
            color: Skin.colors.muted
        },
        Paragraph {
            visible: review.feed.book?.source.mode === "profile-script"
            text: review.labels.routeChangeSource
            color: Skin.colors.pending
        },
        Paragraph {
            visible: !review.view.changes.length
            text: review.labels.routeNoChanges
        },
        Repeater {
            model: review.view.changes
            delegate: ColumnLayout {
                id: diff
                required property var modelData
                readonly property string title: modelData.title
                    || review.view.rows.find(row => row.id === modelData.id)?.title
                    || modelData.id || review.labels.routeBootstrap
                readonly property string what: modelData.kind === "added" ? review.labels.routeNewRoute
                    : modelData.kind === "removed" ? review.labels.routeDeleted : review.labels.routeEdited
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.md
                Separator { Layout.fillWidth: true }
                RowLayout {
                    Layout.fillWidth: true
                    Glyph {
                        name: diff.modelData.kind === "removed" ? "minus"
                            : diff.modelData.kind === "added" ? "plus" : "edit"
                        ink: diff.modelData.kind === "removed" ? Skin.colors.warn : Skin.colors.accent
                    }
                    Paragraph {
                        text: diff.what + " · " + diff.title
                        font.pixelSize: Skin.text.label
                        font.weight: Skin.text.bold
                        color: Skin.colors.ink
                    }
                }
                Paragraph {
                    visible: !!text
                    text: review.changes(diff.modelData)
                }
                DeskButton {
                    visible: !!diff.modelData.id && diff.modelData.kind !== "removed"
                    symbol: "routes"
                    text: review.labels.routeChart
                    flatStyle: true
                    ink: Skin.colors.accent
                    onClicked: review.panel.choose(diff.modelData.id)
                }
            }
        },
        Separator { Layout.fillWidth: true },
        Paragraph {
            text: review.feed.problem || (review.feed.book?.review
                ? review.labels.routeChecked : review.labels.routeCheckReport)
            font.weight: Skin.text.strong
            color: review.feed.book?.review ? Skin.colors.ok : Skin.colors.pending
        },
        Repeater {
            model: review.view.issues
            delegate: Paragraph {
                required property var modelData
                text: [modelData.routeId, modelData.nodeId, modelData.message].filter(Boolean).join(" · ")
                color: modelData.severity === "warning" ? Skin.colors.pending : Skin.colors.warn
            }
        },
        DeskButton {
            visible: !review.feed.book?.review
            text: review.labels.routeRefine
            symbol: "spark"
            onClicked: review.panel.edit(false)
        }
    ]
}
