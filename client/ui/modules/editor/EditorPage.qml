pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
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

    Timer {
        id: doubleShift
        interval: Skin.hints.mouseDoubleClickInterval
    }
    Keys.onPressed: event => {
        if (event.key !== Qt.Key_Shift) {
            doubleShift.stop()
        }
    }
    Keys.onReleased: event => {
        if (event.key === Qt.Key_Shift && !event.isAutoRepeat && shortcuts) {
            if (doubleShift.running) {
                doubleShift.stop()
                openPicker()
            } else {
                doubleShift.start()
            }
        }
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
     * Подтверждение может лежать поверх незавершённого выбора проекта.
     */
    function dismiss() {
        const layers = [confirmation, picker, scope, branches, sidebar.actions, files.current?.menu]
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
            visible: !!session.failure
            message: session.failure === "editorLspMissing" ? session.support.title
                : screen.labels[session.failure] || screen.labels.invalid
            closeLabel: screen.labels.close
            onDismiss: session.failure = ""
        }
        RowLayout {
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
            failure: screen.desk.catalog.error
            busy: screen.desk.catalog.fetching || session.registry.busy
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
}
