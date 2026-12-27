#include "terminalView.h"
#include "terminalLink.h"
#include "terminalScreen.h"

#include <QClipboard>
#include <QCursor>
#include <QFontDatabase>
#include <QGuiApplication>
#include <QInputMethod>
#include <QPainter>
#include <QQuickWindow>

/**
 * Сетка использует системный моноширинный шрифт и логические пиксели Qt.
 * Ввод доступен только в фокусе, отдельно от поля сообщения или пароля.
 */
TerminalView::TerminalView(QQuickItem *parent) : QQuickPaintedItem(parent) {
    font = QFontDatabase::systemFont(QFontDatabase::FixedFont);
    font.setStyleHint(QFont::Monospace);
    font.setFixedPitch(true);
    setAcceptedMouseButtons(Qt::LeftButton);
    setCursor(QCursor(Qt::IBeamCursor));
    setFlag(ItemAcceptsInputMethod, true);
    connect(this, &TerminalView::fontSizeChanged, this, &TerminalView::measure);
    connect(this, &TerminalView::paletteChanged, this, [this]() {
        if (screen) {
            screen->setPalette(colors);
        }
        update();
    });
    connect(this, &TerminalView::activeFocusChanged, this, [this]() {
        update();
    });
    measure();
}

TerminalView::~TerminalView() = default;

QString TerminalView::phase() const {
    return state;
}

QString TerminalView::selection() const {
    return selected;
}

bool TerminalView::scrolled() const {
    return offset > 0;
}

void TerminalView::change(const QString &value) {
    if (state != value) {
        state = value;
        emit phaseChanged();
        update();
    }
}

/**
 * При обрыве оставляем вывод для чтения. Новая попытка подключения создаёт
 * отдельный эмулятор только после успешного установления канала.
 */
void TerminalView::fail() {
    link.reset();
    change("offline");
}

/**
 * Возврат к списку забывает сетку, а завершение сессии в другом окне
 * оставляет её доступной для локального поиска и копирования.
 */
void TerminalView::detach(bool clear) {
    link.reset();
    if (clear) {
        target.clear();
        endpoint = -1;
        screen.reset();
        clearSelection();
        scrollToEnd();
    }
    change("idle");
}

/**
 * Пара порт и сессия определяет кому принадлежит экран. Другой терминал
 * не увидит ни вывода, ни выделения предыдущего даже в момент подключения.
 */
void TerminalView::attach(int port, const QString &id) {
    if (id.isEmpty()) {
        detach(true);
        return;
    }
    if (port != endpoint || target != id) {
        detach(true);
    } else if (link) {
        return;
    }

    endpoint = port;
    target = id;
    link = std::make_unique<TerminalLink>(port, id);
    connect(link.get(), &TerminalLink::sessionsChanged, this, &TerminalView::sessionsChanged);
    connect(link.get(), &TerminalLink::output, this, &TerminalView::receive);
    connect(link.get(), &TerminalLink::disconnected, this, &TerminalView::fail);
    connect(link.get(), &TerminalLink::connected, this, [this]() {
        if (!link->resize(grid)) {
            fail();
            return;
        }
        screen = std::make_unique<TerminalScreen>(grid);
        screen->setPalette(colors);
        clearSelection();
        scrollToEnd();
        change("online");
    });
    change("connecting");
    // В узкой панели выбор сессии открывает терминал, а QML откладывает attach.
    // Первый кадр даёт раскладке применить размеры до начала чтения.
    if (auto *scene = window()) {
        const auto once = Qt::ConnectionType(Qt::QueuedConnection | Qt::SingleShotConnection);
        connect(scene, &QQuickWindow::frameSwapped, link.get(), &TerminalLink::read, once);
        scene->update();
    } else {
        link->read();
    }
}

/**
 * Новые строки при прокрутке не сдвигают читаемое место. Выделение
 * смещается вместе с журналом и пропадает при изменении выбранного текста.
 */
void TerminalView::receive(const QByteArray &data) {
    const int history = screen->stored();
    const int removed = screen->dropped();
    screen->feed(data);
    const int delta = screen->dropped() - removed;
    if (offset > 0) {
        scroll(screen->stored() - history + delta);
    }
    if (edge != anchor) {
        edge -= delta * grid.width();
        anchor -= delta * grid.width();
        if (qMin(edge, anchor) < 0 ||
            screen->text(qMin(edge, anchor), qMax(edge, anchor)) != selected) {
            clearSelection();
        }
    }
    update();
}

/**
 * Геометрия определяется областью терминала без шапки и панели действий.
 * Не отправляем службе промежуточный нулевой размер при сворачивании.
 */
void TerminalView::measure() {
    font.setPixelSize(pixels);
    const QFontMetricsF metrics(font);
    step = {qMax(1, qCeil(metrics.horizontalAdvance('M'))), qMax(1, qCeil(metrics.lineSpacing()) + 2)};
    baseline = qCeil(metrics.ascent()) + 1;
    if ((width() <= 0 || height() <= 0) && grid.isValid()) {
        return;
    }

    const QSize next(qBound(2, int(width()) / step.width(), 512),
                     qBound(2, int(height()) / step.height(), 256));
    if (grid != next) {
        grid = next;
        if (screen) {
            clearSelection();
            screen->resize(grid);
            scroll(0);
        }
        if (state == "online" && !link->resize(grid)) {
            fail();
        }
    }
    update();
}

void TerminalView::geometryChange(const QRectF &size, const QRectF &previous) {
    QQuickPaintedItem::geometryChange(size, previous);
    if (size.size() != previous.size()) {
        measure();
    }
}

/**
 * Отрисовка читает только готовые ячейки. Широкие символы учитываются
 * по ширине терминала, а курсор скрыт при просмотре истории или обрыве.
 */
void TerminalView::paint(QPainter *painter) {
    painter->fillRect(boundingRect(), backdrop);
    if (!screen) {
        return;
    }

    const auto cursor = (offset || state != "online") ? QPoint(-1, -1) : screen->cursor();
    for (int y = 0; y < grid.height(); ++y) {
        paintRow(*painter, y, cursor);
    }
}

/**
 * Палитра ANSI определяется приложением в оболочке. Фон и передний план
 * по умолчанию, выделение и курсор следуют теме интерфейса GrigDesk.
 */
void TerminalView::paintRow(QPainter &painter, int y, const QPoint &cursor) const {
    struct Run {
        QRect rect;
        QColor fg;
        QColor bg;
        VTermScreenCellAttrs attrs{};
        QString text;

        bool matches(const Run &other) const {
            return fg == other.fg && bg == other.bg && attrs.reverse == other.attrs.reverse &&
                   attrs.bold == other.attrs.bold && attrs.italic == other.attrs.italic &&
                   attrs.underline == other.attrs.underline && attrs.strike == other.attrs.strike;
        }
    };

    // У одноячеечных ASCII-символов общий шаг, включая дробную ширину шрифта Qt.
    // Для остальных глифов сохраняем раскладку отдельной ячейки.
    auto draw = [&](const Run &part, bool joined) {
        if (part.bg != backdrop) {
            painter.fillRect(part.rect, part.bg);
        }
        if (part.text.isEmpty()) {
            return;
        }

        auto style = font;
        style.setBold(part.attrs.bold);
        style.setItalic(part.attrs.italic);
        style.setUnderline(part.attrs.underline);
        style.setStrikeOut(part.attrs.strike);
        if (joined && part.text.size() > 1) {
            style.setKerning(false);
            style.setStyleStrategy(QFont::PreferNoShaping);
            const QFontMetricsF metrics(style);
            style.setLetterSpacing(QFont::AbsoluteSpacing, step.width() - metrics.horizontalAdvance('M'));
        }
        painter.setFont(style);
        painter.setPen(part.fg);
        painter.drawText(part.rect.left(), part.rect.top() + baseline, part.text);
    };

    Run run;
    auto flush = [&]() {
        if (!run.text.isEmpty()) {
            draw(run, true);
            run.text.clear();
        }
    };

    const int row = screen->stored() - offset + y;
    const int first = qMin(anchor, edge);
    const int last = qMax(anchor, edge);
    const bool focused = hasActiveFocus();
    for (int x = 0; x < grid.width(); ++x) {
        const auto cell = screen->cell(row, x);
        const int index = row * grid.width() + x;
        const bool active = cursor == QPoint(x, y);
        const bool chosen = index >= first && index < last;
        Run part;
        part.rect = QRect(x * step.width(), y * step.height(),
                          step.width() * qMax(1, int(cell.width)), step.height());
        part.fg = screen->color(cell.fg, ink);
        part.bg = screen->color(cell.bg, backdrop);
        part.attrs = cell.attrs;
        if (!cell.width) {
            part.bg = backdrop;
        }
        if (cell.attrs.reverse) {
            std::swap(part.fg, part.bg);
        }
        if (chosen || (active && focused)) {
            part.fg = backdrop;
            part.bg = tint;
        }

        const bool outline = active && !focused;
        const bool visible = cell.chars[0] && !cell.attrs.conceal;
        const bool ascii = cell.chars[0] >= 0x20 && cell.chars[0] <= 0x7e && !cell.chars[1];
        if (visible && !outline && cell.width == 1 && ascii) {
            if (run.text.isEmpty() || !run.matches(part)) {
                flush();
                run = part;
            } else {
                run.rect.setWidth(run.rect.width() + step.width());
            }
            run.text.append(QChar(ushort(cell.chars[0])));
            continue;
        }

        flush();
        if (visible) {
            part.text = TerminalScreen::glyph(cell);
        }
        draw(part, false);
        if (outline) {
            painter.setPen(tint);
            painter.drawRect(part.rect.adjusted(0, 0, -1, -1));
        }
        if (cell.width == 2) {
            ++x;
        }
    }
    flush();
}

/**
 * Шорткаты оболочки уступают клавиатуру активному терминалу. Например,
 * Escape и Tab должны попадать в редактор на сервере и дополнять команды.
 */
bool TerminalView::event(QEvent *event) {
    if (event->type() == QEvent::ShortcutOverride && hasActiveFocus()) {
        const auto *key = static_cast<QKeyEvent *>(event);
        const bool command = key->modifiers() == (Qt::ControlModifier | Qt::ShiftModifier);
        const bool local = command && (key->key() == Qt::Key_C || key->key() == Qt::Key_V
                                       || key->key() == Qt::Key_F);
        // X11 может сообщить символ верхнего регистра, например $ вместо 4.
        // Разбор сочетаний панели с учётом раскладки оставляем механизму Qt.
        if (!local && (command || state != "online")) {
            return QQuickPaintedItem::event(event);
        }
        event->accept();
        return true;
    }
    return QQuickPaintedItem::event(event);
}

/**
 * Обычная клавиатура и одобренная вставка идут в один канал. При отказе
 * очереди требуем явного восстановления и не повторяем последнюю строку.
 */
bool TerminalView::transmit(const QByteArray &data) {
    if (state != "online" || data.isEmpty()) {
        return false;
    }
    clearSelection();
    scrollToEnd();
    if (!link->input(data)) {
        fail();
        return false;
    }
    return true;
}

/**
 * Вставка — одна видимая строка без переводов строк, управляющих символов
 * и скрытых направлений текста. Завершающий Enter всегда вводит человек.
 */
bool TerminalView::canInsert(const QString &text) const {
    if (text.isEmpty() || text.size() > 4096) {
        return false;
    }
    for (auto ch : text.toUcs4()) {
        if (!QChar::isPrint(ch) || QChar::category(ch) == QChar::Other_Format ||
            ch == QChar::LineSeparator || ch == QChar::ParagraphSeparator) {
            return false;
        }
    }
    return true;
}

bool TerminalView::insert(const QString &text) {
    return canInsert(text) && transmit(text.toUtf8());
}

// Кнопка и сочетание клавиш открывают один предварительный просмотр.
// Содержимое буфера не передаётся оболочке до подтверждения в окне.
void TerminalView::requestPaste() {
    if (state == "online") {
        emit pasteRequested(QGuiApplication::clipboard()->text());
    }
}

/**
 * Ctrl+C остаётся прерыванием процесса. У буфера обмена отдельные сочетания,
 * вставка из него требует такого же просмотра, как и фрагмент сообщения.
 */
void TerminalView::keyPressEvent(QKeyEvent *event) {
    const auto flags = event->modifiers();
    const int key = event->key();
    const bool command = flags == (Qt::ControlModifier | Qt::ShiftModifier);
    if (command && key == Qt::Key_C) {
        copy();
    } else if (command && key == Qt::Key_F) {
        emit searchRequested();
    } else if ((command && key == Qt::Key_V) || (flags == Qt::ShiftModifier && key == Qt::Key_Insert)) {
        requestPaste();
    } else if (flags == Qt::ShiftModifier && (key == Qt::Key_PageUp || key == Qt::Key_PageDown)) {
        scroll(key == Qt::Key_PageUp ? grid.height() : -grid.height());
    } else if (state == "online") {
        transmit(screen->key(*event));
    } else {
        event->ignore();
        return;
    }
    event->accept();
}

void TerminalView::inputMethodEvent(QInputMethodEvent *event) {
    if (!event->commitString().isEmpty()) {
        insert(event->commitString());
    }
    event->accept();
}

QVariant TerminalView::inputMethodQuery(Qt::InputMethodQuery query) const {
    if (query == Qt::ImHints) {
        return int(Qt::ImhNoPredictiveText | Qt::ImhSensitiveData | Qt::ImhNoAutoUppercase);
    }
    if (query == Qt::ImCursorRectangle && screen) {
        const auto cursor = screen->cursor();
        return QRect(cursor.x() * step.width(), cursor.y() * step.height(), step.width(), step.height());
    }
    return QQuickPaintedItem::inputMethodQuery(query);
}

void TerminalView::wheelEvent(QWheelEvent *event) {
    const int delta = event->angleDelta().y();
    scroll(delta ? (delta > 0 ? 1 : -1) * qMax(1, qAbs(delta) / 40) : 0);
    event->accept();
}

/**
 * Смещение отсчитывается от конца доступного вывода в строках.
 * Укорочение истории не оставляет окно над пустым участком.
 */
void TerminalView::scroll(int lines) {
    const int next = qBound(0, offset + lines, screen ? screen->stored() : 0);
    if (offset != next) {
        offset = next;
        emit viewportChanged();
        update();
    }
}

void TerminalView::scrollToEnd() {
    scroll(-offset);
}

int TerminalView::position(QPointF point) const {
    const int col = qBound(0, qRound(point.x() / step.width()), grid.width());
    const int y = qBound(0, int(point.y() / step.height()), grid.height() - 1);
    return (screen->stored() - offset + y) * grid.width() + col;
}

/**
 * Сохраняем направление выделения для продолжения перетаскивания.
 * Строку в QML обновляем только при реальном изменении выбранного текста.
 */
void TerminalView::select(int from, int to) {
    anchor = from;
    edge = to;
    const auto next = screen && from != to ? screen->text(qMin(from, to), qMax(from, to)) : QString();
    if (next != selected) {
        selected = next;
        emit selectionChanged();
    }
    update();
}

void TerminalView::clearSelection() {
    select(0, 0);
}

void TerminalView::copy() {
    if (!selected.isEmpty()) {
        QGuiApplication::clipboard()->setText(selected);
    }
}

/**
 * Нажатие задаёт начало выделения даже у отсоединённого экрана.
 * Клавиатуру для ввода показываем лишь у действующего канала.
 */
void TerminalView::mousePressEvent(QMouseEvent *event) {
    forceActiveFocus(Qt::MouseFocusReason);
    if (screen) {
        const int at = position(event->position());
        select(at, at);
    }
    if (state == "online") {
        QGuiApplication::inputMethod()->show();
    }
    event->accept();
}

void TerminalView::mouseMoveEvent(QMouseEvent *event) {
    if (screen) {
        select(anchor, position(event->position()));
    }
    event->accept();
}

/**
 * Двойное нажатие выбирает одно слово до пробелов. Адрес, имя файла,
 * идентификатор или хеш можно скопировать целиком вместе с пунктуацией.
 */
void TerminalView::mouseDoubleClickEvent(QMouseEvent *event) {
    if (!screen) {
        return;
    }
    const int cols = grid.width();
    const int row = position({0, event->position().y()}) / cols;
    int start = qBound(0, int(event->position().x() / step.width()), cols - 1);
    int end = start;
    auto word = [this, row](int x) {
        return TerminalScreen::glyph(screen->cell(row, x)) != " ";
    };
    while (start > 0 && word(start - 1)) {
        --start;
    }
    while (end < cols && word(end)) {
        ++end;
    }
    select(row * cols + start, row * cols + end);
    event->accept();
}

/**
 * Обход по кругу начинается после предыдущего совпадения. Индекс текста
 * сопоставляем с сеткой отдельно, включая составные и широкие символы.
 */
bool TerminalView::findNext(const QString &query) {
    if (!screen || query.isEmpty()) {
        clearSelection();
        return false;
    }
    const int cols = grid.width();
    const int rows = screen->stored() + grid.height();
    const int start = selected.isEmpty() ? 0 : qMax(edge, anchor);
    for (int i = 0; i <= rows; ++i) {
        const int row = (start / cols + i) % rows;
        QString line;
        QList<int> indices;
        for (int col = i ? 0 : start % cols; col < cols; ++col) {
            const auto part = TerminalScreen::glyph(screen->cell(row, col));
            for (qsizetype j = 0; j < part.size(); ++j) {
                indices.append(col);
            }
            line += part;
        }
        const int at = line.indexOf(query, 0, Qt::CaseInsensitive);
        if (at >= 0) {
            const int first = row * cols + indices.at(at);
            const int last = row * cols + indices.at(at + query.size() - 1) + 1;
            scroll(screen->stored() - row + grid.height() / 2 - offset);
            select(first, last);
            return true;
        }
    }
    clearSelection();
    return false;
}
