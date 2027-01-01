import QtQuick
import GrigDesk.Text 1.0
import "../theme"

// Единственный форматировщик окна. Превью не зависит от темы, а цвета и
// интервалы полного сообщения должны обновляться вместе с настройками окна.
TextFormatter {
    function message(source, size) {
        return messageBlocks(source, {
            size: size,
            space: Skin.space.message,
            leading: Math.round(Skin.text.reading * 100),
            link: Skin.colors.accent,
            code: Skin.colors.hover
        })
    }
}
