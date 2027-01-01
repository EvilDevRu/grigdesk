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
    readonly property bool split: width >= Skin.limits.soundSplit
    readonly property bool tiny: width < Skin.limits.phone
    readonly property bool resultsOnly: !split && (reviewing || studio.library)
    readonly property int inset: tiny ? Skin.space.lg : Skin.space.section
    property bool reviewing: false

    readonly property string failure: studio.problem || (preview.failure
        ? labels[preview.failure] || labels.invalid : "")
    objectName: "sound-page"
    color: Skin.colors.base

    onResultsOnlyChanged: viewport.contentY = 0
    onSplitChanged: {
        if (split) {
            reviewing = false
        }
    }

    function reload() {
        studio.refresh()
    }

    // На телефоне просмотр дублей открывается поверх рабочего режима.
    // Первый шаг назад возвращает редактор, следующий — исходную сцену.
    function goBack() {
        if (resultsOnly) {
            openSection(studio.tab)
            return true
        }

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

    function openSection(id) {
        reviewing = false
        studio.chooseSection(id)
    }

    Component.onCompleted: {
        studio.refresh()
        if (studio.incoming) {
            picker.open()
        }
    }

    Connections {
        target: pageRoot.studio
        function onSectionChanged() {
            preview.reset()
        }
        function onChosenChanged() {
            if (preview.current && preview.current !== pageRoot.studio.chosen?.id) {
                preview.reset()
            }
        }
        function onTakeReady() {
            pageRoot.reviewing = !pageRoot.split
        }
        function onSceneTargetChanged() {
            pageRoot.reviewing = false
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
        hasBack: pageRoot.resultsOnly || !!pageRoot.studio.sceneTarget
        busy: pageRoot.studio.busy || pageRoot.studio.reading || pageRoot.studio.loadingVoices
        onBack: pageRoot.goBack()
        onReloadPage: pageRoot.reload()
    }

    // При минимальной высоте окна даже одна карточка с панелью действий
    // выше доступной области. В обычном окне прокручиваются только панели.
    Flickable {
        id: viewport

        objectName: "sound-viewport"
        anchors.top: header.bottom
        anchors.bottom: parent.bottom
        anchors.horizontalCenter: parent.horizontalCenter
        anchors.topMargin: pageRoot.inset
        anchors.bottomMargin: pageRoot.inset
        width: Math.min(parent.width - 2 * pageRoot.inset, Skin.sizes.soundWorkspace)
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        interactive: contentHeight > height
        contentWidth: width
        contentHeight: body.height
        ScrollBar.vertical: ScrollBar {
            parent: pageRoot
            anchors.left: viewport.right
            anchors.top: viewport.top
            anchors.bottom: viewport.bottom
        }

        ColumnLayout {
            id: body

            width: viewport.width
            height: Math.max(implicitHeight, viewport.height)
            spacing: Skin.space.md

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
                Glyph {
                    name: pageRoot.studio.busy ? "sound" : pageRoot.failure ? "alert" : "info"
                    ink: pageRoot.failure ? Skin.colors.warn : Skin.colors.accent
                }
                Caption {
                    id: status
                    objectName: "sound-status"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: pageRoot.studio.busy ? pageRoot.studio.description : pageRoot.failure
                        || (preview.player?.failed
                            ? pageRoot.labels.chatMediaFallback : pageRoot.studio.notice)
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

            Item {
                id: workbench

                readonly property int gap: pageRoot.tiny ? Skin.space.lg : Skin.space.xxl
                readonly property int editorWidth: pageRoot.split
                    ? Math.round((width - Skin.space.section) * 0.53) : width

                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                Layout.minimumHeight: Math.max(pageRoot.split ? results.implicitHeight : 0,
                    modeBar.height + gap + (pageRoot.resultsOnly
                        ? results.implicitHeight : composer.implicitHeight))

                RowLayout {
                    id: modeBar

                    width: workbench.editorWidth
                    spacing: Skin.space.md

                    Choice {
                        objectName: "sound-tab-choice"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        visible: pageRoot.tiny
                        label: pageRoot.labels.soundCategory
                        items: pageRoot.studio.tabs
                        value: pageRoot.studio.section
                        onPicked: id => pageRoot.openSection(id)
                    }

                    Rectangle {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        implicitHeight: modes.implicitHeight + 2 * Skin.space.xs
                        visible: !pageRoot.tiny
                        color: Skin.colors.side
                        radius: Skin.radius.composer

                        RowLayout {
                            id: modes

                            anchors.fill: parent
                            anchors.margins: Skin.space.xs
                            spacing: Skin.space.xs
                            uniformCellSizes: true

                            Repeater {
                                model: pageRoot.tiny ? []
                                    : pageRoot.split ? pageRoot.studio.categories : pageRoot.studio.tabs
                                delegate: ListTab {
                                    required property var modelData

                                    objectName: "sound-tab-" + modelData.id
                                    Layout.fillWidth: true
                                    Layout.minimumWidth: 0
                                    chosen: modelData.id === (pageRoot.split
                                        ? pageRoot.studio.tab : pageRoot.studio.section)
                                    compact: pageRoot.width < Skin.limits.split
                                    symbol: compact ? "" : modelData.icon
                                    title: modelData.label
                                    number: modelData.id === "library" ? pageRoot.studio.savedCount || -1 : -1
                                    onClicked: pageRoot.openSection(modelData.id)
                                }
                            }
                        }
                    }

                    DeskButton {
                        objectName: "sound-switch-view"
                        visible: !pageRoot.split
                        symbol: pageRoot.resultsOnly ? "edit" : "sound"
                        text: pageRoot.resultsOnly ? pageRoot.labels.editor
                            : pageRoot.labels.soundTakes + "  " + pageRoot.studio.currentTakes.length
                        onClicked: {
                            if (pageRoot.resultsOnly) {
                                pageRoot.openSection(pageRoot.studio.tab)
                            } else {
                                pageRoot.reviewing = true
                            }
                        }
                    }
                    DeskButton {
                        symbol: "help"
                        flatStyle: true
                        description: pageRoot.labels.soundHelp
                        onClicked: pageRoot.host.events.openGuide("sound", "")
                    }
                }

                SoundComposer {
                    id: composer

                    width: workbench.editorWidth
                    anchors.top: modeBar.bottom
                    anchors.topMargin: workbench.gap
                    anchors.bottom: parent.bottom
                    visible: !pageRoot.resultsOnly
                    studio: pageRoot.studio
                    scrollPage: viewport.height < Skin.limits.shortList
                }

                SoundResults {
                    id: results

                    anchors.top: pageRoot.split ? parent.top : modeBar.bottom
                    anchors.topMargin: pageRoot.split ? 0 : workbench.gap
                    anchors.bottom: parent.bottom
                    anchors.left: pageRoot.split ? modeBar.right : parent.left
                    anchors.leftMargin: pageRoot.split ? Skin.space.section : 0
                    anchors.right: parent.right
                    visible: pageRoot.split || pageRoot.resultsOnly
                    studio: pageRoot.studio
                    preview: pageRoot.player
                    split: pageRoot.split
                    onAdd: picker.open()
                    onRemove: take => pageRoot.removeTake(take)
                    onDownload: take => pageRoot.download(take)
                }
            }
        }
    }
}
