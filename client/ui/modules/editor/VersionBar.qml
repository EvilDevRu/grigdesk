import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: bar
    required property var pane
    readonly property var labels: pane.labels
    readonly property var session: pane.session
    readonly property string warning: pane.missing || (pane.external ? "editorDisk" : pane.special
        ? "editorLineEndings" : pane.readOnlyFile ? "editorReadOnlyFile"
        : !pane.version ? "editorReadonly" : "")
    visible: !!warning
    color: Qt.alpha(Skin.colors.pending, 0.09)
    implicitHeight: body.implicitHeight + Skin.space.md

    ColumnLayout {
        id: body
        width: parent.width - Skin.space.xl
        anchors.centerIn: parent
        spacing: Skin.space.xs
        Caption {
            Layout.fillWidth: true
            text: bar.labels[bar.warning] || ""
            wrapMode: Text.Wrap
            color: Skin.colors.pending
        }
        Flow {
            Layout.fillWidth: true
            visible: !!bar.pane.external
            spacing: Skin.space.xs
            DeskButton {
                objectName: "editor-compare"
                text: bar.labels.editorCompare
                flatStyle: true
                onClicked: bar.session.git.compareDisk(bar.pane)
            }
            DeskButton {
                objectName: "editor-reload"
                text: bar.labels.editorReload
                flatStyle: true
                enabled: !bar.session.writing
                onClicked: {
                    const disk = bar.pane.external
                    bar.session.prompt(bar.labels.editorUnsaved, bar.pane.path, bar.labels.editorDiscard,
                        () => bar.pane.load(disk))
                }
            }
            DeskButton {
                objectName: "editor-overwrite"
                text: bar.labels.editorOverwrite
                flatStyle: true
                enabled: !bar.session.writing && !!bar.pane.external?.version
                onClicked: {
                    const version = bar.pane.external.version
                    bar.session.prompt(bar.labels.editorIgnore, bar.pane.path, bar.labels.editorOverwrite,
                        () => bar.session.files.save(bar.pane, version))
                }
            }
        }
    }
}
