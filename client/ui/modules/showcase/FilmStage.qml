pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: stage
    required property ShowcaseSession studio
    readonly property var labels: studio.labels
    readonly property var scene: studio.scene
    readonly property var reader: studio.readers.filmFrame
    readonly property string frameId: scene?.frame?.id || ""
    readonly property bool showFrame: !!frameId && !planOnly
    readonly property string current: visible && showFrame && studio.available ? frameId : ""
    property bool planOnly: false
    property string picture: ""
    property string error: ""

    color: Skin.colors.rail
    border.color: Skin.colors.line
    radius: Skin.radius.lg
    clip: true

    // Быстрые переходы по ленте снимают предыдущий запрос. В Qt попадает
    // только проверенный кадр, прикреплённый к текущей карточке.
    function load() {
        reader.reset()
        picture = ""
        error = ""
        if (current) {
            reader.fetch({
                module: "showcase",
                kind: "frame",
                id: studio.project.id,
                artifactId: current
            })
        }
    }

    onCurrentChanged: load()
    Component.onDestruction: reader?.reset()

    Connections {
        target: stage.reader
        function onReceived(page) {
            if (stage.current) {
                stage.error = page.error ? stage.studio.reason(page) : ""
                stage.picture = page.image || ""
            }
        }
    }

    ColumnLayout {
        anchors.fill: parent
        anchors.margins: Skin.space.lg
        spacing: Skin.space.md
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Glyph {
                name: stage.showFrame ? "video" : "routes"
                size: Skin.sizes.iconSmall
                ink: Skin.colors.accent
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: !stage.showFrame ? stage.labels.filmPlanTitle
                    : stage.scene?.stale ? stage.labels.filmOldFrame : stage.labels.filmFrame
                color: stage.showFrame && stage.scene?.stale ? Skin.colors.pending : Skin.colors.soft
                font.weight: Skin.text.medium
            }
            DeskButton {
                objectName: "film-toggle-frame"
                visible: !!stage.frameId
                flatStyle: true
                symbol: stage.showFrame ? "routes" : "video"
                text: stage.showFrame ? stage.labels.filmPlan : stage.labels.filmFrame
                onClicked: stage.planOnly = !stage.planOnly
            }
        }
        FilmActions {
            visible: !stage.showFrame
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
            studio: stage.studio
        }
        Item {
            visible: stage.showFrame
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0

            Image {
                id: frame
                objectName: "film-frame"
                anchors.fill: parent
                source: stage.picture
                fillMode: Image.PreserveAspectFit
                asynchronous: true
                cache: false
                onStatusChanged: {
                    if (status === Image.Error) {
                        stage.error = stage.labels.invalid
                    }
                }
            }

            BusyIndicator {
                visible: !stage.error && frame.status !== Image.Ready
                running: visible
                anchors.centerIn: parent
            }
            ColumnLayout {
                visible: !!stage.error
                width: parent.width
                anchors.centerIn: parent
                Caption {
                    Layout.fillWidth: true
                    text: stage.error
                    color: Skin.colors.warn
                    horizontalAlignment: Text.AlignHCenter
                    wrapMode: Text.Wrap
                }
                DeskButton {
                    text: stage.labels.retry
                    symbol: "refresh"
                    Layout.alignment: Qt.AlignHCenter
                    onClicked: stage.load()
                }
            }
        }
    }
}
