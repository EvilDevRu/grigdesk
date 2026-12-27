#pragma once

#include "connection_fixture.h"
#include <QDateTime>

/**
 * Синтетическая установка повторяет контракт сервера. Ответы разделены
 * на шаги, чтобы преждевременная передача пароля или запуск были заметны.
 */
class RelayFixture final {
    const QString pin = QString(64, 'a');
    const QString digest = QString(64, 'b');
    const QString relay = "r0123456789abcdef";
    const QString challenge = "11b9be3f-54cb-4b9f-883a-449346abdc79";
    const QString attempt = QString(32, 'f');
    const QByteArray deployments = "/api/mobile/deployments";
    const QByteArray pairing = "/api/devices/phone-pairing";
    QJsonObject job;
    int revision = 0;

    static QByteArray pack(const QJsonObject &value) {
        return QJsonDocument(value).toJson(QJsonDocument::Compact);
    }

    QByteArray advance(const QString &phase) {
        job["state"] = phase;
        job["revision"] = ++revision;
        if (phase == "preflight" || phase == "installing") {
            job["progress"] = QJsonObject{
                {"stage", phase == "preflight" ? "download" : "upload"},
                {"bytes", phase == "preflight" ? 1600000 : 4000000},
                {"total", 8000000}
            };
        } else {
            job.remove("progress");
        }
        return pack(job);
    }

    // Готовность задания и доступность канала меняются независимо.
    // Для проверки разрыва временно скрываем ранее известный маршрут.
    QByteArray status() const {
        QJsonArray rows;
        const bool reserved = job["state"] == "installing" || job["state"] == "verifying";
        if ((online || reserved) && !hideLink) {
            const auto state = waitingVPN ? "waiting_vpn" : "online";
            const auto linkState = reserved ? "offline" : state;
            rows.append(QJsonObject{
                {"id", relay}, {"name", "relay.example.org"}, {"host", "relay.example.org"},
                {"port", 443}, {"enabled", !reserved}, {"fp", digest},
                {"phoneEligible", !reserved && !waitingVPN},
                {"link", QJsonObject{{"state", linkState}, {"compatibility", "supported"}}}
            });
        }
        return pack({{"server", QJsonObject{{"fp", pin}}}, {"relays", rows}});
    }

public:
    // Моделируем завершение worker, когда пользователь скрыл мастер.
    // Следующее чтение списка должно увидеть новый доступный канал.
    void finishInstall() {
        online = true;
        job["relayId"] = relay;
        advance("ready");
    }

    // Собираем строку по сетевому контракту из синтетических значений.
    // Время передаёт тест, чтобы проверить и истёкшее приглашение.
    QString pairingText(qint64 expires, const QJsonArray &direct = {}) const {
        const QJsonObject payload{
            {"v", 2}, {"direct", direct},
            {"server", QJsonObject{{"name", "Домашняя машина"}, {"fp", pin}}},
            {"pair", QJsonObject{{"code", QString(32, 'A')}, {"exp", expires}}},
            {"relay", QJsonObject{{"id", relay}, {"host", "relay.example.org"}, {"name", "VPS"},
                {"port", 443}, {"protocol", 2}, {"token", QString(43, 'A')}, {"fp", digest}}}
        };
        const auto flags = QByteArray::Base64UrlEncoding | QByteArray::OmitTrailingEquals;
        const auto data = pack(payload).toBase64(flags);
        return QString::fromLatin1("GRIGDESK:PHONE:2:" + data);
    }

private:
    // Матрица-заглушка нужна только для проверки масштабирования
    // и удаления QR-кода. Подключение к ней невозможно.
    QByteArray invitation() {
        const auto expires = QDateTime::currentMSecsSinceEpoch() + lifetime;
        const auto text = pairingText(expires);
        QJsonArray rows;
        for (int i = 0; i < 93; ++i) {
            rows.append(QString(93, i % 2 ? '0' : '1'));
        }
        return pack({{"text", text}, {"includedRelayId", relay}, {"attemptId", attempt},
            {"expiresInMs", lifetime}, {"qr", QJsonObject{{"size", 93}, {"rows", rows}}}});
    }

    // После переноса старое DNS-имя может ещё указывать на прежний VPS.
    // Подтверждение маршрута должно повторять только сетевую проверку.
    QByteArray poll() {
        if (job["state"] == "preflight") {
            if (portBusy) {
                job["error"] = QJsonObject{{"code", "relay_port_busy"}};
                return advance("failed");
            }
            job["preview"] = QJsonObject{
                {"digest", digest},
                {"artifact", QJsonObject{{"version", "0.2.0"}, {"digest", pin}}},
                {"changes", QJsonArray{"install_relay_binary", "create_service_user",
                    "write_private_config", "enable_systemd"}}
            };
            return advance("awaiting_confirmation");
        }
        if (job["state"] == "installing") {
            return advance("verifying");
        }
        if (job["state"] == "verifying") {
            if (waitingVPN && checks == 0) {
                job["error"] = QJsonObject{{"code", routeError}};
                return advance("waiting_vpn");
            }
            if (waitingDNS && checks == 0) {
                return advance("awaiting_dns");
            }
            finishInstall();
            return pack(job);
        }
        return pack(job);
    }

    // Квитанции и ревизии сверяются по фактическому запросу формы.
    // Ошибка не должна печатать присланное тело, даже в журнал теста.
    QByteArray handle(const QByteArray &path, const QByteArray &request) {
        const auto body = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4)).object();
        if (path == "/api/mobile/status" || path == "/api/devices/access") {
            return status();
        }
        if (path == "/api/mobile/relays/" + relay.toLatin1() && request.startsWith("DELETE ")) {
            ++disconnected;
            online = false;
            return R"({"ok":true})";
        }
        if (path == "/api/devices") {
            return R"({"devices":[],"listener":{"state":"offline"}})";
        }
        if (path == deployments && request.startsWith("GET ")) {
            QJsonArray jobs;
            if (!job.isEmpty()) {
                jobs.append(job);
            }
            return pack({{"jobs", jobs}});
        }
        if (path == pairing && body.value("relayId") == relay && online && !hideLink) {
            ++issued;
            return invitation();
        }
        if (path == pairing + "/" + attempt.toLatin1()) {
            return connected
                ? QByteArray(R"({"status":"connected","device":{"id":"d123456789abcdef0","name":"Телефон"}})")
                : QByteArray(R"({"status":"pending"})");
        }
        if (!path.startsWith(deployments)) {
            return {};
        }
        if (path == deployments) {
            job = body;
            if (job["mode"] != "setup" || job["expectedServerFp"] != pin
                || job["ssh"].toObject()["user"] != "root" || job["name"] != "relay.example.org") {
                return {};
            }
            job["id"] = id;
            revision = 0;
            return advance("draft");
        }
        if (path == deployments + "/" + id.toLatin1() && request.startsWith("GET ")) {
            return poll();
        }
        if (body["revision"].toInt() != revision) {
            return {};
        }
        if (path.endsWith("/probe")) {
            if (timeout) {
                job["error"] = QJsonObject{{"code", "ssh_timeout"}};
                advance("failed");
                return R"({"error":"ssh_probe_failed"})";
            }
            if (known) {
                job["hostKey"] = QJsonObject{
                    {"decision", "accepted"},
                    {"fingerprint", "SHA256:kZQ7vLpFuy+0EvOaKGQBIy2C9fP7iOoVKzC2aQ5rGz4="}
                };
                return advance("awaiting_credentials");
            }
            job["hostKey"] = QJsonObject{
                {"challengeId", challenge}, {"decision", changed ? "replace_required" : "trust_required"},
                {"fingerprint", "SHA256:kZQ7vLpFuy+0EvOaKGQBIy2C9fP7iOoVKzC2aQ5rGz4"}
            };
            return advance("awaiting_host_key");
        }
        if (path.endsWith("/host-key") && body["challengeId"] == challenge
            && body["decision"] == (changed ? "replace" : "trust")) {
            ++trusted;
            auto key = job["hostKey"].toObject();
            key.remove("challengeId");
            job["hostKey"] = key;
            return advance("awaiting_credentials");
        }
        const bool key = body["privateKey"] == "fixture-key" && body["passphrase"] == "fixture-pass";
        const bool password = body["password"] == "fixture" && !body.contains("privateKey");
        if (path.endsWith("/credentials") && job["state"] == "awaiting_credentials"
            && request.contains("Content-Type: application/octet-stream") && (key || password)
            && !body["attemptId"].toString().isEmpty()) {
            ++submitted;
            return advance("preflight");
        }
        if (path.endsWith("/start") && body["previewDigest"] == digest
            && !body["requestId"].toString().isEmpty()) {
            ++started;
            job["relayId"] = relay;
            return advance("installing");
        }
        if (path.endsWith("/check") && (job["state"] == "awaiting_dns" || job["state"] == "waiting_vpn")
            && !body["requestId"].toString().isEmpty()) {
            job.remove("error");
            ++checks;
            return advance("verifying");
        }
        if (path.endsWith("/cancel")) {
            ++cancelled;
            job["error"] = QJsonObject{{"code", "deployment_cancelled"}};
            return advance("interrupted");
        }
        return {};
    }

public:
    const QString id = "72d2ef32-cbf5-4e16-a4cc-2389e281d3c3";
    ConnectionFixture server;
    bool changed = false;
    bool known = false;
    bool timeout = false;
    bool waitingDNS = false;
    bool waitingVPN = false;
    QString routeError = "vpn_route_format";
    bool portBusy = false;
    bool online = false;
    bool hideLink = false;
    bool connected = false;
    int lifetime = 600000;
    int trusted = 0;
    int submitted = 0;
    int started = 0;
    int checks = 0;
    int cancelled = 0;
    int issued = 0;
    int disconnected = 0;

    RelayFixture() {
        server.extra = [this](const QByteArray &path, const QByteArray &request) {
            if (request.contains("fixture") && !path.endsWith("/credentials")) {
                QTest::qFail("Доступ к VPS вышел за пределы шага SSH", __FILE__, __LINE__);
            }
            return handle(path, request);
        };
    }
};
