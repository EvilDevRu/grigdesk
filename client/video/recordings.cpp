#include "recordings.h"
#include "libgrigdesk_core.h"
#include "../deviceHandle.h"

#include <QDateTime>
#include <QFile>
#include <QFileInfo>
#include <QJsonDocument>
#include <QJsonObject>
#include <QRegularExpression>
#include <QSaveFile>
#include <QUrl>

namespace {

/**
 * Встречу собираем из локальных файлов. Ветка content:// оставлена на будущее.
 * Выбор записи через системный диалог Android пока не поддержан.
 */
QString localName(const QUrl &url) {
    if (!url.isValid() || url.hasFragment()) {
        return {};
    }
#ifdef Q_OS_ANDROID
    if (url.scheme() == "content" && !url.host().isEmpty()) {
        return url.toString(QUrl::FullyEncoded);
    }
#endif
    if (!url.isLocalFile() || !url.authority().isEmpty() || url.hasQuery()) {
        return {};
    }
    const auto path = url.toLocalFile();
    return QFileInfo(path).isAbsolute() ? path : QString();
}

/**
 * Метаданные получаем в рабочем потоке. Ссылки и специальные файлы
 * отбрасываем до открытия, в том числе при перетаскивании в окно.
 */
QVariantMap describe(const QUrl &url) {
    static const QRegularExpression media(
        R"(\.(mp4|mov|m4v|mkv|webm|avi|mpg|mpeg|ts|m2ts|3gp|wmv|flv|ogv|mp3|m4a|aac|wav|)"
        R"(ogg|oga|opus|flac|wma|amr|aiff|aif|caf)$)", QRegularExpression::CaseInsensitiveOption);
    const auto path = localName(url);
    if (path.isEmpty()) {
        return {{"error", "badFile"}};
    }
    const QFileInfo file(path);
    if (!file.isFile() || file.isSymLink() || !file.isReadable() || file.size() <= 0) {
        return {{"error", "badFile"}};
    }
    if (!media.match(file.fileName()).hasMatch()) {
        return {{"error", "videoFormat"}};
    }
    if (file.size() > (3LL << 30)) {
        return {{"error", "videoLarge"}};
    }
    return {
        {"url", url.toString(QUrl::FullyEncoded)},
        {"name", file.fileName()},
        {"bytes", file.size()},
        {"modified", file.lastModified().toMSecsSinceEpoch()}
    };
}

}

/**
 * Весь выбор принимается за один раз. При ошибке не начинаем неполную
 * встречу, пользователь может исправить список и сохранить порядок частей.
 */
QVariantMap Recordings::inspect(const QVariantList &urls) {
    if (urls.isEmpty() || urls.size() > 12) {
        return {{"error", "videoLimit"}};
    }
    QVariantList rows;
    for (const auto &url : urls) {
        auto row = describe(url.toUrl());
        if (row.contains("error")) {
            return row;
        }
        rows.append(row);
    }
    return {{"rows", rows}};
}

/**
 * Диалог сохранения выдаёт локальный адрес. Не принимаем имя от модели
 * или сервера и не заменяем предыдущий текст при незавершённой записи.
 */
bool Recordings::saveText(const QUrl &url, const QString &text) {
    const auto path = localName(url);
    const QFileInfo target(path);
    if (path.isEmpty() || text.isEmpty() || target.isSymLink()
        || target.suffix().compare("txt", Qt::CaseInsensitive) != 0) {
        return false;
    }
    QSaveFile file(path);
    const auto bytes = text.toUtf8();
    return file.open(QFile::WriteOnly) && file.write(bytes) == bytes.size() && file.commit();
}

/**
 * Сверяем размер и дату перед отправкой. QFile открывается только по явной
 * команде, передача через дескриптор не требует второй копии записи на диске.
 */
QVariantMap Recordings::upload(quint64 request, int port, const QVariantMap &query) {
    const auto url = query.value("url").toUrl();
    const auto row = describe(url);
    auto fileName = row.value("name").toString().toUtf8();
    const auto size = row.value("bytes").toLongLong();
    QFile file(localName(url));
    if (!port || row.contains("error") || size != query.value("bytes").toLongLong()
        || row.value("modified").toLongLong() != query.value("modified").toLongLong()
        || !file.open(QFile::ReadOnly) || file.handle() < 0) {
        GrigdeskCancel(request);
        return {{"error", "badFile"}};
    }
    char *data = GrigdeskUploadRecording(request, port, deviceHandle(file), fileName.data(), size);
    const auto result = QJsonDocument::fromJson(data).object().toVariantMap();
    free(data);
    return result;
}
