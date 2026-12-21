pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: setup
    required property ShowcaseSession studio
    readonly property var labels: studio.labels
    readonly property var targets: studio.targets
    readonly property var chosen: targets.find(item => plan.key(item.ref) === targetKey)
    readonly property int limit: studio.overview?.limits?.maxTotalSeconds || 0
    readonly property var lengths: plan.lengths.filter(item => !limit || Number(item.id) <= limit
        || (!!existing && item.id === length))
    readonly property var targetOptions: targets.map(item => ({
        id: plan.key(item.ref),
        label: optionName(item)
    }))
    readonly property var voice: studio.voices.find(item => item.id === voiceRef)
    readonly property string prompt: plan.compose(audience, length, goal.text, stop.text)
    readonly property bool narrowForm: availableWidth < Skin.limits.panel
    readonly property bool repeated: !!existing?.scenes.length
    readonly property bool needsReconnect: !!existing && plan.key(existing.ref) === targetKey
        && existing.target?.status === "blocked"
    readonly property bool valid: studio.writable && !studio.reading
        && !!title.text.trim() && number.acceptableInput && prompt.length <= 2000
        && (!targetKey || chosen?.status === "ready" || plan.key(existing?.ref) === targetKey)
        && (!voiceRef || !!voice || voiceRef === existing?.voiceRef)
    readonly property bool ready: valid && chosen?.status === "ready" && !studio.listFailure
        && (!needsReconnect || reconnect)
    property var task: null
    property var existing: null
    property string targetKey: ""
    property bool suggest: false
    property bool suggested: false
    property bool reconnect: false
    property string voiceRef: ""
    property string pace: ""
    property string audience: ""
    property string length: ""
    property bool confirm: false
    property bool choosingStand: false
    readonly property bool textOnly: !!task && !task.taskId
    readonly property var sandboxes: studio.nav.allLeft.find(item => item.id === "sandboxes")

    objectName: "film-setup"
    targetWidth: 748
    targetHeight: fields.implicitHeight + footer.implicitHeight + head.implicitHeight
        + padding * 2 + Skin.space.gutter

    FilmPrompt {
        id: plan
        labels: setup.labels
    }

    // Размер формы меняется вместе с шириной окна. Данные имён и описания
    // передаются как обычный текст, без чтения обсуждений или ответов агента.
    function show(source, movie, draft) {
        choosingStand = false
        task = source
        existing = movie
        confirm = false
        const fresh = !existing && !draft
        const saved = plan.parse(draft?.note ?? movie?.source?.note ?? "")
        title.text = draft?.title ?? movie?.title ?? source?.title ?? labels.filmNew
        number.text = draft?.taskId ?? movie?.source?.taskId ?? source?.taskId ?? ""
        audience = fresh ? "users" : saved.audience
        length = fresh ? "30" : saved.length
        goal.text = fresh && source
            ? [source.title, source.description].filter(Boolean).join("\n") : saved.goal
        stop.text = saved.stop
        voiceRef = draft?.voiceRef ?? movie?.voiceRef ?? ""
        pace = draft?.pace ?? movie?.pace ?? ""
        targetKey = plan.key(draft?.target || movie?.ref)
        reconnect = false
        suggested = false
        suggest = fresh && !!source?.taskId
        chooseSuggestion()
        body.contentY = 0
        open()
    }

    // Ответ каталога может прийти уже после первой правки пользователя.
    // Ручной выбор имеет приоритет над автоматической подсказкой.
    function chooseSuggestion() {
        if (studio.reading || studio.listFailure) {
            return
        }

        if (!existing && !lengths.some(item => item.id === length)) {
            length = ""
        }
        if (suggest) {
            targetKey = plan.suggest(targets, number.text)
            suggested = !!targetKey
            suggest = false
        }
    }

    Connections {
        target: setup.studio
        function onReadingChanged() {
            if (setup.visible) {
                setup.chooseSuggestion()
            }
        }
    }

    // Быстрый переход к стендам не должен терять набранные пожелания.
    // После возврата пересчитываем подсказку только для ещё пустого выбора.
    Connections {
        target: setup.studio.nav
        function onSectionChanged() {
            if (setup.choosingStand && setup.studio.nav.section === "showcase") {
                setup.choosingStand = false
                setup.suggest = !setup.targetKey && !!setup.task?.taskId
                setup.studio.refresh()
                setup.studio.loadVoices()
                setup.open()
            }
        }
    }

    // Поля очищаются на смене машины даже при скрытой форме.
    // Следующее открытие всегда заполняется из текущего подключения.
    function clear() {
        close()
        choosingStand = false
        task = null
        existing = null
        title.text = ""
        goal.text = ""
        stop.text = ""
        number.text = ""
        targetKey = ""
        voiceRef = ""
        suggest = false
        suggested = false
        confirm = false
        reconnect = false
        audience = ""
        length = ""
        pace = ""
    }

    // Отказ от нового разбора оставляет локальный ввод на месте. Подтверждение
    // необходимо только при замене существующего сценария, не при сохранении.
    function submit(analyze) {
        if (!valid || (analyze && !ready)) {
            return
        }
        if (analyze && repeated && !confirm) {
            confirm = true
            return
        }
        const form = {
            title: title.text.trim(),
            taskId: number.text,
            note: prompt,
            voiceRef,
            pace,
            target: chosen?.ref || null,
            reconnect
        }
        if (studio.apply(form, existing, analyze, analyze && confirm)) {
            close()
        }
    }

    // Для ручных песочниц и постоянных стендов подсказка может совпадать
    // с уже объявленной подписью. Не повторяем номер или имя профиля.
    function optionName(option) {
        const code = option.ref.kind === "sandbox" ? "#" + option.ref.id : option.profile
        const present = option.label.includes(option.ref.kind === "sandbox" ? option.ref.id : code)
        const name = present ? option.label : option.label + " · " + code
        const title = option.taskTitle ? name + " · " + option.taskTitle : name
        return option.status === "ready" ? title : title + " · " + labels.filmBlocked
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.lg
        RowLayout {
            id: head
            Layout.fillWidth: true
            spacing: Skin.space.md
            Glyph {
                name: "showcase"
                ink: Skin.colors.accent
                size: Skin.sizes.iconTitle
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: setup.task ? setup.labels.filmTaskTitle
                    : setup.existing ? setup.labels.filmSettings : setup.labels.filmNew
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                maximumLineCount: 2
            }
            DeskButton {
                objectName: "film-setup-close"
                symbol: "close"
                description: setup.labels.close
                flatStyle: true
                onClicked: setup.close()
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
                enabled: !setup.confirm

                RowLayout {
                    visible: !!setup.task
                    spacing: Skin.space.md
                    Glyph {
                        name: "finished"
                        size: Skin.sizes.iconSmall
                        ink: Skin.colors.ok
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: [setup.task?.label, setup.task?.project].filter(Boolean).join("  ·  ")
                        color: Skin.colors.ok
                        wrapMode: Text.Wrap
                    }
                }
                GridLayout {
                    Layout.fillWidth: true
                    columns: setup.narrowForm ? 1 : 2
                    uniformCellWidths: true
                    columnSpacing: Skin.space.xl
                    rowSpacing: Skin.space.lg
                    FilmField {
                        label: setup.labels.filmTitle
                        Search {
                            id: title
                            objectName: "film-title"
                            Layout.fillWidth: true
                            searchIcon: false
                            clearLabel: setup.labels.clear
                            placeholderText: setup.labels.filmTitle
                            maximumLength: 1024
                        }
                    }
                    FilmField {
                        label: setup.textOnly ? setup.labels.filmSource : setup.labels.filmNumber
                        Search {
                            id: number
                            objectName: "film-number"
                            Layout.fillWidth: true
                            searchIcon: false
                            clearLabel: setup.labels.clear
                            readOnly: setup.textOnly
                            placeholderText: setup.textOnly ? setup.labels.filmTextOnly
                                : setup.labels.filmNumberHint
                            inputMethodHints: Qt.ImhDigitsOnly
                            maximumLength: 12
                            validator: RegularExpressionValidator {
                                regularExpression: /[0-9]{0,12}/
                            }
                            onTextChanged: {
                                setup.suggest = false
                                if (setup.suggested) {
                                    setup.targetKey = ""
                                    setup.suggested = false
                                }
                            }
                        }
                    }
                    FilmField {
                        label: setup.labels.filmAudience
                        Choice {
                            objectName: "film-audience"
                            Layout.fillWidth: true
                            label: setup.labels.filmAudience
                            items: plan.audiences
                            value: setup.audience
                            onPicked: id => setup.audience = id
                        }
                    }
                    FilmField {
                        label: setup.labels.filmDuration
                        Choice {
                            objectName: "film-duration"
                            Layout.fillWidth: true
                            label: setup.labels.filmDuration
                            items: setup.lengths
                            value: setup.length
                            onPicked: id => setup.length = id
                        }
                    }
                }
                FilmField {
                    label: setup.labels.filmGoal
                    hint: setup.prompt.length + " / 2000"
                    invalid: setup.prompt.length > 2000
                    MultilineInput {
                        id: goal
                        fieldName: "film-goal"
                        Layout.fillWidth: true
                        Layout.preferredHeight: Skin.sizes.taskEditor - Skin.space.lg
                        label: setup.labels.filmExample
                    }
                }
                FilmField {
                    label: setup.labels.filmEnd
                    Search {
                        id: stop
                        objectName: "film-stop"
                        Layout.fillWidth: true
                        maximumLength: 2000
                        searchIcon: false
                        clearLabel: setup.labels.clear
                        placeholderText: setup.labels.filmStopExample
                    }
                }

                Caption {
                    Layout.fillWidth: true
                    text: setup.labels.filmTarget
                    font.pixelSize: Skin.text.label
                    font.weight: Skin.text.medium
                    color: Skin.colors.soft
                }
                RowLayout {
                    Layout.fillWidth: true
                    Choice {
                        id: target
                        objectName: "film-target"
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        label: setup.labels.filmTarget
                        enabled: !setup.studio.reading
                        items: setup.existing?.ref ? setup.targetOptions
                            : [{id: "", label: setup.labels.filmNoTarget}].concat(setup.targetOptions)
                        value: setup.targetKey
                        displayText: setup.studio.reading ? setup.labels.loading
                            : setup.targetKey && currentIndex >= 0 ? currentText : setup.labels.filmPickTarget
                        onPicked: id => {
                            setup.targetKey = id
                            setup.suggested = false
                            setup.reconnect = false
                            setup.suggest = false
                        }
                    }
                    DeskButton {
                        objectName: "film-target-refresh"
                        symbol: "refresh"
                        flatStyle: true
                        description: setup.labels.reload
                        enabled: !setup.studio.reading && !setup.studio.readingVoices
                        onClicked: {
                            setup.studio.refresh()
                            setup.studio.loadVoices()
                        }
                    }
                    DeskButton {
                        objectName: "film-sandboxes"
                        symbol: "sandboxes"
                        text: setup.narrowForm ? "" : setup.labels.sandboxes
                        description: setup.labels.sandboxes
                        visible: !!setup.sandboxes
                        onClicked: {
                            setup.choosingStand = true
                            setup.close()
                            setup.studio.nav.choose(setup.sandboxes)
                        }
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    text: setup.studio.listFailure || setup.chosen?.reason || setup.chosen?.warning
                        || (!setup.studio.reading && !setup.targets.length ? setup.labels.filmNoTargets : "")
                    visible: !!text
                    color: Skin.colors.pending
                    wrapMode: Text.Wrap
                }
                RowLayout {
                    visible: setup.needsReconnect && setup.chosen?.status === "ready"
                    DeskToggle {
                        label: setup.labels.filmReconnect
                        checked: setup.reconnect
                        onClicked: setup.reconnect = !setup.reconnect
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: setup.labels.filmReconnect
                        wrapMode: Text.Wrap
                    }
                }
                GridLayout {
                    Layout.fillWidth: true
                    columns: setup.narrowForm ? 1 : 2
                    uniformCellWidths: true
                    columnSpacing: Skin.space.xl
                    rowSpacing: Skin.space.lg
                    FilmField {
                        label: setup.labels.filmVoice
                        Choice {
                            objectName: "film-voice"
                            Layout.fillWidth: true
                            label: setup.labels.filmVoice
                            value: setup.voiceRef
                            enabled: !setup.studio.readingVoices
                            items: [{id: "", label: setup.labels.filmServerVoice}].concat(
                                setup.studio.voices.map(item => ({
                                    id: item.id,
                                    label: [item.name, item.engine, item.language].filter(Boolean).join(" · ")
                                })))
                            onPicked: id => {
                                setup.voiceRef = id
                                if (!setup.voice?.pace) {
                                    setup.pace = ""
                                }
                            }
                        }
                    }
                    FilmField {
                        label: setup.labels.filmPace
                        Choice {
                            objectName: "film-pace"
                            Layout.fillWidth: true
                            enabled: !!setup.voice?.pace
                            label: setup.labels.filmPace
                            value: setup.pace
                            items: [
                                {id: "", label: setup.labels.filmDefault},
                                {id: "slowest", label: setup.labels.filmSlowest},
                                {id: "slow", label: setup.labels.filmSlow},
                                {id: "normal", label: setup.labels.filmNormal},
                                {id: "fast", label: setup.labels.filmFast},
                                {id: "fastest", label: setup.labels.filmFastest}
                            ]
                            onPicked: id => setup.pace = id
                        }
                    }
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !!text
                    text: setup.studio.voiceFailure || (setup.voice?.cloud ? setup.labels.filmCloud : "")
                    wrapMode: Text.Wrap
                    color: Skin.colors.pending
                }
                Caption {
                    Layout.fillWidth: true
                    visible: setup.studio.demo
                    text: setup.labels.filmDemo
                    wrapMode: Text.Wrap
                    color: Skin.colors.muted
                }
            }
        }
        ColumnLayout {
            id: footer
            Layout.fillWidth: true
            spacing: Skin.space.md
            // Перенос строк зависит только от ширины листа. Высоту листа
            // считаем уже по готовому тексту, независимо от размеров подвала.
            Item {
                Layout.fillWidth: true
                implicitHeight: privacy.implicitHeight
                visible: !setup.studio.demo && setup.prompt.length <= 2000

                Caption {
                    id: privacy
                    objectName: "film-privacy"
                    width: setup.availableWidth
                    text: setup.labels.filmPrivacy
                    font.pixelSize: setup.narrowForm ? Skin.text.caption : Skin.text.body
                    color: Skin.colors.soft
                    wrapMode: Text.Wrap
                }
            }
            Separator {
                Layout.fillWidth: true
            }
            Caption {
                visible: setup.confirm || setup.prompt.length > 2000
                Layout.fillWidth: true
                text: setup.confirm ? setup.labels.filmConfirmReplace : setup.labels.filmNoteTooLong
                color: Skin.colors.pending
                wrapMode: Text.Wrap
            }
            RowLayout {
                Layout.fillWidth: true
                spacing: Skin.space.sm
                DeskButton {
                    objectName: "film-draft"
                    visible: !setup.confirm
                    enabled: setup.valid
                    symbol: "save"
                    text: setup.narrowForm ? "" : description
                    description: setup.existing ? setup.labels.filmSaveScene : setup.labels.filmSave
                    onClicked: setup.submit(false)
                }
                Item { Layout.fillWidth: true }
                DeskButton {
                    visible: setup.confirm || !setup.narrowForm
                    text: setup.labels.cancel
                    flatStyle: true
                    onClicked: {
                        if (setup.confirm) {
                            setup.confirm = false
                        } else {
                            setup.close()
                        }
                    }
                }
                DeskButton {
                    objectName: "film-prepare"
                    Layout.minimumWidth: 0
                    symbol: "spark"
                    primary: true
                    enabled: setup.ready
                    text: setup.confirm ? setup.labels.filmReplace : setup.labels.filmPrepare
                    onClicked: setup.submit(true)
                }
            }
        }
    }
}
