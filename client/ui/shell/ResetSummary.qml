pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../services"
import "../theme"

Rectangle {
    id: card

    required property var panel
    required property var count
    required property bool stale
    signal showDetails()

    readonly property var labels: panel.labels
    readonly property var reader: panel.desk.readers.resetForecast ?? null
    readonly property double now: panel.feed.now
    readonly property bool expanded: !!report && card.panel.desk.profile.resetDetails
    readonly property bool narrow: width < Skin.limits.usageStack - Skin.space.xxl
    readonly property bool showCountdown: !report?.stale && report?.deadlineAt > now
    readonly property bool recent: !!report?.resetAt && !report.stale
        && now >= report.resetAt && now - report.resetAt < 86400000
    readonly property string banks: !Number.isFinite(count) ? labels.resetUnknown
        : Format.plural(panel.desk.language, count, labels.resetBankOne, labels.resetBankFew,
            labels.resetBankMany)
    readonly property var report: panel.feed.forecast.report

    objectName: "resetSummary"
    implicitHeight: body.implicitHeight + Skin.space.sm * 2
    radius: Skin.radius.menu
    color: Qt.tint(Skin.colors.side, Qt.alpha(Skin.colors.hover, 0.65))

    /**
     * Время события общее для всех аккаунтов. Отсчёт пересчитывается
     * по часам панели, даже если в эту минуту не было запроса квоты.
     */
    function age(stamp) {
        if (!stamp || stamp > now) {
            return "—"
        }
        const minutes = Math.floor((now - stamp) / 60000)
        if (!minutes) {
            return labels.resetJustNow
        }
        if (minutes < 60) {
            return labels.resetMinutes.replace("{count}", minutes)
        }
        if (minutes < 1440) {
            return labels.resetHours.replace("{count}", Math.floor(minutes / 60))
        }
        return labels.resetDays.replace("{count}", Math.floor(minutes / 1440))
    }

    function stamp(at) {
        return Format.sameDate(at, now) ? labels.resetToday.replace("{time}", Format.time(at))
            : Format.date(at, true) + " " + Format.time(at)
    }

    /**
     * Дни считаем по оставшимся секундам, независимо от местной полуночи.
     * На последней неполной секунде отсчёт ещё не должен показывать ноль.
     */
    function countdown(at) {
        const seconds = Math.ceil((at - now) / 1000)
        const days = Math.floor(seconds / 86400)
        const clock = Format.duration(seconds % 86400)

        return days ? labels.resetCountdownDays.replace("{days}", days).replace("{time}", clock) : clock
    }

    ColumnLayout {
        id: body
        x: Skin.space.row
        y: Skin.space.sm
        width: card.width - 2 * x
        spacing: Skin.space.sm

        GridLayout {
            columns: card.narrow ? 2 : 4
            columnSpacing: Skin.space.lg
            rowSpacing: Skin.space.xs
            Layout.fillWidth: true

            RowLayout {
                Layout.row: 0
                Layout.column: 0
                Layout.fillWidth: true
                Layout.preferredWidth: Skin.sizes.usageProvider - Skin.space.gutter
                spacing: Skin.space.sm
                Glyph {
                    id: jar
                    name: "resetJar"
                    ink: card.stale || !card.count ? Skin.colors.muted : Skin.colors.accent
                    size: card.expanded ? Skin.sizes.avatarSmall : Skin.sizes.iconTitle
                    Glyph {
                        anchors.fill: parent
                        size: jar.size
                        visible: card.count > 0
                        name: "resetFill"
                        ink: jar.ink
                        strokeWidth: 0
                    }
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 0
                    Caption {
                        objectName: "resetStock"
                        Layout.fillWidth: true
                        text: card.expanded || card.narrow || !Number.isFinite(card.count)
                            ? card.banks : card.banks + " " + card.labels.resetReserve
                        font.pixelSize: card.expanded ? Skin.text.label : Skin.text.caption
                        font.weight: Skin.text.strong
                        color: jar.ink
                        wrapMode: Text.Wrap
                    }
                    Caption {
                        visible: card.expanded
                        text: card.labels.resetReserve
                        font.pixelSize: Skin.text.meta
                        color: Skin.colors.soft
                    }
                }
            }

            Rectangle {
                Layout.row: 0
                Layout.column: 1
                visible: !!card.report && !card.narrow
                implicitWidth: Skin.sizes.border
                implicitHeight: card.expanded ? Skin.space.gutter : Skin.space.xl
                color: Qt.alpha(Skin.colors.muted, 0.35)
            }

            RowLayout {
                visible: !!card.report
                Layout.row: card.narrow ? 1 : 0
                Layout.column: card.narrow ? 0 : 2
                Layout.columnSpan: card.narrow ? 2 : 1
                Layout.fillWidth: true
                Layout.preferredWidth: Skin.sizes.usageProvider + Skin.space.gutter
                spacing: Skin.space.sm

                Glyph {
                    name: card.recent ? "resetDone" : "timer"
                    ink: card.recent ? Skin.colors.ok : Skin.colors.muted
                    size: card.expanded ? Skin.sizes.iconTitle : Skin.sizes.iconSmall
                }
                ColumnLayout {
                    Layout.fillWidth: true
                    spacing: 0
                    Caption {
                        objectName: "resetEvent"
                        Layout.fillWidth: true
                        wrapMode: Text.Wrap
                        font.pixelSize: Skin.text.caption
                        font.weight: card.expanded ? Skin.text.strong : Skin.text.medium
                        color: card.report?.stale ? Skin.colors.pending
                            : card.recent ? Skin.colors.ok : Skin.colors.soft
                        text: {
                            const title = card.recent && card.expanded ? card.labels.resetDone
                                : card.labels.resetGlobal
                            const age = card.expanded ? "" : " · " + card.age(card.report?.resetAt)
                            return title + age + (card.report?.stale ? " · " + card.labels.usageStale : "")
                        }
                    }
                    Caption {
                        visible: card.expanded
                        Layout.fillWidth: true
                        font.pixelSize: Skin.text.meta
                        color: Skin.colors.soft
                        wrapMode: Text.Wrap
                        text: card.report?.resetAt ? card.stamp(card.report.resetAt) + " · "
                            + card.age(card.report.resetAt) : "—"
                    }
                }
            }

            DeskButton {
                objectName: "resetToggle"
                visible: !!card.report
                Layout.row: 0
                Layout.column: card.narrow ? 1 : 3
                Layout.alignment: Qt.AlignRight
                text: card.labels.resetForecast
                font.pixelSize: Skin.text.caption
                flatStyle: true
                ink: Skin.colors.accent
                selected: card.expanded
                symbol: card.expanded ? "resetTrend" : ""
                iconSize: Skin.sizes.iconSmall
                dropdown: true
                dropdownOpen: card.expanded
                onClicked: {
                    card.panel.desk.profile.resetDetails = !card.expanded
                    if (card.expanded) {
                        Qt.callLater(card.showDetails)
                    }
                }
            }
        }

        GridLayout {
            visible: card.showCountdown
            Layout.fillWidth: true
            columns: card.narrow ? 1 : 2
            columnSpacing: Skin.space.md
            rowSpacing: Skin.space.xs

            Caption {
                objectName: "resetCountdownLabel"
                Layout.fillWidth: true
                Layout.minimumWidth: 0
                font.pixelSize: Skin.text.caption
                color: Skin.colors.soft
                wrapMode: Text.Wrap
                text: {
                    if (!card.showCountdown) {
                        return ""
                    }

                    const label = card.report.observationOnly
                        ? card.labels.resetObservationEnd : card.labels.resetDeadline

                    // Сайт подписывает конец окна с точностью до следующей минуты.
                    // Для самого отсчёта и его скрытия нужна исходная отметка.
                    const minute = Math.ceil(card.report.deadlineAt / 60000) * 60000

                    return label.replace("{time}", card.stamp(minute))
                }
            }

            RowLayout {
                Layout.alignment: card.narrow ? Qt.AlignLeft : Qt.AlignRight
                spacing: Skin.space.lg
                Caption {
                    objectName: "resetScore"
                    visible: Number.isFinite(card.report?.deadlineScore)
                    text: Format.percent(card.report?.deadlineScore)
                    font.pixelSize: Skin.text.caption
                    font.weight: Skin.text.strong
                    color: Skin.colors.accent
                }
                Caption {
                    objectName: "resetCountdown"
                    font.family: Skin.text.mono
                    font.pixelSize: Skin.text.label
                    font.weight: Skin.text.strong
                    color: Skin.colors.pending
                    text: card.showCountdown ? card.countdown(card.report.deadlineAt) : ""
                }
            }
        }

        ResetProbabilities {
            visible: card.expanded
            Layout.fillWidth: true
            labels: card.labels
            report: card.report
            grantAge: card.age(card.report?.grantAt)
            onOpenSource: card.reader.openWebLink(card.report.homepage)
        }
    }
}
