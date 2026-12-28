pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

Item {
    id: page
    required property Window frame
    required property Computers machines
    required property var labels

    WindowChrome {
        frame: page.frame
        visible: integrated && !splash.visible
        labels: page.labels
        systemFrame: false
        barHeight: Skin.sizes.bar
    }
    ColumnLayout {
        anchors.fill: parent
        visible: !splash.visible
        spacing: 0

        Rectangle {
            Layout.fillWidth: true
            implicitHeight: Skin.sizes.bar
            color: Skin.colors.rail

            RowLayout {
                anchors.verticalCenter: parent.verticalCenter
                anchors.left: parent.left
                anchors.leftMargin: Skin.space.xl
                spacing: Skin.space.lg
                GrigDeskMark {
                    objectName: "startupMark"
                    Layout.preferredWidth: Skin.sizes.iconAction
                    Layout.preferredHeight: Skin.sizes.iconAction
                }
                Caption {
                    text: "GrigDesk"
                    font.pixelSize: Skin.text.brand
                    font.weight: Skin.text.bold
                }
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        Flickable {
            id: body
            objectName: "startupBody"
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            contentWidth: width
            contentHeight: Math.max(height, form.implicitHeight + 2 * Skin.space.section)
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}

            ColumnLayout {
                id: form
                x: (body.width - width) / 2
                y: (body.contentHeight - height) / 2
                width: Math.min(460, body.width - 2 * Skin.space.xl)
                spacing: 0

                PairComputer {
                    visible: page.machines.pairing
                    Layout.fillWidth: true
                    machines: page.machines
                    labels: page.labels
                }
                StartupProblem {
                    visible: !page.machines.pairing
                    Layout.fillWidth: true
                    machines: page.machines
                    labels: page.labels
                }
            }
        }
    }
    Splash {
        id: splash
        anchors.fill: parent
        visible: page.machines.loading || !!page.machines.current
        status: page.machines.current ? page.labels.openWorkspace
            : page.machines.waiting ? page.labels.startingServer
            : page.machines.target < 0 ? page.labels.connectingNow
            : page.labels.serverCheck
    }
}
