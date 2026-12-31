pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: view
    required property var pane

    readonly property var labels: pane.desk.labels
    readonly property var words: pane.desk.words
    readonly property var form: pane.selection
    readonly property var target: form.agent
    readonly property var source: pane.desk.session.modelInfo
    readonly property var chat: pane.desk.selected || {}
    readonly property bool changing: form.modelKey !== pane.currentKey
    readonly property bool switching: changing && target?.provider !== chat.modelRef?.provider
    readonly property var modes: form.selectableModes
    readonly property int inset: width < Skin.limits.form ? Skin.space.lg : Skin.space.xxl
    readonly property real naturalHeight: header.implicitHeight + choices.implicitHeight
        + actions.implicitHeight + inset * 3

    spacing: Skin.space.md

    component Identity: RowLayout {
        required property string provider
        required property string title
        required property string tint

        Layout.fillWidth: true
        spacing: Skin.space.sm
        ProviderIcon {
            provider: parent.provider
            providerColor: parent.tint
            size: Skin.sizes.iconButton
        }
        Caption {
            Layout.fillWidth: true
            text: parent.title
            color: Skin.colors.soft
        }
    }

    RowLayout {
        id: header
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: Skin.space.md
        Layout.topMargin: Skin.space.md
        spacing: Skin.space.md
        Glyph {
            visible: !view.changing
            name: "shield"
            size: Skin.sizes.iconTitle
            ink: Skin.colors.pending
        }
        DeskButton {
            objectName: "backToModels"
            visible: view.changing
            enabled: !view.pane.desk.writing
            description: view.labels.modelBack
            symbol: "back"
            flatStyle: true
            onClicked: view.pane.backToModels()
        }
        Caption {
            Layout.fillWidth: true
            text: view.changing ? view.labels.modelChooseAccess : view.labels.mode
            font.pixelSize: Skin.text.panelTitle
            font.weight: Skin.text.strong
        }
        DeskButton {
            objectName: "closeAccess"
            description: view.labels.close
            symbol: "close"
            flatStyle: true
            onClicked: view.pane.close()
        }
    }

    Flickable {
        id: scroll
        Layout.fillWidth: true
        Layout.fillHeight: true
        clip: true
        boundsBehavior: Flickable.StopAtBounds
        contentWidth: width
        contentHeight: choices.implicitHeight
        ScrollBar.vertical: ScrollBar {}
        onVisibleChanged: contentY = 0

        ColumnLayout {
            id: choices
            x: view.inset
            width: parent.width - x * 2
            spacing: Skin.space.md
            GridLayout {
                visible: view.changing
                columns: view.width < Skin.limits.form ? 1 : 3
                Layout.fillWidth: true
                Layout.bottomMargin: Skin.space.xs
                columnSpacing: Skin.space.md
                rowSpacing: Skin.space.sm
                Identity {
                    provider: view.chat.modelRef?.provider || ""
                    tint: view.source?.providerColor || ""
                    title: [view.source?.providerName || provider,
                        Format.modelLabel(view.source, view.chat.modelRef?.model || view.chat.model)]
                        .filter(Boolean).join(" · ")
                }
                Glyph {
                    visible: view.width >= Skin.limits.form
                    name: "right"
                    size: Skin.sizes.iconSmall
                }
                Identity {
                    provider: view.target?.provider || ""
                    tint: view.target?.providerColor || ""
                    title: [view.target?.providerName || provider, view.target?.name || view.target?.id]
                        .filter(Boolean).join(" · ")
                }
            }

            Rectangle {
                objectName: "modelMemory"
                visible: view.switching
                Layout.fillWidth: true
                implicitHeight: alert.implicitHeight + Skin.space.lg * 2
                color: Qt.alpha(Skin.colors.pending, 0.1)
                radius: Skin.radius.card
                RowLayout {
                    id: alert
                    anchors.fill: parent
                    anchors.margins: Skin.space.lg
                    spacing: Skin.space.md
                    Glyph {
                        name: "info"
                        size: Skin.sizes.iconSmall
                        ink: Skin.colors.pending
                        Layout.alignment: Qt.AlignTop
                    }
                    Caption {
                        Layout.fillWidth: true
                        text: view.labels.modelMemory
                        color: Skin.colors.pending
                        wrapMode: Text.Wrap
                        elide: Text.ElideNone
                        lineHeight: Skin.text.reading
                    }
                }
            }

            Caption {
                visible: !view.modes.length
                Layout.fillWidth: true
                text: view.target ? view.labels.modelNoModes
                    : view.labels[view.pane.desk.catalog.modelProblem] || view.labels.noModel
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }

            Repeater {
                model: view.modes
                AbstractButton {
                    id: option
                    required property var modelData
                    readonly property bool selected: view.form.mode === modelData.id
                    readonly property bool current: !view.changing && view.chat.mode === modelData.id
                    readonly property string title: view.words.mode(modelData)
                    readonly property string hint: view.words.hint(modelData)
                    objectName: "chatMode-" + modelData.id
                    Layout.fillWidth: true
                    implicitHeight: Math.max(Skin.sizes.formRow, label.implicitHeight + padding * 2)
                    padding: Skin.space.lg
                    enabled: view.pane.desk.session.editable
                    Accessible.role: Accessible.RadioButton
                    Accessible.name: title
                    Accessible.description: hint
                    Accessible.checked: selected
                    onClicked: view.form.mode = modelData.id
                    onActiveFocusChanged: {
                        if (activeFocus) {
                            scroll.contentY = Math.max(0, Math.min(y,
                                Math.max(scroll.contentY, y + height - scroll.height)))
                        }
                    }

                    background: ActionSurface {
                        control: option
                        selected: option.selected
                        idle: Skin.colors.side
                        border.width: Skin.sizes.border
                        border.color: focused ? Skin.colors.accent
                            : option.selected ? Skin.colors.editorFocus : Skin.colors.line
                    }
                    contentItem: RowLayout {
                        id: label
                        spacing: Skin.space.lg
                        Rectangle {
                            implicitWidth: Skin.sizes.iconSmall
                            implicitHeight: implicitWidth
                            radius: width / 2
                            Layout.alignment: Qt.AlignTop
                            Layout.topMargin: Skin.space.micro
                            color: "transparent"
                            border.color: option.selected ? Skin.colors.accent : Skin.colors.muted
                            border.width: option.selected ? Skin.space.tool : Skin.sizes.border
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: Skin.space.xs
                            RowLayout {
                                Layout.fillWidth: true
                                Caption {
                                    Layout.fillWidth: true
                                    text: option.title
                                    font.pixelSize: Skin.text.label
                                    font.weight: Skin.text.strong
                                    wrapMode: Text.Wrap
                                    elide: Text.ElideNone
                                }
                                Caption {
                                    visible: option.current
                                    text: view.labels.modelCurrent
                                    color: Skin.colors.muted
                                    font.pixelSize: Skin.text.caption
                                }
                            }
                            Caption {
                                visible: !!option.hint
                                Layout.fillWidth: true
                                text: option.hint
                                color: Skin.colors.soft
                                wrapMode: Text.Wrap
                                elide: Text.ElideNone
                                lineHeight: Skin.text.reading
                            }
                        }
                    }
                }
            }

            Caption {
                objectName: "modelReplyReset"
                Layout.fillWidth: true
                visible: text.length > 0
                text: view.changing ? [
                    (view.chat.effort || "") !== view.form.effort
                        ? view.labels.modelEffortReset.replace("{value}",
                            () => view.words.effort(view.form.effort))
                        : "",
                    (view.chat.speed || "") !== view.form.speed
                        ? view.labels.modelSpeedReset.replace("{value}",
                            () => view.words.speed(view.form.speed))
                        : ""
                ].filter(Boolean).join(" ") : ""
                color: Skin.colors.pending
                wrapMode: Text.Wrap
                elide: Text.ElideNone
            }
        }
    }

    RowLayout {
        id: actions
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.bottomMargin: view.inset
        spacing: Skin.space.md
        Item { Layout.fillWidth: true }
        DeskButton {
            objectName: "cancelAccess"
            flatStyle: true
            text: view.labels.cancel
            onClicked: view.pane.close()
        }
        DeskButton {
            objectName: "confirmAccess"
            Layout.fillWidth: true
            Layout.minimumWidth: Skin.sizes.button
            Layout.maximumWidth: Math.ceil(implicitWidth)
            primary: true
            text: view.pane.desk.writing ? view.labels.replySaving
                : view.switching ? view.labels.modelSwitch.replace("{name}",
                    () => view.target?.providerName || view.target?.provider || "")
                : view.changing ? view.labels.modelConfirm : view.labels.modelAccessConfirm
            enabled: view.pane.desk.session.editable && view.form.valid
                && (view.changing || view.chat.mode !== view.form.mode)
            onClicked: view.pane.confirm(view.switching)
        }
    }
}
