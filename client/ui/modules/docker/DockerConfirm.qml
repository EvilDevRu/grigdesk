pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../theme"

Sheet {
    id: sheet
    required property var pane
    readonly property var labels: pane.labels
    readonly property var fmt: pane.fmt
    readonly property bool reporting: !request
    readonly property bool project: request?.target === "projects"
    readonly property bool prune: request?.kind === "prune"
    readonly property bool destructive: ["remove", "stop", "kill", "prune"].includes(command)
    readonly property string verb: fmt.commands[command] || ""
    readonly property string title: reporting ? labels.dockerReport : prune ? labels.dockerPruneTitle
        : (project ? labels.dockerGroupTitle : labels.dockerConfirmTitle)
            .replace("{action}", verb).replace("{name}", () => subject)
    property var request: null
    property string command: ""
    property string subject: ""
    property string message: ""
    property var rows: []

    parent: pane.Overlay.overlay || pane
    targetWidth: Skin.sizes.usageWidth
    targetHeight: Math.min(availableHeightUnits - Skin.space.gutter,
        Math.max(Skin.sizes.dockerFilter, column.implicitHeight + padding * 2))

    // Собираем снимок всей группы до открытия диалога. Пауза отличается
    // от остановки, перезапуск затронет и ранее остановленные контейнеры.
    function groupRows(all) {
        const result = []
        const groups = [
            {
                label: labels.dockerGroupActive,
                entries: all.filter(c => c.state === "running")
            },
            {
                label: labels.dockerPaused,
                entries: all.filter(c => c.state === "paused")
            },
            {
                label: labels.dockerGroupStopped,
                entries: all.filter(c => fmt.stopped(c))
            },
            {
                label: labels.dockerGroupOthers,
                showState: true,
                entries: all.filter(c => !["running", "paused"].includes(c.state) && !fmt.stopped(c))
            }
        ]
        for (const group of groups) {
            if (group.entries.length) {
                result.push({
                    heading: group.label,
                    detail: String(group.entries.length)
                })
                for (const c of group.entries) {
                    const port = fmt.port(c)
                    result.push({
                        name: c.name,
                        info: c.image,
                        detail: group.showState ? fmt.status(c)
                            : port ? ":" + port.published : "",
                        state: c.state
                    })
                }
            }
        }
        return result
    }

    // Идентификатор для удаления берём из текущей записи. Имя тега
    // или видимая часть хэша никогда не заменяют полный ID ресурса.
    function ask(target, item, action) {
        command = action
        const id = target === "projects" ? item.key : item.id || item.name
        const kind = action === "remove" ? "remove" : "action"
        request = {
            target: target,
            id: id,
            kind: kind,
            action: action
        }
        subject = project ? item.key : fmt.title(target, item)
        if (project) {
            rows = groupRows(item.all)
            const note = action === "restart" ? labels.dockerGroupRestart
                : action === "stop" ? labels.dockerGroupStop : ""
            message = labels.dockerGroupHint + (note ? " " + note : "")
        } else {
            const container = target === "containers"
            const hint = container ? labels.dockerRemoveContainerHint : labels.dockerRemoveHint
            message = action === "remove" ? hint : action === "kill" ? labels.dockerKillHint
                : ["stop", "restart"].includes(action) ? labels.dockerStopHint : labels.dockerActionHint
            rows = [{
                name: container ? item.image : fmt.categories[target],
                info: id,
                detail: container ? fmt.status(item) : ""
            }]
        }
        open()
    }

    // Перед записью перечисляем именно выбранные группы. Расширенная
    // очистка образов и удаление томов требуют отдельных пояснений.
    function cleanup(keys, allImages) {
        command = "prune"
        request = {
            kind: "prune",
            targets: keys,
            allImages: allImages
        }
        message = labels.dockerPruneHint + " " + labels.dockerRemoveHint
        if (keys.includes("volumes")) {
            message += " " + labels.dockerPruneVolumeWarning
        }
        rows = keys.map(key => ({name: fmt.pruneName(key, allImages)}))
        open()
    }

    // Сохраняем и удачные, и неудачные шаги. Серверный текст выводится
    // только как обычная строка, без разбора разметки или ссылок.
    function report() {
        const result = pane.writer.result
        request = null
        command = ""
        message = pane.writer.partial ? labels.dockerPartial : labels.dockerDone
        if (result.results) {
            rows = result.results.map(item => ({
                name: item.name,
                info: item.message || "",
                ok: item.ok
            }))
        } else {
            rows = Object.entries(result.report || {}).map(([key, row]) => ({
                name: fmt.categories[key],
                info: row.error || labels.dockerRemoved.replace("{count}", row.removed)
                    .replace("{size}", fmt.bytes(row.freed)),
                ok: !row.error
            }))
        }
        open()
    }

    onOpened: list.positionViewAtBeginning()

    contentItem: ColumnLayout {
        id: column
        spacing: Skin.space.lg
        RowLayout {
            Layout.fillWidth: true
            Glyph {
                name: sheet.reporting ? "info" : sheet.project ? "layers" : sheet.fmt.symbols[sheet.command]
                ink: sheet.destructive ? Skin.colors.warn : Skin.colors.accent
                size: Skin.sizes.iconTitle
            }
            Caption {
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.panelTitle
                font.weight: Skin.text.strong
                wrapMode: Text.Wrap
                maximumLineCount: 3
                text: sheet.title
            }
            DeskButton {
                objectName: "docker-dismiss"
                flatStyle: true
                symbol: "close"
                description: sheet.labels.close
                onClicked: sheet.close()
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        ListView {
            id: list
            objectName: "docker-confirm-rows"
            Layout.fillWidth: true
            Layout.fillHeight: true
            Layout.minimumHeight: 0
            implicitHeight: contentHeight
            model: sheet.rows
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            header: Caption {
                width: list.width
                text: sheet.message
                wrapMode: Text.Wrap
                lineHeight: Skin.text.reading
                elide: Text.ElideNone
                bottomPadding: Skin.space.xl
                color: Skin.colors.soft
            }
            delegate: DockerResultRow {
                required property var modelData
                row: modelData
                width: list.width
            }
        }
        Separator {
            Layout.fillWidth: true
        }
        RowLayout {
            Layout.fillWidth: true
            spacing: Skin.space.md
            Item {
                Layout.fillWidth: true
            }
            DeskButton {
                objectName: "docker-cancel"
                text: sheet.reporting ? sheet.labels.close : sheet.labels.cancel
                onClicked: sheet.close()
            }
            DeskButton {
                objectName: "docker-confirm"
                visible: !sheet.reporting
                Layout.minimumWidth: 0
                enabled: sheet.pane.writable
                symbol: sheet.fmt.symbols[sheet.command] || ""
                text: sheet.verb
                primary: !sheet.destructive
                ink: sheet.destructive ? Skin.colors.warn : Skin.colors.accentInk
                onClicked: {
                    sheet.pane.writer.submit(sheet.request)
                    sheet.close()
                }
            }
        }
    }
}
