pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: setup

    required property var labels
    required property bool stacked

    objectName: "github-setup"
    spacing: Skin.space.xxl

    component Requirement: RowLayout {
        id: requirement
        required property string icon
        required property string title
        required property string hint

        Layout.fillWidth: true
        Layout.preferredWidth: Skin.sizes.githubRule
        Layout.minimumWidth: 0
        Layout.alignment: Qt.AlignTop
        spacing: Skin.space.lg

        Rectangle {
            Layout.alignment: Qt.AlignTop
            implicitWidth: Skin.sizes.button
            implicitHeight: Skin.sizes.button
            radius: Skin.radius.lg
            color: Skin.colors.active

            Glyph {
                anchors.centerIn: parent
                name: requirement.icon
                ink: Skin.colors.accent
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.sm

            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: requirement.title
                font.pixelSize: Skin.text.label
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                text: requirement.hint
                color: Skin.colors.muted
                lineHeight: Skin.text.reading
                elide: Text.ElideNone
                wrapMode: Text.Wrap
            }
        }
    }

    Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: setup.labels.githubWhatNeeded
        font.pixelSize: Skin.text.panelTitle
        font.weight: Skin.text.strong
        wrapMode: Text.Wrap
    }

    GridLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        columns: setup.stacked ? 1 : 3
        columnSpacing: Skin.space.section
        rowSpacing: Skin.space.xl

        Requirement {
            icon: "repository"
            title: setup.labels.githubPublicRepo
            hint: setup.labels.githubRepoHint
        }
        Requirement {
            icon: "key"
            title: setup.labels.githubToken
            hint: setup.labels.githubTokenHint
        }
        Requirement {
            icon: "network"
            title: setup.labels.githubWebhook
            hint: setup.labels.githubWebhookHint
        }
    }
    Separator {
        Layout.fillWidth: true
    }
    ColumnLayout {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        spacing: Skin.space.md

        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: setup.labels.githubHow
            font.pixelSize: Skin.text.title
            font.weight: Skin.text.strong
            wrapMode: Text.Wrap
        }

        Repeater {
            model: [setup.labels.githubRuleHint, setup.labels.githubIntakeHint, setup.labels.githubScope]

            delegate: RowLayout {
                id: row
                required property string modelData
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                spacing: Skin.space.md

                Dot {
                    color: Skin.colors.muted
                    Layout.preferredWidth: Skin.space.xs
                    Layout.preferredHeight: Skin.space.xs
                }
                Caption {
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    color: Skin.colors.soft
                    text: row.modelData
                    wrapMode: Text.Wrap
                    elide: Text.ElideNone
                }
            }
        }
    }
}
