import QtQuick
import QtTest
import "../../client/ui/components"
import "../../client/ui/theme"

TestCase {
    name: "ActionMenu"
    width: 280
    height: 220
    when: windowShown

    Item {
        id: source
        anchors.fill: parent

        ActionMenu {
            id: menu
            ActionMenuItem {
                id: first
                text: "Скопировать выделенное"
                symbol: "copy"
            }
            ActionMenuItem {
                text: "Скопировать ссылку"
                detail: "https://example.org/" + "a".repeat(90)
            }
            ActionMenuSeparator {}
            ActionMenuItem {
                text: "Скопировать сообщение"
            }
            ActionMenuItem {
                text: "Цитировать выделенное"
            }
            ActionMenuItem {
                id: last
                text: "Выделить всё"
            }
        }
    }

    /**
     * В низком окне первые подписи переносятся после открытия. Переход на
     * последнюю команду сразу после вызова должен показать её целиком.
     */
    function test_compact() {
        failOnWarning(/.*/)
        const zoom = Skin.zoom
        const touch = Skin.touch
        try {
            Skin.touch = true
            Skin.zoom = 1.5
            menu.openAt(source, Qt.point(source.width - 1, source.height - 1), true)
            tryCompare(menu, "opened", true)
            compare(menu.modal, true)
            compare(menu.dim, false)
            tryCompare(first, "activeFocus", true)
            verify(first.height >= Skin.sizes.menuItem)
            verify(menu.x >= 0 && menu.y >= 0)
            verify(menu.x + menu.width * menu.scale <= menu.parent.width + 1)
            verify(menu.y + menu.height * menu.scale <= menu.parent.height + 1)

            keyClick(Qt.Key_Up)
            tryCompare(last, "activeFocus", true)
            const scroll = menu.contentItem
            tryVerify(() => scroll.contentY > 0
                && last.y + last.height <= scroll.contentY + scroll.height + 1)
            keyClick(Qt.Key_Tab)
            tryCompare(first, "activeFocus", true)
            tryCompare(scroll, "contentY", 0)
            keyClick(Qt.Key_Escape)
            tryCompare(menu, "visible", false)
        } finally {
            menu.close()
            Skin.zoom = zoom
            Skin.touch = touch
        }
    }
}
