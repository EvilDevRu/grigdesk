pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

// Поля диагностики появляются только у маршрутов с обязательной
// инструментализацией. Первый путь — подсказка, которую можно заменить.
ColumnLayout {
    id: form
    required property var setup
    readonly property var labels: setup.labels
    readonly property alias files: paths.text
    readonly property alias symptomText: symptom.text
    property string kind: setup.options?.diagnosisSuggestion?.kind || "functional"
    readonly property var lines: setup.lines(files)
    readonly property bool valid: !visible || (lines.length > 0 && lines.length <= 64
        && new Set(lines).size === lines.length && kinds.some(item => item.id === kind))
    readonly property var kinds: [
        {id: "functional", label: labels.routeFunctional},
        {id: "performance", label: labels.routePerformance},
        {id: "integration", label: labels.routeIntegration},
        {id: "data", label: labels.routeData}
    ]
    visible: setup.instrument
    spacing: Skin.space.md

    Paragraph {
        text: form.labels.routeInstrumentation
        font.weight: Skin.text.strong
    }
    MultilineInput {
        id: paths
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.preferredHeight: Skin.sizes.routePrompt
        fieldName: "route-files"
        label: form.labels.routeFiles
        text: form.setup.options?.instrumentationSuggestions?.[0] || ""
    }
    Choice {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        label: form.labels.pipeDiagnosis
        items: form.kinds
        value: form.kind
        onPicked: id => form.kind = id
    }
    Search {
        id: symptom
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        fullHint: form.labels.routeSignal
        objectName: "route-diagnosis"
        clearLabel: form.labels.clear
        searchIcon: false
        maximumLength: 200
        text: form.setup.options?.diagnosisSuggestion?.signal || ""
    }
}
