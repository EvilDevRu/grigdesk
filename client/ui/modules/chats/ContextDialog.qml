pragma ComponentBehavior: Bound

import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

Sheet {
    id: pane
    required property var desk
    readonly property var session: desk.session
    readonly property var chat: session.selected || ({})
    readonly property var labels: desk.labels
    readonly property bool hasMemory: desk.localMode && !!chat.hasSession && !chat.archived
    readonly property bool canChange: hasMemory && session.editable

    targetWidth: Skin.sizes.accessWidth
    targetHeight: body.implicitHeight + 2 * padding

    function show() {
        if (!session.compacting) {
            scroll.contentY = 0
            open()
        }
    }

    /**
     * Закрываем подробности до вопроса. Пока он открыт, разговор может
     * измениться на другом устройстве или потерять подключение.
     */
    function request(kind, draftText) {
        if (!canChange) {
            return
        }

        const chatId = session.chatId

        close()
        confirmation.show(labels[kind + "Question"], labels[kind + "Hint"], labels[kind], () => {
            if (canChange && session.chatId === chatId) {
                session.perform(kind, draftText ? {text: draftText} : {})
            }
        })
    }

    function count(value) {
        return value == null ? "—" : Number(value).toLocaleString(Qt.locale(desk.language), "f", 0)
    }

    onCanChangeChanged: {
        if (!canChange) {
            confirmation.close()
        }
    }

    Connections {
        target: pane.session

        function onChatIdChanged() {
            pane.close()
            confirmation.close()
        }

        function onCompactingChanged() {
            if (pane.session.compacting) {
                pane.close()
            }
        }
    }

    // Подтверждение открывается и без панели подробностей, поэтому оба
    // окна привязаны к общему слою приложения независимо друг от друга.
    readonly property ConfirmAction prompt: ConfirmAction {
        id: confirmation
        parent: pane.parent
        prefix: "context"
        labels: pane.labels
    }

    component Metric: RowLayout {
        id: metric
        required property string label
        required property string value
        Layout.fillWidth: true
        spacing: Skin.space.md
        Caption {
            Layout.fillWidth: true
            text: metric.label
            color: Skin.colors.soft
            wrapMode: Text.Wrap
        }
        Caption {
            text: metric.value
            font.weight: Skin.text.medium
        }
    }

    contentItem: ColumnLayout {
        id: body
        objectName: "contextDetails"
        spacing: Skin.space.xl
        RowLayout {
            Layout.fillWidth: true
            Caption {
                Layout.fillWidth: true
                text: pane.labels.context
                font.pixelSize: Skin.text.pageTitle
                font.weight: Skin.text.strong
            }
            DeskButton {
                objectName: "contextClose"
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
            implicitHeight: stats.implicitHeight
            contentHeight: stats.implicitHeight
            contentWidth: width
            clip: true
            boundsBehavior: Flickable.StopAtBounds
            ScrollBar.vertical: ScrollBar {}
            ColumnLayout {
                id: stats
                width: scroll.width
                spacing: Skin.space.lg
                Rectangle {
                    Layout.fillWidth: true
                    implicitHeight: summary.implicitHeight + Skin.space.gutter
                    color: Skin.colors.base
                    radius: Skin.radius.card
                    RowLayout {
                        id: summary
                        anchors.fill: parent
                        anchors.margins: Skin.space.xl
                        spacing: Skin.space.xl
                        Item {
                            implicitWidth: Skin.sizes.contextRing
                            implicitHeight: implicitWidth
                            ContextRing {
                                id: meter
                                anchors.fill: parent
                                session: pane.session
                                thickness: Skin.sizes.progress
                            }
                            Caption {
                                anchors.centerIn: parent
                                text: pane.session.contextPercent
                                color: meter.tone
                                font.pixelSize: Skin.text.pageTitle
                                font.weight: Skin.text.strong
                            }
                        }
                        ColumnLayout {
                            Layout.fillWidth: true
                            spacing: Skin.space.xs
                            Caption {
                                Layout.fillWidth: true
                                text: Format.modelLabel(pane.session.displayModel,
                                    pane.chat.modelRef?.model || pane.chat.model) || pane.labels.model
                                font.weight: Skin.text.medium
                            }
                            Caption {
                                Layout.fillWidth: true
                                visible: !!pane.session.threshold
                                text: (pane.chat.contextIsEstimate ? "≈" : "")
                                    + pane.count(pane.chat.contextTokens)
                                font.pixelSize: Skin.text.resourceValue
                                font.weight: Skin.text.strong
                            }
                            Caption {
                                Layout.fillWidth: true
                                text: pane.session.threshold ? pane.labels.tokens : pane.labels.noUsage
                                color: Skin.colors.muted
                                wrapMode: Text.Wrap
                            }
                        }
                    }
                }
                Metric {
                    label: pane.labels.threshold
                    value: pane.count(pane.session.threshold || null)
                }
                Metric {
                    label: pane.labels.window
                    value: pane.count(pane.chat.contextWindow || null)
                }
                Separator { Layout.fillWidth: true }
                Metric {
                    label: pane.labels.input
                    value: pane.count(pane.chat.totalInputTokens)
                }
                Metric {
                    label: pane.labels.output
                    value: pane.count(pane.chat.totalOutputTokens)
                }
            }
        }
        Separator {
            Layout.fillWidth: true
            visible: pane.hasMemory
        }
        RowLayout {
            Layout.fillWidth: true
            visible: pane.hasMemory
            enabled: pane.canChange
            DeskButton {
                objectName: "contextForget"
                flatStyle: true
                text: pane.labels.forget
                ink: Skin.colors.warn
                onClicked: pane.request("forget")
            }
            Item { Layout.fillWidth: true }
            DeskButton {
                objectName: "contextCompact"
                primary: true
                text: pane.labels.compact
                onClicked: pane.request("compact")
            }
        }
    }
}
