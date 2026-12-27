pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Layouts
import "../components"
import "../services"
import "../theme"

ColumnLayout {
    id: table

    required property var labels
    required property var report
    required property string grantAge
    signal openSource()

    readonly property bool compact: width < Skin.limits.form
    readonly property real cell: compact ? Skin.sizes.usagePeriod - Skin.space.xl
        : Math.min(width / 4, Skin.sizes.usageProvider)
    spacing: Skin.space.sm

    component Heading: Caption {
        font.pixelSize: Skin.text.meta
        color: Skin.colors.muted
        wrapMode: Text.Wrap
    }

    component Chance: RowLayout {
        required property var amount

        Layout.preferredWidth: table.cell
        Layout.maximumWidth: table.cell
        spacing: Skin.space.sm

        ProgressTrack {
            Layout.fillWidth: true
            Layout.preferredHeight: Skin.space.xs
            Layout.leftMargin: Skin.space.lg
            visible: !table.compact && Number.isFinite(parent.amount)
            fill: table.report?.stale ? Skin.colors.muted : Skin.colors.accent
            color: Qt.alpha(fill, 0.2)
            value: (parent.amount ?? 0) / 100
        }
        Caption {
            objectName: "resetChance"
            Layout.fillWidth: true
            Layout.minimumWidth: Skin.sizes.button + Skin.space.md
            Layout.maximumWidth: table.compact ? table.cell : Layout.minimumWidth
            horizontalAlignment: Text.AlignRight
            font.pixelSize: Skin.text.caption
            font.weight: Skin.text.strong
            color: table.report?.stale ? Skin.colors.muted : Skin.colors.ink
            text: Format.percent(parent.amount)
        }
    }

    component Estimate: RowLayout {
        required property string title
        required property var values

        Layout.fillWidth: true
        spacing: Skin.space.md
        Caption {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: parent.title
            color: Skin.colors.soft
            font.pixelSize: Skin.text.caption
            wrapMode: Text.Wrap
        }
        Chance {
            amount: parent.values?.chance24h
        }
        Chance {
            amount: parent.values?.chance48h
        }
    }

    Separator {
        Layout.fillWidth: true
    }
    RowLayout {
        Layout.fillWidth: true
        spacing: Skin.space.md
        Heading {
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: table.labels.resetChance
        }
        Repeater {
            model: [24, 48]
            Heading {
                required property int modelData
                Layout.preferredWidth: table.cell
                horizontalAlignment: Text.AlignRight
                text: table.labels.resetHorizon.replace("{hours}", modelData)
            }
        }
    }
    Estimate {
        title: table.labels.resetGlobal
        values: table.report?.forecast
    }
    Estimate {
        visible: !!table.report?.combined
        title: table.labels.resetCombined
        values: table.report?.combined
    }
    Separator {
        Layout.fillWidth: true
    }
    GridLayout {
        Layout.fillWidth: true
        columns: table.compact ? 1 : 2
        rowSpacing: 0
        Heading {
            visible: !!table.report?.grantAt || !!table.report?.grantStale
            Layout.fillWidth: true
            Layout.minimumWidth: 0
            text: table.labels.resetGrant.replace("{age}", table.grantAge)
                + (table.report?.grantStale ? " · " + table.labels.usageStale : "")
            color: table.report?.grantStale ? Skin.colors.pending : Skin.colors.muted
        }
        DeskButton {
            Layout.alignment: Qt.AlignRight
            objectName: "resetSource"
            visible: !!table.report?.homepage
            Layout.maximumWidth: table.width
            text: table.report?.source ?? ""
            symbol: "external"
            flatStyle: true
            ink: Skin.colors.accent
            font.pixelSize: Skin.text.meta
            iconSize: Skin.sizes.iconDetail
            onClicked: table.openSource()
        }
    }
}
