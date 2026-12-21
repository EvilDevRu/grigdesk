#pragma once

#include <QDir>
#include <QFile>
#include <QJsonArray>
#include <QJsonDocument>
#include <QJsonObject>
#include <QTcpServer>
#include <QTcpSocket>
#include <QTest>
#include <functional>

/**
 * Синтетическая установка живёт в отдельном HOME из CTest. Сценарий
 * не запускает приложение пользователя и не получает его ключ окна.
 */
class ConnectionFixture final {
    QTcpServer server;
    const QString root = qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT");
    const QString runtime = root + "/data/grigdesk/desktop/runtime.json";
    const QString key = root + "/runtime/key";
    const QByteArray secret = QByteArray(43, 'A');
    bool installed = false;

    /**
     * Закрываем каждый запрос для достоверного исчезновения сети при close().
     * Все пути рабочей области требуют уже полученную тестовую cookie.
     */
    void answer(QTcpSocket *socket) {
        const auto request = socket->peek(16384);
        const auto boundary = request.indexOf("\r\n\r\n");
        if (boundary < 0) {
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
        const auto lower = request.toLower();
        const bool authenticated = lower.contains("cookie: grigdesk_sid=test\r\n");
        const bool signedIn = path == "/api/auth/window-session";
        QByteArray headers = "HTTP/1.1 200 OK\r\nX-GrigDesk-Api: 0.1\r\nConnection: close\r\n";
        QByteArray body;

        if (signedIn) {
            QVERIFY(!authenticated && lower.contains("x-grigdesk-window-key: " + secret.toLower()));
            headers += "Set-Cookie: grigdesk_sid=test; Path=/; HttpOnly; SameSite=Lax; Max-Age=600\r\n";
            body = "{}";
        } else if (path == "/api/auth/state") {
            QVERIFY(!lower.contains("x-grigdesk-window-key:"));
            body = R"({"method":"window-key","configured":true,"authenticated":)";
            body += authenticated ? "true}" : "false}";
        } else {
            QVERIFY(authenticated && !lower.contains("x-grigdesk-window-key:"));
            body = page(path);
            if (route) {
                const auto json = QJsonDocument::fromJson(request.mid(boundary + 4)).object();
                const auto reply = route(request.split(' ').first(), path, json);
                if (!reply.isEmpty()) {
                    body = reply;
                }
            }
            QVERIFY2(!body.isEmpty(), path.constData());
        }
        socket->write(headers + "Content-Type: application/json\r\nContent-Length: "
            + QByteArray::number(body.size()) + "\r\n\r\n" + body);
        socket->disconnectFromHost();
    }

    /**
     * Данные отличаются от встроенного примера. Первый запрос списка и выбор
     * конкретного разговора должны пройти через настоящий транспорт клиента.
     */
    static QByteArray page(const QByteArray &path) {
        if (path == "/api/chat/store/list") {
            return R"({"listProtocol":2,"historyWindowProtocol":1,"turnProtocol":1,"workdirProtocol":1,
                "sessions":[{"id":"release","title":"Подготовка релиза","model":"GPT-5.3",
                "snippetSource":"Что осталось проверить?"}],"archived":[],"page":{"hasMore":false},
                "summary":{"active":1}})";
        }
        if (path == "/api/chat/store/chat/release") {
            return R"({"chat":{"id":"release","title":"Подготовка релиза","model":"GPT-5.3",
                "messages":[{"role":"user","text":"Что осталось проверить?"},
                {"role":"assistant","text":"Осталось проверить запуск на чистой установке."}]},
                "window":{"offset":0,"end":2,"total":2}})";
        }
        if (path == "/api/system") {
            return R"({"cpu":{"percent":42},"mem":{"ramPercent":61}})";
        }
        if (path == "/api/plugins") {
            return R"({"plugins":[]})";
        }
        if (path == "/api/providers") {
            return R"({"providers":[]})";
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
    quint16 port = 0;
    std::function<QByteArray(QByteArray, QByteArray, QJsonObject)> route;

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

    void listen() {
        QVERIFY(server.listen(QHostAddress::LocalHost, port));
        port = server.serverPort();
    }

    void disconnect() {
        server.close();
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
        publish(command, "#!/bin/sh\nprintf x >> launches\n", true);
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
