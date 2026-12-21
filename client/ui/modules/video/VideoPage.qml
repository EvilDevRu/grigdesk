pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../theme"

Item {
    id: root
    objectName: "videoPage"

    required property var host
    required property string page
    required property var memory
    readonly property var session: host.nav.desk.video
    readonly property var dialog: confirmation.visible ? confirmation : null
    property bool expanded: false

    Component.onCompleted: session.enter()

    // Кнопка «Назад» сначала закрывает увеличенный проигрыватель, затем
    // возвращает к источнику задачи. Состояние встречи остаётся у окна.
    function goBack() {
        if (confirmation.visible) {
            confirmation.close()
        } else if (expanded) {
            expanded = false
        } else if (session.step > 0) {
            session.go(session.step - 1)
        } else {
            return false
        }
        return true
    }

    ColumnLayout {
        anchors.fill: parent
        spacing: 0

        MeetingHeader {
            Layout.fillWidth: true
            visible: !root.expanded
            shortWindow: root.height < Skin.limits.videoCompact + Skin.sizes.bar
            session: root.session
            onNewMeeting: confirmation.ask("reset")
        }

        Loader {
            id: screen
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: 0
            sourceComponent: root.session.step === 0 ? record : root.session.step === 1 ? review : tasks
        }
    }

    Component {
        id: record
        RecordingPage { session: root.session }
    }
    Component {
        id: review
        ReviewPage {
            session: root.session
            expanded: root.expanded
            onExpand: root.expanded = !root.expanded
        }
    }
    Component {
        id: tasks
        TasksPage {
            session: root.session
            prompt: confirmation
        }
    }

    MeetingPrompt {
        id: confirmation
        session: root.session
    }

    Connections {
        target: root.session
        function onStepChanged() {
            root.expanded = false
        }
    }
}
