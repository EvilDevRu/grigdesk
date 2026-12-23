pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/components"
import "../../client/ui/theme"

Item {
    id: screen
    width: 320
    height: 256

    GrigDeskMark {
        // Координаты отсчётов заданы в пикселях снимка при любой плотности экрана.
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
         * В прямоугольном слоте знак остаётся квадратным и выровненным по центру.
         * Проверяем отрисованные грани, белую букву и поле за пределами знака.
         */
        function test_accent() {
            const styles = [
                {tint: 1},
                {
                    theme: 1,
                    tint: 2
                },
                {
                    theme: 3,
                    customAccent: "#001636"
                }
            ]

            for (const style of styles) {
                Skin.appearance = Object.assign({}, Skin.options.defaults, style)
                // После коррекции контраста округляем цвет до восьми бит на канал, как в снимке.
                const accent = String(Skin.colors.accent)
                tryVerify(() => String(grabImage(screen).pixel(260, 120)) === accent)

                const image = grabImage(screen)
                compare(String(image.pixel(140, 235)), accent)
                compare(image.pixel(140, 35), MarkGeometry.faceColor)
                compare(image.pixel(140, 70), MarkGeometry.letterColor)
                compare(image.pixel(280, 120), image.pixel(8, 120))
            }
        }
    }
}
