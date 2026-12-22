#include "images.h"
#include "../bridge.h"
#include "libgrigdesk_core.h"

#include <QBuffer>
#include <QImageReader>
#include <QJsonDocument>
#include <QJsonObject>
#include <QMutex>
#include <QQuickImageProvider>
#include <QThreadPool>
#include <QUuid>
#include <QtConcurrentRun>

/**
 * Проверяем размер до декодирования. Формат и подпись уже сверены транспортом.
 * Даже у анимированного файла в ленту попадает только один ограниченный кадр.
 */
QImage decodeChatImage(const QByteArray &data) {
    QBuffer buffer;
    buffer.setData(data);
    if (!buffer.open(QIODevice::ReadOnly)) {
        return {};
    }
    QImageReader reader(&buffer);
    const auto format = reader.format();
    if (format != "png" && format != "jpeg" && format != "gif" && format != "webp") {
        return {};
    }
    const auto size = reader.size();
    if (size.isEmpty() || size.width() > 8192 || size.height() > 8192
        || qint64(size.width()) * size.height() > 16000000) {
        return {};
    }

    reader.setAutoTransform(true);
    if (size.width() > 2048 || size.height() > 2048) {
        reader.setScaledSize(size.scaled(2048, 2048, Qt::KeepAspectRatio));
    }
    return reader.read();
}

namespace {

struct Source {
    int port = 0;
    QByteArray query;
};

/**
 * Работа с транспортом и декодирование не занимают поток интерфейса.
 * На отказе возвращаем прозрачный пиксель, чтобы Qt не печатал адрес в журнале.
 */
QImage readImage(quint64 request, Source source) {
    if (source.port) {
        auto *data = GrigdeskRead(request, source.port, source.query.data());
        const auto page = QJsonDocument::fromJson(data).object();
        free(data);
        const auto bytes = QByteArray::fromBase64(page.value("image").toString().toLatin1());
        if (!bytes.isEmpty()) {
            auto result = decodeChatImage(bytes);
            if (!result.isNull()) {
                return result;
            }
        }
    } else {
        GrigdeskCancel(request);
    }
    QImage empty(1, 1, QImage::Format_ARGB32_Premultiplied);
    empty.fill(Qt::transparent);
    return empty;
}

class Response final : public QQuickImageResponse {
    const quint64 request = GrigdeskBegin();
    QFutureWatcher<QImage> watcher;

public:
    Response(QThreadPool &pool, const Source &source) {
        connect(&watcher, &QFutureWatcher<QImage>::finished, this, &QQuickImageResponse::finished);
        watcher.setFuture(QtConcurrent::run(&pool, readImage, request, source));
    }

    void cancel() override {
        GrigdeskCancel(request);
    }

    QQuickTextureFactory *textureFactory() const override {
        return QQuickTextureFactory::textureFactoryForImage(watcher.result());
    }
};

class ChatImages final : public QQuickAsyncImageProvider {
    QMutex mutex;
    QHash<QString, Source> sources;
    QThreadPool pool;

public:
    explicit ChatImages(PageReader *reader) {
        pool.setMaxThreadCount(2);
        connect(reader, &PageReader::invalidated, this, [this]() {
            QMutexLocker lock(&mutex);
            sources.clear();
        });
    }

    /**
     * Ключ живёт не дольше делегата или выбранной истории. Путь не является URL
     * для Qt, а запрос, подключение и адресат не восстанавливаются из URL картинки.
     */
    QUrl add(QObject *owner, const Source &source) {
        const auto key = QUuid::createUuid().toString(QUuid::Id128);
        QMutexLocker lock(&mutex);
        sources.insert(key, source);
        connect(owner, &QObject::destroyed, this, [this, key]() {
            QMutexLocker lock(&mutex);
            sources.remove(key);
        });
        return QUrl("image://chat/" + key);
    }

    QQuickImageResponse *requestImageResponse(const QString &key, const QSize &) override {
        QMutexLocker lock(&mutex);
        return new Response(pool, sources.value(key));
    }
};

}

/**
 * У окна собственный реестр изображений. Сброс очереди истории снимает все
 * ссылки этого окна, не затрагивая читателей других разделов приложения.
 */
void installChatImages(QQmlApplicationEngine &engine, PageReader *history) {
    engine.addImageProvider("chat", new ChatImages(history));
}

/**
 * Передаём только путь и номер чата. Разрешённый метод и конечный маршрут
 * выбирает модуль Go. Демо и пустые ссылки не создают операции.
 */
QUrl PageReader::chatImage(QObject *owner, const QString &chat, const QString &source) const {
    auto engine = owner ? qmlEngine(owner) : nullptr;
    if (!port || !engine || chat.isEmpty() || source.isEmpty() || source.size() > 8192) {
        return {};
    }
    auto images = dynamic_cast<ChatImages *>(engine->imageProvider("chat"));
    if (!images) {
        return {};
    }
    const QJsonObject query{
        {"module", "chats"},
        {"kind", "image"},
        {"chatId", chat},
        {"text", source}
    };
    return images->add(owner, {port, QJsonDocument(query).toJson(QJsonDocument::Compact)});
}
