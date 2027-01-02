pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import GrigDesk.Editor 1.0
import "../../components"
import "../../services"
import "../../theme"

FocusScope {
    id: screen
    required property var host
    required property string page
    required property var memory
    readonly property var desk: host.nav.desk
    readonly property var labels: desk.labels
    readonly property alias files: files
    readonly property alias session: session
    readonly property alias git: git
    readonly property alias confirmation: confirmation
    readonly property alias picker: picker
    readonly property alias scope: scope
    readonly property alias branches: branches
    readonly property alias sidebar: sidebar
    readonly property bool dirty: files.dirty
    readonly property bool dialogOpen: scope.visible || picker.visible || confirmation.visible
        || branches.visible || sidebar.actions.visible || !!files.current?.menu?.visible
        || sidebar.gitPanel.menu.visible || sidebar.gitPanel.patch.visible
    readonly property bool narrow: width < Skin.limits.split
    readonly property bool showNav: navigation && (!narrow || mobileList)
    readonly property bool shortcuts: visible && !desk.dialogOpen && !desk.chatFocused
    readonly property int splitLimit: Skin.limits.editorSplit
    readonly property int chatLimit: Skin.limits.dock
    readonly property int navWidth: Math.min(width - Skin.sizes.editorMin,
        Math.max(Skin.sizes.choicePopupMaxHeight, desk.widths.editor || Skin.sizes.navigatorWidth))

    property bool navigation: true
    property bool mobileList: true
    property bool chatVisible: false
    property bool closing: false
    property string panel: "files"
    objectName: "editor-page"

    DoubleShift {
        target: screen.shortcuts && screen.activeFocus ? screen.Window.window : null
        onTriggered: screen.openPicker()
    }

    function showChat() {
        host.nav.closeTool()
        chatVisible = true
    }

    function showDocument() {
        mobileList = false
    }

    function showPanel(name) {
        panel = name
        navigation = true
        mobileList = true
    }

    function search(term = "", word = false) {
        showPanel("search")
        sidebar.search.begin(term, word)
    }

    /**
     * Пути всегда относятся к выбранной копии. При пустом каталоге сначала
     * показываем выбор проекта, чтобы не создавать файл в случайной папке.
     */
    function openPicker(create = false, prefix = "") {
        if (session.ready) {
            picker.show(create, prefix)
        } else {
            scope.open()
        }
    }

    /**
     * Системный возврат на телефоне закрывает только передний слой.
     * Меню проектов закрываем раньше списка рабочих копий.
     */
    function dismiss() {
        const layers = [confirmation, picker, scope.projectMenu, scope, branches, sidebar.actions,
            sidebar.gitPanel.menu, sidebar.gitPanel.patch, files.current?.menu]
        const front = layers.find(item => item?.visible)
        if (front) {
            front.close()
        }
    }

    /**
     * Закрываем верхний слой, сохраняем вкладки при уходе из раздела.
     * Порядок одинаков для кнопки «Назад» на телефоне и Esc на Linux.
     */
    function back() {
        if (desk.chatOverEditor) {
            chatVisible = false
        } else if (sidebar.visible && sidebar.filtering) {
            sidebar.filtering = false
        } else if (sidebar.gitPanel.visible && sidebar.gitPanel.back()) {
            return true
        } else if (git.review) {
            git.endReview()
            if (narrow) {
                showPanel("git")
            }
        } else if (session.support.details) {
            session.support.details = false
        } else if (files.current?.back()) {
            return true
        } else if (chatVisible) {
            chatVisible = false
        } else if (narrow && !mobileList) {
            showPanel(panel)
        } else if (panel !== "files" && showNav) {
            showPanel("files")
        } else {
            return false
        }
        return true
    }

    /**
     * Окно редактора может быть скрыто другим разделом. Проверку данных
     * проводим и в этом случае, запись в полёте не прерываем.
     */
    function allowClose() {
        if (session.writing) {
            host.events.problem("editorWriting", false)
            return false
        }
        if (!dirty || closing) {
            return true
        }
        session.prompt(labels.editorUnsaved, files.unsaved(), labels.editorDiscard, () => {
            closing = true
            desk.close()
            closing = false
        })
        return false
    }

    onVisibleChanged: {
        if (visible && session.ready) {
            session.git.reload()
            files.check()
        }
    }
    EditorSession {
        id: session
        surface: screen
        onReset: screen.mobileList = true
    }
    GitSession {
        id: git
        session: session
    }
    EditorKeys { surface: screen }
    ConfirmAction {
        id: confirmation
        prefix: "editor"
        labels: screen.labels
    }
    ScopePicker {
        id: scope
        session: session
    }
    FilePicker {
        id: picker
        session: session
    }
    BranchPicker {
        id: branches
        session: session
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0
        WorkbenchBar {
            session: session
            Layout.fillWidth: true
        }
        Separator { Layout.fillWidth: true }
        Notice {
            Layout.fillWidth: true
            visible: !!git.report
            message: git.report
            closeLabel: screen.labels.close
            onDismiss: git.report = ""
        }
        Notice {
            Layout.fillWidth: true
            visible: !!session.failure
            message: session.failure === "editorLspMissing" ? session.support.title
                : screen.labels[session.failure] || screen.labels.invalid
            closeLabel: screen.labels.close
            onDismiss: session.failure = ""
        }
        RowLayout {
            id: workspace
            visible: session.ready
            Layout.fillHeight: true
            Layout.fillWidth: true
            spacing: 0
            EditorSidebar {
                id: sidebar
                session: session
                visible: screen.showNav
                Layout.preferredWidth: screen.narrow ? screen.width : screen.navWidth
                Layout.fillHeight: true
            }
            Divider {
                objectName: "editor-divider"
                Layout.fillHeight: true
                visible: screen.showNav && !screen.narrow
                rightSide: false
                label: screen.labels.listResize
                startWidth: screen.navWidth
                onResizeTo: value => screen.desk.profile.resizePane("editor",
                    Math.min(screen.width - Skin.sizes.editorMin, Math.max(Skin.sizes.choicePopupMaxHeight,
                        value)), false)
                onFinished: screen.desk.profile.resizePane("editor", screen.navWidth, true)
                onRestore: screen.desk.profile.resizePane("editor", 0, true)
            }
            ColumnLayout {
                id: documents
                visible: !screen.narrow || !screen.showNav
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.fillHeight: true
                spacing: 0
                EditorTabs {
                    Layout.fillWidth: true
                    visible: !!files.tabs.length
                    session: session
                }
                Separator {
                    Layout.fillWidth: true
                    visible: !!files.tabs.length
                }
                DocumentStack {
                    id: files
                    session: session
                    visible: !git.review
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                }
                DiffView {
                    session: session
                    visible: !!git.review
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    Layout.fillHeight: true
                }
            }
        }
        StateMessage {
            visible: !session.ready
            Layout.fillWidth: true
            Layout.fillHeight: true
            labels: screen.labels
            failure: screen.desk.catalog.workspaceError
            busy: screen.desk.catalog.workspaceFetching || session.registry.busy
            emptyText: labels.editorNoRepo
        }
        DiagnosticsBar {
            Layout.fillWidth: true
            session: session
        }
        Separator { Layout.fillWidth: true }
        EditorStatus {
            Layout.fillWidth: true
            session: session
        }
    }

    Rectangle {
        id: progress
        readonly property Item pane: documents.visible ? documents : sidebar
        readonly property bool centered: documents.visible && !files.current && !git.review
        readonly property string file: session.requestedPath.split("/").pop()
        readonly property string label: session.diff.busy ? screen.labels.editorOpeningDiff
            : screen.labels.editorOpeningFile

        objectName: "editor-opening"
        visible: workspace.visible && session.loadingDocument
        width: Math.max(0, Math.min(pane.width - Skin.space.section, Skin.sizes.editorMin,
            caption.implicitWidth + Skin.space.section * 2))
        height: content.implicitHeight + Skin.space.lg * 2
        x: workspace.x + pane.x + Math.round((pane.width - width) / 2)
        y: workspace.y + (centered ? Math.round((pane.height - height) / 2)
            : Math.max(0, pane.height - height - Skin.space.lg))
        radius: Skin.radius.card
        color: Skin.colors.panel
        border.color: Skin.colors.line

        ColumnLayout {
            id: content
            anchors.fill: parent
            anchors.margins: Skin.space.lg
            spacing: Skin.space.md
            Caption {
                id: caption
                objectName: "editor-opening-text"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: progress.label.replace("{file}", () => progress.file)
                elide: Text.ElideMiddle
                horizontalAlignment: Text.AlignHCenter
            }
            ProgressTrack {
                Layout.fillWidth: true
                indeterminate: true
                value: 0
                description: caption.text
            }
        }
    }
}
