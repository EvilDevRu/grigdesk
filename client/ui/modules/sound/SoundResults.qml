pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: results

    required property SoundSession studio
    required property AudioPreview preview
    required property bool split
    readonly property var labels: studio.labels
    readonly property var selected: studio.chosen
    readonly property bool library: studio.library
    readonly property bool filtered: library && (!!studio.filter.trim() || !!studio.libraryKind)
    readonly property bool compact: width < Skin.limits.conversation
    readonly property int inset: compact ? Skin.space.lg : Skin.space.xxl

    signal add()
    signal remove(var take)
    signal download(var take)

    objectName: "sound-results"
    implicitHeight: controls.implicitHeight + Skin.space.md + Skin.space.lg
    color: Skin.colors.side
    radius: Skin.radius.composer
    border.color: Skin.colors.line
    border.width: Skin.sizes.border

    onVisibleChanged: {
        if (!visible && preview?.current) {
            preview.reset()
        }
    }

    Connections {
        target: results.studio

        // Обновление библиотеки сохраняет место чтения. После создания
        // или импорта показываем новый выбранный дубль в начале очереди.
        function onTakeReady() {
            Qt.callLater(list.resetPosition)
        }
    }

    ColumnLayout {
        id: controls

        anchors.fill: parent
        anchors.margins: results.inset
        anchors.topMargin: Skin.space.md
        anchors.bottomMargin: Skin.space.lg
        spacing: Skin.space.lg

        RowLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.md

            ListTab {
                objectName: "sound-tab-takes"
                visible: results.split
                title: results.labels.soundTakes
                number: results.studio.currentTakes.length
                chosen: !results.library
                symbol: results.compact ? "" : "sound"
                onClicked: results.studio.library = false
            }
            ListTab {
                objectName: results.split ? "sound-tab-library" : ""
                visible: results.split
                title: results.labels.soundLibrary
                number: results.studio.savedCount || -1
                chosen: results.library
                symbol: results.compact ? "" : "library"
                onClicked: results.studio.library = true
            }
            Caption {
                Layout.minimumWidth: 0
                visible: !results.split
                text: results.library ? results.labels.soundLibrary : results.labels.soundTakes
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
            }
            Badge {
                visible: !results.split
                labelText: String(list.count)
            }
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "sound-add-chat"
                text: results.compact ? "" : results.labels.soundAddChat
                description: results.labels.soundAddChat + " · " + results.labels.soundImportGuide
                symbol: "chat"
                enabled: results.studio.available && !results.studio.busy
                onClicked: results.add()
            }
        }

        Separator {
            Layout.fillWidth: true
        }

        RowLayout {
            visible: results.library
            Layout.fillWidth: true
            spacing: Skin.space.md

            Search {
                id: search

                objectName: "sound-filter"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: results.studio.filter
                clearLabel: results.labels.clear
                fullHint: results.labels.soundSearch
                shortHint: results.labels.searchRows
                onTextChanged: results.studio.filter = text
            }
            Choice {
                objectName: "sound-library-kind"
                Layout.preferredWidth: Skin.sizes.narrowField
                Layout.minimumWidth: 0
                label: results.labels.soundCategory
                items: [{id: "", label: results.labels.soundAllKinds}].concat(results.studio.categories)
                value: results.studio.libraryKind
                onPicked: id => results.studio.libraryKind = id
            }
        }

        Item {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.preferredHeight: Skin.sizes.soundText
            Layout.minimumWidth: 0

            SnapshotList {
                id: list

                anchors.fill: parent
                objectName: "sound-list"
                spacing: Skin.space.lg
                // Смена фильтра может убрать всю выдачу за один кадр.
                // Не оставляем в очереди Qt создание плееров за краем списка.
                cacheBuffer: 0
                rows: results.studio.matches
                keyFor: take => take.id
                filterKey: results.library ? "library:" + results.studio.libraryKind + ":" + search.text
                    : results.studio.tab
                ScrollBar.vertical: ScrollBar {}

                delegate: SoundTake {
                    width: list.width - (list.contentHeight > list.height ? Skin.space.md : 0)
                    studio: results.studio
                    preview: results.preview
                }
            }

            EmptyList {
                anchors.fill: list
                visible: !list.count && (results.studio.reading || results.filtered)
                labels: results.labels
                busy: results.studio.reading
                emptyText: results.labels.soundNoMatches
                symbol: "search"
                actionName: "sound-reset-filter"
                actionText: busy ? "" : results.labels.reset
                onTriggered: {
                    search.clear()
                    results.studio.libraryKind = ""
                }
            }

            SoundEmpty {
                anchors.fill: list
                visible: !list.count && !results.studio.reading && !results.filtered
                studio: results.studio
            }
        }

        Separator {
            Layout.fillWidth: true
            visible: !!results.selected
        }

        RowLayout {
            id: actions

            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm
            visible: !!results.selected
            enabled: results.studio.available && !results.studio.busy

            DeskButton {
                objectName: "sound-save"
                symbol: "star"
                text: results.compact ? "" : results.selected?.saved
                    ? results.labels.soundPinned : results.labels.soundPin
                description: results.selected?.saved ? results.labels.soundUnpin : results.labels.soundPin
                flatStyle: true
                selected: !!results.selected?.saved
                onClicked: results.studio.send({
                    kind: "save",
                    id: results.selected.id,
                    saved: !results.selected.saved
                })
            }
            DeskButton {
                objectName: "sound-delete"
                flatStyle: true
                symbol: "trash"
                description: results.labels.soundDelete
                onClicked: results.remove(results.selected)
            }
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "sound-download"
                symbol: "download"
                text: actions.width < Skin.limits.form ? "" : results.labels.soundDownload
                description: results.labels.soundDownload
                onClicked: results.download(results.selected)
            }
            DeskButton {
                objectName: "sound-insert"
                Layout.minimumWidth: 0
                visible: results.selected?.kind === "speech"
                enabled: results.studio.canInsert
                symbol: "showcase"
                text: results.width < Skin.limits.textTools ? "" : results.labels.soundInsert
                description: enabled ? results.labels.soundInsert : results.labels.soundNoFilms
                ink: Skin.colors.accent
                onClicked: results.studio.insert(results.selected, results.studio.sceneTarget)
            }
        }
    }
}
