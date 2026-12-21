pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: pageRoot
    objectName: "showcasePage"
    required property var host
    required property var memory
    required property string page
    readonly property ShowcaseSession studio: host.nav.desk.showcase
    readonly property var labels: studio.labels
    readonly property var dialog: sceneEdit.visible ? sceneEdit : delivery.dialog
    readonly property bool inMovie: !!studio.project
    readonly property int inset: width < Skin.limits.phone ? Skin.space.lg : Skin.space.xxl
    readonly property bool canLeave: inMovie && !studio.busy && !studio.failed

    color: Skin.colors.base

    function goBack() {
        if (canLeave) {
            studio.library()
            return true
        }
        return false
    }

    // Чтение при возвращении не должно затереть несохранённый текст или
    // сбросить ожидание ответа от уже запущенной на сервере сборки.
    function reload() {
        studio.refresh()
        if (inMovie && studio.writable && !studio.failed) {
            studio.open(studio.project.id)
        }
    }

    Component.onCompleted: {
        studio.refresh()
        if (!studio.voices.length) {
            studio.loadVoices()
        }
    }

    SceneEdit {
        id: sceneEdit
        studio: pageRoot.studio
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.leftMargin: pageRoot.inset
        anchors.rightMargin: pageRoot.inset
        anchors.bottomMargin: pageRoot.inset
        spacing: Skin.space.md

        PanelHeader {
            host: pageRoot.host
            inset: pageRoot.inset
            hasBack: pageRoot.canLeave
            title: pageRoot.studio.project?.title || pageRoot.labels.showcase
            busy: pageRoot.studio.busy || pageRoot.studio.reading || !!pageRoot.studio.failed
            onBack: pageRoot.goBack()
            onReloadPage: pageRoot.reload()
        }
        FilmStatus {
            studio: pageRoot.studio
            onCorrect: {
                const edit = studio.failed?.edit
                if (edit) {
                    sceneEdit.show(edit)
                } else {
                    studio.settings()
                }
            }
        }
        Loader {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
            sourceComponent: pageRoot.inMovie ? editor : library
        }
        FilmDelivery {
            id: delivery
            studio: pageRoot.studio
        }
    }

    Component {
        id: library
        FilmLibrary {
            studio: pageRoot.studio
            memory: pageRoot.memory
        }
    }

    Component {
        id: editor
        FilmEditor {
            studio: pageRoot.studio
            onEdit: sceneEdit.show(studio.scene)
        }
    }
}
