pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: panel
    required property SoundSession studio
    readonly property var labels: studio.labels
    readonly property bool direct: !studio.viaChat
    readonly property string tariff: !direct ? labels.soundViaChat
        : studio.engine === "qwen-token" ? labels.soundPlan
        : studio.engine === "qwen-studio" ? labels.soundApi : labels.soundLocal
    readonly property string problem: direct ? voiceProblem()
        : !studio.models.length ? labels.soundNoModel : ""
    readonly property var lengths: (studio.tab === "effect" ? [1, 2, 3, 5, 10] : [10, 15, 20, 30, 60])
        .map(n => ({id: String(n), label: labels.filmSeconds.replace("{seconds}", n)}))
    readonly property bool many: direct && studio.voices.length > 12
    readonly property var options: studio.voices.filter(item => !many || !search.text.trim()
        || item.label.toLowerCase().includes(search.text.trim().toLowerCase())
        || item.id.toLowerCase().includes(search.text.trim().toLowerCase()))
    spacing: Skin.space.md

    // Причина недоступности принадлежит выбранному сервису. Не отправляем
    // реплику через другой тариф, даже если его каталог уже готов.
    function voiceProblem() {
        if (studio.loadingVoices) {
            return ""
        }
        if (!studio.profile) {
            return studio.catalogError || labels.soundNoPackage
        }
        if (!studio.profile.ready) {
            if (studio.engine === "qwen-token") {
                return labels.soundTokenMissing
            }
            return studio.engine === "qwen-studio" ? labels.soundApiMissing : labels.soundLocalMissing
        }
        return studio.voices.some(item => item.id === studio.voice) ? "" : labels.soundVoiceMissing
    }

    component Heading: Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        font.pixelSize: Skin.text.label
        font.weight: Skin.text.strong
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.button
        Heading {
            text: panel.labels.soundService
        }
        Caption {
            text: panel.studio.engine || !panel.direct ? panel.tariff : ""
            color: panel.studio.engine === "qwen-studio" && panel.direct
                ? Skin.colors.pending : Skin.colors.ok
            font.pixelSize: Skin.text.caption
        }
    }
    Choice {
        objectName: "sound-service"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        label: panel.labels.soundService
        value: panel.direct ? panel.studio.engine : "chat"
        displayText: currentIndex < 0 ? panel.labels.loading : currentText
        enabled: panel.studio.speech
        items: panel.studio.services
        onPicked: id => panel.studio.chooseEngine(id)
    }
    Heading {
        visible: panel.direct && !!panel.studio.profile?.ready
        Layout.topMargin: Skin.space.sm
        text: panel.labels.filmVoice
    }
    Search {
        id: search
        objectName: "sound-voice-filter"
        visible: panel.many
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        clearLabel: panel.labels.clear
        placeholderText: panel.labels.soundFindVoice
        onVisibleChanged: clear()
    }
    Choice {
        objectName: "sound-voice"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: panel.direct && !!panel.studio.profile?.ready
        enabled: !!items.length
        label: panel.labels.filmVoice
        items: panel.options
        value: panel.studio.voice
        displayText: !items.length ? panel.labels.soundNoVoice
            : currentIndex >= 0 ? currentText : panel.labels.soundChooseVoice
        onPicked: id => {
            panel.studio.voice = id
            search.clear()
        }
    }
    Heading {
        Layout.topMargin: Skin.space.sm
        visible: panel.direct && !!panel.studio.profile?.pace
        text: panel.labels.filmPace
    }
    Choice {
        objectName: "sound-pace"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: panel.direct && !!panel.studio.profile?.pace
        label: panel.labels.filmPace
        items: panel.studio.paces
        value: panel.studio.draft.pace
        onPicked: id => panel.studio.draft.pace = id
    }
    Heading {
        visible: !panel.direct && !!panel.studio.models.length
        text: panel.labels.soundModel
    }
    Choice {
        objectName: "sound-model"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: !panel.direct && !!items.length
        label: panel.labels.soundModel
        items: panel.studio.models
        value: panel.studio.draftModel
        onPicked: id => panel.studio.model = id
    }
    Heading {
        visible: !panel.studio.speech
        text: panel.labels.filmDuration
    }
    Choice {
        objectName: "sound-duration"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: !panel.studio.speech
        label: panel.labels.filmDuration
        items: panel.lengths
        value: panel.studio.draft.length
        onPicked: id => panel.studio.draft.length = id
    }

    Item {
        Layout.fillHeight: true
        Layout.minimumHeight: Skin.space.xs
    }
    Caption {
        objectName: "sound-service-status"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        visible: !!text
        wrapMode: Text.Wrap
        text: panel.problem || (!panel.direct ? panel.labels.soundChatHint
            : panel.studio.loadingVoices ? panel.labels.loading : "")
        font.pixelSize: Skin.text.caption
        color: panel.problem ? Skin.colors.pending : Skin.colors.muted
    }
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        DeskButton {
            objectName: "sound-copy"
            visible: !panel.direct
            enabled: panel.studio.valid
            symbol: "copy"
            description: panel.labels.soundCopy
            onClicked: {
                panel.studio.readers.soundWrite.copy(panel.studio.prompt())
                panel.studio.notice = panel.labels.copied
            }
        }
        DeskButton {
            objectName: "sound-create"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.preferredHeight: Skin.sizes.navigation
            primary: true
            symbol: panel.direct ? "sound" : "chat"
            text: panel.studio.pending?.kind === "speak" ? panel.labels.soundSpeaking
                : panel.direct ? panel.labels.soundCreate : panel.labels.soundDraft
            enabled: panel.studio.ready && (!panel.many || !search.text.trim())
            onClicked: panel.studio.create()
        }
    }
}
