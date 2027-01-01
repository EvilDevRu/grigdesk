pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import "../../components"
import "../../theme"

Popup {
    id: pane
    required property var desk

    property string section: ""
    property string currentKey: ""
    property real revision: 0
    property Item owner: null
    property Item anchorItem: null
    property real bottom: 0
    readonly property alias selection: form
    readonly property bool drafting: desk.start.composing
    readonly property var reply: (drafting ? desk.start.options : desk.session.response) || ({})
    readonly property var modelInfo: drafting ? desk.catalog.modelByKey(desk.catalog.key(reply.modelRef))
        : desk.session.modelInfo
    readonly property bool canEdit: drafting ? desk.start.canEdit : desk.session.canEditOptions
    readonly property bool models: section === "model"
    readonly property bool tuning: section === "tuning"
    readonly property int edge: Skin.space.md
    readonly property Item overlay: desk.Overlay.overlay
    readonly property real roomWidth: overlay.width / scale
    readonly property real roomHeight: overlay.height / scale
    readonly property real targetWidth: models && picker.multiple ? Skin.sizes.modelPickerWidth
        : tuning ? Skin.sizes.replyWidth : Skin.sizes.accessWidth
    readonly property real targetHeight: models ? picker.naturalHeight
        : tuning ? response.naturalHeight : access.naturalHeight

    parent: owner || overlay
    dim: false
    focus: true
    scale: Skin.zoom
    transformOrigin: Popup.TopLeft
    padding: 0
    closePolicy: Popup.CloseOnEscape | Popup.CloseOnPressOutsideParent
    width: Math.min(targetWidth, roomWidth - 2 * edge)
    height: Math.min(targetHeight, roomHeight - 2 * edge,
        anchorItem ? Math.max(Skin.sizes.choicePopupMaxHeight, bottom - edge) : targetHeight)
    background: PopupSurface {
        color: Skin.colors.panel
        border.color: Skin.colors.line
    }

    /**
     * Координаты внутри редактора и координаты оверлея связаны через несколько
     * раскладок. После изменения размера учитываем уже законченную раскладку.
     */
    function position() {
        if (!owner || !overlay || !parent) {
            return
        }

        const trigger = owner.mapToItem(overlay, 0, 0)
        const start = anchorItem ? trigger.x / scale : (roomWidth - width) / 2
        bottom = anchorItem ? anchorItem.mapToItem(overlay, 0, 0).y / scale - Skin.space.lg : 0
        const left = Math.max(edge, Math.min(start, roomWidth - width - edge))
        const above = Math.max(edge, Math.min(bottom - height, roomHeight - height - edge))
        const top = anchorItem ? above : (roomHeight - height) / 2
        const point = parent.mapFromItem(overlay, Math.round(left * scale), Math.round(top * scale))
        x = point.x
        y = point.y
    }

    onClosed: {
        owner = null
        anchorItem = null
    }
    Connections {
        target: pane.overlay.Window.window
        enabled: pane.visible
        function onAfterAnimating() {
            pane.position()
        }
    }

    /**
     * Меню шапки и кнопки редактора используют параметры открытого чата.
     * Запоминаем модель и ревизию до выбора новых настроек.
     */
    function show(trigger, kind, anchor) {
        if (visible && owner === trigger) {
            close()
            return
        }

        owner = trigger
        anchorItem = anchor
        form.prepare("options", null, "")
        currentKey = form.modelKey
        revision = desk.selected?.revision || 0
        section = kind

        if (models) {
            picker.reset()
        } else if (tuning) {
            response.reset()
        }
        position()
        open()
        if (models) {
            picker.focusSearch()
        }
    }

    /**
     * Единственный доступный режим применяем вместе с моделью.
     * В открытом разговоре смена исполнителя требует согласия на сброс памяти.
     */
    function choose(key) {
        if (key === currentKey) {
            close()

            return
        }

        // После ошибки записи заново берём параметры из чата.
        if (form.modelKey !== currentKey) {
            form.prepare("options", null, "")
        }

        form.choose(key)

        if (form.selectableModes.length === 1) {
            form.mode = form.selectableModes[0].id
        }

        if (form.valid && !access.switching && (drafting || form.selectableModes.length === 1)) {
            confirm(false)
            return
        }

        section = "access"
        access.forceActiveFocus()
    }

    function backToModels() {
        form.prepare("options", null, "")
        section = "model"
        picker.focusSearch()
    }

    /**
     * Согласие на сброс ограничено прежней парой исполнителя и модели.
     * Если разговор успел измениться, выбор требуется повторить.
     */
    function confirm(switching) {
        if (!canEdit || !form.valid
                || currentKey !== desk.catalog.key(reply.modelRef)) {
            return
        }
        if (drafting) {
            desk.start.change(form.options())
            close()
            return
        }

        const fields = {options: form.options()}
        if (switching) {
            fields.resetFrom = desk.selected.modelRef
        }
        desk.session.perform("options", fields)
    }

    // Быстрые изменения до первой ревизии запоминает черновик.
    // После открытия работает обычная очередь параметров разговора.
    function tune(effort, speed) {
        if (drafting) {
            desk.start.change({effort, speed})
        } else {
            desk.session.tune(effort, speed)
        }
    }

    Connections {
        target: pane.desk

        function onChatIdChanged() {
            if (!pane.desk.start.opening || pane.desk.start.opening !== pane.desk.chatId) {
                pane.close()
            }
        }

        function onConnectedChanged() {
            if (!pane.desk.connected) {
                pane.close()
            }
        }
    }
    Connections {
        target: pane.desk.session

        /**
         * При быстрой настройке обновляем ревизию после своей записи.
         * Остальные изменения разговора требуют заново выбрать параметры.
         */
        function onSelectedChanged() {
            if (!pane.visible) {
                return
            }

            const version = pane.desk.selected?.revision
            const start = pane.desk.start
            const opening = start.opening && start.opening === pane.desk.chatId
                && (!version || version === start.expectedRevision)
            if (opening || pane.desk.session.tuning) {
                pane.revision = version || 0
            } else if (version !== pane.revision) {
                pane.close()
            }
        }

        function onCommitted(kind) {
            if (kind === "options" && !pane.drafting) {
                pane.close()
            }
        }

        // Форма могла перенять ещё не сохранённую скорость. После ошибки
        // нельзя применять этот снимок к другой модели.
        function onTuningFailed() {
            if (pane.visible && !pane.tuning) {
                pane.close()
            }
        }
    }

    ChatForm {
        id: form
        catalog: pane.desk.catalog
        chat: pane.reply
    }

    contentItem: Item {
        objectName: "chatControls"
        ModelPicker {
            id: picker
            anchors.fill: parent
            visible: pane.models
            enabled: pane.canEdit
            desk: pane.desk
            currentKey: pane.currentKey
            onSelected: key => pane.choose(key)
            onDismissed: pane.close()
        }
        ChatAccess {
            id: access
            anchors.fill: parent
            visible: pane.section === "access"
            pane: pane
        }
        ChatResponse {
            id: response
            anchors.fill: parent
            visible: pane.tuning
            desk: pane.desk
            onDismissed: pane.close()
        }
    }
}
