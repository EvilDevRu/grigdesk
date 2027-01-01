pragma ComponentBehavior: Bound
import QtQuick
import "../components"
import "../theme"

Item {
    id: strip

    required property var desk
    required property bool phone
    required property bool draggable
    property real rightInset: 0
    property int blockGap: Skin.space.tool

    readonly property alias panel: popup
    readonly property var providers: desk.catalog.providers
    readonly property int total: providers.length
    readonly property int inset: phone ? 0 : blockGap + divider.implicitWidth
    readonly property int logo: Skin.sizes.iconTitle
    readonly property real counter: total > 1 ? extraSize.advanceWidth : 0
    readonly property int padding: inset + (!draggable ? Skin.space.xs : phone ? Skin.space.md
        : Skin.space.xxl)
    readonly property real room: width - rightInset - padding
    readonly property int reserve: draggable && !phone ? Skin.sizes.button : 0

    // Сначала оставляем место для перетаскивания окна. Когда справа появляются
    // фоновые операции, группа может потерять стрелку или целиком уступить им место.
    readonly property int step: logo + Skin.space.row
    readonly property int ends: Skin.space.md * 2 + Skin.sizes.iconDetail
    readonly property bool full: (!desk.compact || total <= 2) && room >= ends + total * step + reserve
    readonly property real folded: ends + step + (total > 1 ? counter + Skin.space.row : 0)
    readonly property bool tight: !full && room < folded
    readonly property int shown: full ? total : total > 2 && room >= folded + step ? 2 : 1
    readonly property int extra: Math.max(0, total - shown)
    readonly property var updates: providers.filter(p => p.updateAvailable).map(p => p.name)
    readonly property real minWidth: Math.max(Skin.sizes.button, logo + Skin.space.xs * 2
        + (total > 1 ? Skin.space.xs + counter : 0))
    readonly property int compactWidth: Math.ceil(minWidth) + padding

    TextMetrics {
        id: extraSize
        font: more.font
        text: "+" + Math.max(0, strip.total - 1)
    }

    DeskButton {
        id: trigger
        objectName: "providerLimits"
        anchors.right: parent.right
        anchors.rightMargin: strip.inset + strip.rightInset
        anchors.verticalCenter: parent.verticalCenter
        visible: strip.total > 0 && strip.room >= strip.minWidth
        selected: popup.visible
        flatStyle: true
        leftPadding: strip.tight ? Skin.space.xs : Skin.space.md
        rightPadding: leftPadding
        implicitWidth: Math.max(implicitHeight, line.implicitWidth + leftPadding + rightPadding)
        description: strip.desk.labels.usageTitle + " · " + strip.providers.map(p => p.name).join(", ")
            + (strip.desk.catalog.fetching || strip.desk.catalog.error ? "\n" + (strip.desk.catalog.fetching
                ? strip.desk.labels.prefAgentLoading : strip.desk.labels.prefAgentProbeFailed) : "")
            + (strip.updates.length ? "\n" + strip.desk.labels.providerUpdateAvailable
                .replace("{providers}", strip.updates.join(", ")) : "")
        Accessible.selected: selected

        onClicked: popup.open()
        onVisibleChanged: {
            if (!visible && popup.visible) {
                popup.close()
            }
        }

        contentItem: Item {
            Row {
                id: line
                objectName: "providerIcons"
                anchors.centerIn: parent
                height: strip.logo
                spacing: strip.tight ? Skin.space.xs : Skin.space.row

                Repeater {
                    model: strip.providers.slice(0, strip.shown)

                    delegate: ProviderIcon {
                        required property var modelData
                        provider: modelData.id
                        providerColor: modelData.color
                        size: strip.logo

                        ProviderUpdateDot {
                            objectName: "providerUpdate-" + parent.provider
                            visible: !!parent.modelData.updateAvailable
                        }
                    }
                }

                Caption {
                    id: more
                    objectName: "providerOverflow"
                    visible: strip.extra > 0
                    anchors.verticalCenter: parent.verticalCenter
                    text: "+" + strip.extra
                    font.pixelSize: Skin.text.caption
                    font.weight: Skin.text.strong
                    color: Skin.colors.soft

                    ProviderUpdateDot {
                        objectName: "providerOverflowUpdate"
                        visible: strip.providers.slice(strip.shown).some(p => p.updateAvailable)
                    }
                }

                Glyph {
                    visible: !strip.tight
                    anchors.verticalCenter: parent.verticalCenter
                    name: "arrow"
                    rotation: popup.visible ? 180 : 0
                    size: Skin.sizes.iconDetail
                    ink: popup.visible ? Skin.colors.accent : Skin.colors.muted
                }
            }
        }
    }

    Separator {
        id: divider
        objectName: "providerSeparator"
        visible: trigger.visible && !strip.phone
        vertical: true
        anchors.right: parent.right
        anchors.rightMargin: strip.rightInset
        anchors.verticalCenter: parent.verticalCenter
    }

    UsagePopup {
        id: popup
        trigger: trigger
        anchorLeft: strip.parent.x + strip.x + trigger.x
        providers: strip.providers
        desk: strip.desk
    }
}
