pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/components"
import "../../client/ui/modules/chats"
import "../../client/ui/theme"

Item {
    id: screen
    width: 160
    height: 120

    ChatTile {
        id: tile
        x: 20
        y: 20
        index: 3
        project: "atlas"
        title: "Atlas"
        provider: "Codex"
    }

    TestCase {
        id: test
        name: "ChatTile"
        when: windowShown

        function init() {
            failOnWarning(/.*/)
            tile.running = false
            tile.waiting = false
            tile.backdrop = Skin.colors.side
        }

        function cleanup() {
            Skin.appearance = Skin.options.defaults
        }

        /**
         * Плитка занимает место одного аватара проекта. Бейдж исполнителя сидит
         * в его правом нижнем углу и немного выходит за край, кольцо работы
         * концентрично бейджу и остаётся в отступе строки, не трогая подписи.
         */
        function test_geometry() {
            const avatar = findChild(tile, "chatAvatar-3")
            const badge = findChild(tile, "chatBadge-3")
            const mark = findChild(tile, "chatProvider-3")
            const ring = findChild(tile, "chatRing-3")

            compare(tile.implicitWidth, Skin.sizes.avatarRow)
            compare(tile.implicitHeight, Skin.sizes.avatarRow)

            compare(avatar.size, Skin.sizes.avatarRow)
            compare(avatar.width, tile.implicitWidth)
            compare(avatar.project, "atlas")
            compare(avatar.title, "Atlas")
            compare(avatar.hasImage, false)

            compare(badge.width, Skin.sizes.agentBadge)
            compare(badge.radius, badge.width / 2)
            verify(badge.x + badge.width > avatar.width)
            verify(badge.y + badge.height > avatar.height)
            verify(badge.x < avatar.width && badge.y < avatar.height)

            compare(mark.size, Skin.sizes.agentBadgeIcon)
            compare(mark.provider, "Codex")
            compare(mark.x + mark.width / 2, badge.width / 2)
            compare(mark.y + mark.height / 2, badge.height / 2)
            verify(Qt.colorEqual(tile.ink, mark.ink))

            compare(ring.width, Skin.sizes.agentBadgeRing)
            compare(ring.x + ring.width / 2, badge.x + badge.width / 2)
            compare(ring.y + ring.height / 2, badge.y + badge.height / 2)
            verify(ring.x + ring.width - tile.implicitWidth <= Skin.space.row)
            compare(ring.visible, false)
        }

        /**
         * Кольцо работающего чата не двигает ни аватар, ни бейдж.
         * Яркость и угол меняются только у дуги. Без анимации дуга яркая и неподвижная.
         */
        function test_running() {
            const avatar = findChild(tile, "chatAvatar-3")
            const badge = findChild(tile, "chatBadge-3")
            const mark = findChild(tile, "chatProvider-3")
            const ring = findChild(tile, "chatRing-3")

            const layout = [tile.implicitWidth, tile.implicitHeight, avatar.x, avatar.y,
                badge.x, badge.y, mark.x, mark.y]

            tile.running = true

            compare(ring.visible, true)

            const before = ring.rotation

            tryVerify(() => ring.opacity < 0.8)

            verify(ring.rotation !== before)
            compare(mark.opacity, 1)
            compare(avatar.opacity, 1)
            compare(badge.opacity, 1)
            compare([tile.implicitWidth, tile.implicitHeight, avatar.x, avatar.y,
                badge.x, badge.y, mark.x, mark.y], layout)
            compare(tile.rotation, 0)
            compare(avatar.rotation, 0)
            compare(badge.rotation, 0)
            compare(mark.rotation, 0)

            tile.running = false

            compare(ring.visible, false)
            compare(ring.opacity, 1)

            tile.running = true
            tryVerify(() => ring.opacity < 0.8)

            Skin.appearance = Object.assign({}, Skin.options.defaults, {motion: 0})

            compare(Skin.motion.spin, 0)
            compare(ring.visible, true)
            compare(ring.opacity, 1)

            const still = ring.rotation

            wait(200)

            compare(ring.rotation, still)
            compare(ring.opacity, 1)
        }

        /**
         * Дуга берёт акцент темы, пока нет запроса. Для сравнения цветов берём
         * пиксель с полным покрытием, вдали от сглаженного края дуги.
         */
        function test_painted() {
            const badge = findChild(tile, "chatBadge-3")
            const ring = findChild(tile, "chatRing-3")

            tile.backdrop = "#123456"

            compare(badge.color, "#123456")

            for (const style of [{}, {theme: 1}, {customAccent: "#88bbff"}]) {
                Skin.appearance = Object.assign({}, Skin.options.defaults, style, {motion: 0})
                tile.running = false

                const idle = grabImage(screen)

                tile.running = true
                wait(50)

                const busy = grabImage(screen)
                const accent = Skin.colors.accent
                verify(!Qt.colorEqual(accent, Skin.colors.pending))
                const center = Qt.point(tile.x + ring.x + ring.width / 2,
                    tile.y + ring.y + ring.height / 2)
                const radius = (ring.width - Skin.sizes.stroke) / 2
                const lit = []
                let closest = 1
                let point

                for (let angle = 0; angle < 360; angle += 5) {
                    const direction = Qt.vector2d(Math.cos(angle * Math.PI / 180),
                        Math.sin(angle * Math.PI / 180))
                    const x = Math.floor(center.x + radius * direction.x)
                    const y = Math.floor(center.y + radius * direction.y)
                    const pixel = busy.pixel(x, y)

                    if (distance(pixel, idle.pixel(x, y)) > 0.12) {
                        lit.push(angle)
                        const delta = distance(pixel, accent)
                        if (delta < closest) {
                            closest = delta
                            point = Qt.point(x, y)
                        }
                    }

                    // Линия тонкая: на два пикселя внутрь и наружу от неё ничего не меняется.
                    const outer = sample(busy, center, radius + 2, direction)
                    const inner = sample(busy, center, radius - 2, direction)

                    verify(distance(outer, sample(idle, center, radius + 2, direction)) < 0.03)
                    verify(distance(inner, sample(idle, center, radius - 2, direction)) < 0.03)
                }

                // Три четверти оборота освещены, наиболее полная проба — цвет самой дуги.
                verify(lit.length >= 48 && lit.length <= 60)
                verify(closest < 0.08)

                // Разрыв — один сплошной сектор примерно в четверть оборота.
                const gap = longestGap(lit)

                verify(gap >= 12 && gap <= 24)

                tile.waiting = true
                waitForRendering(tile)
                verify(distance(grabImage(screen).pixel(point.x, point.y), Skin.colors.pending) < 0.08)

                tile.waiting = false
                waitForRendering(tile)
                verify(distance(grabImage(screen).pixel(point.x, point.y), accent) < 0.08)
            }
        }

        /**
         * Считаем самый длинный подряд неосвещённых проб по кругу из 72 точек.
         * Углы проб идут с шагом 5°, поэтому длина ряда выражена в пробах.
         */
        function longestGap(lit) {
            let longest = 0

            for (const start of lit) {
                let run = 0

                while (!lit.includes((start + (run + 1) * 5) % 360) && run < 72) {
                    run++
                }

                longest = Math.max(longest, run)
            }

            return longest
        }

        function sample(image, center, radius, direction) {
            return image.pixel(Math.floor(center.x + radius * direction.x),
                Math.floor(center.y + radius * direction.y))
        }

        function distance(first, second) {
            return Math.abs(first.r - second.r) + Math.abs(first.g - second.g)
                + Math.abs(first.b - second.b)
        }
    }
}
