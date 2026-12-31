import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

RowLayout {
    id: state
    required property var pane
    required property string resource
    property string entity: ""
    property bool requested: true
    property bool guidance: false
    property string loadingText: ""
    readonly property var session: pane.session
    readonly property var labels: pane.labels
    readonly property bool loading: session.loading(resource, entity)
    readonly property string problem: session.problem(resource, entity)
    readonly property bool ready: session.ready(resource, entity)
    readonly property var page: session.page(resource, entity)
    readonly property string address: requested && resource ? resource + "/" + entity : ""

    spacing: Skin.space.md
    visible: !!address && (loading && !ready || !!problem)
    Layout.fillWidth: true
    Layout.minimumWidth: 0

    // Переключение раздела и вкладки происходит в один оборот событий.
    // Запрашиваем только окончательный адрес, без первого таба по умолчанию.
    function load() {
        if (address && pane.editing && pane.visible) {
            session.load(resource, entity)
        }
    }

    function refresh() {
        session.load(resource, entity, true)
    }

    Component.onCompleted: Qt.callLater(load)
    onAddressChanged: Qt.callLater(load)

    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: state.loading ? state.loadingText || state.labels.loading
            : state.labels[state.problem] || state.labels.invalid
        color: state.loading || state.guidance ? Skin.colors.muted : Skin.colors.warn
        wrapMode: Text.Wrap
    }
    DeskButton {
        visible: !!state.problem && !state.loading
        objectName: "retry-" + state.resource
        symbol: "refresh"
        description: state.labels.prefRetry
        flatStyle: true
        onClicked: state.session.retry(state.resource, state.entity)
    }
}
