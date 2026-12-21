#pragma once

#include <QFutureWatcher>
#include <QVariantMap>
#include <memory>

// Каждый читатель владеет одной подпиской. Смена контейнера, страницы
// или порта прерывает ожидание до начала следующего сетевого чтения.
class FeedReader final : public QObject {
    Q_OBJECT

public:
    explicit FeedReader(int port, QObject *parent);
    ~FeedReader() override;
    Q_INVOKABLE void fetch(const QVariantMap &query);
    Q_INVOKABLE void reset();
    Q_INVOKABLE void usePort(int number);

signals:
    void received(const QVariantMap &packet);

private:
    struct Handle;
    std::shared_ptr<Handle> handle;
    QFutureWatcher<QVariantMap> job;
    int port;
    bool running = false;
    bool obsolete = false;

    void next();
};
