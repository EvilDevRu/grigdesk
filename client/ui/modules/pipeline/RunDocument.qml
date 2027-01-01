import QtQuick
import "../../components"
import "../../theme"

MarkdownDocument {
    required property var panel
    readonly property bool titled: formatted && /^\s*#{1,2}\s+\S/.test(source)
    formatter: panel.feed.desk.markdown
    formatted: source.length < 120000
    leading: Skin.text.reading
    font.pixelSize: width >= Skin.limits.form ? Skin.text.brand : Skin.text.label
    documentStyle: ({
        line: Skin.colors.line,
        surface: Skin.colors.side,
        code: Skin.colors.hover,
        padding: width >= Skin.limits.form ? Skin.space.row : Skin.space.xs,
        border: Skin.sizes.border
    })
    width: parent.width
    onLinkActivated: link => {
        if (!panel.host.reader.openWebLink(link)) {
            panel.notify(panel.labels.pipeLinkFailed, true)
        }
    }
}
