#include "bridge.h"
#include "audio/microphone.h"
#include "chat/images.h"
#include "chat/textFormatter.h"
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
#include <QCryptographicHash>
#include <QDeadlineTimer>
#include <QDir>
#include <QFileInfo>
#include <QImageReader>
#include <QFile>
#include <QPointer>
#include <QSaveFile>
#include <QSettings>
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

#ifdef Q_OS_WIN
#include "chat/windowsDrafts.h"
#endif

/**
 * Демо не обращается к серверу. Каталог встроен в Qt вместе с файлами статей.
 * Обращение по сети из обычного окна обрабатывает модуль workspace в Go.
 */
static QVariantMap demoGuide(const QString &language) {
    const auto root = QStringLiteral(":/guide/") + (language == "en" ? "en/" : "ru/");
    QFile catalog(root + "catalog.json");
    if (!catalog.open(QFile::ReadOnly)) {
        return {{"error", "invalid"}};
    }

    QVariantList articles;
    for (const auto &entry : QJsonDocument::fromJson(catalog.readAll()).array()) {
        auto article = entry.toObject().toVariantMap();
        QFile source(root + article.value("file").toString());
        if (!source.open(QFile::ReadOnly)) {
            return {{"error", "invalid"}};
        }

        article["markdown"] = QString::fromUtf8(source.readAll());
        articles.append(article);
    }

    const QVariantMap rows{
        {"articles", articles},
        {"locale", language},
        {"version", QCoreApplication::applicationVersion()}
    };
    return {{"rows", rows}};
}

/**
 * Настройки оформления могут быть доступны другим пользователям системы.
 * Для текста заранее создаём отдельный файл профиля с правами только владельца.
 * При отказе оставляем черновики в памяти окна.
 */
static QUrl draftLocation() {
#ifdef Q_OS_WIN
    return WindowsDrafts::location();
#else
    const QFileInfo target(QSettings().fileName() + ".drafts");
    const auto access = QFile::ReadOwner | QFile::WriteOwner;

    if (!target.exists()) {
        QFile file(target.filePath());
        if (!target.dir().mkpath(".") || !file.open(QFile::WriteOnly | QFile::NewOnly, access)) {
            return {};
        }
    } else if (target.isSymLink() || !target.isFile() || !target.isWritable()
               || (target.permissions() & (QFile::ReadGroup | QFile::ReadOther
                                          | QFile::WriteGroup | QFile::WriteOther))) {
        return {};
    }

    return QUrl::fromLocalFile(target.filePath());
#endif
}

/**
 * Сравниваем только по запросу экрана, уже после всех проверок в Go.
 * При точном повторе не строим заново тысячи словарей для потока интерфейса.
 * Ошибки всегда доставляются целиком, отметка остаётся локальной для Qt.
 */
static QVariantMap decodePage(const char *data, const QVariant &previous) {
    QString snapshot;
    if (previous.isValid()) {
        const auto digest = QCryptographicHash::hash(QByteArrayView(data), QCryptographicHash::Sha256);
        snapshot = QString::fromLatin1(digest.toHex());
        if (snapshot == previous.toString()) {
            return {{"unchanged", true}};
        }
    }

    auto page = QJsonDocument::fromJson(data).object().toVariantMap();
    if (!snapshot.isEmpty() && !page.contains("error")) {
        page.insert("snapshotId", snapshot);
    }
    return page;
}

/**
 * Страница считывается целиком в рабочем потоке. Go возвращает UTF-8 в буфере
 * C.CString, его можно освободить сразу после разбора независимо от жизни модели.
 */
static QVariantMap readPage(quint64 request, int port, QVariantMap query) {
    if (port == 0 && query.value("module") == "guide") {
        GrigdeskCancel(request);
        return demoGuide(query.value("locale").toString());
    }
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
    const auto previous = query.contains("previousSnapshot") ? query.take("previousSnapshot") : QVariant();
    auto body = QJsonDocument::fromVariant(query).toJson(QJsonDocument::Compact);
    char *data = GrigdeskRead(request, port, body.data());
    auto page = decodePage(data, previous);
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
 * Наблюдатели владеют отдельными очередями, но следуют за портом источника.
 * При его сбросе отзываем и чтения, начатые на прежнем подключении.
 */
PageReader *PageReader::independent(QObject *owner) {
    auto *reader = new PageReader(port, owner);
    connect(this, &PageReader::invalidated, reader, [this, reader]() {
        if (reader->port != port) {
            reader->usePort(port);
        } else {
            reader->reset();
        }
    });
    return reader;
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
    port = number;
    preview.reset();
    reset();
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

struct PastedImage {
    QUrl file;
    QString error;
};

/**
 * Кодируем PNG в рабочем потоке. Сначала проверяем размеры кадра и число
 * байт PNG, затем публикуем целый файл для обычной загрузки вложения.
 */
static PastedImage savePastedImage(const QImage &image, const QTemporaryDir &dir, const QString &name) {
    if (image.width() > 8192 || image.height() > 8192
        || qint64(image.width()) * image.height() > 16000000) {
        return {{}, QStringLiteral("pasteImageLimit")};
    }

    QBuffer png;
    if (!dir.isValid() || !png.open(QIODevice::WriteOnly) || !image.save(&png, "PNG")) {
        return {{}, QStringLiteral("pasteImageFailed")};
    }
    if (png.size() > 10'000'000) {
        return {{}, QStringLiteral("pasteImageLimit")};
    }

    const auto path = dir.filePath(name);
    QSaveFile file(path);
    if (!file.open(QIODevice::WriteOnly) || file.write(png.data()) != png.size() || !file.commit()) {
        return {{}, QStringLiteral("pasteImageFailed")};
    }

    return {QUrl::fromLocalFile(path), {}};
}

/**
 * Буфер обмена читаем в потоке интерфейса. В нём остаётся и текстовая
 * вставка, а PNG возвращаем тому полю ввода, которое запросило вложение.
 */
bool PageReader::pasteImage(QObject *owner) {
    const auto image = QGuiApplication::clipboard()->image();
    if (!owner || image.isNull()) {
        return false;
    }

    if (!pasted) {
        pasted = std::make_shared<QTemporaryDir>();
    }

    const auto name = QStringLiteral("clipboard-%1.png").arg(++pasteIndex);
    auto *encoding = new QFutureWatcher<PastedImage>(this);
    connect(encoding, &QFutureWatcher<PastedImage>::finished, this,
            [this, target = QPointer(owner), encoding]() {
        const auto result = encoding->result();
        encoding->deleteLater();

        if (!result.file.isEmpty()) {
            const auto path = result.file.toLocalFile();
            if (!target) {
                QFile::remove(path);
                return;
            }
            pastedFiles.insert(path);
        }
        if (target) {
            emit imagePasted(target, result.file, result.error);
        }
    });
    encoding->setFuture(QtConcurrent::run([image, dir = pasted, name]() {
        return savePastedImage(image, *dir, name);
    }));
    return true;
}

void PageReader::releasePastedImage(const QUrl &file) {
    const auto path = file.toLocalFile();
    if (pastedFiles.remove(path)) {
        QFile::remove(path);
    }
}

/**
 * QtCore.Settings даёт чтение и запись, а удаление ключа выполняет QSettings.
 * Используем ту же закрытую папку настроек и ту же группу черновиков.
 */
void PageReader::removeDraftText(const QString &name) {
    const auto location = draftLocation();
    if (location.isEmpty() || name.isEmpty()) {
        return;
    }

    QSettings settings(location.toLocalFile(), QSettings::IniFormat);
    settings.beginGroup(QStringLiteral("chatDrafts"));
    settings.remove(name);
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
    emit invalidated();
}

/**
 * Окно и системные уведомления используют один набор подписей.
 * Каталоги читаются из ресурсов приложения при первом обращении.
 */
const QVariantMap &clientCatalogs() {
    static const auto catalogs = [] {
        QVariantMap result;
        QVariantMap settings;
        for (const auto &code : {"ru", "en"}) {
            QFile file(QString(":/languages/%1/qt.json").arg(code));
            if (!file.open(QFile::ReadOnly)) {
                return QVariantMap{};
            }
            result.insert(code, QJsonDocument::fromJson(file.readAll()).object().toVariantMap());

            // Только декларации встроенных модулей. У служебных сообщений
            // клиента свой плоский каталог, совпадения ключей не меняют его.
            QFile fields(QString(":/languages/%1/settings.json").arg(code));
            if (fields.open(QFile::ReadOnly)) {
                const auto source = QJsonDocument::fromJson(fields.readAll()).object();
                QVariantMap entries;
                for (const auto &key : {"builtinProviders", "builtinPlugins", "builtinProviderText",
                                         "blockDirectSsh", "blockDirectSshHint", "allowDirectSshConfirm",
                                         "kimiAllowDirectSshConfirm", "pluginSlots"}) {
                    entries.insert(key, source.value(key).toVariant());
                }
                settings.insert(code, entries);
            }
        }
        result.insert("settings", settings);
        return result;
    }();
    return catalogs;
}

/**
 * Регистрация общая для штатного старта и приёмки дистрибутива.
 * Проверка QML не должна создавать читателей или открывать профиль.
 */
void registerClientTypes() {
    static const int formatter = qmlRegisterType<TextFormatter>("GrigDesk.Text", 1, 0, "TextFormatter");
    Q_UNUSED(formatter)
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
}

/**
 * Все платформы открывают общие ресурсы. Язык меняет только собственные подписи,
 * а сообщения и заголовки остаются текстом даже при совпадении с ключом каталога.
 */
void loadClient(QQmlApplicationEngine &engine, int port, const QString &language,
                bool forceLanguage, bool demo, const QString &profile) {
    registerClientTypes();
    QCoreApplication::setOrganizationName("GrigDesk");
    QGuiApplication::setApplicationDisplayName(QStringLiteral(GRIGDESK_APP_NAME));
    const auto &catalogs = clientCatalogs();
    if (catalogs.isEmpty()) {
        return;
    }

    auto *microphone = new Microphone(&engine);
    // Ожидание SSE и чтение внешних досок могут длиться десятки секунд.
    // На малоядерных машинах оставляем поток для взаимодействия с окном.
    auto *pool = QThreadPool::globalInstance();
    pool->setMaxThreadCount(qMax(6, pool->maxThreadCount()));

    // У каждого источника собственная очередь. Смена подключения переключает
    // все очереди из этой таблицы, включая добавленные позднее разделы.
    QVariantMap readers;
    for (const auto *name : {"list", "history", "chatStatus", "runningChats", "chatReceipt", "chatRequests",
            "chatPreview", "chatMedia", "chatResults", "chatResultFile",
                             "registry", "guide", "workspace", "usage", "usageCheck", "resetForecast",
                             "writer", "monitor",
                             "dictation", "navigation", "resources", "section", "dock", "browser",
                             "sandboxOverview", "sandboxPipeline", "sandboxWatch", "sandboxWrite",
                             "sandboxRepos",
                             "boardFirst", "boardSecond", "boardWatch", "boardWrite", "boardTimers",
                             "boardRuns",
                             "pipeCard", "pipeDoc", "pipeDiff", "pipeLog", "pipeDiscussion",
                             "pipeWatch", "pipeWrite", "pipeRunners",
                             "routeWatch", "routeWrite", "routeOptions", "routeAgent",
                             "boardDetail", "boardExtra", "boardGroups", "dbWrite", "dbWatch", "dbQuery",
                             "sshList", "sshAction", "dockerWrite", "dockerInspect", "dockerUsage",
                             "telegramTopics", "telegramTracker", "telegramSource",
                             "inboxDetail", "inboxWatch", "inboxBoard", "channelWrite",
                             "projectsList", "projectDetail", "projectStatus", "projectCheck",
                             "projectLinks", "projectConfig", "projectWrite",
                             "videoFiles", "videoJob", "videoPlan", "videoSettings",
                             "videoFrame", "videoClip", "videoTarget", "videoWrite",
                             "filmList", "filmVoices", "filmEdit", "filmWatch",
                             "soundList", "soundVoices", "soundWrite", "soundAudio",
                             "soundDownload", "soundScenes", "sceneAudio",
                             "filmFrame", "filmFile",
                             "settingsRead", "settingsWrite", "settingsAction", "storageAction",
                             "providerInstall",
                             "devicePairing", "relay",
                             "editorRepos", "editorScope", "editorList", "editorFile", "editorSave",
                             "editorGit", "editorDiff", "editorTrees",
                             "worktreeRefs", "worktreeAdd", "chatTrees", "chatReturnTree",
                             "editorSearch", "editorHistory", "editorCheck", "editorPartial",
                             "editorAction", "editorAnnotate", "editorPalette",
                             "editorMarks", "editorTurn"}) {
        readers.insert(name, QVariant::fromValue(new PageReader(port, &engine)));
    }
    for (const auto *name : {"dockerLogs", "dockerStats", "chatWatch", "usageWatch", "catalogWatch"}) {
        readers.insert(name, QVariant::fromValue(new FeedReader(port, &engine)));
    }
    installImages(engine, readers.value("history").value<PageReader *>(),
                  readers.value("settingsRead").value<PageReader *>());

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
#ifdef GRIGDESK_GITHUB_APK
        {"androidReleases", QStringLiteral("https://github.com/EvilDevRu/grigdesk/releases?q=qt-android-v")},
#endif
        {"multimedia", multimedia},
        {"sections", sections},
        {"readers", readers},
        {"microphone", QVariant::fromValue(microphone)},
        {"catalogs", catalogs},
        {"initialLanguage", language},
        {"forceLanguage", forceLanguage},
        {"port", port}
    };
#ifdef Q_OS_ANDROID
    // В Android тексты из пакета доступны офлайн. Не подмешиваем к ним
    // файлы профиля или адреса, полученные от подключённой машины.
    const QDir notices("assets:/grigdesk/licenses");
    QVariantList licenses;
    for (const auto &name : notices.entryList({"*.txt"}, QDir::Files, QDir::Name)) {
        QFile file(notices.filePath(name));
        if (file.open(QFile::ReadOnly)) {
            const auto title = QFileInfo(name).completeBaseName();
            licenses.append(QVariantMap{
                {"id", title},
                {"label", title},
                {"text", QString::fromUtf8(file.readAll())}
            });
        }
    }
    options.insert("androidLicenses", licenses);
#endif
    if (demo) {
        engine.setInitialProperties(options);
        engine.load(QUrl("qrc:/ui/Main.qml"));
        return;
    }

    auto drafts = draftLocation();
#ifdef Q_OS_WIN
    if (!WindowsDrafts::canSave(drafts)) {
        drafts.clear();
    }
#endif
    options.insert("draftLocation", drafts);
    options.insert("exitReader", QVariant::fromValue(new PageReader(0, &engine)));
    auto dir = profile.isEmpty() ? QStandardPaths::writableLocation(QStandardPaths::AppDataLocation).toUtf8()
                                 : profile.toUtf8();
#ifdef GRIGDESK_ANDROID_PROBE
    extern void configureProbeService();
    configureProbeService();
#endif
    GrigdeskConfigure(dir.data(), port, deviceVault);
    engine.setInitialProperties({
        {"options", options},
        {"reader", QVariant::fromValue(new PageReader(0, &engine))}
    });
    engine.load(QUrl("qrc:/ui/Startup.qml"));
}
