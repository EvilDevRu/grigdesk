pragma ComponentBehavior: Bound
import QtCore
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Dialogs
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: pageRoot
    required property var host
    required property var memory
    required property string page
    readonly property SoundSession studio: host.nav.desk.sound
    readonly property var labels: studio.labels
    readonly property alias player: preview
    readonly property var dialog: save.visible ? save : confirm.visible ? confirm : picker
    readonly property bool compact: width < Skin.limits.sheet
    readonly property bool tiny: width < Skin.limits.conversation
    readonly property var selected: studio.chosen
    readonly property bool canAct: studio.available && !!selected && !studio.busy
    readonly property string failure: studio.problem || (preview.failure
        ? labels[preview.failure] || labels.invalid : "")
    objectName: "sound-page"
    color: Skin.colors.base

    function reload() {
        studio.refresh()
    }

    function goBack() {
        if (!studio.sceneTarget) {
            return false
        }
        studio.returnToScene()
        return true
    }

    // Снимок выбора принадлежит подтверждению, смена фильтра или чтение списка
    // не меняет идентификатор, к которому применится удаление.
    function removeTake(take) {
        confirm.ask(labels.soundRemoveTitle, take.title + "\n\n" + labels.soundRemoveHint,
            labels.soundDelete, () => studio.send({kind: "delete", id: take.id}))
    }

    // Диалог выбирает локальное назначение. Префикс записи построен из
    // проверенного id, текст реплики и путь результата в имя не попадают.
    function download(take) {
        save.takeId = take.id
        const folder = StandardPaths.writableLocation(StandardPaths.DownloadLocation)
        save.selectedFile = folder + "/grigdesk-" + take.id.slice(0, 8) + ".wav"
        save.open()
    }

    // Высота заголовка меняется после получения каталога и при переходе в одну
    // колонку. Иначе ListView оставит редактор текста за верхней границей.
    function showEditor() {
        list.forceLayout()
        list.positionViewAtBeginning()
    }

    Component.onCompleted: {
        Qt.callLater(showEditor)
        studio.refresh()
        if (studio.incoming) {
            picker.open()
        }
    }
    onSelectedChanged: {
        if (preview?.current && preview.current !== selected?.id) {
            preview.reset()
        }
    }

    Connections {
        target: pageRoot.studio
        function onTabChanged() {
            preview.reset()
            Qt.callLater(pageRoot.showEditor)
        }
        function onIncomingChanged() {
            if (pageRoot.studio.incoming) {
                picker.open()
            }
        }
    }

    AudioPreview {
        id: preview
        reader: pageRoot.studio.readers.soundAudio
        multimedia: pageRoot.host.nav.desk.multimedia
    }
    FileDialog {
        id: save
        property string takeId: ""
        title: pageRoot.labels.soundSaveAs
        fileMode: FileDialog.SaveFile
        defaultSuffix: "wav"
        nameFilters: ["WAV (*.wav *.WAV)"]
        onAccepted: pageRoot.studio.download(takeId, selectedFile)
    }
    Confirmation {
        id: confirm
        labels: pageRoot.labels
    }
    SoundImport {
        id: picker
        studio: pageRoot.studio
    }

    PanelHeader {
        id: header
        host: pageRoot.host
        title: pageRoot.labels.sound
        hasBack: !!pageRoot.studio.sceneTarget
        busy: pageRoot.studio.busy || pageRoot.studio.reading || pageRoot.studio.loadingVoices
        onBack: pageRoot.goBack()
        onReloadPage: pageRoot.reload()
    }

    ColumnLayout {
        anchors.top: header.bottom
        anchors.bottom: parent.bottom
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.topMargin: Skin.space.md
        anchors.bottomMargin: Skin.space.lg
        width: Math.min(parent.width - 2 * Skin.space.pageInset, Skin.sizes.settingsWidth)
        spacing: Skin.space.md

        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm

            Choice {
                objectName: "sound-tab-choice"
                Layout.fillWidth: true
                visible: pageRoot.tiny
                label: pageRoot.labels.soundCategory
                items: pageRoot.studio.tabs
                value: pageRoot.studio.tab
                onPicked: id => pageRoot.studio.tab = id
            }
            Repeater {
                model: pageRoot.tiny ? [] : pageRoot.studio.tabs.slice(0, 3)
                delegate: ListTab {
                    required property var modelData
                    objectName: "sound-tab-" + modelData.id
                    Layout.minimumWidth: 0
                    symbol: pageRoot.compact ? "" : modelData.icon
                    title: modelData.label
                    compact: pageRoot.compact
                    chosen: pageRoot.studio.tab === modelData.id
                    onClicked: pageRoot.studio.tab = modelData.id
                }
            }
            Item {
                visible: !pageRoot.tiny
                Layout.fillWidth: true
            }
            ListTab {
                objectName: "sound-tab-library"
                visible: !pageRoot.tiny
                Layout.minimumWidth: 0
                title: pageRoot.labels.soundLibrary
                symbol: pageRoot.compact ? "" : "library"
                number: pageRoot.studio.savedCount || -1
                chosen: pageRoot.studio.library
                onClicked: pageRoot.studio.tab = "library"
            }
            DeskButton {
                symbol: "help"
                flatStyle: true
                description: pageRoot.labels.soundHelp
                onClicked: pageRoot.host.events.openGuide("sound", "")
            }
        }
        Separator { Layout.fillWidth: true }

        RowLayout {
            Layout.fillWidth: true
            visible: !!pageRoot.studio.sceneTarget
            Glyph {
                name: "showcase"
                ink: Skin.colors.accent
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: [pageRoot.studio.sceneTarget?.title, pageRoot.studio.sceneTarget?.name]
                    .filter(Boolean).join("  ·  ")
                color: Skin.colors.accent
            }
            DeskButton {
                objectName: "sound-detach"
                flatStyle: true
                description: pageRoot.labels.soundDetach
                symbol: "close"
                onClicked: pageRoot.studio.sceneTarget = null
            }
        }

        RowLayout {
            visible: !!status.text
            Layout.fillWidth: true
            spacing: Skin.space.md
            Caption {
                id: status
                objectName: "sound-status"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: pageRoot.studio.busy ? pageRoot.studio.description : pageRoot.failure
                    || (preview.player?.failed ? pageRoot.labels.chatMediaFallback : pageRoot.studio.notice)
                color: pageRoot.failure ? Skin.colors.warn : Skin.colors.soft
                wrapMode: Text.Wrap
                maximumLineCount: 3
            }
            DeskButton {
                visible: !pageRoot.studio.busy
                symbol: "close"
                flatStyle: true
                description: pageRoot.labels.close
                onClicked: {
                    pageRoot.studio.problem = ""
                    pageRoot.studio.notice = ""
                    preview.reset()
                }
            }
        }
        ListView {
            id: list
            objectName: "sound-list"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            spacing: Skin.space.md
            model: pageRoot.studio.matches
            currentIndex: -1
            ScrollBar.vertical: ScrollBar {}

            header: ColumnLayout {
                width: list.width - Skin.space.sm
                onHeightChanged: Qt.callLater(pageRoot.showEditor)
                spacing: Skin.space.lg

                Item { implicitHeight: Skin.space.xs }
                SoundComposer {
                    visible: !pageRoot.studio.library
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    studio: pageRoot.studio
                }
                Separator {
                    Layout.fillWidth: true
                    Layout.topMargin: Skin.space.lg
                    visible: !pageRoot.studio.library
                }
                Search {
                    objectName: "sound-filter"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    visible: pageRoot.studio.library
                    text: pageRoot.studio.filter
                    clearLabel: pageRoot.labels.clear
                    placeholderText: pageRoot.labels.soundSearch
                    onTextChanged: pageRoot.studio.filter = text
                }
                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.md
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: (pageRoot.studio.library ? pageRoot.labels.soundLibrary
                            : pageRoot.labels.soundTakes) + "  " + list.count
                        font.weight: Skin.text.strong
                        font.pixelSize: Skin.text.title
                    }
                    DeskButton {
                        objectName: "sound-add-chat"
                        text: pageRoot.labels.soundAddChat
                        description: pageRoot.labels.soundImportGuide
                        flatStyle: true
                        symbol: "chat"
                        enabled: pageRoot.studio.available && !pageRoot.studio.busy
                        onClicked: picker.open()
                    }
                }
                Item { implicitHeight: Skin.space.xs }
            }
            delegate: SoundTake {
                width: list.width - Skin.space.sm
                studio: pageRoot.studio
                preview: pageRoot.player
            }
            footer: Caption {
                width: list.width - Skin.space.sm
                visible: !list.count
                topPadding: Skin.space.xl
                color: Skin.colors.muted
                horizontalAlignment: Text.AlignHCenter
                wrapMode: Text.Wrap
                text: pageRoot.studio.reading ? pageRoot.labels.loading
                    : !pageRoot.studio.library ? pageRoot.labels.soundEmpty
                    : pageRoot.studio.filter ? pageRoot.labels.soundNoMatches
                    : pageRoot.labels.soundEmptyLibrary
            }
        }
        Separator {
            Layout.fillWidth: true
            visible: !!pageRoot.selected
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            visible: !!pageRoot.selected
            enabled: pageRoot.canAct
            DeskButton {
                objectName: "sound-save"
                symbol: pageRoot.selected?.saved ? "check" : "star"
                text: pageRoot.compact ? "" : pageRoot.selected?.saved
                    ? pageRoot.labels.soundPinned : pageRoot.labels.soundPin
                description: pageRoot.selected?.saved ? pageRoot.labels.soundUnpin : pageRoot.labels.soundPin
                flatStyle: true
                selected: !!pageRoot.selected?.saved
                onClicked: pageRoot.studio.send({
                    kind: "save",
                    id: pageRoot.selected.id,
                    saved: !pageRoot.selected.saved
                })
            }
            DeskButton {
                objectName: "sound-delete"
                flatStyle: true
                symbol: "trash"
                description: pageRoot.labels.soundDelete
                onClicked: pageRoot.removeTake(pageRoot.selected)
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "sound-download"
                symbol: "download"
                text: pageRoot.tiny ? "" : pageRoot.labels.soundDownload
                description: pageRoot.labels.soundDownload
                onClicked: pageRoot.download(pageRoot.selected)
            }
            DeskButton {
                objectName: "sound-insert"
                Layout.minimumWidth: 0
                visible: pageRoot.selected?.kind === "speech"
                enabled: pageRoot.studio.canInsert
                symbol: "showcase"
                text: pageRoot.labels.soundInsert
                description: enabled ? text : pageRoot.labels.soundNoFilms
                ink: Skin.colors.accent
                onClicked: pageRoot.studio.insert(pageRoot.selected, pageRoot.studio.sceneTarget)
            }
        }
    }
}
