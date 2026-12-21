pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: creator
    required property var board
    readonly property var labels: board.labels
    readonly property var feed: board.feed
    readonly property var reader: feed.readers.boardGroups
    readonly property var target: request ? feed.source(request.driver) : null
    readonly property bool valid: !!request && feed.matches(target, request) && feed.writable(target)
        && target.caps.create
    readonly property bool sending: feed.writer.pending?.kind === "create"
    readonly property var available: feed.targets
    property var request: null
    property var groups: []
    property string group: ""
    property bool loading: false
    property string failure: ""
    property bool groupError: false
    targetHeight: fields.implicitHeight + Skin.sizes.heading * 2 + padding * 2

    // Набранные заголовок и описание переживают ручную смену источника.
    // Проект принадлежит одной доске, поэтому загружается и выбирается заново.
    function choose(item) {
        reader.reset()
        group = ""
        groups = []
        failure = ""
        groupError = false
        request = item ? feed.address(item, "groups") : null
        loading = !!item?.caps.projects
        if (loading) {
            reader.fetch(request)
        }
    }

    // Черновик можно вернуть в прежнюю доску только при совпадении
    // владельца. Иначе человек должен явно выбрать адрес назначения.
    function show() {
        const draft = board.memory.createDraft
        const prior = draft && available.find(item => feed.matches(item, draft.address))
        const preferred = available.find(item => item.id === feed.primary)
        const initial = prior || (draft ? null : preferred)
        title.text = draft?.title || ""
        description.text = draft?.text || ""
        choose(initial)
        open()
        title.forceActiveFocus()
    }

    // Пакет сменил владельца или поколение. Убираем адрес и проект,
    // чтобы не отправить прежний черновик в новое подключение.
    function invalidate(id) {
        if (request?.driver === id) {
            choose(null)
            failure = labels.boardExpired
        }
        if (board.memory.createDraft?.address?.driver === id) {
            board.memory.createDraft = null
        }
    }

    // При уходе из раздела сохраняем набранный текст только в памяти окна.
    // Уже очищенные поля не должны восстановить предыдущий черновик.
    function save() {
        if (visible) {
            board.memory.createDraft = title.text || description.text ? {
                address: request,
                title: title.text,
                text: description.text
            } : null
        }
    }

    // Закрываем форму только при подтверждённом создании. В контракте
    // драйверов нет общего признака обязательности проекта для создания.
    function finished(query, reply) {
        if (!reply.error) {
            close()
        } else if (reply.error === "rejected" && !query.group && target?.caps.projects) {
            failure = labels.boardCheckProject
        } else {
            failure = board.message(reply.error)
        }
    }

    // Передаём выбранный проект вместе с полным адресом доски.
    // Пока проверка не закончена, повторная отправка недоступна.
    function submit() {
        if (!valid || !title.text.trim() || loading || sending) {
            return
        }
        const query = feed.address(target, "create")
        failure = ""
        query.title = title.text.trim()
        query.text = description.text
        query.group = group
        feed.writer.submit(query, board.memory)
    }

    onClosed: {
        reader.reset()
        loading = false
    }
    closePolicy: sending ? Popup.NoAutoClose : Popup.CloseOnEscape
    Connections {
        target: creator.reader
        function onReceived(reply) {
            if (!creator.loading || !creator.request) {
                return
            }
            creator.loading = false
            creator.groupError = !!reply.error
            creator.groups = Array.from(reply.rows || []).map(item => ({id: item.id, label: item.name}))
        }
    }
    contentItem: ColumnLayout {
        spacing: Skin.space.lg
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: creator.labels.boardNew
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "board-create-close"
                enabled: !creator.sending
                flatStyle: true
                symbol: "close"
                description: creator.labels.close
                onClicked: creator.close()
            }
        }
        Flickable {
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            contentHeight: fields.height
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: fields
                width: parent.width
                spacing: Skin.space.md
                enabled: !creator.sending
                Caption {
                    text: creator.labels.boardSource
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Choice {
                    objectName: "board-create-source"
                    Layout.fillWidth: true
                    label: creator.labels.boardSource
                    items: creator.available.map(item => ({id: item.id, label: item.name}))
                    value: creator.request?.driver || ""
                    displayText: currentIndex < 0 ? creator.labels.boardPickSource : currentText
                    onPicked: id => creator.choose(creator.feed.source(id))
                }
                Caption {
                    visible: !!creator.target?.caps.projects
                    text: creator.labels.project
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                RowLayout {
                    visible: !!creator.target?.caps.projects
                    Layout.fillWidth: true
                    Choice {
                        objectName: "board-create-project"
                        Layout.fillWidth: true
                        enabled: !creator.loading && !creator.groupError
                        label: creator.labels.project
                        readonly property string emptyText: creator.groupError
                            ? creator.labels.boardProjectLost : creator.labels.boardNoProject
                        items: [{id: "", label: creator.loading ? creator.labels.loading : emptyText}]
                            .concat(creator.groups)
                        value: creator.group
                        onPicked: id => creator.group = id
                    }
                    DeskButton {
                        visible: creator.groupError
                        symbol: "refresh"
                        description: creator.labels.retry
                        onClicked: creator.choose(creator.target)
                    }
                }
                Caption {
                    text: creator.labels.boardTitle
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                Search {
                    id: title
                    objectName: "board-create-title"
                    Layout.fillWidth: true
                    searchIcon: false
                    placeholderText: creator.labels.boardTitle
                    clearLabel: creator.labels.clear
                }
                Caption {
                    text: creator.labels.boardDescription
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
                MultilineInput {
                    id: description
                    Layout.fillWidth: true
                    label: creator.labels.boardDescription
                    fieldName: "board-create-description"
                }
                Caption {
                    visible: !!creator.failure
                    Layout.fillWidth: true
                    text: creator.failure
                    color: Skin.colors.warn
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Item { Layout.fillWidth: true }
            DeskButton {
                enabled: !creator.sending
                text: creator.labels.cancel
                onClicked: creator.close()
            }
            DeskButton {
                objectName: "board-create-submit"
                enabled: creator.valid && !creator.loading
                    && !creator.feed.writer.running && !!title.text.trim()
                primary: true
                symbol: "plus"
                text: creator.labels.boardCreate
                onClicked: creator.submit()
            }
        }
    }
}
