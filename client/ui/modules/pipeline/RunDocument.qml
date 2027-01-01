import QtQuick
import "../../components"
import "../../theme"

MarkdownDocument {
    required property var panel
    formatter: panel.feed.desk.markdown
    formatted: source.length < 120000
    leading: Skin.text.reading
    width: parent.width
    onLinkActivated: link => {
        if (!panel.host.reader.openWebLink(link)) {
            panel.notify(panel.labels.pipeLinkFailed, true)
        }
    }
}
