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
         * Один экземпляр меняет цвет вместе с темой и предпросмотром акцента.
         * Для пользовательского цвета берём результат общей поправки контраста.
         */
        function test_accent() {
            const original = String(Skin.colors.accent)
            for (const theme of [0, 1, 2, 3]) {
                for (let tint = 0; tint < Skin.options.tints.length; ++tint) {
                    Skin.appearance = Object.assign({}, Skin.options.defaults, {theme, tint})
                    checkBird(String(Skin.colors.accents[tint]))
                }
                for (const customAccent of ["#001636", "#ff2200", "#ffffff"]) {
                    Skin.appearance = Object.assign({}, Skin.options.defaults, {theme, customAccent})
                    checkBird(String(Skin.colors.accent))
                }
            }

            Skin.appearance = Skin.options.defaults
            checkBird(original)
        }
    }
}
