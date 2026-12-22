pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: pane
    required property var desk
    required property string projectFilter
    readonly property var labels: desk.labels
    property string confirmation: ""
    readonly property alias section: selection.section
    readonly property var chat: desk.selected || ({})

    ChatForm {
        id: selection
        catalog: pane.desk.catalog
        localMode: pane.desk.localMode
        chat: pane.chat
    }

    targetHeight: Math.max(218, form.implicitHeight + 156)

    /**
     * Выбор модели и рабочей области задаёт состояние формы. Диалог
     * отвечает за ввод заголовка, фокус и подтверждение операций.
     */
    function show(kind, source) {
        confirmation = ""
        selection.prepare(kind, source, projectFilter, desk.prefs.preferred, desk.prefs)
        titleField.text = selection.creating ? "" : chat.title || ""
        scroll.contentY = 0
        open()
        if (titleField.visible) {
            titleField.forceActiveFocus()
            titleField.selectAll()
        }
    }

    /**
     * Операции с памятью отправляются только после второго нажатия.
     * Параметры беседы и заголовок сохраняются из текущей формы.
     */
    function commit() {
        if (section === "context") {
            if (confirmation) {
                desk.session.perform(confirmation)
            } else {
                close()
            }
            return
        }
        desk.session.perform(section, {
            title: titleField.text.trim() || (selection.creating ? labels.newChat : ""),
            editorText: selection.editorText,
            options: selection.options()
        })
    }

    /**
     * Ветку создаём по отдельному подтверждению. Форма возвращается к тому
     * же проекту и сохраняет модель, заголовок и права будущего чата.
     */
    function createTree() {
        const project = selection.project
        const repo = selection.effectiveRepo
        desk.newTree.show(project, repo, "choose", row => {
            if (visible && selection.project === project && selection.effectiveRepo === repo) {
                selection.chooseTree(row.registered ? "" : row.path)
            }
        }, selection.worktree)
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
                text: selection.creating ? pane.labels.newChat : pane.labels[pane.section] || ""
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
                    visible: selection.creating || pane.section === "rename"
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
                        text: !selection.agent ? pane.labels.noModel
                            : !selection.valid ? pane.labels.chooseMode : pane.labels.agentHint
                    }
                    DeskButton {
                        visible: !selection.agent
                        symbol: "refresh"
                        text: pane.labels.reload
                        enabled: !pane.desk.catalog.fetching
                        onClicked: pane.desk.catalog.refresh()
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: Skin.space.lg
                    visible: selection.showWorkspace
                    Select {
                        label: pane.labels.project
                        items: [{id:"", label:pane.labels.noProject}].concat(
                            pane.desk.catalog.projects.map(p => ({id:p.id, label:p.title})))
                        value: selection.project
                        onPicked: id => selection.chooseProject(id)
                    }
                    Select {
                        visible: !!selection.project
                        name: "formRepo"
                        label: pane.labels.repo
                        items: [{id:"", label:pane.labels.projectDefault}].concat(
                            (selection.workspace?.repos || []).map(r => ({id:r.key, label:r.key})))
                        value: selection.repo
                        onPicked: id => {
                            if (selection.repo !== id) {
                                selection.repo = id
                                selection.worktree = ""
                                selection.editorText = ""
                            }
                        }
                    }
                    RowLayout {
                        visible: !!selection.project && !!selection.effectiveRepo
                        enabled: !selection.task && pane.desk.connected && !pane.desk.session.busy
                        Layout.fillWidth: true
                        spacing: Skin.space.sm
                        DeskButton {
                            id: tree
                            objectName: "form-worktree"
                            Layout.fillWidth: true
                            Layout.minimumWidth: 0
                            symbol: "branch"
                            dropdown: true
                            alignLeft: true
                            text: pane.desk.trees.titleFor(selection.project, selection.effectiveRepo,
                                selection.worktree)
                            description: selection.worktree || pane.labels.treeChatPicker
                            onClicked: pane.desk.trees.show(tree, selection)
                        }
                        DeskButton {
                            objectName: "form-worktree-create"
                            symbol: "plus"
                            text: pane.narrow ? "" : pane.labels.treeSeparate
                            description: pane.labels.treeSeparate
                            onClicked: pane.createTree()
                        }
                    }
                    Hint {
                        visible: !!selection.worktree || (!!selection.task && !!selection.project)
                        text: selection.task ? pane.labels.treeWorkdirTask : selection.worktree
                    }
                    Select {
                        name: "formTask"
                        label: pane.labels.task
                        items: [{id:"", label:pane.labels.noTask}].concat(
                            pane.desk.catalog.tasks.map(t => ({id:t.id, label:t.id + " · " + t.title})))
                        value: selection.task
                        onPicked: id => selection.task = id
                    }
                    Hint {
                        text: pane.labels.workspaceHint
                    }
                }
                ColumnLayout {
                    visible: pane.section === "context"
                    Layout.fillWidth: true
                    spacing: Skin.space.xl
                    Hint {
                        text: pane.desk.session.threshold ? pane.chat.model || "" : pane.labels.noUsage
                    }
                    ProgressTrack {
                        Layout.fillWidth: true
                        value: pane.desk.session.usage
                        fill: pane.desk.session.nearLimit ? Skin.colors.warn : Skin.colors.accent
                    }
                    Repeater {
                        model: ["tokens","threshold","window","input","output"]
                        RowLayout {
                            id: usageLine
                            required property string modelData
                            required property int index
                            Layout.fillWidth: true
                            Caption {
                                Layout.fillWidth: true
                                color: Skin.colors.soft
                                text: pane.labels[usageLine.modelData]
                            }
                            Caption {
                                text: Number([pane.chat.contextTokens, pane.desk.session.threshold,
                                    pane.chat.contextWindow,
                                    pane.chat.totalInputTokens, pane.chat.totalOutputTokens]
                                    [usageLine.index] || 0)
                                    .toLocaleString(Qt.locale(pane.desk.language), "f", 0)
                            }
                        }
                    }
                    ColumnLayout {
                        visible: pane.desk.localMode && !!pane.chat.hasSession && !pane.chat.archived
                        Layout.fillWidth: true
                        GridLayout {
                            columns: pane.narrow ? 1 : 2
                            enabled: pane.desk.connected && !pane.desk.session.busy
                                && !pane.desk.session.running
                            Repeater {
                                model: ["compact", "forget"]
                                DeskButton {
                                    required property string modelData
                                    selected: pane.confirmation === modelData
                                    text: pane.labels[modelData]
                                    onClicked: pane.confirmation = modelData
                                }
                            }
                        }
                        Hint {
                            visible: !!pane.confirmation
                            text: pane.labels[pane.confirmation + "Hint"] || ""
                            color: Skin.colors.warn
                        }
                    }
                }
            }
        }
        RowLayout {
            Layout.fillWidth: true
            Item { Layout.fillWidth: true }
            DeskButton {
                visible: pane.section !== "context" || !!pane.confirmation
                text: pane.labels.cancel
                onClicked: pane.close()
            }
            DeskButton {
                objectName: "saveOptions"
                primary: true
                text: pane.desk.session.busy ? pane.labels.loading : pane.confirmation ? pane.labels.confirm
                    : pane.section === "context" ? pane.labels.close : pane.labels.apply
                enabled: pane.desk.connected && !pane.desk.session.busy && selection.valid
                onClicked: pane.commit()
            }
        }
    }
}
