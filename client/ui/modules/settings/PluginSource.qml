pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"

SettingsDialog {
    id: chooser
    property string plugin: ""
    property bool update: false
    property var versions: []
    property string selected: ""
    readonly property var target: versions.find(item => item.version === selected)
    signal prepared(var reply)

    title: update ? labels.prefGitVersionChoice : labels.prefInstallGit
    verb: target ? labels.prefGitPrepare : labels.prefGitVersions
    allowed: !!url.text.trim()
    onDismiss: close()

    // В каталоге версия и коммит уже проверены. У установленного плагина
    // источник задан сервером, а для ручной установки пользователь вводит URL.
    function start(card, managed) {
        plugin = card?.id || ""
        update = managed
        url.text = managed ? card.install.source.url : card?.source?.url || ""
        versions = !managed && card?.latest ? [card.latest] : []
        selected = versions[0]?.version || ""
        open()
        if (!card) {
            url.forceActiveFocus()
        }
    }

    // Сервер нормализует адрес и возвращает теги вместе с коммитами.
    // Для подготовки используем именно адрес из этого ответа.
    function discover() {
        const input = {url: url.text.trim()}
        actions.run({resource: "packages", action: "versions", input}, reply => {
            if (!reply.error) {
                url.text = reply.info.source.url
                versions = reply.info.versions
                selected = versions[0].version
            }
        })
    }

    // Подготовка не означает согласия с установкой. После неё состояние
    // задания появляется в списке, подтверждение доступно только по preview.
    function prepare() {
        const input = {url: url.text.trim(), version: target.version, sha: target.sha}
        const query = {resource: "packages", action: update ? "update" : "prepare", id: plugin, input}
        actions.run(query, reply => {
            if (!reply.error || reply.unknown) {
                close()
                prepared(reply)
                if (reply.unknown) {
                    pane.message = labels.settingsUnknown
                }
            }
        })
    }

    onProceed: target ? prepare() : discover()
    onClosed: {
        url.clear()
        versions = []
        selected = ""
    }

    body: [
        Caption {
            Layout.fillWidth: true
            text: chooser.labels.prefGitSource
        },
        Search {
            id: url
            objectName: "packageUrl"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            readOnly: !!chooser.plugin
            maximumLength: 512
            searchIcon: false
            clearLabel: chooser.labels.clear
            placeholderText: chooser.labels.prefGitSource
            onTextChanged: {
                chooser.versions = []
                chooser.selected = ""
            }
        },
        Choice {
            objectName: "packageVersion"
            visible: !!chooser.target
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            items: chooser.versions.map(item => ({id: item.version, label: item.version}))
            value: chooser.selected
            label: chooser.labels.version
            onPicked: id => chooser.selected = id
        },
        SettingsDetail {
            visible: !!chooser.target
            title: chooser.labels.prefGitCommit
            value: chooser.target?.sha || ""
        },
        SettingsHint {
            text: chooser.target ? chooser.labels.prefGitPrepareHint : chooser.labels.prefGitHelp
        }
    ]
}
