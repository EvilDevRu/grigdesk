#pragma once

#include "connection_fixture.h"

/**
 * Отдельный сервер возвращает только синтетические данные формы. Тест проходит
 * настоящую передачу запроса QML → Go → HTTP без запуска Git или входа в аккаунт.
 */
class SettingsFixture final {
    // QR содержит только синтетическую строку с пометкой DEMO. Клиент
    // показывает ту же матрицу, что пришла с тестового сервера.
    static QByteArray phoneCode() {
        return R"({"text":"GRIGDESK:PHONE:2:REVNTw","expiresInMs":600000,
            "attemptId":"0123456789abcdef0123456789abcdef","qr":{"size":25,"rows":[
                "1111111001101000001111111","1000001000000101101000001",
                "1011101000110001101011101","1011101001101110101011101",
                "1011101000000111001011101","1000001011110101001000001",
                "1111111010101010101111111","0000000001000010100000000",
                "1001011011011010010100000","0110000100100110000001110",
                "1011001100000000001101011","0100010101000110000100001",
                "1101111111001001011100101","0010010110011100110000100",
                "1010101000101110010111001","0100110001101101110110001",
                "1111011100110100111110011","0000000010100101100010000",
                "1111111001100000101010111","1000001010110000100010101",
                "1011101000111110111110101","1011101010111111100100000",
                "1011101001011001101011001","1000001000011101011000000",
                "1111111011111011110011111"
            ]}})";
    }

    // Список включает доступных исполнителей и исполнителя без входа.
    // Все три карточки доступны даже при пустом списке моделей.
    static QByteArray agents() {
        return R"({"providers":[
            {"id":"atlas","name":"Atlas","available":true,"installed":true,"color":"#9d8aff",
            "authLabel":"Основной","version":"2.2.0","accessProfiles":{"supported":true},"mcp":true,
            "models":[],"settings":[{"id":"local","kind":"toggle","label":"Локальный режим",
                "value":false,"confirm":{"on":{"text":"Включить локальный режим?"}}}]},
            {"id":"north","name":"North","available":false,"installed":true,"models":[]},
            {"id":"studio","name":"Studio","available":true,"installed":true,"models":[],"mcp":true}]})";
    }

    /**
     * Ввод ключа одноразовый. Тестовый сервер принимает только один конкретный
     * шаг и возвращает состояние, не содержащее сам введённый текст.
     */
    QByteArray profiles(const QByteArray &path, const QJsonObject &body) {
        if (path.endsWith("/access-profiles")) {
            return R"({"revision":4,"switchAllowed":true,"activeProfileId":"primary",
                "methods":[{"id":"api","label":"Ключ API","kind":"api-key","fields":[],"isolated":true}],
                "profiles":[{"id":"primary","name":"Основной","authState":"ready","revision":2,
                    "methodId":"api"},{"id":"spare","name":"Команда","authState":"ready",
                    "revision":1,"methodId":"api"}]})";
        }
        if (path.endsWith("/attempts") && body.value("methodId") == "api") {
            return R"({"id":"attempt","revision":1,"methodId":"api","state":"pending",
                "step":{"id":"credentials","kind":"fields",
                    "fields":[{"id":"token","kind":"secret","label":"Ключ API"}]}})";
        }
        if (path.endsWith("/attempt/steps/credentials") && body.value("expectedRevision") == 1
                && body.value("input").toObject().value("token") == "q") {
            ++submitted;
            return R"({"id":"attempt","revision":2,"methodId":"api","state":"saved",
                "step":{"id":"done","kind":"result"}})";
        }
        return {};
    }

    /**
     * Контрольный ответ содержит несколько форматов настройки. Параметры
     * плагина приходят целиком даже при изменении одного переключателя.
     */
    QByteArray plugins(const QByteArray &path, const QJsonObject &body) {
        if (path == "/api/plugins") {
            ++pluginReads;
            const auto published = finishedAway ? QByteArray(R"(,
                {"id":"published","name":"Опубликованный плагин","enabled":true,
                "nav":{"group":"rail","path":"/published","label":"Опубликованный плагин"}})") : QByteArray();
            return QByteArray(R"({"plugins":[
                {"id":"reports","name":"Отчёты по проектам","version":"1.4.0","enabled":true,
                "description":"Собирает задачи и результаты работы по каждому проекту за выбранный период.",
                "settings":[{"key":"period","label":"Период отчёта","type":"select",
                    "options":["Неделя","Месяц"]},{"key":"completed","type":"checkbox",
                    "label":"Включать завершённые задачи"}],
                "values":{"period":"Месяц","completed":%1},
                "placements":[{"label":"Показывать в инструментах","slot":"tools","enabled":true}]},
                {"id":"review","name":"Проверка кода","enabled":true,"version":"2.1.3"},
                {"id":"reminder","name":"Напоминания","enabled":false,"version":"1.0.2"},
                {"id":"code","name":"Код","system":true,"enabled":true},
                {"id":"video","name":"Видео","system":true,"enabled":true},
                {"id":"github","name":"GitHub","system":true,"enabled":true},
                {"id":"telegram","name":"Telegram","system":true,"enabled":true}%2]})")
                .replace("%1", completed ? "true" : "false").replace("%2", published);
        }
        if (path == "/api/plugins/reports/settings") {
            const auto values = body.value("values").toObject();
            if (values.value("period") == QStringLiteral("Месяц") && values.value("completed").isBool()) {
                completed = values.value("completed").toBool();
                ++saved;
                return QJsonDocument(QJsonObject{{"ok", true}, {"values", values}}).toJson();
            }
        }
        return {};
    }

    /**
     * Публикуем подготовленную версию без внешней сети. Токен проверяем
     * только в явном запросе подтверждения, отдельно от подготовки.
     */
    QByteArray packages(const QByteArray &path, const QJsonObject &body) {
        const auto id = QByteArray("62af0ec1-49f4-4d85-a4da-3ecaf121fe23");
        const auto digest = QByteArray(64, 'a');
        const auto source = QByteArray(R"({"url":"https://example.org/plugins/issues.git"})");
        const auto target = QByteArray(R"({"version":"2.0.0","sha":"%1"})").replace("%1", digest);
        if (path.endsWith("/jobs/current")) {
            if (finishedAway) {
                return R"({"job":{"id":"16a5d113-82d4-47eb-9b38-958bf746af99",
                    "status":"done","kind":"install"}})";
            }
            return R"({"job":null,"recoveryError":null})";
        }
        if (path.endsWith("/versions")) {
            return R"({"source":)" + source + R"(,"versions":[)" + target + "]}";
        }
        if (path.endsWith("/jobs") && body.value("expectedSha").toString().toUtf8() == digest) {
            ++prepared;
            return QByteArray(R"({"job":{"id":"%1","status":"ready","kind":"install",
                "pluginId":"issues","reviewToken":"%2","revision":3,"preview":{
                "name":"Разбор задач","id":"issues","version":"2.0.0","source":%3,
                "target":%4,"replaces":{"kind":"none"},"hasServer":true,"warnings":[]}}})")
                .replace("%1", id).replace("%2", digest).replace("%3", source).replace("%4", target);
        }
        if (path.endsWith("/" + id + "/apply") && body.value("reviewToken").toString().toUtf8() == digest) {
            ++applied;
            return QByteArray(R"({"job":{"id":"%1","status":"done","kind":"install"}})")
                .replace("%1", id);
        }
        return {};
    }

public:
    bool completed = false;
    bool finishedAway = false;
    int pluginReads = 0;
    int githubConnects = 0;
    int submitted = 0;
    int checked = 0;
    int configured = 0;
    int saved = 0;
    int prepared = 0;
    int applied = 0;
    int phoneCodes = 0;
    int phoneChecks = 0;
    bool phoneConnected = false;
    bool phoneExpired = false;
    ConnectionFixture server;

    // Маршруты настроек дополняют стандартную выдачу начального окна.
    // Базовый стенд по-прежнему проверяет сессию для каждого запроса.
    SettingsFixture() {
        server.extra = [this](const QByteArray &path, const QByteArray &request) {
            const auto body = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4))
                                  .object();
            if (path == "/api/providers") {
                return agents();
            }
            if (path == "/api/providers/atlas/mcp") {
                return QByteArray(R"({"servers":[{"name":"Local","scope":"user","state":"ready"}]})");
            }
            if (path == "/api/providers/studio/mcp") {
                return QByteArray(R"({"servers":[]})");
            }
            if (path.startsWith("/api/providers/atlas/access-profiles")) {
                return profiles(path, body);
            }
            if (path.startsWith("/api/plugins")) {
                return plugins(path, body);
            }
            if (path.startsWith("/api/plugin-installs/")) {
                return packages(path, body);
            }
            if (path == "/api/trackers") {
                return QByteArray(R"({"revision":1,"enabledIds":[],"default":null,
                    "drivers":[{"id":"plain","name":"Plain","status":"available","configured":false},
                        {"id":"broken","name":"Broken","status":"unavailable","configured":false},
                        {"id":"atlas","name":"Atlas","configured":false,"status":"available","schema":{
                        "portal":{"type":"string","label":{"key":"core.trackerPortal"},"required":true},
                        "secret":{"type":"string","label":{"key":"core.trackerAccessToken"},
                            "secret":true,"required":true}}}]})");
            }
            if (path == "/api/trackers/settings") {
                if (body.contains("settings")) {
                    ++configured;
                    return QByteArray(R"({"revision":2,"drivers":[],"default":null})");
                }
                return QByteArray(R"({"revision":1,"drivers":[],"default":null,
                    "settings":{"atlas":{"portal":"https://example.org"}}})");
            }
            if (path == "/api/trackers/test-connection"
                    && body.value("settings").toObject().value("secret") == "q") {
                ++checked;
                return QByteArray(R"({"ok":true})");
            }
            if (path == "/api/github/status") {
                return QByteArray(R"({"configured":false,"connection":"disconnected"})");
            }
            if (path == "/api/github/connect") {
                ++githubConnects;
                return QByteArray();
            }
            if (path == "/api/telegram/status") {
                return QByteArray(R"({"bot":{"configured":true,"botId":1,"username":"example"},
                    "connection":"connected"})");
            }
            if (path == "/api/devices") {
                return QByteArray(R"({"listener":{"state":"online","addresses":["192.0.2.1:8145"]},
                    "devices":[{"id":"mobile","name":"Телефон","scope":"client"}]})");
            }
            if (path == "/api/devices/pairing") {
                return QByteArray(
                    R"({"text":"GRIGDESK:PAIR:1:synth-pair-window-settings","expiresInMs":600000})");
            }
            if (path == "/api/devices/phone-pairing" && request.startsWith("POST ")) {
                ++phoneCodes;
                return phoneCode();
            }
            if (path == "/api/devices/phone-pairing/0123456789abcdef0123456789abcdef"
                && request.startsWith("GET ")) {
                ++phoneChecks;
                if (phoneExpired) {
                    return QByteArray(R"({"status":"expired"})");
                }
                if (phoneConnected) {
                    return QByteArray(R"({"status":"connected","device":{"id":"mobile","name":"Test"}})");
                }
                return QByteArray(R"({"status":"pending"})");
            }
            return QByteArray();
        };
    }
};
