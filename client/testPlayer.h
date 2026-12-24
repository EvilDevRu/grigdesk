#pragma once

#include <QDesktopServices>
#include <QObject>
#include <QUrl>

/**
 * Перехватываем явный просмотр через Qt, чтобы тест не запускал приложение
 * рабочего стола. Локальную копию проверяем до очистки временного каталога.
 */
class TestPlayer final : public QObject {
    Q_OBJECT

public:
    QUrl url;

    TestPlayer() {
        QDesktopServices::setUrlHandler("file", this, "open");
    }

    ~TestPlayer() override {
        QDesktopServices::unsetUrlHandler("file");
    }

public slots:
    void open(const QUrl &file) {
        url = file;
    }
};
