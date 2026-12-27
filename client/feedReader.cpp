#include "feedReader.h"

#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QThreadPool>
#include <QtConcurrentRun>

#include "libgrigdesk_core.h"

// Фоновый вызов удерживает только дескриптор, не объект окна.
// Освобождение возможно после возврата прерванного GrigdeskNext.
struct FeedReader::Handle {
    uintptr_t value;

    Handle(int port, QByteArray body) : value(GrigdeskSubscribe(port, body.data())) {
    }

    ~Handle() {
        if (value) {
            GrigdeskRelease(value);
        }
    }
};

/**
 * Не накапливаем сигналы для ещё не отображённых пакетов. Повторный
 * fetch из обработчика сам ставит чтение, старый пакет не переходит
 * в новый поток даже при быстрой смене контейнеров.
 */
FeedReader::FeedReader(int port, QObject *parent) : QObject(parent), port(port) {
    connect(&job, &QFutureWatcher<QVariantMap>::finished, this, [this]() {
        running = false;
        QPointer<FeedReader> alive(this);
        if (!obsolete) {
            const auto packet = job.result();
            if (packet.contains("error") || packet.value("end").toBool()) {
                reset();
            }
            emit received(packet);
        }
        if (alive && handle && !running) {
            next();
        }
    });
}

FeedReader::~FeedReader() {
    reset();
}

void FeedReader::usePort(int number) {
    reset();
    port = number;
}

void FeedReader::reset() {
    obsolete = true;
    if (handle && handle->value) {
        GrigdeskDetach(handle->value);
    }
    handle.reset();
}

void FeedReader::fetch(const QVariantMap &query) {
    reset();
    handle = std::make_shared<Handle>(port, QJsonDocument::fromVariant(query).toJson(QJsonDocument::Compact));
    if (!running) {
        next();
    }
}

/**
 * Чат, журнал и метрики Docker, каталог и лимиты могут ждать события
 * одновременно. Для пяти подписок оставляем отдельные потоки вне пула
 * страниц и терминала.
 */
void FeedReader::next() {
    static QThreadPool workers;
    if (workers.maxThreadCount() < 5) {
        workers.setMaxThreadCount(5);
    }
    running = true;
    obsolete = false;
    job.setFuture(QtConcurrent::run(&workers, [owner = handle]() -> QVariantMap {
        if (!owner->value) {
            return {{"error", "invalid"}};
        }
        char *data = GrigdeskNext(owner->value);
        const auto packet = QJsonDocument::fromJson(data).object().toVariantMap();
        free(data);
        return packet;
    }));
}
