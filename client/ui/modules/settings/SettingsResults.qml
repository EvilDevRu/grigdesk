pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane
    readonly property var labels: pane.labels
    readonly property var book: pane.book
    readonly property var session: pane.session
    readonly property bool review: pane.reviewing
    readonly property bool indexing: !review && (session.loading("plugins") || session.loading("providers"))
    readonly property var items: review ? session.edits : book.results(pane.query)
    readonly property bool remote: items.some(item => book.server(item.section))

    objectName: "settingsResults"
    readonly property int resultCount: items.length
    spacing: Skin.space.xl

    // Подгружаем только описания плагинов и исполнителей, без обновления
    // квот, запуска авторизации и обхода устройств на сервере.
    function indexCatalogs() {
        if (!review) {
            session.load("plugins")
            session.load("providers")
        }
    }

    Component.onCompleted: indexCatalogs()
    onReviewChanged: indexCatalogs()

    SettingsHint {
        visible: view.review && view.remote
        title: view.labels.prefBothDevices
        text: view.labels.prefReviewHint
        symbol: "rack"
        ink: Skin.colors.pending
    }
    SettingsHint {
        objectName: "settingsSearchHint"
        visible: !view.items.length
        symbol: view.review ? "check" : "search"
        title: view.review ? view.labels.prefNoChanges : view.indexing ? "" : view.labels.prefNoResults
        text: view.review ? view.labels.prefReviewEmpty :
            view.indexing ? view.labels.loading : view.labels.prefTryOther
    }
    Repeater {
        model: [false, true]
        ColumnLayout {
            id: group
            required property bool modelData
            readonly property var entries: view.items.filter(item =>
                view.book.server(item.section) === modelData)
            visible: entries.length > 0
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.md

            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Glyph {
                    name: group.modelData ? "rack" : "server"
                    ink: Skin.colors.muted
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: group.modelData ? view.pane.machine : view.labels.prefHere
                    font.pixelSize: Skin.text.brand
                    font.weight: Skin.text.strong
                }
                Caption {
                    text: "·  " + group.entries.length
                    color: Skin.colors.muted
                }
            }

            SettingsCard {
                id: card
                inset: Skin.space.md
                spacing: Skin.space.settingsInset - inset
                Repeater {
                    model: group.entries

                    ColumnLayout {
                        id: result
                        required property int index
                        required property var modelData
                        readonly property var entry: modelData
                        readonly property string key: entry.key || entry.section + "-" + entry.tab
                        readonly property var live: view.session.page(entry.resource).values?.[entry.key]

                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        spacing: card.spacing
                        Separator {
                            visible: result.index > 0
                            Layout.fillWidth: true
                            color: Skin.colors.settingsDivider
                        }
                        RowLayout {
                            Layout.fillWidth: true
                            spacing: Skin.space.sm

                            AbstractButton {
                                id: link
                                objectName: "result-" + result.key
                                Layout.fillWidth: true
                                Layout.minimumWidth: 0
                                implicitWidth: 0
                                implicitHeight: contentItem.implicitHeight + 2 * padding
                                padding: card.inset
                                Accessible.name: result.entry.title + " · "
                                    + view.book.displayPath(result.entry)
                                background: ActionSurface { control: link }
                                onClicked: {
                                    const row = result.entry
                                    view.pane.go(row.section, row.tab, row.key, row.entity)
                                }

                                contentItem: GridLayout {
                                    columns: view.width < Skin.limits.panel ? 1 : 2
                                    columnSpacing: Skin.space.lg
                                    rowSpacing: Skin.space.md

                                    ColumnLayout {
                                        Layout.fillWidth: true
                                        Layout.minimumWidth: 0
                                        spacing: Skin.space.xs
                                        Caption {
                                            Layout.fillWidth: true
                                            text: result.entry.title
                                            color: link.hovered ? Skin.colors.accent : Skin.colors.ink
                                            font.pixelSize: Skin.text.label
                                            font.weight: Skin.text.strong
                                            wrapMode: Text.Wrap
                                        }
                                        Caption {
                                            Layout.fillWidth: true
                                            text: view.book.displayPath(result.entry)
                                            color: Skin.colors.muted
                                            wrapMode: Text.Wrap
                                        }
                                    }
                                    Caption {
                                        visible: view.review && !!result.entry.secret
                                        Layout.fillWidth: true
                                        text: view.labels.prefValueChanged
                                        color: Skin.colors.muted
                                        wrapMode: Text.Wrap
                                    }
                                    RowLayout {
                                        visible: view.review && !result.entry.secret
                                        Layout.minimumWidth: 0
                                        Layout.fillWidth: true
                                        Layout.preferredWidth: Skin.sizes.settingsChoice
                                        spacing: Skin.space.md
                                        Caption {
                                            Layout.minimumWidth: 0
                                            Layout.fillWidth: true
                                            color: Skin.colors.muted
                                            text: view.review ? view.book.display(result.entry,
                                                result.entry.before) : ""
                                            wrapMode: Text.Wrap
                                            maximumLineCount: 3
                                        }
                                        Glyph { name: "right" }
                                        Caption {
                                            Layout.minimumWidth: 0
                                            Layout.fillWidth: true
                                            color: result.entry.invalid ? Skin.colors.warn
                                                : Skin.colors.accent
                                            font.weight: Skin.text.strong
                                            text: view.review ? view.book.display(result.entry,
                                                result.entry.value) : ""
                                            wrapMode: Text.Wrap
                                            maximumLineCount: 3
                                        }
                                    }
                                }
                            }
                            DeskButton {
                                visible: view.review
                                objectName: "undo-" + result.key
                                flatStyle: true
                                symbol: "refresh"
                                description: view.labels.prefRevert + " · " + result.entry.title
                                onClicked: view.session.undo(result.entry)
                            }
                            Glyph {
                                visible: !view.review
                                name: "right"
                                ink: Skin.colors.muted
                                Layout.rightMargin: Skin.space.sm
                            }
                        }
                        GridLayout {
                            visible: view.review && !!result.entry.conflict
                            columns: view.width < Skin.limits.panel ? 1 : 2
                            Layout.fillWidth: true
                            Layout.margins: Skin.space.md
                            Caption {
                                Layout.fillWidth: true
                                text: !parent.visible ? ""
                                    : result.live === undefined ? view.labels.prefMissing
                                    : result.entry.secret ? view.labels.settingsConflict
                                    : view.labels.prefReviewConflict + " · "
                                        + view.book.display(result.entry, result.live)
                                wrapMode: Text.Wrap
                                color: Skin.colors.warn
                            }
                            DeskButton {
                                visible: result.live !== undefined
                                objectName: "keep-" + result.key
                                text: view.labels.prefKeep
                                onClicked: view.session.keep(result.entry)
                            }
                        }
                    }
                }
            }
        }
    }
}
