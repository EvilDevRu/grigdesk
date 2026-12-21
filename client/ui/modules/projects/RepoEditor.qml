pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Dialogs
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: editor
    required property var page
    readonly property var labels: page.labels
    readonly property var form: page.form
    readonly property var session: page.session
    readonly property string path: directory.text.trim()
    readonly property string key: aliasField.text.trim()
    readonly property bool validPath: path.startsWith("/") && !path.includes("\u0000")
    readonly property bool validKey: /^[a-z0-9][a-z0-9_-]{0,15}$/.test(key)
    readonly property bool duplicate: form.repos.some((r, i) => r.key === key && i !== index)
    property int index: -1
    property bool automatic: false
    property string check: ""
    property bool warning: false
    objectName: "project-copy-editor"
    targetHeight: body.implicitHeight + 2 * padding

    /**
     * Путь и метка редактируются в локальной форме. До применения изменений
     * отмена, проверка и выбор папки не меняют общий черновик паспорта.
     */
    function show(repo) {
        index = repo?.index ?? -1
        automatic = false
        directory.text = repo?.dir || ""
        aliasField.text = repo?.key || ""
        automatic = !repo
        check = ""
        scroll.contentY = 0
        open()
        directory.forceActiveFocus()
    }

    /**
     * Мобильное демо не имеет доступа к файловой системе сервера.
     * Результат проверки привязан к пути и сбрасывается при новом вводе.
     */
    function inspect() {
        check = ""
        session.request(session.checking, "check", result => {
            check = page.stateLabel(result[0])
            warning = !["git", "worktree"].includes(result[0].state)
        }, error => {
            check = labels[error] || labels.invalid
            warning = true
        }, {repos: [{dir: path}]})
    }

    // Очистка ручной метки возвращает подсказку по пути. Текущая строка
    // при редактировании не должна конфликтовать сама с собой.
    function suggest() {
        automatic = true
        aliasField.text = form.suggestedKey(directory.text, index)
    }

    onClosed: session.checking.reset()

    FolderDialog {
        id: picker
        title: editor.labels.projectBrowse
        onAccepted: {
            const url = selectedFolder.toString()

            if (url.startsWith("file:///")) {
                directory.text = decodeURIComponent(url.slice(7))
            }
        }
    }

    contentItem: Flickable {
        id: scroll
        contentHeight: body.implicitHeight
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}
        ColumnLayout {
            id: body
            width: scroll.width
            spacing: Skin.space.lg
            Caption {
                Layout.fillWidth: true
                text: editor.index < 0 ? editor.labels.projectAddFolder : editor.labels.projectEditFolder
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
            }
            Caption {
                text: editor.labels.projectPath
                color: Skin.colors.soft
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.md
                Search {
                    id: directory
                    objectName: "project-dir"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    maximumLength: 1024
                    placeholderText: editor.labels.projectPathHint
                    searchIcon: false
                    clearLabel: editor.labels.clear
                    invalid: !!text && !editor.validPath
                    onTextChanged: {
                        editor.session.checking.reset()
                        editor.check = ""
                        if (editor.automatic) {
                            editor.suggest()
                        }
                    }
                }
                DeskButton {
                    visible: editor.page.desk.localMode
                    symbol: "folder"
                    description: editor.labels.projectBrowse
                    onClicked: picker.open()
                }
            }
            RowLayout {
                visible: editor.page.desk.localMode
                Layout.fillWidth: true
                spacing: Skin.space.md
                DeskButton {
                    objectName: "project-check-path"
                    enabled: editor.validPath && !editor.session.checking.busy
                    text: editor.session.checking.busy
                        ? editor.labels.projectChecking : editor.labels.projectTest
                    symbol: "check"
                    onClicked: editor.inspect()
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: editor.check
                    color: editor.warning ? Skin.colors.pending : Skin.colors.ok
                    wrapMode: Text.Wrap
                }
            }
            Caption {
                text: editor.labels.projectKey
                color: Skin.colors.soft
            }
            Search {
                id: aliasField
                objectName: "project-key"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                maximumLength: 16
                placeholderText: editor.labels.projectKey
                searchIcon: false
                clearLabel: editor.labels.clear
                invalid: !!text && (!editor.validKey || editor.duplicate)
                onTextEdited: editor.automatic = !text
                onCleared: editor.suggest()
                onEditingFinished: {
                    if (!text && editor.automatic) {
                        editor.suggest()
                    }
                }
            }
            Caption {
                Layout.fillWidth: true
                text: editor.duplicate ? editor.labels.projectKeyTaken : editor.labels.projectKeyHint
                color: aliasField.invalid ? Skin.colors.warn : Skin.colors.muted
                wrapMode: Text.Wrap
                font.pixelSize: Skin.text.caption
            }
            RowLayout {
                Layout.topMargin: Skin.space.md
                Layout.fillWidth: true
                spacing: Skin.space.md
                Item { Layout.fillWidth: true }
                DeskButton {
                    text: editor.labels.cancel
                    onClicked: editor.close()
                }
                DeskButton {
                    objectName: "project-apply-copy"
                    primary: true
                    text: editor.index < 0 ? editor.labels.projectAdd : editor.labels.projectApply
                    enabled: editor.validPath && editor.validKey && !editor.duplicate
                        && editor.session.writable
                    onClicked: {
                        editor.form.put(editor.index, editor.key, editor.path)
                        editor.close()
                    }
                }
            }
        }
    }
}
