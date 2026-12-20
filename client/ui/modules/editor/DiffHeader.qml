import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

ColumnLayout {
    id: header
    required property var review
    readonly property var labels: review.labels
    readonly property var viewer: review.viewer
    readonly property var delta: viewer.data
    readonly property bool working: delta?.group === "work"
    readonly property bool indexed: delta?.group === "staged"
    spacing: 0

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.sm
        Layout.preferredHeight: Skin.sizes.editorBar
        spacing: Skin.space.xs
        FileBadge {
            visible: header.width > Skin.limits.form
            path: header.delta?.path || ""
        }
        DeskButton {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: header.delta?.path.split("/").pop() || ""
            description: header.delta?.path || ""
            alignLeft: true
            flatStyle: true
            ink: Skin.colors.ink
            onClicked: header.review.openLine(header.viewer.piece?.newStart || 1)
        }
        Caption {
            visible: header.viewer.blocks.length > 0
            text: (header.viewer.index + 1) + " / " + header.viewer.blocks.length
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        DeskButton {
            symbol: "up"
            flatStyle: true
            description: header.labels.editorPrevious + "  " + Commands.previousChange
            enabled: header.viewer.blocks.length > 1
            onClicked: header.viewer.move(-1)
        }
        DeskButton {
            symbol: "down"
            flatStyle: true
            description: header.labels.editorNext + "  " + Commands.nextChange
            enabled: header.viewer.blocks.length > 1
            onClicked: header.viewer.move(1)
        }
        DeskButton {
            objectName: "editor-unified"
            visible: header.width >= Skin.limits.editorTabs
            symbol: "split"
            flatStyle: true
            selected: header.review.columns
            description: selected ? header.labels.editorUnified : header.labels.editorColumns
            onClicked: header.review.unified = !header.review.unified
        }
        DeskButton {
            objectName: "editor-diff-close"
            symbol: "close"
            flatStyle: true
            description: header.labels.close
            onClicked: header.review.session.surface.back()
        }
    }
    RowLayout {
        visible: header.indexed || header.working
        Layout.fillWidth: true
        Layout.leftMargin: Skin.space.md
        Layout.rightMargin: Skin.space.sm
        Layout.bottomMargin: Skin.space.xs
        spacing: Skin.space.xs
        Caption {
            visible: header.width > Skin.limits.editorTabs
            Layout.fillWidth: true
            text: header.working ? header.labels.editorWork : header.labels.editorStaged
            font.pixelSize: Skin.text.caption
            color: Skin.colors.muted
        }
        DeskButton {
            objectName: "editor-partial"
            Layout.minimumWidth: 0
            text: header.working ? header.labels.editorStageBlock : header.labels.editorUnstageBlock
            enabled: header.viewer.canStage
            flatStyle: true
            onClicked: header.viewer.stageBlock()
        }
        DeskButton {
            objectName: "editor-index-file"
            Layout.minimumWidth: 0
            text: header.working ? header.labels.editorStage : header.labels.editorUnstage
            enabled: !header.review.session.writing
            onClicked: header.review.git.stage(header.delta.path, header.delta.group)
        }
    }
}
