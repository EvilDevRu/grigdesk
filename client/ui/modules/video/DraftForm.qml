pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: form
    required property var page
    readonly property var draft: page.draft
    readonly property var labels: page.labels
    readonly property var destination: page.destination
    readonly property bool single: width < Skin.limits.form
    spacing: page.showList ? Skin.space.xxl : Skin.space.lg

    RowLayout {
        Layout.fillWidth: true
        visible: form.draft.confidence >= 0
        spacing: Skin.space.md
        Glyph {
            name: "spark"
            ink: Skin.colors.accent
            size: Skin.sizes.iconSmall
        }
        Caption {
            text: form.labels.videoConfidence
            color: Skin.colors.muted
        }
        Caption {
            text: Math.round(form.draft.confidence * 100) + "%"
            color: form.draft.confidence >= 0.8 ? Skin.colors.ok : Skin.colors.pending
            font.weight: Skin.text.strong
        }
        DeskButton {
            visible: !!form.draft.reason
            flatStyle: true
            symbol: "info"
            iconSize: Skin.sizes.iconDetail
            description: form.draft.reason
            onClicked: reason.visible = !reason.visible
        }
        Item { Layout.fillWidth: true }
    }
    Caption {
        id: reason
        visible: false
        Layout.fillWidth: true
        text: form.draft.reason
        color: Skin.colors.muted
        wrapMode: Text.Wrap
    }

    ColumnLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        FieldTitle { text: form.labels.boardTitle }
        MeetingText {
            objectName: "videoDraftTitle"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: Skin.sizes.navigation
            text: form.draft.title
            placeholderText: form.labels.boardTitle
            Accessible.name: form.labels.boardTitle
            font.pixelSize: Skin.text.brand
            font.weight: Skin.text.strong
            readOnly: !form.page.editable
            onTextChanged: {
                if (activeFocus && form.page.editable) {
                    form.draft.title = text.replace(/[\r\n]+/g, " ").slice(0, 250)
                }
            }
        }
    }

    ColumnLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        FieldTitle { text: form.labels.boardDescription }
        MeetingText {
            objectName: "videoDescription"
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.minimumHeight: form.page.showList ? Skin.sizes.videoText : Skin.sizes.videoHint
            Accessible.name: form.labels.boardDescription
            readOnly: !form.page.editable
            text: form.draft.description
            onTextChanged: {
                if (activeFocus && form.page.editable) {
                    form.draft.description = text
                }
            }
        }
        DeskButton {
            visible: form.draft.at >= 0
            symbol: "video"
            flatStyle: true
            ink: Skin.colors.accent
            text: form.labels.videoAt + " · " + form.page.session.clock.time(form.draft.at)
            onClicked: form.page.session.review(form.draft.at)
        }
    }

    GridLayout {
        Layout.fillWidth: true
        columns: form.single ? 1 : 2
        columnSpacing: Skin.space.xl
        rowSpacing: Skin.space.xl
        visible: !form.draft.created

        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            FieldTitle { text: form.labels.videoTracker }
            Choice {
                objectName: "videoTracker"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                label: form.labels.videoTracker
                enabled: !form.destination.loading && form.page.editable
                items: form.destination.boards.map(item => ({
                    id: item.id,
                    label: item.name
                }))
                value: form.destination.driver
                onPicked: id => form.destination.select(id)
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            visible: !!form.destination.capabilities.projects
            FieldTitle { text: form.labels.project }
            Choice {
                objectName: "videoGroup"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                enabled: form.page.editable
                label: form.labels.project
                items: form.destination.projects
                value: form.draft.group
                onPicked: id => form.draft.group = id
            }
        }
        Repeater {
            model: form.destination.roles
            ColumnLayout {
                id: person
                required property string modelData
                Layout.fillWidth: true
                spacing: Skin.space.md
                FieldTitle {
                    id: title
                    text: person.modelData === "creator"
                        ? form.labels.videoCreator : form.labels.videoResponsible
                }
                Choice {
                    objectName: "video-" + person.modelData
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    enabled: form.page.editable
                    label: title.text
                    items: person.modelData === "creator"
                        ? form.destination.creators : form.destination.people
                    value: form.draft[person.modelData]
                    onPicked: id => form.draft[person.modelData] = id
                }
            }
        }
        ColumnLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            visible: form.destination.ready
            FieldTitle { text: form.labels.videoPriority }
            Choice {
                objectName: "videoPriority"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                label: form.labels.videoPriority
                enabled: form.page.editable
                items: form.destination.priorities
                value: String(form.draft.priority)
                onPicked: id => form.draft.priority = Number(id)
            }
        }
    }

    RowLayout {
        Layout.fillWidth: true
        visible: form.destination.loading || !!form.destination.error || form.destination.incomplete
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: form.destination.loading ? form.labels.loading : form.destination.error
                ? form.page.session.message(form.destination.error) : form.labels.videoDirectories
            color: form.destination.loading ? Skin.colors.muted : Skin.colors.warn
            wrapMode: Text.Wrap
        }
        DeskButton {
            visible: !form.destination.loading
            symbol: "refresh"
            text: form.labels.retry
            onClicked: form.destination.load()
        }
    }

    component FieldTitle: Caption {
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        color: Skin.colors.soft
        font.weight: Skin.text.strong
    }
}
