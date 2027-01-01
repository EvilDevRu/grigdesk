pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: movie
    required property ShowcaseSession studio
    readonly property var labels: studio.labels
    readonly property bool compact: width < Skin.limits.editorSplit
    readonly property bool tiny: width < Skin.limits.conversation
    readonly property bool scripted: !!studio.scene
    readonly property bool config: !scripted || studio.sourceChanged
    readonly property string issue: studio.sourceChanged ? labels.filmNeedScript
        : !studio.recordable && !studio.project?.recordingReady
            ? studio.target?.reason || labels.filmTargetMissing : ""
    readonly property string action: config ? labels.filmPrepare : studio.project?.recordingReady
        ? labels.filmAssemble : labels.filmBuild
    property int tab: 0
    signal edit()

    objectName: "film-editor"
    spacing: Skin.space.md

    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.sm
        DeskButton {
            objectName: "film-settings"
            symbol: "options"
            text: movie.tiny ? "" : movie.labels.filmSettings
            description: movie.labels.filmSettings
            enabled: movie.studio.writable && !movie.studio.failed
            onClicked: movie.studio.settings()
        }
        Glyph {
            visible: !movie.compact
            name: "sandboxes"
            ink: Skin.colors.muted
            Layout.leftMargin: Skin.space.lg
        }
        Caption {
            visible: !movie.compact
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: movie.studio.targetName
            color: Skin.colors.soft
        }
        Item {
            visible: movie.compact
            Layout.fillWidth: true
        }
        DeskButton {
            objectName: "film-sound"
            visible: movie.scripted && movie.studio.soundAvailable
            symbol: "sound"
            text: movie.compact ? "" : movie.studio.scene?.audioSource?.take
                ? movie.labels.soundChangeTake : movie.labels.sound
            description: movie.labels.soundNarrate
            enabled: movie.studio.writable && !movie.studio.failed
            onClicked: movie.studio.narrate(movie.studio.project, movie.studio.scene)
        }
        DeskButton {
            objectName: "film-edit"
            symbol: "edit"
            visible: movie.scripted
            text: movie.tiny ? "" : movie.labels.filmEdit
            description: movie.labels.filmEdit
            enabled: movie.studio.writable && !movie.studio.failed
            onClicked: movie.edit()
        }
        DeskButton {
            objectName: "film-build"
            symbol: movie.config ? "spark" : "video"
            Layout.minimumWidth: 0
            primary: true
            text: movie.action
            enabled: movie.config ? movie.studio.writable && !movie.studio.failed : movie.studio.canBuild
            onClicked: {
                if (movie.config) {
                    movie.studio.settings()
                } else {
                    movie.studio.build()
                }
            }
        }
    }

    Caption {
        Layout.fillWidth: true
        visible: !!text
        text: movie.issue || (movie.studio.demo && !movie.studio.finalFile ? movie.labels.filmDemo : "")
        color: movie.issue ? Skin.colors.pending : Skin.colors.muted
        font.pixelSize: Skin.text.caption
        wrapMode: Text.Wrap
        maximumLineCount: 2
    }

    RowLayout {
        visible: movie.scripted && movie.compact
        Layout.fillWidth: true
        spacing: Skin.space.xs
        Repeater {
            model: [movie.labels.filmPlan, movie.labels.filmScene, movie.labels.filmMovie]
            delegate: DeskButton {
                required property string modelData
                required property int index
                objectName: "film-tab-" + index
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                selected: movie.tab === index
                text: modelData
                tabStyle: true
                flatStyle: true
                onClicked: movie.tab = index
            }
        }
    }

    RowLayout {
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        spacing: Skin.space.lg
        FilmStage {
            visible: movie.scripted && (!movie.compact || movie.tab === 0)
            studio: movie.studio
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
        }
        FilmInspector {
            visible: !movie.scripted || !movie.compact || movie.tab !== 0
            studio: movie.studio
            compact: movie.compact
            overview: !movie.scripted || movie.tab === 2
            onSwitchView: showMovie => movie.tab = showMovie ? 2 : 1
            Layout.preferredWidth: Skin.sizes.agentWidth
            Layout.fillWidth: movie.compact || !movie.scripted
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
        }
    }

    SceneStrip {
        visible: movie.scripted
        Layout.fillWidth: true
        studio: movie.studio
        compact: movie.compact || movie.studio.nav.desk.height / Skin.zoom < Skin.limits.sheet
    }
}
