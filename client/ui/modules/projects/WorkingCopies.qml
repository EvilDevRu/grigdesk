pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

ColumnLayout {
    id: view
    required property var page
    readonly property var labels: page.labels
    readonly property var session: page.session
    readonly property var repos: session.copies
    readonly property int modified: repos.filter(r => r.files > 0).length
    readonly property bool checked: repos.length > 0
        && repos.every(r => ["worktree", "git", "dir"].includes(r.state))
    property bool changed: false
    readonly property bool mobile: page.mobile
    readonly property bool narrow: page.narrow
    readonly property int inset: page.inset
    readonly property int branchWidth: narrow ? Skin.sizes.narrowField - Skin.sizes.shortRow
        : Math.min(Skin.sizes.projectBranch, width / 5)
    readonly property int changesWidth: narrow ? Skin.sizes.composer : Skin.sizes.projectChanges
    readonly property int actionsWidth: narrow ? Skin.sizes.button : Skin.sizes.button * 2 + Skin.space.md
    readonly property string query: field.text.trim().toLowerCase()
    readonly property var matches: repos.filter(r => (!changed || r.files)
        && [r.key, r.dir, r.branch].join(" ").toLowerCase().includes(query))
        .sort((a, b) => b.primary - a.primary || !!b.files - !!a.files || a.index - b.index)
    readonly property bool full: width > Skin.limits.projects
    spacing: 0

    RowLayout {
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.topMargin: Skin.space.headerGap
        Layout.bottomMargin: Skin.space.md
        spacing: view.mobile ? Skin.space.md : Skin.space.lg
        Search {
            id: field
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            Layout.maximumWidth: view.mobile ? view.width : Skin.sizes.projectDirectory
            objectName: "project-copy-search"
            placeholderText: view.mobile ? view.labels.projectPathFilter : view.labels.projectRepoFilter
            clearLabel: view.labels.clear
        }
        DeskButton {
            objectName: "project-changed"
            visible: view.modified > 0 || view.changed
            text: view.narrow ? String(view.modified) : view.labels.projectChanged + "  " + view.modified
            symbol: "filter"
            description: view.labels.projectFilter
            selected: view.changed
            flatStyle: false
            onClicked: view.changed = !view.changed
        }
        Item {
            visible: !view.mobile
            Layout.fillWidth: true
            Layout.preferredWidth: 1
        }
        RowLayout {
            visible: view.full && view.checked && !view.session.status.busy && !view.session.gitFailure
            Layout.fillWidth: false
            spacing: Skin.space.sm
            Glyph {
                name: "finished"
                size: Skin.sizes.iconSmall
                ink: Skin.colors.ok
            }
            Caption {
                text: view.labels.projectAvailable
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
            }
        }
        DeskButton {
            visible: !view.session.archive && !!view.session.item?.repos?.length
            enabled: !view.session.status.busy
            flatStyle: true
            objectName: "project-check"
            description: view.labels.projectCheck
            onClicked: view.session.readTab()
            symbol: "refresh"
        }
        DeskButton {
            objectName: "project-add-copy"
            visible: !view.session.archive
            enabled: view.session.writable && view.repos.length < 32
            description: view.labels.projectAddFolder
            onClicked: view.page.editRepo()
            symbol: "plus"
            text: view.mobile ? "" : view.labels.projectAdd
            ink: Skin.colors.accent
        }
    }

    Notice {
        visible: !!view.session.gitFailure
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.bottomMargin: Skin.space.md
        message: view.labels[view.session.gitFailure] || view.labels.invalid
        closeLabel: view.labels.close
        onDismiss: view.session.gitFailure = ""
    }
    Rectangle {
        visible: !view.mobile
        Layout.fillWidth: true
        Layout.leftMargin: view.inset
        Layout.rightMargin: view.inset
        Layout.preferredHeight: Skin.sizes.button
        color: Skin.colors.side
        radius: Skin.radius.button
        RowLayout {
            anchors.fill: parent
            anchors.leftMargin: Skin.space.lg
            anchors.rightMargin: Skin.space.md
            spacing: Skin.space.lg
            component Heading: Caption {
                color: Skin.colors.muted
                font.pixelSize: Skin.text.caption
                font.weight: Skin.text.medium
            }
            Heading {
                text: view.labels.projectKeyPath
                Layout.fillWidth: true
                Layout.minimumWidth: 0
            }
            Heading {
                text: view.labels.projectBranch
                Layout.preferredWidth: view.branchWidth
            }
            Heading {
                text: view.narrow ? view.labels.projectChanges : view.labels.projectStatus
                Layout.preferredWidth: view.changesWidth
            }
            Item {
                Layout.preferredWidth: view.actionsWidth
            }
        }
    }

    ListView {
        id: list
        objectName: "project-copies"
        Layout.fillWidth: true
        Layout.fillHeight: true
        Layout.minimumHeight: 0
        Layout.minimumWidth: 0
        Layout.bottomMargin: view.mobile ? 0 : Skin.space.md
        Layout.leftMargin: view.mobile ? Skin.space.xs : view.inset
        Layout.rightMargin: view.mobile ? Skin.space.xs : view.inset
        boundsBehavior: Flickable.StopAtBounds
        clip: true
        model: view.matches
        ScrollBar.vertical: ScrollBar {}
        StateMessage {
            visible: list.count === 0
            anchors.centerIn: parent
            width: parent.width - view.inset * 2
            labels: view.labels
            filtered: !!view.query || view.changed
            busy: view.session.status.busy
            emptyText: view.labels.projectNoFolders
        }
        delegate: CopyRow {
            required property int index
            required property var modelData
            objectName: "project-copy-" + modelData.key
            repo: modelData
            panel: view
            width: list.width
            height: view.mobile ? Skin.sizes.taskRow + Skin.space.xl : Skin.sizes.formRow + Skin.space.micro
            last: index === list.count - 1
        }
    }
}
