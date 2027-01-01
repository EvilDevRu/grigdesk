pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: composer

    required property SoundSession studio
    required property bool scrollPage

    readonly property var labels: studio.labels
    readonly property bool compact: width < Skin.limits.soundFields
    readonly property bool snug: scrollPage || height < Skin.limits.soundShort
    readonly property bool stress: studio.speech && !studio.viaChat && !!studio.profile?.stress
        && studio.language === "ru"
    readonly property bool experimental: stress && !!studio.profile?.experimental
    readonly property string title: studio.speech ? labels.soundText : studio.tab === "effect"
        ? labels.soundEffectText : labels.soundMusicText
    readonly property string hint: studio.speech
        ? (compact ? labels.soundSpeechShort : labels.soundSpeechHint)
        : studio.tab === "effect" ? (compact ? labels.soundEffectShort : labels.soundEffectHint)
        : compact ? labels.soundMusicShort : labels.soundMusicHint
    readonly property string direction: studio.speech ? labels.soundRead : labels.soundDirection
    readonly property string instructionHint: studio.speech
        ? (compact ? labels.soundReadShort : labels.soundReadHint)
        : compact ? labels.soundDirectionShort : labels.soundDirectionHint

    objectName: "sound-composer"
    spacing: compact || snug ? Skin.space.lg : Skin.space.xl

    // Ставим плюс только перед гласной под курсором или сразу слева от него.
    // Повторное нажатие снимает знак и сохраняет все остальные символы реплики.
    function markStress() {
        const field = script.editor
        let pos = field.selectionStart
        const vowel = /[аеёиоуыэюя]/i
        if (!vowel.test(field.text.charAt(pos)) && pos > 0 && field.selectionStart === field.selectionEnd) {
            --pos
        }
        if (!vowel.test(field.text.charAt(pos))) {
            studio.problem = labels.soundSelectVowel
            return
        }
        studio.problem = ""
        if (field.text.charAt(pos - 1) === "+") {
            field.remove(pos - 1, pos)
            field.cursorPosition = pos - 1
        } else {
            field.insert(pos, "+")
            field.cursorPosition = pos + 1
        }
        script.focusEditor()
    }

    // После раскрытия нужны новые размеры формы. Показываем начало
    // параметров даже в низком окне с открытой экранной клавиатурой.
    function showOptions() {
        form.ensurePolished()
        scroll.contentY = options.folded ? 0
            : Math.max(0, Math.min(options.y, scroll.contentHeight - scroll.height))
    }

    Flickable {
        id: scroll

        objectName: "sound-form"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        Layout.preferredHeight: composer.scrollPage ? form.implicitHeight : Skin.sizes.soundText
        contentWidth: width
        contentHeight: form.height
        interactive: contentHeight > height
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        ScrollBar.vertical: ScrollBar {}

        Connections {
            target: composer.studio

            function onDraftChanged() {
                scroll.contentY = 0
            }
        }

        ColumnLayout {
            id: form

            width: scroll.width - (implicitHeight > scroll.height ? Skin.space.md : 0)
            height: Math.max(implicitHeight, scroll.height)
            spacing: Skin.space.md

            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: composer.title
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
            }

            FieldSurface {
                Layout.fillWidth: true
                Layout.fillHeight: true
                Layout.minimumWidth: 0
                Layout.preferredHeight: Math.max(Skin.sizes.soundText - (composer.snug ? Skin.space.xxl : 0),
                    Skin.sizes.field * 2 + tools.implicitHeight + 5 * Skin.space.xs)
                radius: Skin.radius.composer
                color: Skin.colors.side
                focused: script.editor.activeFocus
                invalid: script.text.length > composer.studio.limit

                ColumnLayout {
                    anchors.fill: parent
                    anchors.margins: Skin.space.xs
                    spacing: Skin.space.xs

                    MultilineInput {
                        id: script

                        Layout.fillWidth: true
                        Layout.fillHeight: true
                        Layout.minimumWidth: 0
                        Layout.minimumHeight: Skin.sizes.field * 2
                        fieldName: "sound-text"
                        label: composer.hint
                        background: Item {}
                        editor.font.pixelSize: Skin.text.panelTitle
                        text: composer.studio.draft.text
                        onTextChanged: composer.studio.draft.text = text
                    }
                    Separator {
                        Layout.fillWidth: true
                        Layout.leftMargin: Skin.space.lg
                        Layout.rightMargin: Skin.space.lg
                        visible: composer.stress
                    }

                    GridLayout {
                        id: tools

                        Layout.fillWidth: true
                        Layout.leftMargin: Skin.space.xs
                        Layout.rightMargin: Skin.space.lg
                        Layout.bottomMargin: Skin.space.xs
                        columns: 3
                        columnSpacing: Skin.space.md
                        rowSpacing: Skin.space.xs

                        DeskButton {
                            objectName: "sound-stress"
                            Layout.row: 0
                            Layout.column: 0
                            visible: composer.stress
                            text: composer.labels.soundStress
                            description: composer.labels.soundSelectVowel
                            symbol: "edit"
                            flatStyle: true
                            ink: Skin.colors.accent
                            focusPolicy: Qt.NoFocus
                            onClicked: composer.markStress()
                        }
                        Item {
                            Layout.row: 0
                            Layout.column: 1
                            Layout.fillWidth: true
                            visible: composer.compact || !composer.experimental
                        }
                        Caption {
                            objectName: "sound-stress-hint"
                            Layout.row: composer.compact ? 1 : 0
                            Layout.column: composer.compact ? 0 : 1
                            Layout.columnSpan: composer.compact ? 3 : 1
                            Layout.leftMargin: composer.compact ? Skin.space.md : 0
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            visible: composer.experimental
                            wrapMode: Text.Wrap
                            elide: Text.ElideNone
                            text: composer.labels.soundExperimental
                            color: Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                        }
                        Caption {
                            objectName: "sound-counter"
                            Layout.row: 0
                            Layout.column: 2
                            text: script.text.length + " / " + composer.studio.limit
                            color: script.text.length > composer.studio.limit
                                ? Skin.colors.warn : Skin.colors.muted
                            font.pixelSize: Skin.text.caption
                        }
                    }
                }
            }

            RowLayout {
                Layout.fillWidth: true
                Layout.topMargin: composer.snug ? 0 : composer.compact ? Skin.space.xs : Skin.space.lg
                visible: composer.studio.instructions

                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    text: composer.direction
                    font.weight: Skin.text.strong
                    font.pixelSize: Skin.text.label
                }
                Caption {
                    color: instructions.text.length > 1200 ? Skin.colors.warn : Skin.colors.muted
                    text: instructions.text ? instructions.text.length + " / 1200"
                        : composer.labels.soundOptional
                    font.pixelSize: Skin.text.caption
                }
            }
            MultilineInput {
                id: instructions

                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.preferredHeight: Skin.sizes.soundDirection - (composer.snug ? Skin.space.xxl : 0)
                fieldName: "sound-instruction"
                visible: composer.studio.instructions
                label: composer.instructionHint
                text: composer.studio.draft.instruction
                onTextChanged: composer.studio.draft.instruction = text
                editor.font.pixelSize: Skin.text.label
                background: FieldSurface {
                    focused: instructions.editor.activeFocus
                    invalid: instructions.text.length > 1200
                    radius: Skin.radius.composer
                    color: Skin.colors.side
                }
            }

            SoundOptions {
                id: options

                Layout.fillWidth: true
                Layout.minimumWidth: 0
                Layout.topMargin: composer.compact || composer.snug ? Skin.space.xs : Skin.space.lg
                studio: composer.studio
                single: composer.compact
                snug: composer.snug
                collapsible: composer.compact || composer.scrollPage
                    || composer.height < Skin.limits.shortSheet + (Skin.touch ? Skin.sizes.button : 0)
                onToggled: Qt.callLater(composer.showOptions)
                // После появления полосы прокрутки подсказка может занять ещё
                // одну строку. Уточняем положение по окончательной высоте панели.
                onImplicitHeightChanged: {
                    if (foldable && expanded) {
                        Qt.callLater(composer.showOptions)
                    }
                }
            }
        }
    }

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md

        DeskButton {
            objectName: "sound-copy"
            Layout.preferredHeight: Skin.sizes.soundAction
            Layout.preferredWidth: Skin.sizes.soundAction
            visible: !options.direct
            enabled: composer.studio.valid
            symbol: "copy"
            description: composer.labels.soundCopy
            onClicked: {
                composer.studio.readers.soundWrite.copy(composer.studio.prompt())
                composer.studio.notice = composer.labels.copied
            }
        }
        DeskButton {
            objectName: "sound-create"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredHeight: Skin.sizes.soundAction
            primary: true
            cornerRadius: Skin.radius.composer
            symbol: options.direct ? "sound" : "chat"
            labelWeight: Skin.text.strong
            font.pixelSize: Skin.text.label
            text: composer.studio.pending?.kind === "speak" ? composer.labels.soundSpeaking
                : options.direct ? composer.labels.soundCreate
                : composer.compact ? composer.labels.soundDraftShort : composer.labels.soundDraft
            description: options.direct ? text : composer.labels.soundDraft
            enabled: composer.studio.ready && !options.searching
            onClicked: composer.studio.create()
        }
    }
}
