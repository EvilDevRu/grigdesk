pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

GridLayout {
    id: composer
    required property SoundSession studio
    readonly property var labels: studio.labels
    readonly property bool compact: width < Skin.limits.split
    readonly property bool stress: studio.speech && !studio.viaChat && !!studio.profile?.stress
        && studio.language === "ru"
    readonly property string title: studio.speech ? labels.soundText : studio.tab === "effect"
        ? labels.soundEffectText : labels.soundMusicText
    readonly property string hint: studio.speech ? labels.soundSpeechHint : studio.tab === "effect"
        ? labels.soundEffectHint : labels.soundMusicHint
    readonly property string direction: studio.speech ? labels.soundRead : labels.soundDirection

    columns: compact ? 1 : 2
    columnSpacing: Skin.space.gutter
    rowSpacing: Skin.space.lg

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

    ColumnLayout {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        Layout.preferredWidth: Skin.sizes.editorMin
        spacing: Skin.space.md

        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.sm
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: composer.title
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
            }
            Choice {
                objectName: "sound-language"
                visible: composer.studio.speech && !!items.length
                Layout.preferredWidth: Skin.sizes.narrowField
                Layout.minimumWidth: 0
                label: composer.labels.language
                flatStyle: true
                value: composer.studio.language
                items: composer.studio.languages
                onPicked: id => composer.studio.chooseLanguage(id)
            }
        }

        MultilineInput {
            id: script
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.preferredHeight: Skin.sizes.row * 2
            Layout.minimumHeight: Skin.sizes.field * 2
            fieldName: "sound-text"
            label: composer.hint
            editor.font.pixelSize: Skin.text.title
            editor.selectByMouse: true
            text: composer.studio.draft.text
            onTextChanged: composer.studio.draft.text = text
        }

        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            DeskButton {
                objectName: "sound-stress"
                visible: composer.stress
                text: composer.labels.soundStress
                description: composer.labels.soundSelectVowel
                flatStyle: true
                ink: Skin.colors.accent
                focusPolicy: Qt.NoFocus
                onClicked: composer.markStress()
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                wrapMode: Text.Wrap
                elide: Text.ElideNone
                text: composer.stress && composer.studio.profile?.experimental
                    ? composer.labels.soundExperimental : ""
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
            Caption {
                text: script.text.length + " / " + composer.studio.limit
                color: script.text.length > composer.studio.limit ? Skin.colors.warn : Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
        }

        RowLayout {
            Layout.fillWidth: true
            visible: composer.studio.instructions
            Caption {
                Layout.fillWidth: true
                text: composer.direction
                font.weight: Skin.text.strong
                font.pixelSize: Skin.text.label
            }
            Caption {
                visible: instructions.text.length > 1000
                color: instructions.text.length > 1200 ? Skin.colors.warn : Skin.colors.muted
                text: instructions.text.length + " / 1200"
                font.pixelSize: Skin.text.caption
            }
        }
        MultilineInput {
            id: instructions
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredHeight: Skin.sizes.field * 2
            fieldName: "sound-instruction"
            visible: composer.studio.instructions
            label: composer.studio.speech ? composer.labels.soundReadHint : composer.labels.soundDirectionHint
            text: composer.studio.draft.instruction
            onTextChanged: composer.studio.draft.instruction = text
        }
    }

    SoundOptions {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumWidth: 0
        Layout.preferredWidth: Skin.sizes.agentWidth
        Layout.maximumWidth: composer.compact ? Infinity : Skin.sizes.agentWidth
        studio: composer.studio
    }
}
