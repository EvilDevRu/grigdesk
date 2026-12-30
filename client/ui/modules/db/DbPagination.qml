pragma ComponentBehavior: Bound
import QtQuick
import QtQuick.Controls.Basic
import QtQuick.Layouts
import "../../components"
import "../../services"
import "../../theme"

RowLayout {
    id: bar
    required property var db
    required property int shown
    readonly property var labels: db.labels
    readonly property var tabs: db.tabs
    readonly property int count: db.result?.rows?.length || 0
    readonly property bool paging: tabs.canPage
    readonly property bool wide: width >= Skin.limits.dbToolbar
    readonly property int previous: tabs.earlier[tabs.earlier.length - 1] ?? 0
    readonly property string range: count && paging ? (tabs.offset + 1) + "–" + (tabs.offset + count)
        : String(count)
    readonly property string elapsed: labels.dbElapsed.replace("{time}", tabs.elapsed)

    Layout.fillWidth: true
    Layout.minimumWidth: 0
    spacing: Skin.space.xs
    enabled: !tabs.locked

    // Запоминаем фактическое смещение. Ограничение объёма ответа может
    // обрезать страницу раньше лимита строк, пропускать остаток нельзя.
    function page(offset, limit) {
        db.preparePage(tabs.condition, limit, offset)
    }

    DeskButton {
        objectName: "db-reload-page"
        visible: bar.paging
        symbol: "refresh"
        description: bar.labels.dbReloadPage
        flatStyle: true
        onClicked: bar.page(bar.tabs.offset, bar.tabs.limit)
    }
    Caption {
        objectName: "db-row-count"
        Layout.fillWidth: true
        Layout.minimumWidth: 0
        text: (bar.shown !== bar.count ? bar.shown + " / " : "") + bar.range
            + (bar.wide && !bar.tabs.properties ? "  ·  " + bar.elapsed : "")
        font.pixelSize: Skin.text.caption
        color: Skin.colors.muted
        ToolTip.visible: countHover.hovered
        ToolTip.text: bar.labels.dbCount.replace("{shown}", bar.shown).replace("{total}", bar.count)
            + (bar.tabs.properties ? "" : " · " + bar.elapsed)
        ToolTip.delay: Skin.motion.hint
        HoverHandler {
            id: countHover
        }
    }
    Choice {
        objectName: "db-limit"
        visible: bar.paging
        Layout.preferredWidth: Skin.sizes.dbLimit
        Layout.minimumWidth: 0
        flatStyle: true
        label: bar.labels.dbPageSize
        value: String(bar.tabs.limit)
        items: [25, 100, 250, 500, 1000].map(n => ({
            id: String(n),
            label: String(n)
        }))
        onPicked: id => bar.page(0, Number(id))
    }
    DeskButton {
        objectName: "db-prev"
        visible: bar.paging
        enabled: bar.tabs.offset > 0
        symbol: "left"
        description: bar.labels.dbPagePrev
        flatStyle: true
        onClicked: bar.page(bar.previous, bar.tabs.limit)
    }
    DeskButton {
        objectName: "db-next"
        visible: bar.paging
        enabled: bar.count > 0 && (bar.count >= bar.tabs.limit || !!bar.db.result?.truncated)
        symbol: "right"
        description: bar.labels.dbPageNext
        flatStyle: true
        onClicked: bar.page(bar.tabs.offset + bar.count, bar.tabs.limit)
    }
}
