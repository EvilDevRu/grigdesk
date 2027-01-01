pragma ComponentBehavior: Bound
import QtQuick
import QtTest
import "../../client/ui/components"
import "../../client/ui/theme"
import "../../client/ui/services"

TestCase {
    name: "Style"

    DeskButton { id: standard }
    DeskButton {
        id: special
        cornerRadius: 3
    }
    Search {
        id: field
        clearLabel: "×"
    }
    Choice {
        id: choice
        label: "Вариант"
        items: []
        value: ""
    }
    Dot { id: dot }
    ProviderIcon {
        id: agent
        provider: "Codex"
    }
    ProgressTrack {
        id: bar
        width: 100
        value: 0.4
    }

    function init() {
        failOnWarning(/.*/)
    }

    function cleanup() {
        Skin.appearance = Skin.options.defaults
    }

    function preview(patch) {
        Skin.appearance = Object.assign({}, Skin.options.defaults, patch)
    }

    /**
     * Знаки загружаются из ресурсов независимо от регистра имени исполнителя.
     * Цвет каталога не должен превращаться в произвольную часть разметки SVG.
     */
    function test_providerIcons() {
        const paths = new Set()
        const providers = ["Codex", "claude", "Qwen", "deepseek", "kimi", "MiniMax", "tripo", "glm"]
        for (const id of providers) {
            agent.provider = id
            tryCompare(agent, "ready", true)
            compare(agent.mark?.id, id.toLowerCase())
            verify(agent.pathData !== Symbols.paths.chat)
            paths.add(agent.pathData)
        }
        compare(paths.size, providers.length)
        preview({theme: 1})
        verify(String(agent.ink) !== "#ffffff")
        agent.provider = "minimax"
        compare(String(agent.tone), "#e73562")
        agent.provider = "codex"
        agent.providerColor = "#123456"
        compare(String(agent.ink), "#123456")
        agent.providerColor = 'red"/><image href="file:///test'
        compare(String(agent.tone), "#10a37f")
        for (const id of ["", "unknown", "constructor"]) {
            agent.provider = id
            compare(agent.pathData, Symbols.paths.chat)
            compare(agent.tone, Skin.colors.muted)
        }
    }

    /**
     * Проверяем обе ступени наследования и локальный радиус компонента.
     * Прямые углы не должны превращать круглый индикатор в квадрат.
     */
    function test_radius() {
        compare(Skin.radius.button, 5)
        compare(Skin.radius.field, 5)
        compare(Skin.radius.card, 6)
        compare(Skin.radius.message, 8)
        compare(Skin.radius.dialog, 9)
        compare((standard.background as Rectangle).radius, Skin.radius.button)
        compare((field.background as Rectangle).radius, Skin.radius.field)
        compare((choice.popup.background as Rectangle).radius, Skin.radius.menu)
        preview({rounding: 0})
        compare((standard.background as Rectangle).radius, 0)
        compare((field.background as Rectangle).radius, 0)
        compare(Skin.radius.avatar(24), 0)
        compare(dot.radius, dot.width / 2)
        compare((special.background as Rectangle).radius, 3)
        preview({rounding: 1})
        compare((standard.background as Rectangle).radius, 3)
        preview({rounding: 3})
        compare((standard.background as Rectangle).radius, 9)
        compare((special.background as Rectangle).radius, 3)
    }

    /**
     * Свечение шапки следует за акцентом при смене цвета без перезапуска.
     * Прозрачность зависит от темы, включая текущий режим системы.
     */
    function test_windowGlow() {
        const colors = Skin.colors
        for (const theme of [0, 1, 2, 3]) {
            for (let tint = 0; tint < Skin.options.tints.length; ++tint) {
                preview({theme, tint})
                const opacity = colors.light ? 0.26 : colors.oled ? 0.31 : 0.49
                compare(colors.windowGlow, Qt.alpha(colors.accents[tint], opacity))
            }
        }
    }

    /**
     * Ввод неконтрастного цвета меняет только визуальный акцент.
     * Смена темы заново рассчитывает его по исходному RGB.
     */
    function test_customAccent() {
        for (const theme of [0, 1, 3]) {
            for (const hex of ["#000000", "#FFFFFF", "#123456", "#ff2200", "#00ff88"]) {
                preview({theme, customAccent: hex})
                const colors = Skin.colors
                compare(Qt.alpha(colors.windowGlow, 1), colors.accent)
                const ink = colors.luminance(colors.accent)
                for (const surface of [colors.accentInk, colors.hover]) {
                    const base = colors.luminance(surface)
                    const ratio = (Math.max(ink, base) + 0.05) / (Math.min(ink, base) + 0.05)
                    verify(ratio >= 4.5, hex + " / " + surface + " " + ratio)
                }
                compare(Skin.appearance.customAccent, hex)
            }
        }
        preview({customAccent: "#bad"})
        verify(Qt.colorEqual(Skin.colors.accent, Skin.colors.accents[0]))
    }

    /**
     * Отключение анимации должно сохранять задержку подсказок и поиска.
     * Проверяем, что затронуты и размеры поля, и отступы между сообщениями.
     */
    function test_densityAndMotion() {
        const delay = Skin.motion.search
        const base = field.implicitHeight
        const gap = Skin.space.message
        preview({density: 0, motion: 0})
        compare(Skin.motion.feedback, 0)
        compare(Skin.motion.search, delay)
        verify(field.implicitHeight < base && Skin.space.message < gap)
        bar.value = 2
        compare(bar.children[0].width, bar.width)
        bar.value = -1
        compare(bar.children[0].width, 0)
        preview({density: 2, motion: 1})
        verify(field.implicitHeight > base && Skin.space.message > gap)
        verify(Skin.motion.feedback > 0)
    }

    /**
     * Системная клавиатура и поле ввода используют одинаковую трактовку Enter.
     * Смена порядка меню не должна переназначать команды панелей.
     */
    function test_commands() {
        compare(Commands.tool("editor"), "Ctrl+Shift+1")
        compare(Commands.tool("docker"), "Ctrl+Shift+6")
        compare(Commands.tool("external"), "")
        compare(Commands.display("focusMode", false).replace(/ /g, ""), Commands.focusMode)
        compare(Commands.display("send", true), Commands.send(true))
        verify(Commands.submits(0, false, false))
        verify(Commands.submits(Qt.ControlModifier, false, true))
        verify(!Commands.submits(Qt.ControlModifier, true, true))
        verify(!Commands.submits(Qt.ShiftModifier, false, false))
        verify(!Commands.submits(0, false, true))
    }

    /**
     * Два Shortcut с одной последовательностью в одном окне Qt считает
     * неоднозначными и не запускает ни один. Литеральные комбинации нельзя
     * переназначить в настройках, поэтому повторение здесь — всегда ошибка.
     * Настраиваемые значения из alternatives не входят: их включает модуль
     * настроек, а совпадения по умолчанию разведены условиями enabled.
     */
    function test_literalCommandsAreUnique() {
        const singles = [
            Commands.help, Commands.cancelKey, Commands.replaceText, Commands.closeFile,
            Commands.goToLine, Commands.definition, Commands.usages, Commands.dbValue,
            Commands.nextChange, Commands.previousChange, Commands.gitPanel, Commands.treePanel,
            Commands.splitEditor, Commands.newFile, Commands.nextTab, Commands.previousTab,
            Commands.closeTab, Commands.nextMatch, Commands.previousMatch, Commands.saveAll,
            Commands.complete, Commands.multiCursor, Commands.toggleComment, Commands.undo,
            Commands.redo
        ]
        const seen = new Set()

        for (const sequence of singles) {
            verify(!seen.has(sequence), "Комбинация назначена дважды: " + sequence)
            seen.add(sequence)
        }
    }

    /**
     * Метки дня считаются по календарю, в том числе при смене года.
     * Текст, похожий на разметку, безопасен в подсказках кнопок и строк.
     */
    function test_format() {
        const today = new Date(2026, 0, 1, 12, 0)
        const stamp = new Date(2025, 11, 31, 23, 55).valueOf()
        compare(Format.day(stamp, today), "yesterday")
        compare(Format.day(today.valueOf(), today), "today")
        compare(Format.time(stamp), "23:55")
        compare(Format.date(stamp, true), "31.12")
        compare(Format.date(stamp), "31.12.2025")
        compare(Format.tooltip("<b>A&B"), "&lt;b>A&amp;B")
    }

    /**
     * В черновике адрес сохраняет экранирование и парные скобки. Схемы
     * внутренних файлов, напротив, снимаются вместе с одним уровнем кодировки.
     */
    function test_chatLinks() {
        const url = "https://example.org/doc_(v2)?query=%2F&tag[]=a#more"
        const other = "http://[::1]:8080/"
        const text = "См. [документ](" + url + ") и «" + other + "»."
        compare(Format.webLinkAt(text, text.indexOf("doc")), url)
        compare(Format.webLinkAt(text, text.indexOf(") и")), "")
        compare(Format.webLinkAt(text, text.indexOf("8080")), other)
        compare(Format.webLinkAt(text, text.length - 1), "")
        compare(Format.chatFilePath("grigdesk-media:save:%2Fa%20b%2520.mp3"), "/a b%20.mp3")
        compare(Format.chatFilePath("grigdesk-result:bad%"), "")
        compare(Format.chatFilePath(url), "")
    }
}
