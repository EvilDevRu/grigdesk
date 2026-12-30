#pragma once
#include "bridge.h"

#include <QDir>
#include <QQuickItem>
#include <QQuickWindow>
#include <QSettings>
#include <QTest>
#include <QTemporaryDir>
#include <QTextDocument>

/**
 * Делегаты списка принадлежат визуальному дереву. Поиск через parentItem
 * охватывает как сами строки, так и заголовки внутри ListView.
 */
static QQuickItem *findItem(QQuickItem *root, const QString &name) {
    if (root->objectName() == name) {
        return root;
    }

    for (auto *child : root->childItems()) {
        if (auto *found = findItem(child, name)) {
            return found;
        }
    }
    return nullptr;
}

class WindowTest : public QObject {
    Q_OBJECT

protected:
    QQuickWindow *window = nullptr;
    QTemporaryDir config;

    QQuickItem *item(const QString &name) {
        return findItem(window->contentItem(), name);
    }

    /**
     * Popup — QObject, а не QQuickItem, поэтому обход дерева элементов его
     * не видит. Возвращаем сам объект панели по имени и её видимую поверхность.
     */
    QObject *popupObject(const QString &name) {
        return window ? window->findChild<QObject *>(name) : nullptr;
    }

    QQuickItem *popupSurface(const QString &name) {
        auto *object = popupObject(name);
        auto *content = object ? object->property("contentItem").value<QQuickItem *>() : nullptr;

        return content ? content->parentItem() : content;
    }

    /**
     * У поля ввода boundingRect описывает отрисованный текст. Для сравнения
     * строк интерфейса нужны полные границы элемента в координатах окна.
     */
    QRectF itemBounds(const QString &name) {
        auto *node = item(name);

        if (!node) {
            node = popupSurface(name);
        }

        return node && node->isVisible() ? node->mapRectToScene(QRectF(QPointF(), node->size())) : QRectF();
    }

    /**
     * В режиме offscreen нет оконного менеджера. При переходе между окнами
     * указываем, какое из них получит клавиши после синтетического клика.
     */
    void activate(QQuickWindow *target) {
        window = target;
        window->requestActivate();
        QTRY_COMPARE(QGuiApplication::focusWindow(), window);
    }

    /**
     * Клик должен проходить через геометрию окна. Прямой вызов сигнала
     * скрыл бы перекрытие кнопки и ошибки переключения раскладки.
     * Пока окно меняет раскладку, ответ сервера может заново создать
     * кнопку или временно заблокировать её до обновления данных.
     */
    void click(const QString &name) {
        QTRY_VERIFY2(item(name), qPrintable(name));
        QTest::qWait(45);
        const auto ready = [&] {
            auto *target = item(name);
            return target && target->isVisible() && target->isEnabled();
        };
        QTRY_VERIFY2(ready(), qPrintable(name));
        auto *target = item(name);
        const auto center = target->mapToScene(target->boundingRect().center()).toPoint();
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, center);
    }

    /**
     * Снимки создаются только по явной просьбе, в переданной папке.
     * Проверка всегда открывает встроенные тестовые данные.
     */
    void snapshot(const QString &name, const QString &panelName = {}) {
        const auto path = qEnvironmentVariable("GRIGDESK_QT_SNAPSHOTS");
        if (path.isEmpty()) {
            return;
        }
        QTest::qWait(100);
        const auto frame = window->grabWindow();
        QVERIFY(frame.save(QDir(path).filePath(name + ".png")));

        auto *panel = panelName.isEmpty() ? nullptr : item(panelName);

        if (!panel && !panelName.isEmpty()) {
            panel = popupSurface(panelName);
        }

        if (panel) {
            const auto rect = panel->mapRectToScene(panel->boundingRect());
            // Программная отрисовка может вернуть кадр без метки масштаба.
            // Координаты сцены переводим в пиксели по масштабу самого окна.
            const auto scale = window->devicePixelRatio();
            const auto crop = QRectF(rect.topLeft() * scale, rect.size() * scale).toAlignedRect();
            QVERIFY(frame.copy(crop).save(QDir(path).filePath(name + "-panel.png")));
        }
    }

    /**
     * Движение идёт в координатах окна. Разделитель сам меняет своё положение
     * на каждом шаге, поэтому вычислять путь от предмета заново нельзя.
     */
    void drag(const QString &name, int distance) {
        auto *target = item(name);
        QVERIFY(target && target->isVisible());
        const auto center = target->mapToScene(target->boundingRect().center()).toPoint();
        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, center);
        for (int step = 1; step <= 4; ++step) {
            QTest::mouseMove(window, center + QPoint(distance * step / 4, 0), 12);
        }
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, center + QPoint(distance, 0));
    }

    /**
     * Используем виртуальное касание, чтобы проверить захват жеста в ListView.
     * Путь начинается внутри содержимого, не задевая редактор и кнопки меню.
     */
    void swipe(QPoint start, QPoint delta) {
        static auto *device = QTest::createTouchDevice();
        auto events = QTest::touchEvent(window, device, false);
        events.press(0, start, window).commit();
        for (int step = 1; step <= 6; ++step) {
            events.move(0, start + delta * step / 6, window).commit();
            QTest::qWait(12);
        }
        events.release(0, start + delta, window).commit();
    }

    void choose(const QString &name, Qt::Key key) {
        click(name);
        QTest::keyClick(window, key);
        QTest::keyClick(window, Qt::Key_Return);
    }

private slots:
    void initTestCase() {
        QCoreApplication::setApplicationVersion(QStringLiteral(GRIGDESK_CLIENT_VERSION));
        QVERIFY(config.isValid());
        QSettings::setPath(QSettings::NativeFormat, QSettings::SystemScope, config.path());
    }

    /**
     * У каждого сценария свой профиль. Задаём путь через QSettings,
     * поскольку Qt кэширует каталог из XDG_CONFIG_HOME при первом обращении.
     */
    void init() {
        const auto path = QDir(config.path()).filePath(QTest::currentTestFunction());
        QVERIFY(QDir().mkpath(path));
        QSettings::setPath(QSettings::NativeFormat, QSettings::UserScope, path);
    }

};
