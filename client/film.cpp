#include "bridge.h"
#include "libgrigdesk_core.h"

#include <QDesktopServices>
#include <QDir>
#include <QFile>
#include <QSaveFile>
#include <QtConcurrentRun>

namespace {
const auto localMovie = QStringLiteral("preview.mp4");
const auto writeError = QStringLiteral("incompleteDownload");

#ifdef Q_OS_ANDROID
/**
 * Ссылка Storage Access Framework не допускает переименования соседнего файла.
 * Сначала полностью получаем результат в приватном каталоге приложения.
 */
bool copyToDocument(const QString &source, const QUrl &destination) {
    QFile input(source);
    QFile output(destination.toString());
    if (!input.open(QIODevice::ReadOnly) || !output.open(QIODevice::WriteOnly | QIODevice::Truncate)) {
        return false;
    }

    QByteArray buffer(65536, Qt::Uninitialized);
    while (!input.atEnd()) {
        const auto count = input.read(buffer.data(), buffer.size());
        if (count < 1 || output.write(buffer.constData(), count) != count) {
            return false;
        }
    }
    return output.flush();
}
#endif

/**
 * Путь приходит только от диалога сохранения или из временного каталога Qt.
 * Произвольные имена и адреса от сервера никогда не становятся именами файлов.
 */
QString transfer(quint64 request, int port, QByteArray project, QByteArray artifact,
                 QByteArray kind, const QString &path) {
    QSaveFile output(path);
    if (!output.open(QIODevice::WriteOnly | QIODevice::Unbuffered)) {
        GrigdeskCancel(request);
        return writeError;
    }
    char *raw = GrigdeskFilm(request, port, project.data(), artifact.data(), kind.data(), output.handle());
    const QString reason = QString::fromUtf8(raw);
    free(raw);

    if (!reason.isEmpty()) {
        output.cancelWriting();
        return reason;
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
    if (running || !port || (kind != "mp4" && kind != "srt")) {
        return false;
    }

    const bool play = destination.isEmpty();
    bool document = false;
#ifdef Q_OS_ANDROID
    document = destination.scheme() == "content";
#endif
    QString path;
    std::shared_ptr<QTemporaryDir> temporary;
    if (play || document) {
        if (play && kind != "mp4") {
            return false;
        }
        temporary = std::make_shared<QTemporaryDir>();
        if (!temporary->isValid()) {
            return false;
        }
        path = temporary->filePath(play ? localMovie : QStringLiteral("download.") + kind);
    } else {
        path = destination.toLocalFile();
        if (!destination.host().isEmpty() || !QDir::isAbsolutePath(path)
            || !path.endsWith("." + kind, Qt::CaseInsensitive)) {
            return false;
        }
    }

    if (play) {
        preview = temporary;
    }

    running = true;
    obsolete = false;
    request = GrigdeskBegin();
    job.setFuture(QtConcurrent::run([=, number = port, token = request]() {
        auto error = transfer(token, number, project.toUtf8(), artifact.toUtf8(), kind.toUtf8(), path);
#ifdef Q_OS_ANDROID
        if (document && error.isEmpty() && !copyToDocument(path, destination)) {
            error = writeError;
        }
#endif
        // Удерживаем каталог, пока рабочий поток не закончил запись.
        Q_UNUSED(temporary)
        return QVariantMap{{"error", error}};
    }));
    return true;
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
