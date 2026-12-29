pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../components"
import "../state"
import "../theme"

Flickable {
    id: page
    required property Computers machines
    required property var labels
    required property string language
    required property url wordmark
    signal demoRequested()
    objectName: "startupBody"

    readonly property bool split: width >= Skin.limits.pairingSplit && width > height
    readonly property bool tablet: Math.min(width, height) >= Skin.limits.phone
    readonly property bool shortScreen: height < Skin.limits.pairingShort
    readonly property real inset: shortScreen ? Skin.space.xl : Skin.space.section
    readonly property real gap: shortScreen ? Skin.space.md : Math.min(height * 0.045, Skin.space.gutter)
    readonly property real column: split ? Math.min(width / 2, Skin.sizes.startupForm + 2 * inset) : width
    readonly property real actionGap: shortScreen || machines.preview ? Skin.space.md
        : Math.min(Skin.space.gutter * 1.5, height * 0.055)
    readonly property real freeHeight: height - 2 * inset - (split ? 0 : form.height + gap)
    readonly property real stack: split ? Math.max(brand.height, form.height)
        : brand.height + (brand.visible ? gap : 0) + form.height

    clip: true
    contentWidth: width
    contentHeight: Math.max(height, stack + 2 * inset)
    boundsBehavior: Flickable.StopAtBounds
    ScrollBar.vertical: ScrollBar {}

    // Убираем иллюстрацию раньше, чем адреса и кнопки уйдут за край.
    // Длинный список машин и все адреса доступны прокруткой при любой высоте.
    Item {
        id: brand
        x: page.split ? page.width / 2 - width : 0
        y: (page.contentHeight - (page.split ? height : page.stack)) / 2
        width: page.column
        height: visible ? name.height + (drawing.active ? page.gap + drawing.height : 0) : 0
        visible: page.split || page.freeHeight >= name.height

        StartupWordmark {
            id: name
            anchors.horizontalCenter: parent.horizontalCenter
            width: Math.min(parent.width * 0.41, Skin.sizes.startupLogo * 1.4)
            source: page.wordmark
        }
        Loader {
            id: drawing
            y: name.height + page.gap
            width: parent.width
            height: Math.max(0, Math.min(width * 2 / 3, Skin.sizes.pairingArtHeight * 1.5,
                page.freeHeight - y))
            active: height >= Skin.sizes.pairingArtHeight / 2
            sourceComponent: Component {
                Item {
                    StartupWaves {
                        width: parent.width
                        height: parent.height
                        fadeSides: page.split
                        opacity: 0.26
                    }
                    PairDevices {
                        anchors.fill: parent
                        tablet: page.tablet
                        failed: !page.machines.pairing
                        confirming: !!page.machines.preview
                    }
                }
            }
        }
    }

    ColumnLayout {
        id: form
        objectName: "startupForm"
        x: (page.width - width + (page.split ? page.column : 0)) / 2
        y: page.split ? (page.contentHeight - height) / 2
            : brand.y + brand.height + (brand.visible ? page.gap : 0)
        width: Math.max(0, Math.min(page.column - 2 * page.inset, Skin.sizes.startupForm))
        spacing: 0

        PairComputer {
            visible: page.machines.pairing
            Layout.fillWidth: true
            mobile: true
            buttonGap: page.actionGap
            machines: page.machines
            labels: page.labels
        }
        DeskButton {
            objectName: "tryDemo"
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.md
            Layout.preferredHeight: Skin.sizes.startupAction
            visible: page.machines.pairing && !page.machines.preview && !page.machines.target
            enabled: page.machines.canChange && !page.machines.removing
            text: page.labels.tryDemo
            flatStyle: true
            symbol: "play"
            onClicked: page.demoRequested()
        }
        StartupProblem {
            visible: !page.machines.pairing
            Layout.fillWidth: true
            mobile: true
            buttonGap: page.actionGap
            machines: page.machines
            labels: page.labels
        }
        PrivacyButton {
            language: page.language
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.sm
            labels: page.labels
        }
    }
}
