pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: panel

    required property SoundSession studio
    required property bool single
    required property bool snug
    required property bool collapsible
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
    readonly property string query: many ? search.text.trim().toLowerCase() : ""
    readonly property bool searching: !!query
    readonly property var options: !searching ? studio.voices : studio.voices.filter(item =>
        item.label.toLowerCase().includes(query) || item.id.toLowerCase().includes(query))
    readonly property string voiceCount: (searching ? options.length + " / " : "") + studio.voices.length
    readonly property string trialHint: direct && studio.voices.some(item =>
        item.trial && (!folded || item.id === studio.voice))
        ? labels.soundTrialHint.replace("{mark}", studio.trialMark) : ""
    readonly property int inset: single || snug ? Skin.space.lg : Skin.space.xxl
    readonly property bool foldable: collapsible && direct && !problem && !studio.loadingVoices
    readonly property bool folded: foldable && !expanded
    readonly property string heading: !studio.speech ? labels.soundChatService
        : direct ? labels.soundVoiceSettings : labels.soundRequestSettings
    property bool expanded: false

    signal toggled()

    objectName: "sound-options"
    implicitHeight: body.implicitHeight + 2 * inset
    radius: Skin.radius.composer
    color: Skin.colors.side
    border.width: Skin.sizes.border
    border.color: Skin.colors.line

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

    component Setting: ColumnLayout {
        required property string heading

        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.alignment: Qt.AlignTop
        spacing: Skin.space.sm

        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: parent.heading
            font.pixelSize: Skin.text.body
            font.weight: Skin.text.medium
            color: Skin.colors.soft
        }
    }

    ColumnLayout {
        id: body

        anchors.fill: parent
        anchors.margins: panel.inset
        spacing: panel.snug ? Skin.space.md : Skin.space.lg

        Item {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            implicitHeight: Math.max(header.implicitHeight, panel.foldable ? Skin.sizes.button : 0)

            DeskButton {
                objectName: "sound-options-toggle"
                anchors.fill: parent
                visible: panel.foldable
                description: panel.heading
                flatStyle: true
                onClicked: {
                    panel.expanded = !panel.expanded
                    fields.ensurePolished()
                    body.ensurePolished()
                    panel.toggled()
                }
            }
            ColumnLayout {
                id: header

                anchors.fill: parent
                spacing: Skin.space.xs

                RowLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.md

                    Glyph {
                        name: "options"
                        ink: Skin.colors.accent
                    }
                    Caption {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        text: panel.folded ? speaker.currentText : panel.heading
                        font.pixelSize: Skin.text.compactTitle
                        font.weight: Skin.text.strong
                        wrapMode: Text.Wrap
                        maximumLineCount: 2
                    }
                    Badge {
                        objectName: "sound-tariff"
                        visible: !!panel.studio.engine || !panel.direct
                        labelText: panel.tariff
                        tone: !panel.direct ? Skin.colors.accent : panel.studio.engine === "qwen-studio"
                            ? Skin.colors.pending : Skin.colors.ok
                    }
                    Glyph {
                        visible: panel.foldable
                        name: "arrow"
                        rotation: panel.expanded ? 180 : 0
                    }
                }

                Caption {
                    objectName: "sound-options-summary"
                    visible: panel.folded
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: Skin.colors.soft
                    font.pixelSize: Skin.text.caption
                    text: [service.currentText, localeChoice.currentText,
                        panel.studio.profile?.pace ? speed.currentText : ""].filter(Boolean).join(" · ")
                    wrapMode: Text.Wrap
                }
            }
        }

        GridLayout {
            id: fields

            visible: !panel.folded
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            columns: panel.single ? 1 : 2
            columnSpacing: Skin.space.xl
            rowSpacing: panel.snug ? Skin.space.md : Skin.space.lg
            uniformCellWidths: true

            Setting {
                visible: panel.studio.speech
                heading: panel.labels.soundService
                Layout.columnSpan: panel.studio.languages.length ? 1 : fields.columns

                Choice {
                    id: service

                    objectName: "sound-service"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    label: panel.labels.soundService
                    value: panel.studio.engine
                    displayText: currentIndex < 0 ? panel.labels.loading : currentText
                    items: panel.studio.services
                    onPicked: id => {
                        search.clear()
                        panel.studio.chooseEngine(id)
                    }
                }
            }

            Setting {
                visible: panel.studio.speech && !!panel.studio.languages.length
                heading: panel.labels.language

                Choice {
                    id: localeChoice

                    objectName: "sound-language"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    label: panel.labels.language
                    value: panel.studio.language
                    items: panel.studio.languages
                    onPicked: id => {
                        search.clear()
                        panel.studio.chooseLanguage(id)
                    }
                }
            }

            Setting {
                visible: panel.direct && !!panel.studio.profile?.ready
                heading: panel.labels.filmVoice + (panel.many ? " · " + panel.voiceCount : "")
                Layout.columnSpan: panel.studio.profile?.pace ? 1 : fields.columns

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
                    id: speaker

                    objectName: "sound-voice"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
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
            }

            Setting {
                visible: panel.direct && !!panel.studio.profile?.pace
                heading: panel.labels.filmPace

                Choice {
                    id: speed

                    objectName: "sound-pace"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    label: panel.labels.filmPace
                    items: panel.studio.paces
                    value: panel.studio.draft.pace
                    onPicked: id => panel.studio.draft.pace = id
                }
            }

            Setting {
                visible: !panel.direct && !!panel.studio.models.length
                heading: panel.labels.soundModel
                Layout.columnSpan: panel.studio.speech ? fields.columns : 1

                Choice {
                    objectName: "sound-model"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    label: panel.labels.soundModel
                    items: panel.studio.models
                    value: panel.studio.draftModel
                    onPicked: id => panel.studio.model = id
                }
            }

            Setting {
                visible: !panel.studio.speech
                heading: panel.labels.filmDuration
                Layout.columnSpan: panel.studio.models.length ? 1 : fields.columns

                Choice {
                    objectName: "sound-duration"
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    label: panel.labels.filmDuration
                    items: panel.lengths
                    value: panel.studio.draft.length
                    onPicked: id => panel.studio.draft.length = id
                }
            }
        }

        Caption {
            objectName: "sound-service-status"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: !!text
            wrapMode: Text.Wrap
            text: panel.problem || (!panel.direct ? panel.labels.soundChatHint
                : panel.studio.loadingVoices ? panel.labels.loading : panel.trialHint)
            font.pixelSize: Skin.text.body
            color: panel.problem ? Skin.colors.pending : Skin.colors.muted
        }
    }
}
