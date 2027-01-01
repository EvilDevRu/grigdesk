#include "images.h"
#include "../bridge.h"
#include "libgrigdesk_core.h"

#include <QBuffer>
#include <QImageReader>
#include <QJsonDocument>
#include <QJsonObject>
#include <QLibrary>
#include <QMutex>
#include <QQuickImageProvider>
#include <QThreadPool>
#include <QUuid>
#include <QtConcurrentRun>

static bool fitsChatImage(const QSize &size) {
    return !size.isEmpty() && size.width() <= 8192 && size.height() <= 8192
        && qint64(size.width()) * size.height() <= 16'000'000;
}

#if defined(Q_OS_LINUX) && !defined(Q_OS_ANDROID)
/**
 * В базовой поставке Qt для Linux плагина WebP может не быть. Системная
 * библиотека декодирует статичный кадр в буфер Qt после проверки размеров.
 */
static QImage decodeSystemWebP(const QByteArray &data) {
    using Info = int (*)(const unsigned char *, size_t, int *, int *);
    using Decode = unsigned char *(*)(const unsigned char *, size_t, unsigned char *, size_t, int);
    static const auto info = reinterpret_cast<Info>(QLibrary::resolve("libwebp.so.7", "WebPGetInfo"));
    static const auto decode = reinterpret_cast<Decode>(
        QLibrary::resolve("libwebp.so.7", "WebPDecodeRGBAInto"));
    const auto *bytes = reinterpret_cast<const unsigned char *>(data.constData());
    int width = 0;
    int height = 0;
    if (!info || !decode || !info(bytes, data.size(), &width, &height)
        || !fitsChatImage({width, height})) {
        return {};
    }

    QImage frame(width, height, QImage::Format_RGBA8888);
    if (frame.isNull() || !decode(bytes, data.size(), frame.bits(), frame.sizeInBytes(),
                                  int(frame.bytesPerLine()))) {
        return {};
    }
    if (width > 2048 || height > 2048) {
        return frame.scaled(2048, 2048, Qt::KeepAspectRatio, Qt::SmoothTransformation);
    }
    return frame;
}
#endif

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
#if defined(Q_OS_LINUX) && !defined(Q_OS_ANDROID)
    if (format.isEmpty() && data.startsWith("RIFF") && data.mid(8, 4) == "WEBP") {
        return decodeSystemWebP(data);
    }
#endif
    if (format != "png" && format != "jpeg" && format != "gif" && format != "webp") {
        return {};
    }
    const auto size = reader.size();
    if (!fitsChatImage(size)) {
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
    QByteArray encoded;
    int thumbnail = 0;
};

/**
 * Работа с транспортом и декодирование не занимают поток интерфейса.
 * На отказе возвращаем прозрачный пиксель, чтобы Qt не печатал адрес в журнале.
 */
QImage readImage(quint64 request, Source source) {
    auto encoded = source.encoded;
    if (source.port) {
        auto *data = GrigdeskRead(request, source.port, source.query.data());
        const auto page = QJsonDocument::fromJson(data).object();
        free(data);
        encoded = page.value("image").toString().toLatin1();
    } else {
        GrigdeskCancel(request);
        encoded.replace("\r", "").replace("\n", "");
    }
    const auto bytes = QByteArray::fromBase64(encoded, QByteArray::AbortOnBase64DecodingErrors);
    if (!bytes.isEmpty() && bytes.size() <= 10'000'000) {
        auto result = decodeChatImage(bytes);
        if (!result.isNull()) {
            if (source.thumbnail && qMax(result.width(), result.height()) > source.thumbnail) {
                return result.scaled(source.thumbnail, source.thumbnail, Qt::KeepAspectRatio,
                                     Qt::SmoothTransformation);
            }
            // Размер 1×1 зарезервирован для отказа. У одноцветного кадра сохраняем цвет.
            return result.size() == QSize(1, 1) ? result.scaled(2, 2) : result;
        }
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

class AsyncImages final : public QQuickAsyncImageProvider {
    const QString prefix;
    QMutex mutex;
    QHash<QString, Source> sources;
    QThreadPool pool;

public:
    AsyncImages(PageReader *reader, const QString &name) : prefix("image://" + name + "/") {
        pool.setMaxThreadCount(2);
        connect(reader, &PageReader::invalidated, this, [this]() {
            QMutexLocker lock(&mutex);
            sources.clear();
        });
    }

    /**
     * Ключ живёт не дольше делегата или текущего подключения. Запрос,
     * подключение и адресат не восстанавливаются из URL картинки.
     */
    QUrl add(QObject *owner, const Source &source) {
        const auto key = QUuid::createUuid().toString(QUuid::Id128);
        QMutexLocker lock(&mutex);
        sources.insert(key, source);
        connect(owner, &QObject::destroyed, this, [this, key]() {
            QMutexLocker lock(&mutex);
            sources.remove(key);
        });
        return QUrl(prefix + key);
    }

    QQuickImageResponse *requestImageResponse(const QString &key, const QSize &) override {
        QMutexLocker lock(&mutex);
        return new Response(pool, sources.value(key));
    }
};

}

/**
 * У истории и настроек отдельные очереди и ключи в каждом окне.
 * Переключение разговора не отменяет загрузку значков открытых настроек.
 */
void installImages(QQmlApplicationEngine &engine, PageReader *history, PageReader *settings) {
    engine.addImageProvider("chat", new AsyncImages(history, "chat"));
    engine.addImageProvider("plugins", new AsyncImages(settings, "plugins"));
}

/**
 * Настройки получают миниатюру через тот же ограниченный декодер, что и чат.
 * Адрес запроса строит ядро по идентификатору и отпечатку из реестра.
 */
QUrl PageReader::pluginIcon(QObject *owner, const QString &id, const QString &digest) const {
    auto engine = owner ? qmlEngine(owner) : nullptr;
    if (!port || !engine || id.isEmpty() || digest.size() != 64) {
        return {};
    }
    auto images = dynamic_cast<AsyncImages *>(engine->imageProvider("plugins"));
    if (!images) {
        return {};
    }
    const QJsonObject query{
        {"module", "settings"},
        {"kind", "read"},
        {"resource", "pluginIcon"},
        {"id", id},
        {"target", digest}
    };
    return images->add(owner, {port, QJsonDocument(query).toJson(QJsonDocument::Compact), {}, 64});
}

/**
 * Файл запрашивает модуль Go. Встроенный растр шага проходит тот же декодер
 * без сетевого запроса. В обоих случаях Qt видит только случайный ключ кадра.
 */
QUrl PageReader::chatImage(QObject *owner, const QString &chat, const QString &source) const {
    auto engine = owner ? qmlEngine(owner) : nullptr;
    if (!port || !engine || chat.isEmpty() || source.isEmpty()) {
        return {};
    }
    auto images = dynamic_cast<AsyncImages *>(engine->imageProvider("chat"));
    if (!images) {
        return {};
    }
    if (source.startsWith("data:image/")) {
        constexpr auto maxEncoded = 4 * ((10'000'000 + 2) / 3);
        const auto marker = QStringLiteral(";base64,");
        const auto pos = source.left(64).indexOf(marker);
        if (pos < 0 || source.size() > maxEncoded + 64) {
            return {};
        }
        return images->add(owner, {0, {}, source.mid(pos + marker.size()).toLatin1()});
    }
    if (source.size() > 8192) {
        return {};
    }
    const QJsonObject query{
        {"module", "chats"},
        {"kind", "image"},
        {"chatId", chat},
        {"text", source}
    };
    return images->add(owner, {port, QJsonDocument(query).toJson(QJsonDocument::Compact), {}});
}
