#pragma once

#include "connection_fixture.h"

/**
 * Отдельный сервер возвращает только синтетические данные формы. Тест проходит
 * настоящую передачу запроса QML → Go → HTTP без запуска Git или входа в аккаунт.
 */
class SettingsFixture final {
    // Список включает доступных исполнителей и исполнителя без входа.
    // Все три карточки доступны даже при пустом списке моделей.
    static QByteArray agents() {
        return R"({"providers":[
            {"id":"atlas","name":"Atlas","available":true,"installed":true,"color":"#9d8aff",
            "authLabel":"Основной","version":"2.2.0","accessProfiles":{"supported":true},
            "models":[],"settings":[{"id":"local","kind":"toggle","label":"Локальный режим",
                "value":false,"confirm":{"on":{"text":"Включить локальный режим?"}}}]},
            {"id":"north","name":"North","available":false,"installed":true,"models":[]},
            {"id":"studio","name":"Studio","available":true,"installed":true,"models":[]}]})";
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
                    "drivers":[{"id":"atlas","name":"Atlas","configured":false,"schema":{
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
            return QByteArray();
        };
    }
};
