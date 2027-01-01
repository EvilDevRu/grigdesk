#pragma once

#include "connection_fixture.h"
#include <QDateTime>

/**
 * Проверяем каталог, подготовку и установку только на ответах стенда.
 * Не отправляем запросы реестру пакетов и не запускаем команды из плана.
 */
class AgentInstallFixture final {
    const QByteArray copy = QByteArray(64, 'c');

    // У трёх исполнителей работает внешняя копия Harness. Сервер разрешает
    // установить пакет из npm даже при наличии рабочей версии.
    QByteArray agents() const {
        return QByteArray(R"json({"providers":[
            {"id":"claude","name":"Claude","latest":"2.1.358","authLabel":"Не авторизован",
             "accessProfiles":{"supported":true},"installation":{"canInstall":true},"mcp":true},
            {"id":"codex","name":"GPT (Codex)","version":"%1","latest":"1.12.0",
             "authLabel":"Подписка Plus","available":true,"installed":true,
             "updateAvailable":%2,"accessProfiles":{"supported":true},
             "settings":[{"id":"compact","kind":"toggle","label":"Компактный вывод","value":false}],
             "models":[{"id":"standard"},{"id":"fast"},{"id":"mini"},{"id":"hidden","hidden":true}],
             "installation":{"canUpdate":true,"canReinstall":true,"canUninstall":true,
                 "lifecycleProtocol":2,"inventory":{"selectedId":"%3"}}},
            {"id":"kimi","name":"Kimi Code","version":"1.4.0","installed":%5,
             "updateAvailable":%4,"latest":"1.4.1",
             "accessProfiles":{"supported":true},"installation":{"canUpdate":true},"mcp":true},
            {"id":"deepseek","name":"DeepSeek","version":"0.2.4","available":true,
             "distribution":%9,"updateAvailable":%4,"latest":%8,
             "installed":true,"accessProfiles":{"supported":true},"authLabel":"API",
             "installation":{"canInstall":true,"lifecycleProtocol":2},
             "models":[{"id":"v4"},{"id":"flash"}],"mcp":true},
            {"id":"glm","name":"GLM (Z.ai)","version":"0.2.4","available":true,
             "distribution":%9,"updateAvailable":%4,"latest":%8,
             "installed":true,"accessProfiles":{"supported":true},"authLabel":"Coding Plan",
             "installation":{"canInstall":true,"lifecycleProtocol":2},"models":[{"id":"chat"}]},
            {"id":"qwen","name":"Qwen","version":"0.2.4","available":%6,
             "distribution":%9,"updateAvailable":%4,"latest":%8,
             "installed":true,"authLabel":"Token Plan",
             "browserCredentials":{"origin":"https://account.qwencloud.com","name":"QwenCloud"},
             "credentials":[{"env":"GRIGDESK_QWEN_SERVICE","value":"qwencloud-token"},
                            {"env":"DASHSCOPE_API_KEY","set":true}],
             "installation":{"canInstall":true,"lifecycleProtocol":2},
             "models":[{"id":"plus"},{"id":"max"}]},
            {"id":"tripo","name":"Tripo","installed":true,"type":"3d","available":%7,
             "chatEnabled":false,"models":[]}
        ]})json").replace("%1", finished ? "1.12.0" : "1.11.0")
            .replace("%2", finished ? "false" : "true").replace("%3", copy)
            .replace("%4", moreUpdates ? "true" : "false")
            .replace("%5", kimiInstalled ? "true" : "false")
            .replace("%6", qwenReady ? "true" : "false")
            .replace("%7", tripoReady ? "true" : "false")
            .replace("%8", moreUpdates ? R"("0.2.8")" : "null")
            .replace("%9", R"({"external":true,"managed":true,"installGroup":"shared",
                "installedVersion":"0.2.5"})");
    }

    // Наличие замера в кэше не определяет видимость значка. Проверка квоты
    // идёт отдельным маршрутом, чтобы не спутать её со сменой версии.
    QByteArray usage() const {
        const auto now = QDateTime::currentDateTimeUtc();
        const auto qwen = loginNeeded ? QByteArray(R"({"state":"auth_required","bars":[]})")
            : QByteArray(R"({"state":"ok","checkedAt":%1,"bars":[
                {"key":"qwencloud-month","pct":44.63,"resetsAt":"%2"}]})");
        return QByteArray(R"({"usage":{
            "codex":{"state":"ok","checkedAt":%1,"bars":[{"windowMinutes":10080,"pct":29,"resetsAt":"%2"}]},
            "deepseek":{"state":"ok","checkedAt":%1,"resources":[
                {"kind":"balance","balance":{"amount":0.44,"currency":"USD"}}]},
            "glm":{"state":"ok","checkedAt":%1,"bars":[
                {"key":"zai:five","windowMinutes":300,"pct":12,"resetsAt":"%3"},
                {"key":"zai:week","windowMinutes":10080,"pct":1,"resetsAt":"%2"}]},
            "qwen":%4,
            "tripo":{"state":"ok","checkedAt":%1,"resources":[
                {"key":"credits","summary":"7 кредитов · 2 в резерве","tone":"ok"}]}
        }})").replace("%4", qwen).replace("%1", QByteArray::number(now.toMSecsSinceEpoch()))
            .replace("%2", now.addDays(6).toString(Qt::ISODate).toUtf8())
            .replace("%3", now.addSecs(12000).toString(Qt::ISODate).toUtf8());
    }

    // Только повторный запрос состояния после запуска возвращает результат.
    // Начало операции допускается лишь с одноразовым токеном из подготовки.
    QByteArray response(const QByteArray &path, const QByteArray &request) {
        const auto body = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4)).object();
        if (path == "/api/providers") {
            if (request.startsWith("GET /api/providers?refresh=1 ")) {
                ++discoveries;
            }
            return agents();
        }
        if (path == "/api/providers/usage") {
            return usage();
        }
        if (path == "/api/providers/usage/refresh") {
            ++quota;
            measured = body.value("providerId").toString();
            return usage();
        }
        if (path == "/api/providers/qwen/browser-credentials") {
            const auto action = body.value("action").toString();
            if (action == "start") {
                ++attempts;
                return R"({"state":"open","attemptId":"00000000-0000-4000-8000-000000000001",
                    "url":"https://account.qwencloud.com/synthetic","retryMs":600})";
            }
            if (action == "cancel") {
                ++cancelled;
                return R"({"state":"cancelled"})";
            }
            if (action == "poll") {
                return R"({"state":"ready","keys":[{"id":"current","current":true}]})";
            }
            if (action == "save" && body.size() == 3 && body.value("keyId") == "current") {
                loginNeeded = false;
                return R"({"state":"saved"})";
            }
        }
        if (path == "/api/providers/check-updates" && request.startsWith("POST ")) {
            ++checks;
            return R"({"updates":[]})";
        }
        if (path == "/api/settings/prefs") {
            return R"({"showAllModels":false,"providerUsageAutoRefresh":false})";
        }
        if (path == "/api/providers/claude/install/prepare" && body.isEmpty()) {
            return QByteArray(R"({"providerId":"claude","operation":"install","token":"preview",
                "expiresAt":%1,"command":"example install claude","shellChanges":[],
                "warnings":[{"message":"Проверьте каталог установки."}]})")
                .replace("%1", QByteArray::number(QDateTime::currentMSecsSinceEpoch() + 300000));
        }
        if (path == "/api/providers/kimi/update/prepare" && body.isEmpty()) {
            ++prepared;
            return QByteArray(R"({"providerId":"kimi","operation":"update","token":"preview-kimi",
                "expiresAt":%1,"command":"example update kimi","shellChanges":[],"warnings":[],
                "fromVersion":"1.4.0","targetVersion":"1.4.1"})")
                .replace("%1", QByteArray::number(QDateTime::currentMSecsSinceEpoch() + 300000));
        }
        if (path == "/api/providers/installations/v2/glm/install/prepare" && body.isEmpty()) {
            ++switchPlans;
            return QByteArray(R"({"providerId":"glm","operation":"install","token":"shared",
                "expiresAt":%1,"command":"npm i -g @grigdesk/dsh@0.2.8 --prefix ~/.local",
                "fromVersion":"0.2.5","targetVersion":"0.2.8","affectedProviderIds":["deepseek","glm","qwen"],
                "shellChanges":[],"warnings":[{"code":"distribution_switch_managed","message":""}],
                "footprint":[]})")
                .replace("%1", QByteArray::number(QDateTime::currentMSecsSinceEpoch() + 300000));
        }
        if (path == "/api/providers/installations/v2/glm/install/start") {
            ++started;
        }
        if (path == "/api/providers/installations/v2/codex/update/prepare"
                && body.size() == 1 && body.value("installationId").toString().toUtf8() == copy) {
            ++prepared;
            return QByteArray(R"({"providerId":"codex","operation":"update","token":"preview",
                "expiresAt":%1,"command":"npm install --global @openai/codex@1.12.0",
                "fromVersion":"1.11.0","targetVersion":"1.12.0","affectedProviderIds":["codex"],
                "shellChanges":[],"warnings":[],"footprint":[]})")
                .replace("%1", QByteArray::number(QDateTime::currentMSecsSinceEpoch() + 300000));
        }
        if (path == "/api/providers/installations/v2/codex/update/start"
                && body.size() == 1 && body.value("preparationToken") == "preview") {
            ++started;
            return R"({"recent":{},"active":{"id":"job","providerId":"codex","operation":"update",
                "status":"running","stage":"download-install"}})";
        }
        if (path == "/api/providers/installations/v2/current") {
            if (!started) {
                return R"({"recent":{"glm":{"id":"previous","providerId":"deepseek","operation":"update",
                    "status":"succeeded","after":"0.2.2","outcome":"updated"}},"active":null})";
            }
            finished = true;
            return R"({"recent":{"codex":{"id":"job","providerId":"codex","operation":"update",
                "status":"succeeded","after":"1.12.0","outcome":"updated"}},"active":null})";
        }
        return {};
    }

public:
    ConnectionFixture server;
    int quota = 0;
    QString measured;
    bool loginNeeded = false;
    int attempts = 0;
    int cancelled = 0;
    int checks = 0;
    int discoveries = 0;
    int prepared = 0;
    int switchPlans = 0;
    int started = 0;
    bool finished = false;
    bool moreUpdates = false;
    bool kimiInstalled = true;
    bool qwenReady = true;
    bool tripoReady = false;

    AgentInstallFixture() {
        server.keepEvents = true;
        server.extra = [this](const QByteArray &path, const QByteArray &request) {
            return response(path, request);
        };
    }
};
