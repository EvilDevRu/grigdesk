#pragma once

#include <QColor>
#include <QKeyEvent>
#include <QPoint>
#include <QSize>
#include <deque>
#include <vterm.h>

class TerminalScreen final {
public:
    explicit TerminalScreen(QSize grid);
    ~TerminalScreen();
    Q_DISABLE_COPY_MOVE(TerminalScreen)

    void feed(const QByteArray &data);
    void setPalette(const QVariantList &colors);
    void resize(QSize grid);
    QSize size() const;
    int stored() const;
    int dropped() const;
    QPoint cursor() const;
    VTermScreenCell cell(int row, int col) const;
    static QString glyph(const VTermScreenCell &cell);
    QString text(int start, int end) const;
    QColor color(VTermColor value, const QColor &fallback) const;
    QByteArray key(const QKeyEvent &event);

private:
    using Line = QList<VTermScreenCell>;

    static int push(int cols, const VTermScreenCell *cells, void *owner);
    static int pop(int cols, VTermScreenCell *cells, void *owner);
    static int clear(void *owner);
    static int property(VTermProp name, VTermValue *value, void *owner);
    static void collect(const char *data, size_t count, void *owner);

    VTerm *terminal;
    VTermScreen *screen;
    VTermScreenCallbacks callbacks{};
    std::deque<Line> lines;
    qsizetype cellsStored = 0;
    int removed = 0;
    bool alternate = false;
    bool showCursor = true;
    QByteArray *keystroke = nullptr;
};
