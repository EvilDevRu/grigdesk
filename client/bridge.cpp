#include "bridge.h"
#include "chat/images.h"
#include "feedReader.h"
#include "video/recordings.h"
#ifdef QT_MULTIMEDIA_LIB
#include "video/softwareVideo.h"
#endif
#include "terminal/terminalView.h"
#include "editor/sourceDocument.h"
#include "editor/diffLines.h"
#include "editor/doubleShift.h"
#include "editor/languageClient.h"

#include <QBuffer>
#include <QClipboard>
#include <QDeadlineTimer>
#include <QFileInfo>
#include <QImageReader>
#include <QFile>
#include <QUrl>
#include <QStandardPaths>
#include <QGuiApplication>
#include <QThreadPool>
#include <QJsonDocument>
#include <QJsonObject>
#include <QJsonArray>
#include <QtConcurrentRun>
#include <utility>

#include "libgrigdesk_core.h"

/**
 * Страница считывается целиком в рабочем потоке. Go возвращает UTF-8 в буфере
 * C.CString, его можно освободить сразу после разбора независимо от жизни модели.
 */
static QVariantMap readPage(quint64 request, int port, const QVariantMap &query) {
    if (query.value("module") == "video" && query.value("kind") == "files") {
        GrigdeskCancel(request);
        return Recordings::inspect(query.value("urls").toList());
    }
    if (query.value("module") == "video" && query.value("kind") == "upload") {
        return Recordings::upload(request, port, query);
    }
    if (query.value("module") == "video" && query.value("kind") == "export") {
        GrigdeskCancel(request);
        const auto url = query.value("url").toUrl();
        return {{"saved", Recordings::saveText(url, query.value("text").toString())}};
    }
    auto body = QJsonDocument::fromVariant(query).toJson(QJsonDocument::Compact);
    char *data = GrigdeskRead(request, port, body.data());
    auto page = QJsonDocument::fromJson(data).object().toVariantMap();
    free(data);
    return page;
}

/**
 * У списка и переписки независимые очереди. Серия изменений поиска или выбора
 * чата оставляет максимум один сетевой запрос и одно отложенное чтение.
 */
PageReader::PageReader(int port, QObject *parent) : QObject(parent), port(port) {
    connect(&job, &QFutureWatcher<QVariantMap>::finished, this, [this]() {
        // Не держим ответ с одноразовой строкой внутри завершённой задачи
        // до следующего открытия панели. Это касается и отменённых чтений.
        const auto page = job.future().takeResult();
        request = 0;
        mediaCancelled.reset();
        running = false;
        if (!pending.isEmpty()) {
            fetch(std::exchange(pending, {}));
        } else if (!obsolete) {
            emit received(page);
        }
    });
}

/**
 * Запрос не захватывает объект окна в фоновом потоке.
 * При смене страницы результат прежнего запроса не попадёт в новую модель.
 */
void PageReader::fetch(const QVariantMap &query) {
    if (running) {
        pending = query;
        return;
    }

    obsolete = false;
    running = true;
    request = GrigdeskBegin();
    job.setFuture(QtConcurrent::run(readPage, request, port, query));
}

/**
 * Вход не ставится в очередь запросов. Пароль остаётся отдельным массивом
 * байтов до возврата из Go и не попадает в JSON или сообщения об ошибке.
 */
bool PageReader::login(const QVariantMap &query, const QString &password) {
    return submitSecret(query, password, {});
}

/**
 * Файл выбирает человек в системном диалоге. Ключ остаётся в мосте,
 * в обычную очередь запросов не попадают ни его содержимое, ни путь.
 */
bool PageReader::loginRelayKey(const QVariantMap &query, const QUrl &file, const QString &passphrase) {
    bool local = file.isLocalFile() && file.host().isEmpty() && QFileInfo(file.toLocalFile()).isAbsolute();
#ifdef Q_OS_ANDROID
    local = local || file.scheme() == "content";
#endif
    if (!local || !file.isValid() || query.value("module") != "relay"
        || query.value("kind") != "credentials" || !query.value("useKey").toBool()) {
        return false;
    }

    return submitSecret(query, passphrase, file);
}

/**
 * Файл читается в рабочем потоке только при отправке. Для входа по ключу
 * первый нулевой байт отделяет PEM от необязательного пароля ключа.
 */
bool PageReader::submitSecret(const QVariantMap &query, const QString &password, const QUrl &file) {
    if (running) {
        return false;
    }

    obsolete = false;
    running = true;
    auto metadata = QJsonDocument::fromVariant(query).toJson(QJsonDocument::Compact);
    auto bytes = std::make_unique<QByteArray>(password.toUtf8());
    request = GrigdeskBegin();
    job.setFuture(QtConcurrent::run([ticket = request, number = port, metadata, file,
                                     secret = std::move(bytes)]() mutable {
        if (!file.isEmpty()) {
            QFile key(file.isLocalFile() ? file.toLocalFile() : file.toString());
            QByteArray pem;
            if ((!file.isLocalFile() || QFileInfo(key).isFile()) && key.open(QFile::ReadOnly)) {
                pem = key.read(65536);
            }
            if (pem.isEmpty() || pem.contains('\0') || pem.size() + secret->size() >= 65536
                || key.error() != QFileDevice::NoError || !key.atEnd()) {
                secret->fill(0);
                pem.fill(0);
                GrigdeskCancel(ticket);
                return QVariantMap{{"error", "relayKeyFile"}};
            }

            pem.append('\0').append(*secret);
            secret->fill(0);
            secret->swap(pem);
        }

        char *data = GrigdeskLogin(ticket, number, metadata.data(), secret->data(), secret->size());
        secret->fill(0);
        const auto page = QJsonDocument::fromJson(data).object().toVariantMap();
        free(data);
        return page;
    }));
    return true;
}

void PageReader::usePort(int number) {
    reset();
    preview.reset();
    port = number;
}

/**
 * Читаем буфер только по явной команде. Одноразовая строка не становится
 * свойством QML, предпросмотр вернёт лишь адрес проверенного формата.
 */
void PageReader::previewPairing() {
    previewText(QGuiApplication::clipboard()->text());
}

void PageReader::previewText(const QString &text) {
    fetch({{"module", "connection"}, {"kind", "preview"}, {"text", text.left(4097)}});
}

void PageReader::copy(const QString &source) {
    QGuiApplication::clipboard()->setText(source);
}

qint64 PageReader::monotonicMs() const {
    return QDeadlineTimer::current(Qt::PreciseTimer).deadline();
}

/**
 * В поставке Qt декодеры JPEG и WebP могут быть отдельными плагинами.
 * Диалог предлагает только доступные здесь форматы из разрешённого списка.
 */
QString PageReader::projectIconFilter() const {
    const auto formats = QImageReader::supportedImageFormats();
    QStringList masks{QStringLiteral("*.png")};

    if (formats.contains("jpeg")) {
        masks << QStringLiteral("*.jpg") << QStringLiteral("*.jpeg");
    }
    if (formats.contains("webp")) {
        masks << QStringLiteral("*.webp");
    }

    return masks.join(' ');
}

/**
 * В паспорт уходит только уменьшенный PNG. Проверяем размер и формат
 * до декодирования, обрезаем метаданные и не открываем адреса из сети.
 */
QString PageReader::projectIcon(const QUrl &file) {
    if (!file.isLocalFile() || !file.host().isEmpty()) {
        return {};
    }

    const QFileInfo info(file.toLocalFile());
    constexpr int limit = 5 * 1024 * 1024;

    if (!info.isAbsolute() || !info.isFile() || info.size() > limit) {
        return {};
    }

    QFile input(info.absoluteFilePath());

    if (!input.open(QIODevice::ReadOnly)) {
        return {};
    }

    QByteArray bytes = input.read(limit + 1);

    if (bytes.size() > limit) {
        return {};
    }

    QBuffer source(&bytes);
    source.open(QIODevice::ReadOnly);
    QImageReader reader(&source);
    reader.setDecideFormatFromContent(true);
    const auto format = reader.format();

    if (format != "png" && format != "jpeg" && format != "webp") {
        return {};
    }

    const auto size = reader.size();

    if (size.isEmpty() || size.width() > 4096 || size.height() > 4096) {
        return {};
    }

    reader.setAutoTransform(true);
    reader.setScaledSize(size.scaled(64, 64, Qt::KeepAspectRatio).expandedTo(QSize(1, 1)));
    const auto image = reader.read();

    if (image.isNull()) {
        return {};
    }

    const auto rgba = image.convertToFormat(QImage::Format_RGBA8888);
    QImage icon(rgba.constBits(), rgba.width(), rgba.height(), rgba.bytesPerLine(), rgba.format());
    QBuffer png;

    if (!png.open(QIODevice::WriteOnly) || !icon.save(&png, "PNG")) {
        return {};
    }

    const auto data = "data:image/png;base64," + png.data().toBase64();

    return data.size() <= 32768 ? QString::fromLatin1(data) : QString();
}

PageReader::~PageReader() {
    reset();
}

void PageReader::reset() {
    emit invalidated();
    if (mediaCancelled) {
        *mediaCancelled = true;
    }
    if (!chatPreview.path.isEmpty()) {
        chatPreview = {};
        preview.reset();
    }
    if (request) {
        GrigdeskCancel(std::exchange(request, 0));
    }
    pending.clear();
    obsolete = true;
}

#ifndef Q_OS_ANDROID
/**
 * Захватываем моно PCM только по нажатию. Запись ограничена минутой, целиком
 * остаётся в памяти и уничтожается при отмене или закрытии окна.
 */
Microphone::Microphone(QObject *parent) : QObject(parent) {
    limit.setSingleShot(true);
    connect(&limit, &QTimer::timeout, this, [this]() {
        stop(false);
    });
    connect(&recorder, &QProcess::errorOccurred, this, [this](QProcess::ProcessError error) {
        if (error == QProcess::FailedToStart) {
            limit.stop();
            emit captured({}, false);
        }
    });
    connect(&recorder, &QProcess::finished, this, [this]() {
        limit.stop();
        auto data = recorder.readAllStandardOutput();
        emit captured(cancelled ? QString() : QString::fromLatin1(data.toBase64()), cancelled);
    });
}

Microphone::~Microphone() {
    recorder.disconnect(this);
    if (recorder.state() != QProcess::NotRunning) {
        recorder.kill();
        recorder.waitForFinished();
    }
}

/**
 * Для интеграции с PulseAudio и PipeWire используется системный клиент parec.
 * Пользовательские строки и данные чата не попадают в аргументы процесса.
 */
void Microphone::start() {
    if (recorder.state() != QProcess::NotRunning) {
        return;
    }
    cancelled = false;
    recorder.start(QStringLiteral("parec"), {"--raw", "--format=s16le", "--rate=16000", "--channels=1"});
    limit.start(60000);
}

void Microphone::stop(bool discard) {
    cancelled = discard;
    recorder.kill();
}
#endif

/**
 * Окно и системные уведомления используют один набор подписей.
 * Каталоги читаются из ресурсов приложения при первом обращении.
 */
const QVariantMap &clientCatalogs() {
    static const auto catalogs = [] {
        QVariantMap result;
        for (const auto &code : {"ru", "en"}) {
            QFile file(QString(":/languages/%1/qt.json").arg(code));
            if (!file.open(QFile::ReadOnly)) {
                return QVariantMap{};
            }
            result.insert(code, QJsonDocument::fromJson(file.readAll()).object().toVariantMap());
        }
        return result;
    }();
    return catalogs;
}

/**
 * Обе платформы открывают одни ресурсы. Язык меняет только собственные подписи,
 * а сообщения и заголовки остаются текстом даже при совпадении с ключом каталога.
 */
void loadClient(QQmlApplicationEngine &engine, int port, const QString &language,
                bool forceLanguage, bool demo) {
    static const int terminal = qmlRegisterType<TerminalView>("GrigDesk.Terminal", 1, 0, "TerminalView");
    Q_UNUSED(terminal)
    static const auto sourceType = qmlRegisterType<SourceDocument>("GrigDesk.Editor", 1, 0,
                                                                   "SourceDocument");
    Q_UNUSED(sourceType)
    static const auto diffType = qmlRegisterType<DiffLines>("GrigDesk.Editor", 1, 0, "DiffLines");
    Q_UNUSED(diffType)
    static const auto shiftType = qmlRegisterType<DoubleShift>("GrigDesk.Editor", 1, 0, "DoubleShift");
    Q_UNUSED(shiftType)
    static const auto languageType = qmlRegisterType<LanguageClient>("GrigDesk.Editor", 1, 0,
                                                                   "LanguageClient");
    Q_UNUSED(languageType)
    static const auto notificationType = qmlRegisterUncreatableType<PageReader>(
        "GrigDesk.Notifications", 1, 0, "NotificationEvent",
        QStringLiteral("Доступны только виды уведомлений"));
    Q_UNUSED(notificationType)
    QCoreApplication::setOrganizationName("GrigDesk");
    const auto &catalogs = clientCatalogs();
    if (catalogs.isEmpty()) {
        return;
    }

    QObject *microphone = nullptr;
#ifndef Q_OS_ANDROID
    microphone = new Microphone(&engine);
#endif
    // Ожидание SSE и чтение внешних досок могут длиться десятки секунд.
    // На малоядерных машинах оставляем поток для взаимодействия с окном.
    auto *pool = QThreadPool::globalInstance();
    pool->setMaxThreadCount(qMax(6, pool->maxThreadCount()));

    // У каждого источника собственная очередь. Смена подключения переключает
    // все очереди из этой таблицы, включая добавленные позднее разделы.
    QVariantMap readers;
    for (const auto *name : {"list", "history", "chatStatus", "chatReceipt", "chatPreview", "chatMedia",
                             "registry", "workspace", "usage", "usageCheck", "resetForecast",
                             "writer", "monitor",
                             "dictation", "navigation", "resources", "section", "dock", "browser",
                             "sandboxOverview", "sandboxPipeline", "sandboxWatch", "sandboxWrite",
                             "sandboxRepos",
                             "boardFirst", "boardSecond", "boardWatch", "boardWrite", "boardTimers",
                             "boardRuns",
                             "pipeCard", "pipeDoc", "pipeDiff", "pipeLog", "pipeDiscussion",
                             "pipeWatch", "pipeWrite",
                             "boardDetail", "boardExtra", "boardGroups", "dbWrite", "dbWatch", "dbQuery",
                             "sshList", "sshAction", "dockerWrite", "dockerInspect", "dockerUsage",
                             "telegramTopics", "telegramTracker", "telegramSource",
                             "inboxDetail", "inboxWatch", "channelWrite",
                             "projectsList", "projectDetail", "projectStatus", "projectCheck",
                             "projectLinks", "projectConfig", "projectWrite",
                             "videoFiles", "videoJob", "videoPlan", "videoSettings",
                             "videoFrame", "videoClip", "videoTarget", "videoWrite",
                             "filmList", "filmVoices", "filmEdit", "filmWatch",
                             "filmFrame", "filmFile",
                             "settingsRead", "settingsWrite", "settingsAction", "providerInstall",
                             "devicePairing", "relay",
                             "editorRepos", "editorList", "editorFile", "editorSave", "editorGit",
                             "editorDiff", "editorTrees", "worktreeRefs", "worktreeAdd", "chatTrees",
                             "editorSearch", "editorHistory", "editorCheck", "editorPartial",
                             "editorAction", "editorAnnotate", "editorPalette",
                             "editorMarks", "editorTurn"}) {
        readers.insert(name, QVariant::fromValue(new PageReader(port, &engine)));
    }
    for (const auto *name : {"dockerLogs", "dockerStats", "chatWatch", "usageWatch", "catalogWatch"}) {
        readers.insert(name, QVariant::fromValue(new FeedReader(port, &engine)));
    }
    installChatImages(engine, readers.value("history").value<PageReader *>());

    // Сервер определяет видимость плагинов. Только локальный реестр Go
    // может назначить разделу собственное представление из ресурсов Qt.
    char *raw = GrigdeskSections();
    const auto sections = QJsonDocument::fromJson(raw).array().toVariantList();
    free(raw);

    // Урезанная поставка Qt сохраняет обработку встречи и работу с текстом.
    // Сам проигрыватель подгружается только при наличии модуля в путях движка.
#ifdef QT_MULTIMEDIA_LIB
    static const auto frames = qmlRegisterType<SoftwareVideo>("GrigDesk.Video", 1, 0, "SoftwareVideo");
    const bool multimedia = frames >= 0;
#else
    const bool multimedia = false;
#endif
    QVariantMap options = {
        {"multimedia", multimedia},
        {"sections", sections},
        {"readers", readers},
        {"microphone", QVariant::fromValue(microphone)},
        {"catalogs", catalogs},
        {"initialLanguage", language},
        {"forceLanguage", forceLanguage},
        {"port", port}
    };
    if (demo) {
        engine.setInitialProperties(options);
        engine.load(QUrl("qrc:/ui/Main.qml"));
        return;
    }

    auto dir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation).toUtf8();
    GrigdeskConfigure(dir.data(), port, deviceVault);
    engine.setInitialProperties({
        {"options", options},
        {"reader", QVariant::fromValue(new PageReader(0, &engine))}
    });
    engine.load(QUrl("qrc:/ui/Startup.qml"));
}
