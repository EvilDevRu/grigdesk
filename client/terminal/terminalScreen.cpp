#include "terminalScreen.h"

#include <algorithm>
#include <limits>
#include <QVariant>

/**
 * Эмулятор обрабатывает сетевой поток как последовательность байтов.
 * Если сервер запрашивает ответ, в том числе при воспроизведении журнала,
 * не пересылаем его в оболочку автоматически. Ввод идёт только от человека.
 */
TerminalScreen::TerminalScreen(QSize grid) : terminal(vterm_new(grid.height(), grid.width())) {
    vterm_set_utf8(terminal, 1);
    vterm_output_set_callback(terminal, collect, this);
    screen = vterm_obtain_screen(terminal);
    callbacks.sb_pushline = push;
    callbacks.sb_popline = pop;
    callbacks.sb_clear = clear;
    callbacks.settermprop = property;
    vterm_screen_set_callbacks(screen, &callbacks, this);
    vterm_screen_enable_altscreen(screen, 1);
    vterm_screen_enable_reflow(screen, true);
    vterm_screen_reset(screen, 1);
}

TerminalScreen::~TerminalScreen() {
    vterm_free(terminal);
}

void TerminalScreen::feed(const QByteArray &data) {
    vterm_input_write(terminal, data.constData(), data.size());
    vterm_screen_flush_damage(screen);
}

/**
 * Первые шестнадцать индексов следуют теме клиента. Смена оформления
 * не очищает историю, не перезапускает оболочку и не влияет на размеры сетки.
 */
void TerminalScreen::setPalette(const QVariantList &colors) {
    auto *state = vterm_obtain_state(terminal);
    for (int i = 0; i < qMin(16, int(colors.size())); ++i) {
        const auto color = colors.at(i).value<QColor>();
        if (color.isValid()) {
            VTermColor value{};
            vterm_color_rgb(&value, color.red(), color.green(), color.blue());
            vterm_state_set_palette_color(state, i, &value);
        }
    }
}

void TerminalScreen::resize(QSize grid) {
    vterm_set_size(terminal, grid.height(), grid.width());
    vterm_screen_flush_damage(screen);
}

QSize TerminalScreen::size() const {
    int rows, cols;
    vterm_get_size(terminal, &rows, &cols);
    return {cols, rows};
}

int TerminalScreen::stored() const {
    return alternate ? 0 : int(lines.size());
}

int TerminalScreen::dropped() const {
    return removed;
}

QPoint TerminalScreen::cursor() const {
    VTermPos pos{};
    vterm_state_get_cursorpos(vterm_obtain_state(terminal), &pos);
    return showCursor ? QPoint(pos.col, pos.row) : QPoint(-1, -1);
}

/**
 * Ограничиваем и число строк, и расход памяти широких терминалов.
 * Смещение удалённых строк нужно, чтобы удержать видимое место при прокрутке.
 */
int TerminalScreen::push(int cols, const VTermScreenCell *cells, void *owner) {
    auto &self = *static_cast<TerminalScreen *>(owner);
    self.lines.emplace_back(cells, cells + cols);
    self.cellsStored += cols;
    while (self.lines.size() > 4000 || self.cellsStored > 320000) {
        self.cellsStored -= self.lines.front().size();
        self.lines.pop_front();
        self.removed++;
    }
    return 1;
}

/**
 * При росте окна возвращаем строки в основной экран. У старой строки
 * могла быть другая ширина. У каждой новой пустой ячейки шаг равен единице.
 */
int TerminalScreen::pop(int cols, VTermScreenCell *cells, void *owner) {
    auto &self = *static_cast<TerminalScreen *>(owner);
    if (self.lines.empty()) {
        return 0;
    }

    auto &line = self.lines.back();
    VTermScreenCell blank{};
    blank.width = 1;
    vterm_state_get_default_colors(vterm_obtain_state(self.terminal), &blank.fg, &blank.bg);
    for (int i = 0; i < cols; ++i) {
        cells[i] = i < line.size() && line[i].width > 0 ? line[i] : blank;
    }

    self.cellsStored -= line.size();
    self.lines.pop_back();
    return 1;
}

/**
 * Явная очистка истории сервером исключает старые строки из поиска
 * и выделения, в том числе при возврате из полноэкранного редактора.
 */
int TerminalScreen::clear(void *owner) {
    auto &self = *static_cast<TerminalScreen *>(owner);
    self.removed += int(self.lines.size());
    self.lines.clear();
    self.cellsStored = 0;
    return 1;
}

/**
 * Внешний вывод влияет только на отображение сетки. Заголовок окна,
 * буфер обмена, ссылки и уведомления остаются под управлением клиента.
 */
int TerminalScreen::property(VTermProp name, VTermValue *value, void *owner) {
    auto &self = *static_cast<TerminalScreen *>(owner);
    if (name == VTERM_PROP_CURSORVISIBLE) {
        self.showCursor = value->boolean;
    } else if (name == VTERM_PROP_ALTSCREEN) {
        self.alternate = value->boolean;
    }
    return 1;
}

/**
 * Номера строк идут от начала локального журнала до конца экрана.
 * Расширение окна не должно читать за концом сохранённой строки.
 */
VTermScreenCell TerminalScreen::cell(int row, int col) const {
    VTermScreenCell value{};
    if (row < 0 || col < 0) {
        return value;
    }
    if (row < stored()) {
        const auto &line = lines.at(row);
        return col < line.size() ? line[col] : value;
    }

    vterm_screen_get_cell(screen, {row - stored(), col}, &value);
    return value;
}

/**
 * Составной символ занимает одну ячейку с несколькими кодовыми точками.
 * Пропускаем хвост широкого символа и не копируем скрытый атрибутом текст.
 */
QString TerminalScreen::glyph(const VTermScreenCell &cell) {
    if (cell.chars[0] == std::numeric_limits<uint32_t>::max()) {
        return {};
    }
    if (cell.attrs.conceal || !cell.chars[0]) {
        return QStringLiteral(" ");
    }

    char32_t chars[VTERM_MAX_CHARS_PER_CELL];
    int length = 0;
    for (auto ch : cell.chars) {
        if (!ch) {
            break;
        }
        chars[length++] = char32_t(ch);
    }
    return QString::fromUcs4(chars, length);
}

/**
 * Используем координаты ячеек, чтобы поиск, копирование и вставка в чат
 * совпадали с видимым выделением даже при наличии управляющих кодов.
 */
QString TerminalScreen::text(int start, int end) const {
    const auto grid = size();
    const int cols = grid.width();
    end = qMin(end, (stored() + grid.height()) * cols);
    QString result;
    for (int pos = qMax(0, start); pos < end;) {
        const int row = pos / cols;
        const int stop = qMin(end, (row + 1) * cols);
        QString line;
        while (pos < stop) {
            line += glyph(cell(row, pos % cols));
            ++pos;
        }
        while (line.endsWith(' ')) {
            line.chop(1);
        }
        result += line;
        if (pos < end) {
            result += '\n';
        }
    }
    return result;
}

QColor TerminalScreen::color(VTermColor value, const QColor &fallback) const {
    if (VTERM_COLOR_IS_DEFAULT_FG(&value) || VTERM_COLOR_IS_DEFAULT_BG(&value)) {
        return fallback;
    }
    vterm_screen_convert_color_to_rgb(screen, &value);
    return QColor(value.rgb.red, value.rgb.green, value.rgb.blue);
}

void TerminalScreen::collect(const char *data, size_t count, void *owner) {
    auto &self = *static_cast<TerminalScreen *>(owner);
    if (self.keystroke) {
        self.keystroke->append(data, count);
    }
}

/**
 * Служебные клавиши кодирует эмулятор с учётом режима курсора приложения.
 * Текстовые клавиши сохраняют раскладку, Ctrl с латиницей даёт обычные коды PTY.
 */
QByteArray TerminalScreen::key(const QKeyEvent &event) {
    static const QHash<int, VTermKey> keys{
        {Qt::Key_Return, VTERM_KEY_ENTER},
        {Qt::Key_Enter, VTERM_KEY_ENTER},
        {Qt::Key_Tab, VTERM_KEY_TAB},
        {Qt::Key_Backtab, VTERM_KEY_TAB},
        {Qt::Key_Backspace, VTERM_KEY_BACKSPACE},
        {Qt::Key_Escape, VTERM_KEY_ESCAPE},
        {Qt::Key_Up, VTERM_KEY_UP},
        {Qt::Key_Down, VTERM_KEY_DOWN},
        {Qt::Key_Left, VTERM_KEY_LEFT},
        {Qt::Key_Right, VTERM_KEY_RIGHT},
        {Qt::Key_Home, VTERM_KEY_HOME},
        {Qt::Key_End, VTERM_KEY_END},
        {Qt::Key_Insert, VTERM_KEY_INS},
        {Qt::Key_Delete, VTERM_KEY_DEL},
        {Qt::Key_PageUp, VTERM_KEY_PAGEUP},
        {Qt::Key_PageDown, VTERM_KEY_PAGEDOWN}
    };
    const int code = event.key();
    const auto flags = event.modifiers();
    const bool ctrl = flags.testFlag(Qt::ControlModifier);
    const bool alt = flags.testFlag(Qt::AltModifier);
    const bool shift = flags.testFlag(Qt::ShiftModifier);
    const auto mods = VTermModifier((ctrl ? VTERM_MOD_CTRL : 0) |
                                    (alt ? VTERM_MOD_ALT : 0) | (shift ? VTERM_MOD_SHIFT : 0));
    if (ctrl && code >= Qt::Key_A && code <= Qt::Key_Z) {
        return (alt ? QByteArray("\x1b") : QByteArray()) + char(code - Qt::Key_A + 1);
    }

    QByteArray result;
    keystroke = &result;
    if (keys.contains(code)) {
        vterm_keyboard_key(terminal, keys.value(code), mods);
    } else if (code >= Qt::Key_F1 && code <= Qt::Key_F35) {
        vterm_keyboard_key(terminal, VTermKey(VTERM_KEY_FUNCTION(code - Qt::Key_F1 + 1)), mods);
    } else {
        for (auto ch : event.text().toUcs4()) {
            vterm_keyboard_unichar(terminal, ch, mods);
        }
    }
    keystroke = nullptr;
    return result;
}
