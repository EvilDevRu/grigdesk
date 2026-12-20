#include "languageClient.h"

#include <QDir>
#include <QFileInfo>
#include <QJsonArray>
#include <QJsonDocument>
#include <QScopedValueRollback>
#include <QStandardPaths>
#include <QUrl>

namespace {
struct Server {
    QString name;
    QStringList options;
    QString language;
};

/**
 * Серверы запускаются только из заранее известного списка. Папка проекта,
 * язык и путь из ответа GrigDesk не становятся аргументами командной строки.
 */
Server serverFor(const QString &path) {
    const auto extension = QFileInfo(path).suffix().toLower();
    const QStringList stdio{"--stdio"};
    static const QMap<QString, Server> servers{
        {"go", {"gopls", {}, "go"}},
        {"php", {"intelephense", stdio, "php"}},
        {"js", {"typescript-language-server", stdio, "javascript"}},
        {"jsx", {"typescript-language-server", stdio, "javascriptreact"}},
        {"ts", {"typescript-language-server", stdio, "typescript"}},
        {"tsx", {"typescript-language-server", stdio, "typescriptreact"}},
        {"py", {"pyright-langserver", stdio, "python"}},
        {"c", {"clangd", {"--background-index=false"}, "c"}},
        {"cpp", {"clangd", {"--background-index=false"}, "cpp"}},
        {"cc", {"clangd", {"--background-index=false"}, "cpp"}},
        {"h", {"clangd", {"--background-index=false"}, "cpp"}},
        {"hpp", {"clangd", {"--background-index=false"}, "cpp"}},
        {"rs", {"rust-analyzer", {}, "rust"}},
        {"sh", {"bash-language-server", {"start"}, "shellscript"}},
        {"json", {"vscode-json-language-server", stdio, "json"}},
        {"css", {"vscode-css-language-server", stdio, "css"}},
        {"html", {"vscode-html-language-server", stdio, "html"}},
        {"qml", {"qmlls", {"--ignore-settings", "--no-cmake-calls"}, "qml"}},
    };
    return servers.value(extension);
}

/**
 * Относительные каталоги из PATH и каталог самого проекта пропускаются.
 * Установленные через npm ссылки проверяются по конечному исполняемому файлу.
 */
QStringList executablePaths(const QString &root) {
    QStringList directories;
    const auto paths = qEnvironmentVariable("PATH").split(QDir::listSeparator(), Qt::SkipEmptyParts);
    for (const auto &entry : paths) {
        if (!QDir::isAbsolutePath(entry)) {
            continue;
        }
        const auto dir = QFileInfo(entry).canonicalFilePath();
        if (!dir.isEmpty() && dir != root && !dir.startsWith(root + '/')) {
            directories.append(dir);
        }
    }
    return directories;
}

bool validRoot(const QString &root) {
    return root.size() > 1 && root.startsWith('/') && QFileInfo(root).canonicalFilePath() == root;
}
}

LanguageClient::LanguageClient(QObject *parent) : QObject(parent) {
    timeout.setSingleShot(true);
    connect(&timeout, &QTimer::timeout, this, &LanguageClient::abort);
}

LanguageClient::~LanguageClient() {
    blockSignals(true);
    stop();
}

/**
 * Перед подтверждением показываем точный путь программы. Android и демо
 * не обращаются к исполняемым файлам и настройкам рабочего проекта.
 */
QVariantMap LanguageClient::inspect(const QString &folder, const QString &path) const {
#ifndef Q_OS_ANDROID
    const auto server = serverFor(path);
    if (!server.name.isEmpty() && validRoot(folder)) {
        const auto directories = executablePaths(folder);
        QString exe;
        if (!directories.isEmpty()) {
            const auto candidate = QStandardPaths::findExecutable(server.name, directories);
            if (!candidate.isEmpty()) {
                exe = QFileInfo(candidate).canonicalFilePath();
            }
            if (exe.startsWith(folder + '/')) {
                exe.clear();
            }
        }
        return {{"name", server.name}, {"executable", exe}};
    }
#else
    Q_UNUSED(folder)
    Q_UNUSED(path)
#endif
    return {};
}

/**
 * Сверяем программу повторно после подтверждения. Процессу достаточно
 * окружения инструментов, настройки подключения и ключи окна ему не передаём.
 */
void LanguageClient::start(const QString &folder, const QString &path, const QString &executable) {
#ifndef Q_OS_ANDROID
    const auto info = inspect(folder, path);
    if (executable.isEmpty() || executable != info.value("executable")) {
        emit failure();
        return;
    }
    stop();
    root = folder;
    program = info.value("name").toString();
    auto *child = new QProcess(this);
    process = child;
    QProcessEnvironment env;
    for (const auto *key : {"HOME", "USER", "LANG", "LC_ALL", "XDG_CACHE_HOME", "TMPDIR",
                            "GOPATH", "GOROOT", "GOCACHE", "GOMODCACHE", "CARGO_HOME", "RUSTUP_HOME"}) {
        if (qEnvironmentVariableIsSet(key)) {
            env.insert(key, qEnvironmentVariable(key));
        }
    }
    env.insert("PATH", executablePaths(folder).join(QDir::listSeparator()));
    child->setProcessEnvironment(env);
    child->setWorkingDirectory(folder);
    child->setStandardErrorFile(QProcess::nullDevice());
    connect(child, &QProcess::errorOccurred, this, &LanguageClient::abort);
    connect(child, &QProcess::finished, this, &LanguageClient::abort);
    connect(child, &QProcess::readyReadStandardOutput, this, &LanguageClient::receive);
    connect(child, &QProcess::started, this, [this]() { announce(); });
    timeout.start(20000);
    child->start(executable, serverFor(path).options);
    emit stateChanged();
#else
    Q_UNUSED(folder)
    Q_UNUSED(path)
    Q_UNUSED(executable)
#endif
}

/**
 * Проблема записи в закрытый канал возможна и при выходе процесса.
 * В этом случае повторная попытка отправить shutdown вызвала бы рекурсию.
 */
void LanguageClient::abort() {
    if (stopping) {
        return;
    }
    stop();
    emit failure();
}

/**
 * После смены области больше не принимаем данные старого процесса.
 * Отключаем только собственный дочерний процесс и очищаем текст вкладки.
 */
void LanguageClient::stop() {
    if (stopping) {
        return;
    }
    QScopedValueRollback<bool> guard(stopping, true);
    timeout.stop();
#ifndef Q_OS_ANDROID
    if (process) {
        auto *child = process.data();
        disconnect(child, nullptr, this, nullptr);
        if (child->state() != QProcess::NotRunning) {
            if (initialized) {
                disconnectDocument();
                request("shutdown", {}, "shutdown");
                notify("exit", {});
                child->closeWriteChannel();
            }
            if (!child->waitForFinished(150)) {
                child->kill();
                child->waitForFinished(500);
            }
        }
        child->deleteLater();
        process = nullptr;
    }
#endif
    initialized = false;
    program.clear();
    root.clear();
    text.clear();
    document.clear();
    uri.clear();
    incoming.clear();
    issues.clear();
    requests.clear();
    emit diagnostics();
    emit stateChanged();
}

/**
 * Размер Content-Length считается в байтах UTF-8. Сообщения не передаются
 * через shell, не сохраняются в журнале и не уходят в транспорт GrigDesk.
 */
void LanguageClient::transmit(const QJsonObject &message) {
#ifndef Q_OS_ANDROID
    if (!process || process->state() != QProcess::Running) {
        return;
    }
    const auto payload = QJsonDocument(message).toJson(QJsonDocument::Compact);
    const auto header = QByteArray("Content-Length: ") + QByteArray::number(payload.size()) + "\r\n\r\n";
    if (process->bytesToWrite() > 12 * 1024 * 1024 || process->write(header + payload) < 0) {
        abort();
    }
#else
    Q_UNUSED(message)
#endif
}

/**
 * Одно чтение может содержать несколько пакетов или часть заголовка.
 * Некорректный размер или JSON завершает только эту языковую сессию.
 */
void LanguageClient::receive() {
#ifndef Q_OS_ANDROID
    if (!process) {
        return;
    }
    incoming += process->readAllStandardOutput();
    while (process) {
        const auto end = incoming.indexOf("\r\n\r\n");
        if (end > 8192 || (end < 0 && incoming.size() > 8192)) {
            abort();
            return;
        }
        if (end < 0) {
            return;
        }
        int size = 0;
        const auto fields = incoming.left(end).split('\n');
        for (const auto &line : fields) {
            if (line.toLower().startsWith("content-length:")) {
                size = line.mid(15).trimmed().toInt();
            }
        }
        if (size <= 0 || size > 8 * 1024 * 1024) {
            abort();
            return;
        }
        if (incoming.size() < end + 4 + size) {
            return;
        }
        const auto message = QJsonDocument::fromJson(incoming.mid(end + 4, size));
        incoming.remove(0, end + 4 + size);
        if (!message.isObject()) {
            abort();
            return;
        }
        dispatch(message.object());
    }
#endif
}

/**
 * Сервер языка может вернуть ссылку на внешнюю зависимость или удалённый URI.
 * Пропускаем только реальные пути без ссылок в корне текущей рабочей копии.
 */
QString LanguageClient::relativePath(const QString &url) const {
    const QUrl location(url);
    if (!location.isLocalFile() || !location.host().isEmpty() || root.isEmpty()) {
        return {};
    }
    const auto absolute = location.toLocalFile();
    if (!absolute.startsWith(root + '/') || QFileInfo(absolute).canonicalFilePath() != absolute) {
        return {};
    }
    return absolute.mid(root.size() + 1);
}

/**
 * При смене вкладки закрываем прежнюю виртуальную версию. Пока открытый
 * файл другого языка, сервер не получает его текст и не выдаёт подсказки.
 */
void LanguageClient::sync(const QString &path, const QString &value) {
    const auto server = serverFor(path);
    if (!initialized) {
        return;
    }
    if (path != document) {
        disconnectDocument();
        const auto location = QUrl::fromLocalFile(root + '/' + path).toString(QUrl::FullyEncoded);
        if (path.isEmpty() || program != server.name || relativePath(location) != path) {
            return;
        }
        document = path;
        language = server.language;
        text = value;
        uri = location;
        QJsonObject item{{"uri", uri}, {"languageId", language}, {"text", text}, {"version", ++version}};
        notify("textDocument/didOpen", {{"textDocument", item}});
        emit stateChanged();
        return;
    }
    if (text == value || path.isEmpty()) {
        return;
    }
    issues.clear();
    emit diagnostics();
    QJsonObject change{{"text", value}};
    if (incremental) {
        const int offset = text.lastIndexOf('\n') + 1;
        const QJsonObject from{{"line", 0}, {"character", 0}};
        const QJsonObject to{{"line", text.count('\n')}, {"character", text.size() - offset}};
        change.insert("range", QJsonObject{{"start", from}, {"end", to}});
    }
    text = value;
    const QJsonObject item{{"uri", uri}, {"version", ++version}};
    notify("textDocument/didChange", {{"textDocument", item}, {"contentChanges", QJsonArray{change}}});
}
