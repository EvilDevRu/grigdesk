pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Item {
    id: row
    required property var desk
    required property Pages pages
    required property int index
    required property string runId
    required property string role
    required property string text
    required property var files
    required property var results
    required property var progress
    required property int actionCount
    required property bool failedAction
    required property int dropped
    required property bool opened
    required property bool interrupted
    required property bool stopped
    required property string changed
    required property string modelName
    required property string provider
    required property string actualModel
    required property double sentAt
    required property double startedAt
    required property bool hit
    required property int stepHit
    required property string searchTerm
    readonly property string bodySearch: stepHit < 0 ? searchTerm : ""

    readonly property bool mine: role === "user"
    readonly property bool narrow: width < Skin.limits.conversation
    readonly property bool hovering: hover.hovered
    readonly property bool failed: role === "error" && !interrupted
    readonly property var prefs: desk.appearance
    readonly property var labels: desk.labels
    readonly property string dateKey: desk.day(sentAt)
    readonly property bool stamp: !!sentAt && prefs.time
    readonly property bool newDay: stamp && startsDay()
    readonly property bool latest: index === pages.count - 1
    readonly property int inset: narrow || failed ? 0 : Skin.sizes.avatar + Skin.space.lg

    readonly property var messageContent: contents.item

    // При обновлении строки модель вложений и шагов на миг пуста:
    // связи реплики не должны падать.
    readonly property int fileCount: files?.count || 0
    readonly property int resultCount: results?.count || results?.length || 0
    readonly property int progressCount: progress?.count || 0
    // Стабильная точка чтения для якоря прокрутки: текст реплики, а не край
    // делегата. Разделитель даты и раскрытые шаги над текстом меняют высоту
    // при объединении групп на границе страниц, сам текст остаётся ориентиром.
    property Item readingAnchor: bubble

    signal interacted()
    signal reveal(Item target)
    signal reply(string source)

    objectName: "message-" + index
    height: bubble.y + bubble.height

    /**
     * Только у готовой строки Loader уже задал ширину вопроса или ответа.
     * Более ранний замер при создании самой колонки пропускает переносы текста.
     */
    Component.onCompleted: {
        if (contents.status === Loader.Ready && messageContent) {
            messageContent.prepareLayout()
        }
    }

    /**
     * У старых ответов и служебных записей может не быть времени.
     * Сравниваем с предыдущей датированной репликой, чтобы не повторять разделитель.
     */
    function startsDay() {
        for (let i = index - 1; i >= 0; --i) {
            const previous = pages.get(i)?.sentAt
            if (previous) {
                return !Format.sameDate(sentAt, previous)
            }
        }
        return true
    }

    HoverHandler {
        id: hover
    }
    RowLayout {
        id: day
        width: parent.width
        visible: row.newDay
        spacing: Skin.space.sidebar
        Separator {
            Layout.fillWidth: true
        }
        Caption {
            text: row.dateKey === "earlier" ? Format.date(row.sentAt) : row.labels[row.dateKey]
            color: Skin.colors.muted
            font.pixelSize: Skin.text.caption
        }
        Separator {
            Layout.fillWidth: true
        }
    }

    Rectangle {
        id: bubble
        y: row.newDay ? day.implicitHeight + Skin.space.xxl : 0
        anchors.right: parent.right
        anchors.rightMargin: Skin.space.xs
        readonly property int pad: row.mine || row.failed ? Skin.space.panel : Skin.space.tiny
        width: Math.max(0, row.mine ? Math.min(row.width * 0.9, row.width - Skin.sizes.button,
            (row.messageContent?.natural || 0) + pad * 2) : row.width - Skin.space.xs)
        height: contents.implicitHeight + (row.mine || row.failed ? 2 * Skin.space.lg : 0)
        radius: Skin.radius.message
        bottomRightRadius: row.mine ? Skin.radius.xs : radius
        color: row.mine ? Skin.colors.bubble : row.failed ? Qt.alpha(Skin.colors.warn, 0.05)
            : row.hit ? Skin.colors.active : "transparent"
        border.color: row.hit ? Skin.colors.accent : row.mine ? Qt.alpha(Skin.colors.accent, 0.19)
            : row.failed ? Qt.alpha(Skin.colors.warn, 0.32) : "transparent"

        Loader {
            id: contents
            anchors.centerIn: parent
            width: Math.max(0, parent.width - bubble.pad * 2)
            sourceComponent: row.mine ? question : response
        }
        MessageCopy {
            visible: row.mine && !!row.text
            opacity: row.hovering || Skin.touch || visualFocus || hovered ? 1 : 0
            x: -width - Skin.space.xs
            anchors.verticalCenter: parent.verticalCenter
            desk: row.desk
            source: row.text
        }
    }

    Component {
        id: question
        Column {
            id: user
            readonly property int natural: Math.max(Math.ceil(body.implicitWidth) + Skin.space.micro
                + (clock.visible ? Math.ceil(clock.implicitWidth) + Skin.space.panel : 0),
                row.fileCount ? Skin.sizes.chatFiles : 0)
            spacing: Skin.space.md

            /**
             * Сначала учитываем переносы текста рядом со временем и ряды вложений.
             * До раскладки колонки высота пузыря равна лишь его отступам.
             */
            function prepareLayout() {
                questionLine.ensurePolished()
                questionFiles.forceLayout()
                user.forceLayout()
            }

            // Без текста ориентиром служит само содержимое: у вложений та же верхняя граница.
            Binding {
                target: row
                property: "readingAnchor"
                value: body.visible ? body : user
            }
            RowLayout {
                id: questionLine
                width: user.width
                spacing: Skin.space.panel
                MessageText {
                    id: body
                    Layout.fillWidth: true
                    Layout.minimumWidth: 0
                    desk: row.desk
                    searchTerm: row.bodySearch
                    messageSource: row.text
                    text: row.text || (row.fileCount ? "" : row.labels.empty)
                    visible: !!text
                }
                Caption {
                    id: clock
                    Layout.alignment: Qt.AlignBottom
                    visible: row.stamp
                    text: Format.time(row.sentAt)
                    color: Skin.colors.muted
                    font.pixelSize: Skin.text.caption
                }
            }
            MessageFiles {
                id: questionFiles
                width: user.width
                visible: !!row.fileCount
                desk: row.desk
                searchTerm: row.bodySearch
                files: row.files
            }
        }
    }

    Component {
        id: response
        ColumnLayout {
            id: answer
            spacing: Skin.space.message

            /**
             * Раскладываем тело ответа и колонку целиком до проверки высоты:
             * иначе раскрытые шаги и блоки кода дают поздний рост строки.
             */
            function prepareLayout() {
                progressRow.prepareLayout()
                reply.prepareLayout()
                resultCards.forceLayout()
                answerFiles.forceLayout()
                answer.ensurePolished()
            }

            // Ориентир — сам текст ответа: список шагов над ним может вырасти
            // при догрузке пояснений в первую группу.
            Binding {
                target: row
                property: "readingAnchor"
                value: reply.visible ? reply : answer
            }
            MessageAgent {
                Layout.fillWidth: true
                message: row
            }
            MessageProgress {
                id: progressRow
                Layout.leftMargin: row.inset
                Layout.fillWidth: true
                visible: !!row.progressCount || !!row.dropped
                message: row
                onResultRequested: path => resultCards.openPath(path)
            }
            MessageBody {
                id: reply
                Layout.fillWidth: true
                Layout.leftMargin: row.inset
                Layout.topMargin: Skin.space.xs
                visible: !!source && !row.interrupted
                desk: row.desk
                searchTerm: row.bodySearch
                source: row.text
                    || (row.fileCount || row.resultCount || row.progressCount ? "" : row.labels.empty)
                rich: row.role === "assistant" && row.prefs.markdown
                commandKey: row.role === "assistant" ? String(row.index) : ""
                onInteracted: row.interacted()
                onResultRequested: path => resultCards.openPath(path)
            }
            MessageResults {
                id: resultCards
                Layout.fillWidth: true
                Layout.leftMargin: row.inset
                visible: row.resultCount > 0
                desk: row.desk
                links: row.results
                bodyParts: row.interrupted ? [] : reply.parts
                rowIndex: row.index
                chatId: row.desk.chatId
            }
            MessageFiles {
                id: answerFiles
                Layout.leftMargin: row.inset
                Layout.fillWidth: true
                visible: !!row.fileCount
                desk: row.desk
                searchTerm: row.bodySearch
                files: row.files
            }
            Caption {
                Layout.leftMargin: row.inset
                visible: !row.interrupted && (row.stopped || row.failed && !!row.provider)
                text: row.stopped ? row.labels.chatStopped : row.labels.chatError
                font.pixelSize: Skin.text.caption
                color: row.failed ? Skin.colors.warn : Skin.colors.pending
            }
            Rectangle {
                Layout.fillWidth: true
                Layout.leftMargin: row.inset
                visible: row.interrupted
                implicitHeight: notice.implicitHeight + 2 * Skin.space.panel
                color: Skin.colors.panel
                border.color: Skin.colors.line
                border.width: Skin.sizes.border
                radius: Skin.radius.notice

                ColumnLayout {
                    id: notice
                    anchors.centerIn: parent
                    width: Math.max(0, parent.width - 2 * Skin.space.panel)
                    spacing: Skin.space.md
                    RowLayout {
                        Layout.fillWidth: true
                        Glyph {
                            name: "pause"
                            ink: Skin.colors.pending
                        }
                        Caption {
                            Layout.fillWidth: true
                            font.weight: Skin.text.strong
                            wrapMode: Text.Wrap
                            text: row.labels.chatShutdown
                        }
                    }
                    Caption {
                        Layout.fillWidth: true
                        visible: resume.visible
                        color: Skin.colors.soft
                        wrapMode: Text.Wrap
                        text: row.labels.chatResumeHint
                    }
                    DeskButton {
                        id: resume
                        objectName: "resumeInterrupted-" + row.index
                        Layout.maximumWidth: notice.width
                        primary: true
                        symbol: "play"
                        text: row.labels.chatResume
                        visible: row.interrupted && row.latest && row.desk.session.editable
                            && row.desk.session.canPost && !row.desk.runningIds?.has(row.desk.chatId)
                        onClicked: row.desk.session.perform("send", {
                            text: row.labels.chatResumeText,
                            resume: true,
                            files: []
                        })
                    }
                }
            }
            DeskButton {
                objectName: "editor-turn-" + row.index
                Layout.leftMargin: row.inset
                Layout.maximumWidth: answer.width - row.inset
                readonly property var dir: row.desk.selected?.workdir
                readonly property var paths: row.changed ? row.changed.split("\n") : []
                visible: paths.length > 0 && dir?.kind === "project"
                symbol: "code"
                text: Format.plural(row.desk.language, paths.length, row.labels.editorTurnOne,
                    row.labels.editorTurnFew, row.labels.editorTurnMany)
                description: row.labels.editorTurnOpen
                onClicked: row.desk.events.editorChanges({
                    project: dir.projectId,
                    repo: dir.repoKey || "",
                    root: dir.worktreePath || "",
                    paths
                })
            }
            Row {
                Layout.leftMargin: Math.max(0, row.inset - Skin.space.compact)
                Layout.maximumWidth: Math.max(0, answer.width - row.inset)
                visible: !!row.text && row.latest && !row.interrupted
                spacing: Skin.space.sm
                MessageCopy {
                    objectName: "copyMessage-" + row.index
                    desk: row.desk
                    source: row.text
                    withText: true
                }
                DeskButton {
                    objectName: "replyMessage-" + row.index
                    visible: !row.desk.selected?.archived && !row.desk.session.posting
                        && row.role === "assistant"
                    implicitHeight: Skin.touch ? Skin.sizes.button : Skin.sizes.avatarSmall
                    flatStyle: true
                    symbol: "reply"
                    iconSize: Skin.sizes.iconSmall
                    text: row.labels.chatReply
                    description: row.labels.chatQuote
                    font.pixelSize: Skin.text.caption
                    onClicked: row.reply(row.text)
                }
            }
        }
    }
}
