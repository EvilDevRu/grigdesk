pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: inspector
    required property ShowcaseSession studio
    required property bool compact
    required property bool overview
    readonly property var labels: studio.labels
    readonly property var movie: studio.project
    readonly property var scene: studio.scene
    readonly property var scope: studio.target?.scope
    readonly property var source: movie?.source
    readonly property string problem: (scene?.checks || [])
        .filter(check => ["blocked", "warning"].includes(check.status))
        .map(check => check.reason).filter(Boolean).join("\n")
    signal switchView(bool showMovie)

    color: Skin.colors.side
    radius: Skin.radius.lg
    clip: true

    AudioPreview {
        id: preview
        reader: inspector.studio.readers.sceneAudio
        multimedia: inspector.studio.nav.desk.multimedia
        project: inspector.movie?.id || ""
    }
    onSceneChanged: preview?.reset()
    onVisibleChanged: {
        if (!visible) {
            preview?.reset()
        }
    }

    component Fact: ColumnLayout {
        id: fact
        required property string label
        required property string value
        property color tone: Skin.colors.ink

        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.sm
        visible: !!value

        Caption {
            Layout.fillWidth: true
            text: fact.label
            font.pixelSize: Skin.text.caption
            font.weight: Skin.text.medium
            color: Skin.colors.muted
        }
        Caption {
            Layout.fillWidth: true
            text: fact.value
            font.pixelSize: Skin.text.label
            lineHeight: Skin.text.reading
            color: fact.tone
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Skin.space.lg
        spacing: Skin.space.lg

        RowLayout {
            visible: !inspector.compact && !!inspector.scene
            Layout.fillWidth: true
            spacing: Skin.space.md
            DeskButton {
                objectName: "film-show-scene"
                text: inspector.labels.filmScene
                symbol: "video"
                flatStyle: true
                tabStyle: true
                selected: !inspector.overview
                onClicked: inspector.switchView(false)
            }
            DeskButton {
                objectName: "film-show-movie"
                text: inspector.labels.filmMovie
                symbol: "showcase"
                flatStyle: true
                tabStyle: true
                selected: inspector.overview
                onClicked: inspector.switchView(true)
            }
        }

        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            contentHeight: fields.implicitHeight
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}

            Connections {
                target: inspector
                function onOverviewChanged() {
                    scroll.contentY = 0
                }
                function onSceneChanged() {
                    scroll.contentY = 0
                }
            }

            ColumnLayout {
                id: fields
                width: Math.min(parent.width - Skin.space.lg, Skin.limits.editorSplit)
                anchors.horizontalCenter: parent.horizontalCenter
                spacing: Skin.space.xl
                Caption {
                    Layout.fillWidth: true
                    font.pixelSize: Skin.text.title
                    font.weight: Skin.text.strong
                    text: inspector.overview ? inspector.movie?.title || "" : inspector.scene?.title || ""
                    wrapMode: Text.Wrap
                }
                Caption {
                    Layout.fillWidth: true
                    visible: !inspector.scene
                    text: inspector.labels.filmNoScript
                    color: Skin.colors.muted
                    wrapMode: Text.Wrap
                }
                ColumnLayout {
                    visible: !inspector.overview
                    Layout.fillWidth: true
                    spacing: Skin.space.xl
                    Fact {
                        label: inspector.labels.filmNarration
                        value: inspector.scene?.narration || ""
                    }
                    Fact {
                        label: inspector.labels.filmVoice
                        value: inspector.studio.sceneVoice
                        tone: Skin.colors.accent
                    }
                    AudioPlayer {
                        Layout.fillWidth: true
                        Layout.minimumWidth: 0
                        visible: !!inspector.scene?.audio && !inspector.studio.demo
                        enabled: inspector.studio.available
                        session: preview
                        trackId: inspector.scene?.audio?.id || ""
                        labels: inspector.labels
                        language: inspector.studio.nav.desk.language
                        durationMs: inspector.scene?.audio?.durationMs || 0
                        peaks: inspector.studio.take?.peaks || []
                        toggleName: "film-listen"
                        trackName: "film-wave"
                        onRequested: seconds => preview.play(trackId, seconds)
                    }
                    Caption {
                        Layout.fillWidth: true
                        visible: !!text
                        wrapMode: Text.Wrap
                        color: preview.failure ? Skin.colors.warn : Skin.colors.muted
                        text: preview.failure ? inspector.labels[preview.failure] || inspector.labels.invalid
                            : preview.player?.failed ? inspector.labels.chatMediaFallback
                            : inspector.scene?.audioSource?.kind === "recorded"
                                ? inspector.labels.soundKept : ""
                    }
                    Separator {
                        Layout.fillWidth: true
                    }
                    Fact {
                        label: inspector.labels.filmCaption
                        value: inspector.scene?.caption || "—"
                    }
                    Fact {
                        label: inspector.labels.filmSubtitles
                        value: inspector.scene?.subtitleText || "—"
                    }
                    Fact {
                        label: inspector.labels.filmChecks
                        value: inspector.problem
                        tone: Skin.colors.pending
                    }
                }
                ColumnLayout {
                    visible: inspector.overview
                    Layout.fillWidth: true
                    spacing: Skin.space.xl
                    Fact {
                        label: inspector.labels.filmNumber
                        value: inspector.source?.taskId ? "#" + inspector.source.taskId : ""
                    }
                    Fact {
                        label: inspector.labels.filmBrief
                        value: inspector.source?.note || ""
                    }
                    Fact {
                        label: inspector.labels.filmTarget
                        value: inspector.studio.targetName
                    }
                    Fact {
                        label: inspector.labels.filmEnvironment
                        value: inspector.scope?.environment === "read-only" ? inspector.labels.filmReadOnly
                            : inspector.scope?.environment === "isolated-demo" ? inspector.labels.filmIsolated
                            : ""
                    }
                    Fact {
                        label: inspector.labels.filmRevision
                        value: inspector.scope?.buildRevision || inspector.labels.filmUnknownRevision
                        tone: inspector.scope?.buildRevision ? Skin.colors.soft : Skin.colors.pending
                    }
                    Fact {
                        label: inspector.labels.filmVoice
                        value: inspector.studio.voiceName
                    }
                    Fact {
                        label: inspector.labels.filmChecks
                        value: inspector.studio.target?.reason || inspector.studio.target?.warning
                            || inspector.scope?.warning || ""
                        tone: Skin.colors.pending
                    }
                }
                Fact {
                    label: inspector.labels.filmGaps
                    value: (inspector.movie?.scriptGaps || []).join("\n")
                    tone: Skin.colors.pending
                }
            }
        }
    }
}
