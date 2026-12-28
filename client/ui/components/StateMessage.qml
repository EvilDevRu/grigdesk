import QtQuick
import "../theme"

Caption {
    required property var labels
    property string emptyText: labels.noRows
    property string failure: ""
    property bool busy: false
    property string busyText: labels.loading
    property bool filtered: false

    text: busy ? busyText : failure ? labels[failure] || labels.invalid
        : filtered ? labels.noMatch : emptyText
    color: !busy && failure ? Skin.colors.warn : Skin.colors.muted
    horizontalAlignment: Text.AlignHCenter
    wrapMode: Text.Wrap
    elide: Text.ElideNone
}
