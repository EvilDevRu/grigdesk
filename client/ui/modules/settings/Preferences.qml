pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"
import "../../shell"
import "../../state"

Sheet {
    id: preferencesPane

    required property var desk
    required property Navigation nav

    readonly property alias book: index
    readonly property alias session: edits
    readonly property alias draft: edits.draft
    readonly property alias actions: operations
    readonly property alias storage: storageReview
    readonly property var labels: desk.labels
    readonly property bool phone: width < Skin.limits.split
    readonly property bool shortForm: height < Skin.limits.shortSheet
    readonly property bool listing: phone && menu
    readonly property bool searching: !!query.trim()
    readonly property bool reviewing: review && !searching
    readonly property bool editing: !listing && !searching && !reviewing
    readonly property bool busy: edits.saving || actions.busy || storageReview.sending
    readonly property var current: index.section(section)
    readonly property bool server: index.server(section)
    readonly property string machine: !desk.port ? labels.prefDemo : desk.port > 0
        ? labels.prefLocal + "  ·  " + desk.port
        : desk.machines?.title(desk.machines.current, labels) || labels.prefServer
    readonly property int inset: phone ? Skin.space.panel : width < Skin.limits.dock
        ? Skin.space.xxl : Skin.space.gutter
    readonly property int titleHeight: shortForm || phone ? Skin.sizes.formRow
        : Skin.sizes.heading + Skin.space.lg
    readonly property int tabsHeight: shortForm ? Skin.sizes.field + Skin.space.sm
        : Math.max(Skin.sizes.settingsTab, Skin.sizes.field + Skin.space.sm)
    readonly property int tabInset: Math.floor((tabsHeight - Skin.sizes.field) / 2)
    readonly property int footerHeight: shortForm ? Skin.sizes.formRow : Skin.sizes.settingsFooter
    readonly property string title: searching ? labels.prefFind : reviewing ? labels.prefReview
        : index.title(section)
    readonly property var fields: index.rows.filter(row => row.section === section && row.tab === tab)

    property string section: "appearance"
    property int tab: 0
    property string query: ""
    property bool review: false
    property bool menu: false
    property string provider: ""
    property string plugin: ""
    property string target: ""
    property string message: ""
    property bool notifyEnabled: false
    property bool closingWindow: false

    objectName: "preferences"
    targetWidth: Skin.sizes.settingsWidth
    targetHeight: Skin.sizes.settingsHeight
    padding: 0
    closePolicy: Popup.NoAutoClose

    // Общее окно получает только адрес страницы. Черновик и сетевые очереди
    // не должны пережить смену сервера или повторный вход в настройки.
    function show(key) {
        if (visible) {
            go(key)
            return
        }
        notifyEnabled = !desk.prefs.notifications
        edits.start()
        provider = ""
        plugin = ""
        open()
        go(key)
    }

    /**
     * Сброс адреса возвращает форму в начало. Поиск передаёт конкретную
     * строку, которую следует показать после загрузки страницы и её данных.
     */
    function go(key, number = 0, field = "", entity = "") {
        if (busy) {
            message = labels.settingsBusy
            return
        }
        if (key === "uiKit") {
            key = "about"
            number = 2
        } else if (key === "devices") {
            key = "connection"
            number = 1
        } else if (key === "github") {
            key = "integrations"
            number = 1
        }
        if (key === "agents" && entity) {
            provider = entity
        }
        if (key === "storage" && entity) {
            storageReview.project = entity
        }
        if (key === "plugins" && entity) {
            plugin = entity
        }

        const destination = index.section(key)[0]

        if (section !== destination) {
            tab = 0
            section = destination
        }

        tab = number
        menu = false
        review = false
        query = ""
        target = field ? "pref-" + field
            : section === "agents" && tab === 0 && entity ? "settingsAgent-" + entity : ""
        message = ""
        scroll.contentY = 0
        form.forceActiveFocus()
        Qt.callLater(locate)
    }

    // Вложенные формы и незавершённый ввод имеют приоритет над закрытием.
    // Явная «Отмена» отбрасывает черновик, крестик и Escape предлагают выбор.
    function back() {
        if (busy) {
            message = labels.settingsBusy
            return
        }
        if (actions.dismiss()) {
            return
        }
        if (searching) {
            query = ""
        } else if (reviewing || listing) {
            review = false
            menu = false
        } else {
            requestClose()
        }
    }

    // Системный крестик сначала закрывает вложенный диалог. Повторный
    // desk.close() после явного отказа от черновика проходит без второго вопроса.
    function allowClose() {
        if (closingWindow) {
            return true
        }
        if (busy) {
            message = labels.settingsBusy
            if (actions.dialog?.visible) {
                actions.error = "settingsBusy"
            }
            return false
        }
        if (actions.dismiss()) {
            return false
        }
        if (!edits.dirty) {
            return true
        }
        requestClose(true)
        return false
    }

    // Обе команды закрытия используют одно подтверждение. Источник команды
    // определяет, нужно ли после отказа от черновика закрыть главное окно.
    function requestClose(closeWindow = false) {
        if (busy) {
            message = labels.settingsBusy
            return
        }
        if (edits.dirty) {
            actions.ask(labels.prefDiscard, labels.prefDiscardHint, labels.prefThrowAway, () => {
                closingWindow = closeWindow
                preferencesPane.close()
                if (closeWindow) {
                    desk.close()
                }
                closingWindow = false
            })
        } else {
            close()
        }
    }

    // Сверка доступна с любой страницы и возвращает к исходной вкладке.
    // Её список не зависит от оставшегося поискового запроса.
    function openReview() {
        query = ""
        target = ""
        menu = false
        review = !review
        scroll.contentY = 0
    }

    // На телефоне поиск принадлежит отдельному меню. Фокус можно передать
    // только после появления поля в новом расположении.
    function findSettings() {
        if (!busy && !actions.opened) {
            menu = phone
            review = false
            Qt.callLater(sidebar.focusSearch)
        }
    }

    /**
     * Оформление применяется к живому окну. Остальные настройки устройства
     * используются рабочими разделами только после подтверждения.
     */
    function change(key, value) {
        if (key === "tint") {
            edits.put(index.field("customAccent"), "")
        }
        if (key === "preferred" && value !== draft.preferred) {
            for (const name of edits.modelParameters(key)) {
                edits.put(index.field(name), "")
            }
        }
        const invalid = key === "customAccent" && !!value && !Skin.options.validAccent(value)
        edits.put(index.field(key), value, invalid)
    }

    // Сбрасываем локальные параметры всего раздела, сохраняя выбранный язык.
    // Поля других разделов и серверные значения остаются в черновике.
    function resetPage() {
        for (const field of index.rows) {
            if (field.section === section && field.resource === "device" && field.key !== "language") {
                change(field.key, desk.profile.defaults[field.key])
            }
        }
    }

    // Поиск идёт только по визуальным потомкам формы. Невыбранные разделы
    // выгружены, строка, полученная с сервера, не используется как QML-код.
    function lookup(parent, name) {
        if (parent.objectName === name) {
            return parent
        }
        for (const child of parent.children) {
            const found = lookup(child, name)
            if (found) {
                return found
            }
        }
        return null
    }

    // После загрузки поля переводим на него фокус только один раз.
    // Ответы остальных запросов не должны прерывать дальнейший ввод.
    function locate() {
        if (!target || !visible || !editing) {
            return
        }
        const item = lookup(form, target)
        if (item?.visible) {
            target = ""
            item.forceActiveFocus(Qt.ShortcutFocusReason)
            // После выхода из поиска возвращается строка вкладок над списком.
            // Прокручиваем по её итоговой высоте, пока фокус остаётся на результате.
            Qt.callLater(() => {
                if (item?.activeFocus && visible && editing) {
                    reveal(item)
                }
            })
        }
    }

    // После смены ширины Qt может ещё не пересчитать вложенные раскладки.
    // Сначала завершаем их, затем прокручиваем ровно до границы видимости.
    function reveal(element) {
        if (!element?.visible) {
            return
        }
        for (let ancestor = element.parent; ancestor && ancestor !== scroll; ancestor = ancestor.parent) {
            ancestor.ensurePolished()
        }
        const top = element.mapToItem(form, 0, 0).y + form.y
        const below = top + element.height + Skin.space.xl - scroll.height
        const dest = Math.min(top - Skin.space.md, Math.max(scroll.contentY, below))
        scroll.contentY = Math.max(0, Math.min(dest, scroll.contentHeight - scroll.height))
    }

    onClosed: {
        actions.clear()
        storageReview.clear()
        edits.clear()
        query = ""
        target = ""
    }
    onQueryChanged: scroll.contentY = 0

    onPhoneChanged: {
        if (!phone) {
            menu = false
        }
    }

    // Модальное окно получает клавиши вместо основного окна.
    // Справка должна знать текущую страницу, даже когда фокус в поле.
    Shortcut {
        sequence: Commands.help
        enabled: preferencesPane.visible && preferencesPane.desk.connected && !preferencesPane.desk.guideOpen
            && !preferencesPane.actions.opened && !preferencesPane.busy
            && !preferencesPane.desk.agentInstaller.dialogOpen
        onActivated: preferencesPane.desk.help()
    }
    Shortcut {
        sequences: Commands.find
        enabled: preferencesPane.visible && !preferencesPane.desk.guideOpen
            && !preferencesPane.actions.opened && !preferencesPane.busy
            && !preferencesPane.desk.agentInstaller.dialogOpen
        onActivated: preferencesPane.findSettings()
    }
    Shortcut {
        sequences: Commands.back.concat([Commands.cancelKey])
        enabled: preferencesPane.visible && !preferencesPane.desk.guideOpen
            && !preferencesPane.actions.opened
            && !preferencesPane.desk.agentInstaller.dialogOpen
        onActivated: preferencesPane.back()
    }

    SettingsIndex {
        id: index
        desk: preferencesPane.desk
        session: edits
    }
    SettingsSession {
        id: edits
        reader: preferencesPane.desk.readers.settingsRead
        writer: preferencesPane.desk.readers.settingsWrite
        profile: preferencesPane.desk.profile
        onPagesChanged: Qt.callLater(preferencesPane.locate)
        onUpdated: resource => preferencesPane.desk.settingsUpdated(resource, page(resource).values)
        onSaved: {
            if (preferencesPane.desk.prefs.restoreSection) {
                preferencesPane.desk.profile.lastSection = preferencesPane.nav.section
            }
            if (preferencesPane.desk.prefs.notifications && preferencesPane.notifyEnabled) {
                preferencesPane.notifyEnabled = false
                preferencesPane.desk.readers.settingsAction.requestNotifications()
            }
            if (restart) {
                preferencesPane.message = preferencesPane.labels.prefRestart
                preferencesPane.review = false
                restart = false
            } else {
                preferencesPane.close()
            }
        }
    }
    StorageReview {
        id: storageReview
        pane: preferencesPane
    }
    SettingsActions {
        id: operations
        pane: preferencesPane
    }
    Operation {
        registry: preferencesPane.desk.operations
        running: preferencesPane.busy
    }

    contentItem: RowLayout {
        id: container
        objectName: "settingsSurface"
        spacing: 0

        SettingsSidebar {
            id: sidebar
            pane: preferencesPane
            Layout.fillHeight: true
            Layout.fillWidth: preferencesPane.phone
            Layout.preferredWidth: Skin.sizes.settingsMenu
            visible: !preferencesPane.phone || preferencesPane.listing
            enabled: !preferencesPane.busy
        }
        Separator {
            vertical: true
            visible: !preferencesPane.phone
            Layout.fillHeight: true
        }
        Rectangle {
            visible: !preferencesPane.listing
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            color: Skin.colors.base
            topRightRadius: preferencesPane.narrow ? 0 : preferencesPane.cornerRadius
            bottomRightRadius: topRightRadius

            ColumnLayout {
                anchors.fill: parent
                spacing: 0

                SettingsHeader {
                    Layout.fillWidth: true
                    pane: preferencesPane
                    enabled: !preferencesPane.busy
                }
                Flickable {
                    id: scroll
                    objectName: "settingsScroll"
                    Layout.fillWidth: true
                    Layout.fillHeight: true
                    enabled: !preferencesPane.busy
                    clip: true
                    contentWidth: width
                    contentHeight: form.implicitHeight + form.y * 2
                    boundsBehavior: Flickable.StopAtBounds
                    ScrollBar.vertical: ScrollBar {}

                    ColumnLayout {
                        id: form
                        width: Math.max(0, scroll.width - preferencesPane.inset * 2)
                        x: preferencesPane.inset
                        y: preferencesPane.shortForm ? Skin.space.md : Skin.space.xl
                        spacing: Skin.space.lg

                        Loader {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            active: preferencesPane.visible && (preferencesPane.reviewing
                                || preferencesPane.searching && !preferencesPane.phone)
                            visible: active
                            sourceComponent: SettingsResults { pane: preferencesPane }
                        }
                        Loader {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            active: preferencesPane.visible && preferencesPane.editing
                                && !preferencesPane.server
                            visible: active
                            sourceComponent: DeviceSettings { pane: preferencesPane }
                        }
                        Loader {
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            active: preferencesPane.visible && preferencesPane.editing
                                && preferencesPane.server
                            visible: active
                            sourceComponent: ServerSettings { pane: preferencesPane }
                        }
                    }
                }
                SettingsFooter {
                    pane: preferencesPane
                    Layout.fillWidth: true
                }
            }
        }
    }
}
