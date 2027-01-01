pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Sheet {
    id: sheet
    required property ShowcaseSession studio
    readonly property var labels: studio.labels
    readonly property var reader: studio.readers.soundScenes
    readonly property var scenes: project?.scenes || []
    readonly property var scene: scenes.find(item => item.id === sceneId)
    readonly property bool recorded: scene?.audioSource?.kind === "recorded"
    readonly property bool changed: !!origin && origin.id === project?.id
        && origin.revision !== project.revision
    property var take: null
    property var origin: null
    property var movies: []
    property var project: null
    property string projectId: ""
    property string sceneId: ""
    property string problem: ""
    property bool reading: false

    objectName: "sound-scene-sheet"
    targetWidth: Skin.limits.sheet
    targetHeight: body.implicitHeight + 2 * padding
    onClosed: {
        reader.reset()
        take = null
        origin = null
        movies = []
        project = null
        reading = false
        problem = ""
    }

    // Читаем список и новую редакцию независимо от открытого редактора.
    // Отмена выбора оставляет в нём прежний ролик и прежнюю активную сцену.
    function show(item, context) {
        take = item
        origin = context
        projectId = context?.id || studio.project?.id || ""
        sceneId = context?.scene || studio.scene?.id || ""
        open()
        reading = true
        reader.fetch({module: "showcase", kind: "list"})
    }

    // До ответа нового ролика прежняя сцена недоступна для вставки.
    // Состав сцен и актуальную ревизию берём из одного ответа.
    function choose(id) {
        projectId = id
        project = null
        reading = true
        problem = ""
        reader.fetch({module: "showcase", kind: "open", id})
    }

    // Пропавшая сцена не заменяется соседней при подтверждении. Если человек
    // пришёл без исходной привязки, показываем и разрешаем выбрать первую.
    function accept(page) {
        if (!visible || !reading) {
            return
        }
        reading = false
        if (page.error) {
            problem = studio.reason(page)
        } else if (page.overview) {
            movies = page.overview.projects.filter(item => item.sceneCount > 0)
            if (movies.some(item => item.id === projectId)) {
                choose(projectId)
            } else if (movies.length && !origin) {
                sceneId = ""
                choose(movies[0].id)
            } else {
                projectId = ""
                problem = movies.length ? labels.filmRemoved : labels.soundNoScenes
            }
        } else if (page.project?.id === projectId) {
            project = page.project
            if (!scene && sceneId) {
                sceneId = ""
                problem = labels.filmRemoved
            } else if (!scene) {
                sceneId = scenes[0]?.id || ""
            }
        }
    }

    Connections {
        target: sheet.reader
        function onReceived(page) {
            sheet.accept(page)
        }
    }

    contentItem: ColumnLayout {
        id: body
        spacing: Skin.space.xl

        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: sheet.labels.soundInsert
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                symbol: "close"
                description: sheet.labels.close
                flatStyle: true
                onClicked: sheet.close()
            }
        }

        Flickable {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            implicitHeight: fields.implicitHeight
            contentHeight: fields.implicitHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}

            ColumnLayout {
                id: fields
                width: parent.width - Skin.space.md
                spacing: Skin.space.lg

                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: Skin.colors.accent
                    wrapMode: Text.Wrap
                    maximumLineCount: 3
                    text: sheet.take ? sheet.take.title + "  ·  "
                        + Format.audioTime(sheet.take.durationMs / 1000, sheet.studio.nav.desk.language) : ""
                    font.weight: Skin.text.strong
                }
                Caption {
                    Layout.fillWidth: true
                    text: sheet.labels.filmMovie
                    color: Skin.colors.muted
                }
                Choice {
                    objectName: "sound-movie"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    enabled: !sheet.reading && !!items.length
                    label: sheet.labels.filmMovie
                    items: sheet.movies.map(item => ({id: item.id, label: item.title}))
                    value: sheet.projectId
                    onPicked: id => {
                        sheet.sceneId = ""
                        sheet.choose(id)
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    text: sheet.labels.filmScene
                    color: Skin.colors.muted
                }
                Choice {
                    objectName: "sound-scene"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    enabled: !sheet.reading && !!items.length
                    label: sheet.labels.filmScene
                    items: sheet.scenes.map((item, index) => ({
                        id: item.id,
                        label: (index + 1) + ". " + item.title
                    }))
                    value: sheet.sceneId
                    onPicked: id => {
                        sheet.sceneId = id
                        sheet.problem = ""
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    visible: !!text
                    text: sheet.scene?.narration || ""
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                    lineHeight: Skin.text.reading
                }
                Caption {
                    objectName: "sound-scene-status"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: sheet.reading ? sheet.labels.loading : sheet.problem
                        || [sheet.changed ? sheet.labels.soundChanged : "",
                            sheet.recorded ? sheet.labels.soundReplaceHint : sheet.labels.soundAttachHint]
                            .filter(Boolean).join("\n")
                    wrapMode: Text.Wrap
                    color: sheet.problem || sheet.changed || sheet.recorded
                        ? Skin.colors.pending : Skin.colors.muted
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "sound-scene-cancel"
                text: sheet.labels.cancel
                onClicked: sheet.close()
            }
            DeskButton {
                objectName: "sound-scene-confirm"
                Layout.minimumWidth: 0
                text: sheet.recorded ? sheet.labels.soundReplace : sheet.labels.soundInsert
                enabled: !sheet.reading && !!sheet.scene && !!sheet.take && sheet.studio.writable
                    && !sheet.studio.failed && sheet.studio.soundAvailable
                primary: true
                onClicked: {
                    sheet.studio.attach(sheet.project, sheet.sceneId, sheet.take.id)
                    sheet.close()
                }
            }
        }
    }
}
