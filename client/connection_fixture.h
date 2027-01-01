#pragma once

#include <QDir>
#include <QFile>
#include <QHash>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QPointer>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTest>
#include <functional>

/**
 * Синтетическая установка живёт в отдельном HOME из CTest. Сценарий
 * не запускает приложение пользователя и не получает его ключ окна.
 */
class ConnectionFixture final {
    struct Response {
        QByteArray body;
        QByteArray mime;
        QByteArray status = "200 OK";
    };
    QHash<QByteArray, Response> responses;
    QTcpServer server;
    const QString root = qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT");
    const QString runtime = root + "/data/grigdesk/desktop/runtime.json";
    const QString key = root + "/runtime/key";
    const QByteArray secret = QByteArray(43, 'A');
    bool installed = false;

    /**
     * Закрываем запросы, кроме явно удержанного потока событий.
     * Все пути рабочей области требуют уже полученную тестовую cookie.
     * Отложенный ответ ждёт release(): сценарий проверяет действия человека
     * и сервера, случившиеся во время чтения ранней страницы.
     */
    void answer(QTcpSocket *socket) {
        const auto request = socket->peek(extra ? 4 << 20 : 16384);
        const auto boundary = request.indexOf("\r\n\r\n");
        if (boundary < 0) {
            return;
        }
        // Тестовая загрузка приходит частями. Сохраняем запрос до последней
        // границы, чтобы проверять содержимое, а не только заголовки.
        if (extra && request.contains("Transfer-Encoding: chunked\r\n")
            && !request.endsWith("\r\n0\r\n\r\n")) {
            return;
        }

        // Тело POST и PUT может прийти после заголовков. Обработчик формы
        // должен видеть только полный запрос, даже при двух readyRead.
        const auto header = request.left(boundary).toLower();
        const auto length = header.indexOf("\r\ncontent-length:");
        if (length >= 0) {
            const auto digits = header.sliced(length + 17).split('\r').first().trimmed();
            if (request.size() - boundary - 4 < digits.toInt()) {
                return;
            }
        }
        socket->readAll();
        const auto path = request.split(' ').value(1).split('?').first();
        if ((holdOlder && path == history && request.contains("before=")) || path == holdPath) {
            held.append({socket, request});
            return;
        }
        respond(socket, request, path);
    }

    void respond(QTcpSocket *socket, const QByteArray &request, const QByteArray &path) {
        const auto lower = request.toLower();
        const bool authenticated = lower.contains("cookie: grigdesk_sid=test\r\n");
        const bool signedIn = path == "/api/auth/window-session";
        const auto response = responses.value(path);
        QByteArray headers = "HTTP/1.1 " + response.status + "\r\n"
            "X-GrigDesk-Api: 0.1\r\nConnection: close\r\n";
        QByteArray body;
        QByteArray mime = "application/json";

        if (signedIn) {
            QVERIFY(!authenticated && lower.contains("x-grigdesk-window-key: " + secret.toLower()));
            headers += "Set-Cookie: grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600\r\n";
            body = "{}";
        } else if (path == "/api/auth/state") {
            QVERIFY(!lower.contains("x-grigdesk-window-key:"));
            body = R"({"method":"window-key","configured":true,"authenticated":)";
            body += authenticated ? R"(true,"clientScope":"fixture-scope"})" : "false}";
        } else {
            QVERIFY(authenticated && !lower.contains("x-grigdesk-window-key:"));
            if (path == "/api/events") {
                QVERIFY(lower.contains("accept: text/event-stream"));
                socket->write(headers + "Content-Type: text/event-stream\r\n\r\n: ready\n\n");
                if (keepEvents) {
                    events = socket;
                } else {
                    socket->disconnectFromHost();
                }
                return;
            }
            if (extra) {
                body = extra(path, request);
            }
            if (body.isEmpty()) {
                if (!response.body.isEmpty()) {
                    body = response.body;
                    mime = response.mime;
                } else {
                    body = page(path);
                }
            }
            QVERIFY2(!body.isEmpty(), path.constData());
        }
        socket->write(headers + "Content-Type: " + mime + "\r\nContent-Length: "
            + QByteArray::number(body.size()) + "\r\n\r\n" + body);
        socket->disconnectFromHost();
    }

    /**
     * Данные отличаются от встроенного примера. Первый запрос списка и выбор
     * конкретного разговора должны пройти через настоящий транспорт клиента.
     */
    static QByteArray page(const QByteArray &path) {
        if (path == "/api/chat/waiting") {
            return R"({"waiting":[]})";
        }
        if (path == "/api/chat/active") {
            return R"({"protocol":1,"active":[],"queued":[]})";
        }
        if (path == "/api/chat/store/list") {
            return R"({"listProtocol":2,"historyWindowProtocol":1,"serverHistoryProtocol":1,
                "turnProtocol":1,"workdirProtocol":1,
                "sessions":[{"id":"release","title":"Подготовка релиза","model":"GPT-5.3",
                "snippetSource":"Что осталось проверить?"}],"archived":[],"page":{"hasMore":false},
                "summary":{"active":1}})";
        }
        if (path == "/api/chat/store/chat/release") {
            return R"({"serverHistoryProtocol":1,
                "chat":{"id":"release","title":"Подготовка релиза","model":"GPT-5.3",
                "messages":[{"role":"user","text":"Что осталось проверить?"},
                {"role":"assistant","text":"Осталось проверить запуск на чистой установке."}]},
                "window":{"offset":0,"end":2,"total":2}})";
        }
        if (path == "/api/system") {
            return R"({"cpu":{"percent":42},"mem":{"ramPercent":61}})";
        }
        if (path == "/api/mobile/status") {
            return R"({"server":{"fp":")" + QByteArray(64, 'a') + R"("},"relays":[]})";
        }
        if (path == "/api/trackers/timers") {
            return R"({"timers":[{"driver":"demo","name":"Demo","id":"73","generation":1,
                "source":"demo@aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
                "title":"Проверить сборку","elapsed":120}],"unavailable":[]})";
        }
        if (path == "/api/plugins") {
            return R"({"plugins":[]})";
        }
        if (path == "/api/providers") {
            return R"({"providers":[]})";
        }
        if (path == "/api/providers/usage") {
            return R"({"usage":{}})";
        }
        if (path == "/api/projects") {
            return R"({"projects":[]})";
        }
        if (path == "/api/tasks") {
            return R"({"tasks":[]})";
        }
        return {};
    }

    /**
     * Настоящий дескриптор и исполняемая заглушка проверяют обнаружение
     * нестандартного порта и единственный запрос запуска без systemd.
     */
    static void publish(const QString &path, const QByteArray &data, bool executable = false) {
        QFile file(path);
        QVERIFY(QDir().mkpath(QFileInfo(path).absolutePath()));
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::Truncate));
        QFile::Permissions mode = QFile::ReadOwner | QFile::WriteOwner;
        if (executable) {
            mode |= QFile::ExeOwner;
        }
        QVERIFY(file.setPermissions(mode));
        QCOMPARE(file.write(data), data.size());
    }

public:
    // Адрес окна истории, который подменяют сценарии ленты.
    static const inline QByteArray history = "/api/chat/store/chat/release";
    quint16 port = 0;
    std::function<QByteArray(const QByteArray &, const QByteArray &)> extra;

    bool keepEvents = false;
    QPointer<QTcpSocket> events;

    // В проверках выхода процесс сервера живёт до EOF на родительском канале.
    // Ограничиваем ожидание на случай сбоя самого теста.
    bool waitForParent = false;

    // Запрос ранней страницы задерживается до release(): удержанные сокеты
    // хранят исходный запрос, ответ строится по нему в момент выпуска.
    bool holdOlder = false;
    QByteArray holdPath;
    QList<QPair<QPointer<QTcpSocket>, QByteArray>> held;

    static bool isolated() {
        const auto test = qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT");
        return !test.isEmpty() && qEnvironmentVariable("HOME") == test
            && qEnvironmentVariable("XDG_DATA_HOME") == test + "/data"
            && qEnvironmentVariable("XDG_CONFIG_HOME") == test + "/config";
    }

    ConnectionFixture() {
        QObject::connect(&server, &QTcpServer::newConnection, &server, [this]() {
            auto *socket = server.nextPendingConnection();
            QObject::connect(socket, &QTcpSocket::readyRead, socket, [this, socket]() {
                answer(socket);
            });
        });
    }

    ~ConnectionFixture() {
        if (installed) {
            QFile::remove(runtime);
            QFile::remove(key);
        }
    }

    // Сценарий добавляет только известные ему документы. Вход и проверка
    // cookie остаются общими с остальными тестами подключения.
    void respond(const QByteArray &path, const QByteArray &body,
                 const QByteArray &mime = "application/json", const QByteArray &status = "200 OK") {
        responses.insert(path, {body, mime, status});
    }

    void notFound(const QByteArray &path) {
        responses.insert(path, {
            R"({"error":"not_found"})",
            "application/json",
            "404 Not Found"
        });
    }

    void listen() {
        QVERIFY(server.listen(QHostAddress::LocalHost, port));
        port = server.serverPort();
    }

    void disconnect() {
        server.close();
    }

    /**
     * Отпускаем удержанные запросы ранней страницы в порядке поступления.
     * Ответ строится по сохранённому запросу и действующим на момент выпуска
     * обработчикам сценария, поэтому сервер мог «измениться» за время ожидания.
     */
    int release(int count = 1) {
        int sent = 0;
        while (sent < count && !held.isEmpty()) {
            const auto next = held.takeFirst();
            if (next.first) {
                respond(next.first, next.second, next.second.split(' ').value(1).split('?').first());
                next.first->disconnectFromHost();
                ++sent;
            }
        }
        return sent;
    }

    /**
     * Выделяем временный порт средствами ОС, но открываем его для чтения
     * только после подтверждения запуска из клиента.
     */
    void install(bool broken = false) {
        QVERIFY(isolated());
        listen();
        disconnect();
        installed = true;
        const auto command = root + "/bin/grigdesk-server";
        QFile::remove(root + "/launches");

        QByteArray script = "#!/bin/sh\nprintf x >> launches\n";

        if (waitForParent) {
            script += "exec timeout 15 cat <&3\n";
        }

        publish(command, script, true);
        publish(root + "/.env", "GRIGDESK_PORT=" + QByteArray::number(port) + "\n");
        publish(key, secret);

        QJsonObject description{
            {"version", broken ? 42 : 4},
            {"kind", "binary"},
            {"binary", command},
            {"home", root},
            {"cliPaths", QJsonArray{}}
        };
        publish(runtime, QJsonDocument(description).toJson());
    }

    qint64 launches() const {
        return QFileInfo(root + "/launches").size();
    }
};
