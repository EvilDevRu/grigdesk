#pragma once

#include <QQuickPaintedItem>
#include <memory>

class TerminalLink;
class TerminalScreen;

class TerminalView : public QQuickPaintedItem {
    Q_OBJECT
    Q_PROPERTY(QString phase READ phase NOTIFY phaseChanged)
    Q_PROPERTY(QString selection READ selection NOTIFY selectionChanged)
    Q_PROPERTY(bool scrolled READ scrolled NOTIFY viewportChanged)
    Q_PROPERTY(QColor foreground MEMBER ink NOTIFY paletteChanged)
    Q_PROPERTY(QColor background MEMBER backdrop NOTIFY paletteChanged)
    Q_PROPERTY(QColor accent MEMBER tint NOTIFY paletteChanged)
    Q_PROPERTY(QVariantList ansiColors MEMBER colors NOTIFY paletteChanged)
    Q_PROPERTY(int fontSize MEMBER pixels NOTIFY fontSizeChanged)

public:
    explicit TerminalView(QQuickItem *parent = nullptr);
    ~TerminalView() override;

    QString phase() const;
    QString selection() const;
    bool scrolled() const;
    void paint(QPainter *painter) override;

    Q_INVOKABLE void attach(int port, const QString &id);
    Q_INVOKABLE void detach(bool clear);
    Q_INVOKABLE bool insert(const QString &text);
    Q_INVOKABLE bool canInsert(const QString &text) const;
    Q_INVOKABLE void copy();
    Q_INVOKABLE void requestPaste();
    Q_INVOKABLE void clearSelection();
    Q_INVOKABLE void scrollToEnd();
    Q_INVOKABLE bool findNext(const QString &query);

signals:
    void phaseChanged();
    void sessionsChanged();
    void selectionChanged();
    void viewportChanged();
    void paletteChanged();
    void fontSizeChanged();
    void pasteRequested(const QString &text);
    void searchRequested();

protected:
    void geometryChange(const QRectF &size, const QRectF &previous) override;
    bool event(QEvent *event) override;
    void keyPressEvent(QKeyEvent *event) override;
    void inputMethodEvent(QInputMethodEvent *event) override;
    QVariant inputMethodQuery(Qt::InputMethodQuery query) const override;
    void wheelEvent(QWheelEvent *event) override;
    void mousePressEvent(QMouseEvent *event) override;
    void mouseMoveEvent(QMouseEvent *event) override;
    void mouseDoubleClickEvent(QMouseEvent *event) override;

private:
    void measure();
    void change(const QString &value);
    void fail();
    bool transmit(const QByteArray &data);
    void receive(const QByteArray &data);
    int position(QPointF point) const;
    void scroll(int lines);
    void select(int from, int to);
    void paintRow(QPainter &painter, int y, const QPoint &cursor) const;

    std::unique_ptr<TerminalLink> link;
    std::unique_ptr<TerminalScreen> screen;
    QString state = "idle";
    QString target;
    int endpoint = -1;
    QString selected;
    int anchor = 0;
    int edge = 0;
    int offset = 0;
    QColor ink;
    QColor backdrop;
    QColor tint;
    QVariantList colors;
    QFont font;
    int pixels = 13;
    QSize step;
    QSize grid;
    int baseline = 0;
};
