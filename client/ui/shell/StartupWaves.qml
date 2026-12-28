pragma ComponentBehavior: Bound
import QtQuick
import "../theme"

Item {
    id: waves
    objectName: "startupWaves"
    property bool moving: false
    property bool fadeSides: false
    readonly property color accent: Skin.colors.accent
    readonly property bool animated: moving && visible && Skin.motion.wave > 0
    property real drift: 0

    clip: true
    opacity: Skin.colors.light ? 0.67 : 1

    // В движении меняются только координаты готовой текстуры. Сотни тонких
    // линий заново строим лишь при смене палитры или размеров области.
    SequentialAnimation on drift {
        running: waves.animated
        loops: Animation.Infinite
        NumberAnimation {
            from: 0
            to: 1
            duration: Skin.motion.wave
            easing.type: Easing.InOutSine
        }
        NumberAnimation {
            from: 1
            to: 0
            duration: Skin.motion.wave
            easing.type: Easing.InOutSine
        }
    }

    Canvas {
        id: fabric
        readonly property color accent: waves.accent
        readonly property bool faded: waves.fadeSides
        width: waves.width * 1.06
        height: waves.height
        x: (waves.width - width) * waves.drift
        onAccentChanged: requestPaint()
        onFadedChanged: requestPaint()

        // Соседние оттенки и блики строим от уже скорректированного акцента.
        // При нулевой насыщенности вся волна остаётся монохромной.
        function tone(shift, lightness) {
            const hue = (Math.max(0, accent.hslHue) + shift + 1) % 1

            return Qt.hsla(hue, accent.hslSaturation, lightness, 1)
        }

        // Складки в местах пересечения кривых образуются за счёт изменения
        // шага и плотности линий между двумя краями одной ленты.
        function ribbon(ctx, count, weight, edge, curve, power) {
            ctx.lineWidth = weight
            ctx.strokeStyle = edge

            for (let i = 0; i <= count; ++i) {
                const t = i / count
                const p = curve(t)

                ctx.globalAlpha = power(t)
                ctx.beginPath()
                ctx.moveTo(p[0], p[1])
                ctx.bezierCurveTo(p[2], p[3], p[4], p[5], p[6], p[7])
                ctx.bezierCurveTo(p[8], p[9], p[10], p[11], p[12], p[13])
                ctx.stroke()
            }
        }

        // Эллипсы мягко подсвечивают рельеф. Прозрачный край позволяет
        // показывать одну и ту же графику над тёмной и светлой подложкой.
        function glow(ctx, x, y, angle, radius, depth, color) {
            ctx.save()
            ctx.translate(x, y)
            ctx.rotate(angle)
            ctx.scale(1, depth / radius)

            const light = ctx.createRadialGradient(0, 0, 0, 0, 0, radius)

            light.addColorStop(0, Qt.alpha(color, 0.35))
            light.addColorStop(1, Qt.alpha(color, 0))
            ctx.fillStyle = light
            ctx.fillRect(-radius, -radius, 2 * radius, 2 * radius)
            ctx.restore()
        }

        onPaint: {
            const ctx = getContext("2d")

            ctx.reset()
            ctx.scale(width / 390, height / 350)
            ctx.translate(0, -365)
            glow(ctx, 308, 524, -0.61, 192, 97, tone(0.01, 0.55))
            glow(ctx, 57, 553, 0.44, 170, 71, tone(-0.06, 0.58))
            glow(ctx, 340, 585, -0.35, 204, 93, tone(0, 0.53))

            const back = ctx.createLinearGradient(0, 0, 390, 0)

            back.addColorStop(0, accent)
            back.addColorStop(0.36, tone(-0.04, 0.58))
            back.addColorStop(0.65, tone(0, 0.32))
            back.addColorStop(1, tone(0.025, 0.82))

            const front = ctx.createLinearGradient(0, 0, 390, 0)

            front.addColorStop(0, tone(-0.045, 0.64))
            front.addColorStop(0.46, tone(0, 0.75))
            front.addColorStop(0.68, tone(0.03, 0.94))
            front.addColorStop(0.78, tone(0.015, 0.8))
            front.addColorStop(1, tone(0, 0.51))

            ribbon(ctx, 65, 0.64, back, t => [
                -15, 522 + 153 * t,
                86, 390 + 225 * t, 188, 718 - 94 * t, 279, 547 + 83 * t,
                332, 450 + 117 * t, 374, 424 + 136 * t, 405, 417 + 194 * t
            ], t => 0.28 * (1 - t) ** 2 + 0.03)
            ribbon(ctx, 55, 0.72, back, t => [
                -12, 484 + 69 * t,
                102, 471 + 105 * t, 137, 689 - 38 * t, 287, 582 - 64 * t,
                354, 537 - 42 * t, 389, 535 - 82 * t, 406, 528 - 119 * t
            ], t => 0.58 * (1 - t) ** 2 + 0.1)
            ribbon(ctx, 66, 0.76, front, t => [
                -17, 604 + 58 * t,
                38, 528 + 50 * t, 128, 623 - 88 * t, 200, 568 + 17 * t,
                273, 512 + 126 * t, 293, 423 + 116 * t, 405, 437 + 94 * t
            ], t => 0.85 * (1 - t) ** 3 + 0.08)
            ribbon(ctx, 54, 0.64, back, t => [
                -10, 543 - 98 * t,
                75, 631 - 64 * t, 157, 497 + 89 * t, 262, 543 + 59 * t,
                307, 563 + 41 * t, 347, 580 - 130 * t, 405, 550 - 57 * t
            ], t => 0.6 * (1 - t) ** 2 + 0.04)

            if (faded) {
                const mask = ctx.createLinearGradient(0, 0, 390, 0)

                mask.addColorStop(0, "transparent")
                mask.addColorStop(0.18, accent)
                mask.addColorStop(0.78, accent)
                mask.addColorStop(0.94, "transparent")
                ctx.globalAlpha = 1
                ctx.globalCompositeOperation = "destination-in"
                ctx.fillStyle = mask
                ctx.fillRect(0, 365, 390, 350)
            }
        }
    }
}
