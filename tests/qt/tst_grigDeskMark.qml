pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/components"
import "../../client/ui/theme"

Rectangle {
    id: screen
    width: 320
    height: 256
    color: Skin.colors.rail

    GrigDeskMark {
        id: mark
        // Отсчёты снимка заданы в физических пикселях при любой плотности экрана.
        width: screen.width / Screen.devicePixelRatio
        height: screen.height / Screen.devicePixelRatio
    }

    TestCase {
        name: "GrigDeskMark"
        when: windowShown

        function init() {
            failOnWarning(/.*/)
        }

        function cleanup() {
            Skin.appearance = Skin.options.defaults
            mark.lightSurface = Qt.binding(() => Skin.colors.light)
        }

        /**
         * Проверяем оба крыла и просвет между ними на реальном фоне шапки.
         * Прямоугольный слот даёт по 32 пикселя пустого места слева и справа.
         */
        function checkBird(color) {
            tryVerify(() => String(grabImage(screen).pixel(105, 60)) === color)

            const image = grabImage(screen)
            compare(String(image.pixel(164, 140)), color)
            compare(image.pixel(148, 112), screen.color)
            compare(image.pixel(154, 205), screen.color)
            compare(image.pixel(34, 45), screen.color)
            compare(image.pixel(282, 64), screen.color)
        }

        /**
         * Готовый и пользовательский акценты не перекрашивают знак.
         * На неизменно тёмном экране в иллюстрации нужен светлый силуэт и в светлой теме.
         */
        function test_fixedColors() {
            for (const theme of [0, 1, 2, 3]) {
                const light = theme === 1 || (theme === 2 && Skin.hints.colorScheme === Qt.ColorScheme.Light)
                const expected = light ? "#12131a" : "#bbaaff"

                for (const patch of [{tint: 2}, {customAccent: "#001636"}, {customAccent: "#ff2200"}]) {
                    Skin.appearance = Object.assign({}, Skin.options.defaults, {theme}, patch)
                    checkBird(expected)
                }
            }

            Skin.appearance = Object.assign({}, Skin.options.defaults, {theme: 1})
            mark.lightSurface = false
            checkBird("#bbaaff")
        }
    }
}
