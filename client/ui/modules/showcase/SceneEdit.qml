pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: editor
    required property ShowcaseSession studio
    readonly property var labels: studio.labels
    readonly property var current: studio.scenes.find(item => item.id === sceneId)
    readonly property bool recorded: current?.audioSource?.kind === "recorded"
    readonly property bool valid: studio.writable && !!current && !!name.text.trim()
        && !!speech.text.trim() && studio.project?.revision === revision
    property string sceneId: ""
    property double revision: 0

    objectName: "film-scene-editor"
    targetWidth: Skin.limits.sheet
    targetHeight: fields.implicitHeight + actions.implicitHeight + head.implicitHeight
        + padding * 2 + Skin.space.gutter

    // При повторной попытке восстанавливаем именно локальный текст. Если
    // исходной сцены уже нет, его можно скопировать, но нельзя послать соседней.
    function show(scene) {
        sceneId = scene.id
        revision = studio.project.revision
        name.text = scene.title
        speech.text = scene.narration
        caption.text = scene.caption
        subtitles.text = scene.subtitleText
        body.contentY = 0
        open()
    }

    // Сохраняем только текстовые поля этой редакции. Картинку, действия,
    // измеренный хронометраж и привязки проверяет владелец проекта на сервере.
    function save() {
        if (!valid) {
            return
        }

        studio.saveScene({
            id: sceneId,
            title: name.text.trim(),
            narration: speech.text.trim(),
            caption: caption.text,
            subtitleText: subtitles.text
        })
        close()
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.lg
        RowLayout {
            id: head
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: editor.labels.filmEdit
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "film-edit-close"
                symbol: "close"
                description: editor.labels.close
                flatStyle: true
                onClicked: editor.close()
            }
        }

        Flickable {
            id: body
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            Layout.fillWidth: true
            contentHeight: fields.implicitHeight
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            ScrollBar.vertical: ScrollBar {}

            ColumnLayout {
                id: fields
                width: parent.width - Skin.space.md
                spacing: Skin.space.lg

                Caption {
                    visible: !!editor.studio.failed?.edit
                    Layout.fillWidth: true
                    text: editor.current ? editor.labels.filmReview : editor.labels.filmRemoved
                    color: Skin.colors.pending
                    wrapMode: Text.Wrap
                }
                FilmField {
                    label: editor.labels.filmSceneTitle
                    Search {
                        id: name
                        objectName: "film-scene-title"
                        Layout.fillWidth: true
                        searchIcon: false
                        clearLabel: editor.labels.clear
                        placeholderText: editor.labels.filmSceneTitle
                        maximumLength: 1024
                    }
                }
                FilmField {
                    label: editor.labels.filmNarration
                    MultilineInput {
                        id: speech
                        fieldName: "film-speech"
                        Layout.fillWidth: true
                        label: editor.labels.filmNarration
                    }
                    Caption {
                        visible: editor.recorded
                        Layout.fillWidth: true
                        text: editor.labels.filmRecorded
                        wrapMode: Text.Wrap
                        color: Skin.colors.pending
                    }
                }
                FilmField {
                    label: editor.labels.filmCaption
                    MultilineInput {
                        id: caption
                        fieldName: "film-caption"
                        Layout.fillWidth: true
                        Layout.preferredHeight: Skin.sizes.taskRow
                        label: editor.labels.filmCaptionHint
                    }
                }
                FilmField {
                    label: editor.labels.filmSubtitles
                    MultilineInput {
                        id: subtitles
                        fieldName: "film-subtitles"
                        Layout.fillWidth: true
                        Layout.preferredHeight: Skin.sizes.taskEditor - Skin.space.lg
                        label: editor.labels.filmSubtitles
                    }
                    DeskButton {
                        objectName: "film-copy-narration"
                        text: editor.labels.filmCopy
                        flatStyle: true
                        symbol: "copy"
                        enabled: speech.text !== subtitles.text
                        onClicked: subtitles.text = speech.text
                    }
                }
            }
        }

        RowLayout {
            id: actions
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                text: editor.labels.cancel
                flatStyle: true
                onClicked: editor.close()
            }
            DeskButton {
                objectName: "film-save-scene"
                text: editor.labels.filmSaveScene
                symbol: "save"
                primary: true
                enabled: editor.valid
                onClicked: editor.save()
            }
        }
    }
}
