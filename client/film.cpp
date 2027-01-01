#include "bridge.h"
#include "libgrigdesk_core.h"
#include "deviceHandle.h"

#include <QDesktopServices>
#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QRegularExpression>
#include <QSaveFile>
#include <QtConcurrentRun>
#include <functional>

namespace {
const auto localMovie = QStringLiteral("preview.mp4");
const auto writeError = QStringLiteral("incompleteDownload");

/**
 * Человек сохраняет уже открытую запись, даже если на сервере её заменили.
 * Копируем порциями, чтобы при закрытии окна не ждать окончания длинной записи.
 */
bool copyFile(const QString &source, QFileDevice &output, const std::atomic_bool &cancelled) {
    QFile input(source);
    if (!input.open(QIODevice::ReadOnly) || cancelled
        || !output.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        return false;
    }

    QByteArray buffer(65536, Qt::Uninitialized);
    const auto size = input.size();
    while (!cancelled && !input.atEnd()) {
        const auto count = input.read(buffer.data(), buffer.size());
        if (count < 1 || output.write(buffer.constData(), count) != count) {
            return false;
        }
    }
    return !cancelled && size > 0 && input.pos() == size && output.flush();
}

/**
 * Ссылка Storage Access Framework не допускает переименования соседнего файла.
 * Передаём ей только полностью загруженный файл из приватного каталога.
 */
bool saveCopy(const QString &source, const QUrl &destination, const std::atomic_bool &cancelled) {
#ifdef Q_OS_ANDROID
    if (destination.scheme() == "content") {
        QFile output(destination.toString());
        return copyFile(source, output, cancelled);
    }
#endif
    QSaveFile output(destination.toLocalFile());
    return copyFile(source, output, cancelled) && !cancelled && output.commit();
}

/**
 * Путь приходит только от диалога сохранения или из временного каталога Qt.
 * Произвольные имена и адреса от сервера никогда не становятся именами файлов.
 */
QString transfer(quint64 request, const QString &path, const std::atomic_bool &cancelled,
                 const std::function<char *(qintptr)> &write) {
    QSaveFile output(path);
    if (!output.open(QIODevice::WriteOnly | QIODevice::Unbuffered)) {
        GrigdeskCancel(request);
        return writeError;
    }
    char *raw = write(deviceHandle(output));
    const QString reason = QString::fromUtf8(raw);
    free(raw);

    if (!reason.isEmpty() || cancelled) {
        output.cancelWriting();
        return cancelled ? writeError : reason;
    }
    return output.commit() ? QString() : writeError;
}
}

/**
 * Команда рассчитана на отдельную очередь выгрузки. Она не сериализует видео
 * в JSON и не передаёт оконные ключи плееру, включая удалённое подключение.
 */
bool PageReader::fetchFilm(const QString &project, const QString &artifact,
                           const QString &kind, const QUrl &destination) {
    if (project.contains(QChar::Null) || artifact.contains(QChar::Null)
        || (kind != "wav" && kind != "mp4" && (kind != "srt" || destination.isEmpty()))) {
        return false;
    }
    return fetchMedia(Media::Film, project, artifact, kind, destination);
}

/**
 * Из имени на сервере для локального просмотра используем только расширение.
 * Чат, тип файла и его сигнатуру проверяет модуль чата перед записью.
 */
bool PageReader::fetchChatMedia(const QString &chatId, const QString &name, const QUrl &destination) {
    static const QRegularExpression suffix("^[a-z0-9]{2,5}$");
    const auto kind = QFileInfo(name).suffix().toLower();
    if (chatId.contains(QChar::Null) || name.contains(QChar::Null) || !suffix.match(kind).hasMatch()) {
        return false;
    }
    return fetchMedia(Media::ChatMedia, chatId, name, kind, destination);
}

/**
 * Подготовленный файл сохраняет своё расширение и имя из карточки. Путь на
 * сервере остаётся параметром Go-модуля и не становится именем на устройстве.
 */
bool PageReader::fetchChatResult(const QString &chatId, const QString &path,
                                 const QString &name, const QUrl &destination) {
    static const QRegularExpression suffix("^[a-z0-9]{1,12}$");
    const auto kind = QFileInfo(name).suffix().toLower();
    if (chatId.contains(QChar::Null) || path.contains(QChar::Null) ||
        name.contains(QChar::Null) || !suffix.match(kind).hasMatch() || destination.isEmpty()) {
        return false;
    }
    return fetchMedia(Media::ChatResult, chatId, path, kind, destination);
}

/**
 * Чат и презентации используют одинаковую атомарную запись и диалог Android.
 * Временный файл сохраняет только очередь просмотра до закрытия или смены устройства.
 */
bool PageReader::fetchMedia(Media media, const QString &owner, const QString &file,
                            const QString &kind, const QUrl &destination) {
    if (running || !port || (!destination.isEmpty() && !destination.isValid())) {
        return false;
    }

    const bool play = destination.isEmpty();
    const bool chat = media == Media::ChatMedia;
    const bool player = chat || (media == Media::Film && kind == "wav");
    const bool resultFile = media == Media::ChatResult;
    if (resultFile && play) {
        return false;
    }
    bool document = false;
#ifdef Q_OS_ANDROID
    document = destination.scheme() == "content";
#endif
    QString path = destination.toLocalFile();
    if (!play && !document && (!destination.isLocalFile() || !destination.host().isEmpty()
        || !QDir::isAbsolutePath(path) || !path.endsWith("." + kind, Qt::CaseInsensitive))) {
        return false;
    }

    const bool reuse = player && !play && preview && chatPreview.chat == owner
        && chatPreview.name == file && QFile::exists(chatPreview.path);
    std::shared_ptr<QTemporaryDir> temporary;
    if (reuse) {
        temporary = preview;
        path = chatPreview.path;
    } else if (play || document) {
        temporary = std::make_shared<QTemporaryDir>();
        if (!temporary->isValid()) {
            return false;
        }
        path = temporary->filePath(play && !player ? localMovie : QStringLiteral("download.") + kind);
    }

    if (play) {
        preview = temporary;
        chatPreview = player ? ChatPreview{owner, file, path} : ChatPreview{};
    }

    running = true;
    obsolete = false;
    request = reuse ? 0 : GrigdeskBegin();
    mediaCancelled = std::make_shared<std::atomic_bool>(false);
    job.setFuture(QtConcurrent::run([=, number = port, token = request, cancelled = mediaCancelled]() {
        QString error;
        if (!reuse) {
            error = transfer(token, path, *cancelled, [&](qintptr fd) {
                if (chat) {
                    return GrigdeskChatMedia(token, number, owner.toUtf8().data(), file.toUtf8().data(), fd);
                }
                if (resultFile) {
                    return GrigdeskChatResult(token, number, owner.toUtf8().data(),
                                              file.toUtf8().data(), fd);
                }
                return GrigdeskFilm(token, number, owner.toUtf8().data(), file.toUtf8().data(),
                                    kind.toUtf8().data(), fd);
            });
        }
        if ((document || reuse) && error.isEmpty() && !saveCopy(path, destination, *cancelled)) {
            error = writeError;
        }
        // Удерживаем каталог, пока рабочий поток не закончил запись.
        Q_UNUSED(temporary)
        QVariantMap result{{"error", error}};
        if (player && play && error.isEmpty()) {
            result.insert("mediaUrl", QUrl::fromLocalFile(path));
            if (chat && GrigdeskCanImportAudio(owner.toUtf8().data(), file.toUtf8().data())) {
                result.insert("soundSource", true);
            }
        }
        return result;
    }));
    return true;
}

/**
 * Для сборки без Qt Multimedia и неподдерживаемого кодека остаётся системный плеер.
 * Открываем только временный файл своей очереди после успешной передачи.
 */
bool PageReader::playChatMedia() {
    return !running && port && preview && !chatPreview.path.isEmpty() && QFile::exists(chatPreview.path)
        && QDesktopServices::openUrl(QUrl::fromLocalFile(chatPreview.path));
}

/**
 * Открываем только проверенный MP4 этой очереди. Нельзя передать строку
 * из описания задачи или адрес ресурса в качестве команды проигрывателю.
 */
bool PageReader::playFilm() {
    if (running || !port || !preview || !preview->isValid()) {
        return false;
    }
    const auto path = preview->filePath(localMovie);
    return QFile::exists(path) && QDesktopServices::openUrl(QUrl::fromLocalFile(path));
}
