pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

Rectangle {
    id: rule

    required property GitHubState stateModel
    readonly property var labels: stateModel.labels
    readonly property int inset: width < Skin.limits.narrowBar ? Skin.space.panel : Skin.space.xxl
    readonly property bool saved: !!stateModel.snapshot?.project && !stateModel.dirty
        && stateModel.ruleReady
    readonly property bool failed: !!stateModel.snapshot?.rulesError

    objectName: "github-rule"
    implicitHeight: form.implicitHeight + 2 * inset
    color: Skin.colors.side
    radius: Skin.radius.xl
    border.width: Skin.sizes.border
    border.color: Skin.colors.line

    component TaskType: DeskButton {
        id: option

        required property string kind
        required property string kindSymbol

        objectName: "github-" + kind
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        Layout.preferredWidth: Skin.sizes.choiceWidth
        description: rule.labels.tgKind + " · " + text
        selected: rule.stateModel.taskKind === kind
        symbol: rule.width >= Skin.limits.narrowBar ? kindSymbol : ""
        enabled: rule.stateModel.editable
        refreshing: rule.stateModel.loading || !rule.stateModel.desk.localMode
        Accessible.role: Accessible.RadioButton
        Accessible.checked: selected
        onClicked: rule.stateModel.taskKind = kind
    }

    ColumnLayout {
        id: form
        x: rule.inset
        y: rule.inset
        width: Math.max(0, rule.width - 2 * rule.inset)
        spacing: Skin.space.md

        RowLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.bottomMargin: Skin.space.md
            spacing: Skin.space.md

            Glyph {
                name: "branch"
                size: Skin.sizes.iconTitle
                ink: Skin.colors.accent
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.title
                font.weight: Skin.text.strong
                text: rule.labels.githubRule
                wrapMode: Text.Wrap
            }
        }

        Caption {
            visible: rule.failed || !rule.stateModel.projects.length
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: rule.failed ? rule.labels.tgRulesFailed : rule.labels.githubNoProjects
            color: Skin.colors.pending
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        Caption {
            visible: !rule.failed
            color: Skin.colors.soft
            text: rule.labels.tgProject
        }
        Choice {
            objectName: "github-project"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            visible: !rule.failed
            label: rule.labels.tgProject
            enabled: rule.stateModel.editable && rule.stateModel.projects.length > 0
            items: [{id: "", label: rule.labels.tgPickProject}].concat(
                rule.stateModel.projects.map(row => ({id: row.id, label: row.title || row.id})))
            value: rule.stateModel.project
            onPicked: id => rule.stateModel.project = id
        }

        Caption {
            visible: !rule.failed
            Layout.topMargin: Skin.space.md
            color: Skin.colors.soft
            text: rule.labels.tgKind
        }
        RowLayout {
            objectName: "github-kind"
            readonly property string value: rule.stateModel.taskKind

            visible: !rule.failed
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm

            TaskType {
                text: rule.labels.tgBug
                kind: "bug"
                kindSymbol: "bolt"
            }
            TaskType {
                text: rule.labels.tgWish
                kind: "wish"
                kindSymbol: "spark"
            }
        }

        Caption {
            visible: !!rule.stateModel.snapshot?.automatic
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: rule.labels.githubAutomatic
            color: Skin.colors.pending
            wrapMode: Text.Wrap
            elide: Text.ElideNone
        }
        Separator {
            visible: !rule.failed
            Layout.fillWidth: true
            Layout.topMargin: Skin.space.md
            Layout.bottomMargin: Skin.space.xs
        }
        RowLayout {
            objectName: "github-saved"
            visible: rule.saved
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm

            Glyph {
                name: "check"
                size: Skin.sizes.iconButton
                ink: Skin.colors.ok
            }
            Caption {
                text: rule.labels.tgSaved
                color: Skin.colors.soft
            }
        }
        RowLayout {
            visible: !rule.saved && !rule.failed
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm

            DeskButton {
                objectName: "github-save"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                enabled: rule.stateModel.canSave
                primary: true
                text: rule.labels.tgSave
                onClicked: rule.stateModel.save()
            }
            DeskButton {
                objectName: "github-cancel"
                visible: rule.stateModel.dirty
                enabled: !rule.stateModel.busy
                text: rule.labels.cancel
                onClicked: rule.stateModel.reset()
            }
        }
    }
}
