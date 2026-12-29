pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: header
    required property var page
    readonly property var session: header.page.session
    readonly property var form: header.page.form
    readonly property var labels: header.page.labels
    readonly property bool archive: session.archive
    readonly property int tabInset: page.mobile ? Skin.space.sm : Skin.space.md

    Layout.fillHeight: false
    spacing: 0

    RowLayout {
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.headingRow
        Layout.leftMargin: header.page.split ? header.page.inset : Skin.space.xs
        Layout.rightMargin: header.page.mobile ? Skin.space.md : header.page.inset
        spacing: header.page.mobile ? Skin.space.sm : Skin.space.lg
        DeskButton {
            visible: !header.page.split
            symbol: "back"
            objectName: "project-back"
            description: header.labels.projectBack
            flatStyle: true
            onClicked: header.page.goBack()
        }
        Avatar {
            objectName: "project-icon"
            visible: header.width >= Skin.limits.narrowBar
            project: header.form.project
            title: header.page.title
            icon: header.form.icon
            size: header.page.mobile ? Skin.sizes.panelGroup : Skin.sizes.shortRow
        }
        ColumnLayout {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            spacing: Skin.space.micro
            Caption {
                Layout.fillWidth: true
                text: header.page.title
                font.pixelSize: header.page.mobile ? Skin.text.panelTitle : Skin.text.dialogTitle
                font.weight: Skin.text.bold
            }
            Caption {
                Layout.fillWidth: true
                font.pixelSize: header.page.mobile ? Skin.text.caption : Skin.text.body
                color: Skin.colors.muted
                text: header.form.project + (!header.page.narrow && header.form.description
                    ? "   ·   " + header.form.description : "")
            }
        }
        DeskButton {
            objectName: "project-editor"
            visible: !!header.session.item && !header.archive
            enabled: header.page.canEdit(header.session.primary)
            onClicked: header.page.openEditor(header.session.primary)
            flatStyle: header.page.mobile
            text: header.page.mobile ? "" : header.labels.editor
            description: header.labels.projectOpenMain
            symbol: "code"
        }
        DeskButton {
            objectName: "project-chat"
            visible: !!header.session.item
            text: header.page.tiny ? "" : header.archive ? header.labels.restore : header.labels.newChat
            symbol: header.archive ? "restore" : "chat"
            description: header.archive ? header.labels.restore : header.labels.projectChat
            enabled: header.archive ? !header.session.writing : header.page.canChat(header.session.primary)
            onClicked: header.archive ? header.session.lifecycle("restore")
                : header.page.chat(header.session.primary)
            primary: true
        }
        DeskButton {
            flatStyle: true
            symbol: "more"
            objectName: "project-more"
            visible: !!header.session.item
            enabled: !header.session.writing
            description: header.labels.projectActions
            onClicked: header.page.showActions()
        }
    }

    Separator {
        visible: header.session.ready
        Layout.fillWidth: true
    }
    RowLayout {
        visible: header.session.ready
        Layout.fillWidth: true
        Layout.preferredHeight: Skin.sizes.field + 2 * Skin.space.headerGap
        Layout.leftMargin: header.page.inset - header.tabInset
        Layout.rightMargin: header.page.inset - header.tabInset
        spacing: header.page.mobile ? Skin.space.xs : Skin.space.xxl
        Repeater {
            model: [
                {
                    title: header.page.mobile ? header.labels.projectFolders : header.labels.projectCopies,
                    symbol: "folder"
                },
                {
                    title: header.labels.projectPassport,
                    symbol: "file"
                },
                {
                    title: header.labels.projectLinks,
                    symbol: "routes"
                },
                {
                    title: header.labels.projectFactory,
                    symbol: "pipeline"
                }
            ]
            delegate: ListTab {
                required property var modelData
                required property int index
                title: modelData.title
                symbol: header.page.narrow ? "" : modelData.symbol
                objectName: "project-tab-" + index
                visible: index < 2 || !header.form.creating
                number: index === 0 && !header.page.tiny ? header.form.repos.length : -1
                chosen: header.session.tab === index
                compact: header.page.mobile
                inset: header.tabInset
                Layout.fillHeight: true
                Layout.fillWidth: header.page.mobile
                onClicked: header.session.showTab(index)
            }
        }
        Item {
            Layout.fillWidth: true
            visible: !header.page.mobile
        }
    }
    Separator {
        Layout.fillWidth: true
    }
}
