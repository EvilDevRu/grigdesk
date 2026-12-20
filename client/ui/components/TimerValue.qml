import QtQuick
import "../services"
import "../theme"

Caption {
    required property var task
    required property double now
    text: task ? Format.elapsed(task, now) : ""
    color: Skin.colors.ok
    font.family: Skin.text.mono
    font.pixelSize: Skin.text.label
    font.weight: Skin.text.strong
}
