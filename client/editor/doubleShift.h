#pragma once

#include <QElapsedTimer>
#include <QGuiApplication>
#include <QKeyEvent>
#include <QPointer>
#include <QQuickWindow>
#include <QStyleHints>

// Поля ввода забирают нажатия букв до родительского Keys.onPressed.
// Наблюдаем клавиши окна до их передачи полю, не перехватывая сам ввод.
class DoubleShift : public QObject {
    Q_OBJECT
    Q_PROPERTY(QQuickWindow *target READ target WRITE setTarget FINAL)

public:
    using QObject::QObject;

    QQuickWindow *target() const {
        return observed;
    }

    /**
     * Только активный редактор передаёт окно. Перенос фокуса в другое
     * поле разделяет жесты даже в пределах одного и того же окна.
     */
    void setTarget(QQuickWindow *window) {
        if (observed == window) {
            return;
        }

        reset();
        if (observed) {
            observed->removeEventFilter(this);
            disconnect(observed, &QQuickWindow::activeFocusItemChanged, this, &DoubleShift::reset);
        }
        observed = window;
        if (window) {
            window->installEventFilter(this);
            connect(window, &QQuickWindow::activeFocusItemChanged, this, &DoubleShift::reset);
        }
    }

signals:
    void triggered();

private:
    QPointer<QQuickWindow> observed;
    QElapsedTimer first;
    bool pressed = false;

    void reset() {
        pressed = false;
        first.invalidate();
    }

    /**
     * Засчитываем только пару нажатие–отпускание без других клавиш.
     * Проверка нажатия важна, когда Shift отпускают раньше самой буквы.
     */
    bool eventFilter(QObject *, QEvent *event) override {
        const auto type = event->type();
        if (type == QEvent::WindowDeactivate || type == QEvent::MouseButtonPress
                || type == QEvent::TouchBegin) {
            reset();
        }
        if (type != QEvent::KeyPress && type != QEvent::KeyRelease) {
            return false;
        }

        const auto *key = static_cast<QKeyEvent *>(event);
        if (key->key() != Qt::Key_Shift || (key->modifiers() & ~Qt::ShiftModifier)) {
            reset();
            return false;
        }
        if (key->isAutoRepeat()) {
            return false;
        }

        if (type == QEvent::KeyPress) {
            pressed = true;
        } else if (pressed) {
            pressed = false;
            const int interval = QGuiApplication::styleHints()->mouseDoubleClickInterval();
            if (first.isValid() && first.elapsed() <= interval) {
                first.invalidate();
                emit triggered();
            } else {
                first.start();
            }
        }
        return false;
    }
};
