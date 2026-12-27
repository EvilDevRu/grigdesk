pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: pane
    required property var desk
    readonly property var labels: desk.labels
    readonly property alias section: selection.section
    readonly property var chat: desk.selected || ({})

    ChatForm {
        id: selection
        catalog: pane.desk.catalog
        chat: pane.chat
    }

    targetHeight: Math.max(218, form.implicitHeight + 156)

    /**
     * Форма меняет параметры существующего разговора: модель и права, папку
     * или заголовок. Новый чат создаётся без неё одним нажатием.
     */
    function show(kind) {
        selection.prepare(kind, null, desk.prefs.preferred, desk.prefs)
        titleField.text = chat.title || ""
        scroll.contentY = 0
        open()
        if (titleField.visible) {
            titleField.forceActiveFocus()
            titleField.selectAll()
        }
    }

    function commit() {
        desk.session.perform(section, {
            title: titleField.text.trim(),
            options: selection.options()
        })
    }

    component Select: ColumnLayout {
        id: field
        required property string label
        required property string value
        required property var items
        property alias name: picker.objectName
        signal picked(string id)
        Layout.fillWidth: true
        spacing: Skin.space.tool
        Caption {
            text: picker.label
            color: Skin.colors.soft
            font.pixelSize: Skin.text.caption
        }
        Choice {
            id: picker
            value: field.value
            label: field.label
            items: field.items
            Layout.fillWidth: true
            onPicked: id => field.picked(id)
        }
    }

    component Hint: Caption {
        Layout.fillWidth: true
        color: Skin.colors.muted
        wrapMode: Text.Wrap
        elide: Text.ElideNone
        lineHeight: Skin.text.reading
    }

    contentItem: ColumnLayout {
        spacing: Skin.space.xl
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: pane.labels[pane.section] || ""
                font.pixelSize: Skin.text.pageTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                flatStyle: true
                description: pane.labels.close
                symbol: "close"
                onClicked: pane.close()
            }
        }
        Flickable {
            id: scroll
            Layout.fillWidth: true
            Layout.fillHeight: true
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            contentHeight: form.implicitHeight
            contentWidth: width
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: form
                width: scroll.width - 6
                spacing: Skin.space.lg + Skin.space.hairline
                Search {
                    id: titleField
                    objectName: "chatTitle"
                    visible: pane.section === "rename"
                    searchIcon: false
                    Layout.fillWidth: true
                    placeholderText: pane.labels.title
                    clearLabel: pane.labels.clear
                    onAccepted: {
                        if (pane.desk.connected && selection.valid && !pane.desk.session.busy) {
                            pane.commit()
                        }
                    }
                }
                ColumnLayout {
                    visible: selection.showAgent
                    Layout.fillWidth: true
                    spacing: Skin.space.lg
                    ColumnLayout {
                        Layout.fillWidth: true
                        spacing: Skin.space.tool
                        Caption {
                            text: pane.labels.model
                            color: Skin.colors.soft
                            font.pixelSize: Skin.text.caption
                        }
                        DeskButton {
                            id: modelButton
                            objectName: "model"
                            Layout.fillWidth: true
                            alignLeft: true
                            dropdown: true
                            text: selection.agent
                                ? (selection.agent.providerName || selection.agent.provider) + " · "
                                    + (selection.agent.name || selection.agent.id)
                                : pane.labels.model
                            onClicked: pane.desk.controls.show(modelButton, "model", null, selection)
                        }
                    }
                    Select {
                        label: pane.labels.mode
                        visible: selection.selectableModes.length > 0
                        items: selection.selectableModes.map(m => ({
                            id: m.id,
                            label: pane.desk.words.mode(m)
                        }))
                        value: selection.mode
                        onPicked: id => selection.mode = id
                    }
                    GridLayout {
                        Layout.fillWidth: true
                        columns: pane.width < Skin.limits.form ? 1 : 2
                        columnSpacing: Skin.space.lg
                        Select {
                            visible: !!selection.agent?.efforts?.length
                            label: pane.labels.effort
                            items: [""].concat(Array.from(selection.agent?.efforts || [])).map(k => ({
                                id:k,
                                label: pane.desk.words.effort(k)
                            }))
                            value: selection.effort
                            onPicked: id => selection.effort = id
                        }
                        Select {
                            visible: !!selection.agent?.chatSpeedModes?.length
                            label: pane.labels.speed
                            items: [""].concat(Array.from(selection.agent?.chatSpeedModes || [])).map(k => ({
                                id:k,
                                label: pane.desk.words.speed(k)
                            }))
                            value: selection.speed
                            onPicked: id => selection.speed = id
                        }
                    }
                    Hint {
                        visible: pane.desk.localMode || !selection.valid
                        text: !selection.agent && selection.catalog.fetching ? pane.labels.loading
                            : !selection.agent ? pane.labels.noModel
                            : !selection.valid ? pane.labels.chooseMode : pane.labels.agentHint
                    }
                    DeskButton {
                        visible: !selection.agent && !selection.catalog.fetching
                        symbol: "refresh"
                        text: pane.labels.reload
                        onClicked: selection.catalog.refreshModels()
                    }
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Item { Layout.fillWidth: true }
            DeskButton {
                text: pane.labels.cancel
                onClicked: pane.close()
            }
            DeskButton {
                objectName: "saveOptions"
                primary: true
                text: pane.desk.session.busy ? pane.labels.loading : pane.labels.apply
                enabled: pane.desk.connected && !pane.desk.session.busy && selection.valid
                onClicked: pane.commit()
            }
        }
    }
}
