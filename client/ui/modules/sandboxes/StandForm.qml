pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: prompt
    objectName: "sandbox-form"
    required property var pane
    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property var view: pane.view
    property string mode: "up"
    property var target: null
    property var action: null
    property string profile: ""
    property bool force: false
    property var values: ({})
    property string failure: ""
    readonly property bool raising: mode === "up"
    readonly property bool removing: mode === "down"
    readonly property bool choosing: raising || (removing && !target?.profile)
    readonly property var profiles: raising ? view.allowed : view.removable
    readonly property var choices: [view.option("", labels.sandboxChoose)]
        .concat(profiles.map(p => view.choice(p)))
    readonly property string task: raising ? number.text.trim() : target?.task || ""
    readonly property bool invalid: raising && !!task && !/^[1-9][0-9]{0,18}$/.test(task)
    readonly property bool taken: raising && !!task && view.stands.some(r => r.task === task)
    readonly property var range: session.data?.manualRange
    readonly property string autoHint: !range ? "" : labels.sandboxRange
        .replace("{from}", range.from).replace("{to}", range.to)
    readonly property bool changed: !raising && !!target && !session.entries.some(e =>
        e.task === target.task && e.profile === target.profile && e.revision === target.entry.revision)
    readonly property bool valid: session.writable && !changed && !!profile && !invalid && !taken
        && failure !== "sandboxUncertain" && failure !== "sandboxChanged"
        && (!choosing || profiles.some(p => p.id === profile))
        && (action?.args || []).every(field => accepts(field, values[field.key]))
    readonly property string heading: raising ? labels.sandboxRaise : removing
        ? (force ? labels.sandboxForceTitle : labels.sandboxRemove) : action?.label || ""
    readonly property string description: raising ? labels.sandboxCreateHint
        : removing ? (force ? labels.sandboxForceHint : labels.sandboxKeepHint) : action?.description || ""

    targetWidth: Skin.sizes.sandboxModal
    targetHeight: Math.min(Skin.sizes.sandboxModal, fields.implicitHeight
        + header.implicitHeight + footer.implicitHeight + Skin.space.gutter * 3)
    closePolicy: session.pending ? Popup.NoAutoClose : Popup.CloseOnEscape

    /**
     * Каждая операция запоминает карточку, которую видел человек. Обновление
     * списка не должно без его участия менять цель открытого подтверждения.
     */
    function prepare(kind, row, command, destructive) {
        failure = ""
        number.clear()
        values = {}
        target = row
        action = command
        mode = kind
        force = destructive
        profile = row?.profile || ""
        if (raising) {
            const preferred = view.project || view.current?.profile
            const match = profiles.find(p => p.id === preferred)
            profile = match?.id || (profiles.length === 1 ? profiles[0].id : "")
        }
        scroll.contentY = 0
        open()
    }

    function raise() {
        prepare("up", null, null, false)
    }

    function run(row, command) {
        prepare("run", row, command, false)
    }

    function removeStand(row, destructive) {
        prepare("down", row, null, destructive)
    }

    /**
     * Строку и целое число сверяем до подтверждения. Сервер повторяет
     * проверку по актуальному объявлению профиля при запуске.
     */
    function accepts(field, raw) {
        const value = typeof raw === "string" ? raw.trim() : ""
        if (!value) {
            return !field.required
        }
        return field.type === "number" ? /^(?:0|[1-9][0-9]{0,17})$/.test(value)
            : value.length <= 200 && !/[\u0000-\u001f\u007f-\u009f]/.test(value)
    }

    /**
     * Передаём значения полей строками, включая номер вне точности JavaScript.
     * Выбор режима удаления не запоминается для следующего подтверждения.
     */
    function send() {
        if (!valid) {
            return
        }
        failure = ""
        session.submit({
            kind: mode,
            task: task,
            profile: profile,
            action: action?.id || "",
            args: values,
            revision: target?.entry.revision || "",
            force: force
        })
    }

    onClosed: {
        action = null
        target = null
        values = {}
        force = false
        number.clear()
    }
    Connections {
        target: prompt.session
        function onFinished(reply) {
            if (prompt.visible && reply.error) {
                prompt.failure = reply.error === "rejected" ? "sandboxRejected" : reply.error
                scroll.contentY = 0
            }
        }
    }

    component Paragraph: Caption {
        Layout.fillWidth: true
        visible: !!text
        color: Skin.colors.soft
        wrapMode: Text.Wrap
        elide: Text.ElideNone
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.xl
        RowLayout {
            id: header
            Layout.fillWidth: true
            spacing: Skin.space.lg
            Glyph {
                name: prompt.raising ? "sandboxes" : prompt.removing ? "archive" : "play"
                size: Skin.sizes.iconTitle
                ink: prompt.removing ? Skin.colors.warn : Skin.colors.accent
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: prompt.heading
                font.pixelSize: prompt.narrow ? Skin.text.title : Skin.text.pageTitle
                font.weight: Skin.text.bold
                wrapMode: Text.Wrap
                maximumLineCount: 2
            }
            DeskButton {
                objectName: "sandbox-cancel-top"
                symbol: "close"
                flatStyle: true
                description: prompt.labels.close
                enabled: !prompt.session.pending
                onClicked: prompt.close()
            }
        }

        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            boundsBehavior: Flickable.StopAtBounds
            clip: true
            contentHeight: fields.implicitHeight
            contentWidth: width
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: fields
                width: parent.width - Skin.space.md
                spacing: Skin.space.lg
                enabled: !prompt.session.pending
                Paragraph {
                    objectName: "sandbox-form-error"
                    text: prompt.changed ? prompt.labels.sandboxChanged
                        : prompt.failure ? prompt.labels[prompt.failure] || prompt.labels.invalid
                        : prompt.session.failure ? prompt.labels.sandboxStale : ""
                    color: Skin.colors.warn
                }
                Paragraph {
                    visible: !!prompt.target
                    text: "#" + prompt.task + "   " + (prompt.target?.title || "") + "   ·   "
                        + (prompt.target?.project || "")
                    color: Skin.colors.ink
                    font.weight: Skin.text.strong
                }
                Paragraph {
                    text: prompt.description
                    color: prompt.force ? Skin.colors.warn : Skin.colors.soft
                }
                Paragraph {
                    text: prompt.action?.confirm || ""
                    color: Skin.colors.pending
                }
                Paragraph {
                    visible: prompt.removing && prompt.choosing
                    text: prompt.labels.sandboxOwnerHint
                    color: Skin.colors.pending
                }
                ColumnLayout {
                    visible: prompt.choosing
                    Layout.fillWidth: true
                    spacing: Skin.space.sm
                    Paragraph {
                        text: prompt.labels.sandboxProfile
                        color: Skin.colors.ink
                        font.weight: Skin.text.strong
                    }
                    Choice {
                        objectName: "sandbox-form-profile"
                        Layout.fillWidth: true
                        items: prompt.choices
                        label: prompt.labels.sandboxProfile
                        value: prompt.profile
                        onPicked: id => prompt.profile = id
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    visible: prompt.raising
                    spacing: Skin.space.sm
                    Paragraph {
                        text: prompt.labels.sandboxNumber
                        color: Skin.colors.ink
                        font.weight: Skin.text.strong
                    }
                    Search {
                        id: number
                        objectName: "sandbox-number"
                        Layout.fillWidth: true
                        clearLabel: prompt.labels.clear
                        placeholderText: prompt.labels.sandboxAuto
                        inputMethodHints: Qt.ImhDigitsOnly
                        invalid: prompt.invalid || prompt.taken
                        searchIcon: false
                    }
                    Paragraph {
                        text: prompt.invalid ? prompt.labels.sandboxNumberError
                            : prompt.taken ? prompt.labels.sandboxExists : prompt.autoHint
                        color: number.invalid ? Skin.colors.warn : Skin.colors.muted
                        font.pixelSize: Skin.text.caption
                    }
                }
                Repeater {
                    model: prompt.action?.args || []
                    delegate: ColumnLayout {
                        id: argument
                        required property var modelData
                        Layout.fillWidth: true
                        spacing: Skin.space.sm
                        Paragraph {
                            text: argument.modelData.label + (argument.modelData.required ? " *" : "")
                            color: Skin.colors.ink
                            font.weight: Skin.text.strong
                        }
                        Search {
                            id: field
                            objectName: "sandbox-argument-" + argument.modelData.key
                            Layout.fillWidth: true
                            placeholderText: argument.modelData.hint || argument.modelData.label
                            searchIcon: false
                            clearLabel: prompt.labels.clear
                            inputMethodHints: argument.modelData.type === "number"
                                ? Qt.ImhDigitsOnly : Qt.ImhNone
                            invalid: !!text && !prompt.accepts(argument.modelData, text)
                            onTextChanged: {
                                const next = Object.assign({}, prompt.values)
                                next[argument.modelData.key] = text
                                prompt.values = next
                            }
                        }
                        Paragraph {
                            visible: field.invalid
                            text: argument.modelData.type === "number"
                                ? prompt.labels.sandboxArgNumber : prompt.labels.sandboxArgText
                            color: Skin.colors.warn
                            font.pixelSize: Skin.text.caption
                        }
                    }
                }
                Paragraph {
                    visible: !prompt.pane.desk.localMode
                    text: prompt.labels.sandboxDemo
                    font.pixelSize: Skin.text.caption
                    color: Skin.colors.muted
                }
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        RowLayout {
            id: footer
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "sandbox-cancel"
                text: prompt.labels.cancel
                enabled: !prompt.session.pending
                onClicked: prompt.close()
            }
            DeskButton {
                objectName: "sandbox-confirm"
                Layout.maximumWidth: prompt.availableWidth - Skin.sizes.narrowField
                text: prompt.session.pending ? prompt.labels.loading
                    : prompt.removing ? prompt.labels.sandboxRemove
                    : prompt.raising ? prompt.labels.sandboxRaise : prompt.labels.sandboxStart
                symbol: prompt.removing ? "archive" : "play"
                primary: !prompt.removing
                ink: prompt.removing ? Skin.colors.warn : Skin.colors.accentInk
                enabled: prompt.valid
                onClicked: prompt.send()
            }
        }
    }
}
