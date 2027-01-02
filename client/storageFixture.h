#pragma once

#include "connection_fixture.h"

/**
 * Сервер для экрана хранилища не открывает каталоги с артефактами.
 * Независимые счётчики отличают чтение, запуск расчёта и согласие на удаление.
 */
class StorageFixture final {
    const QByteArray id = "00000000-0000-4000-8000-000000000042";
    const QByteArray code = QByteArray(64, 'b');
    QByteArray kind;
    QByteArray actionName;

    // Ответ на сохранение собирается из фактической формы. Тест отдельно
    // сверяет присланный набор квот и то, что остальной каталог сохранился.
    QByteArray settings() const {
        auto page = QJsonDocument::fromJson(R"({
            "revision":4,"reserveGiB":0,"maxRunGiB":0,
            "policy":{"enabled":true,"interruptedEnabled":false,"interruptedDays":7,
                "temporaryHours":24,"resultDays":90,"highGiB":80,"lowGiB":60,"freeGiB":50,"warnGiB":10},
            "projects":[{"id":"atlas","title":"Atlas","projectGiB":0,"runGiB":0},
                {"id":"north","title":"North","projectGiB":30,"runGiB":4}],
            "disk":{"freeBytes":161061273600,"totalBytes":549755813888}
        })").object();
        if (!edit.isEmpty()) {
            page["revision"] = 5;
            page["policy"] = edit["policy"];
            auto projects = page["projects"].toArray();
            const auto update = edit["projects"].toArray().at(0).toObject();
            auto project = projects.at(1).toObject();
            project["runGiB"] = update["runGiB"];
            projects[1] = project;
            page["projects"] = projects;
        }

        return QJsonDocument(page).toJson();
    }

    // До отдельного запроса замера нет даже старого снимка. Настоящий
    // клиент должен сам перечитать сводку после завершения операции.
    QByteArray summary() const {
        QByteArray data = R"({"maintenance":{"at":1781604000000,"cleaned":8,
            "removedBytes":2147483648,"errors":0,"skipped":1,"interruptedCleaned":0})";
        if (previewBusy) {
            data += R"(,"active":null,"previewBusy":true)";
        }
        if (measures) {
            data += R"(,"inventory":{"measuredAt":1781604200000,"areas":[
                {"kind":"artifacts","partial":false,"bytes":51539607552}],
                "projects":[{"id":"north","bytes":8589934592}],"parts":{"results":34359738368,
                    "temporary":10737418240,"cache":4294967296,"other":2147483648}})";
        }
        if (cleanups) {
            data += R"(,"latestCleanup":{"kind":"cleanup","status":"done","bytes":10737418240})";
        }

        return data + "}";
    }

    // Готовая операция не возвращает список файлов в окно. Для подтверждения
    // нужен именно код расчёта и номера папок, переданные в ответе на plan.
    QByteArray action(const QByteArray &path, const QJsonObject &body) {
        if (path.endsWith("/inventory")) {
            ++measures;
            kind = "inventory";
        } else if (path.endsWith("/previews")) {
            ++previews;
            preview = body;
            actionName = preview["action"].toString().toUtf8();
            kind = "preview";
        } else if (path.endsWith("/plan")) {
            category = body["category"].toString();
            actionName = category == "completed" ? "remove" : category.toUtf8();
            if (emptyPartial) {
                return QByteArray(R"({"previewId":"%1","action":"%2","ids":[]})")
                    .replace("%1", id).replace("%2", actionName);
            }
            return QByteArray(R"({"previewId":"%1","action":"%3","ids":[2,4],"files":7,
                "reclaimable":10737418240,"confirmation":"%2"})").replace("%1", id)
                .replace("%2", code).replace("%3", actionName);
        } else if (path.endsWith("/release")) {
            ++releases;
            return R"({"released":true})";
        } else if (path.endsWith("/cleanups")) {
            ++cleanups;
            cleanup = body;
            kind = "cleanup";
        } else if (path.endsWith("/operations/" + id)) {
            if (emptyPartial && kind == "preview") {
                return QByteArray(R"({"operation":{"id":"%1","kind":"preview","scope":"runs","action":"%3",
                    "olderThanMs":%2,"status":"partial","processed":8,"errors":1,"skipped":3}})")
                    .replace("%1", id).replace("%2", QByteArray::number(preview["olderThanMs"].toInteger()))
                    .replace("%3", actionName);
            }
            return QByteArray(R"({"operation":{"id":"%1","kind":"%2","scope":"runs",
                "action":"%3","olderThanMs":%4,"status":"done","processed":2,"scannedFiles":9,
                "bytes":10737418240},"rows":[],"next":null})").replace("%1", id).replace("%2", kind)
                .replace("%3", actionName)
                .replace("%4", QByteArray::number(preview["olderThanMs"].toInteger()));
        } else {
            return {};
        }

        return QByteArray(R"({"operationId":"%1"})").replace("%1", id);
    }

public:
    ConnectionFixture server;
    QJsonObject edit;
    QJsonObject preview;
    QString category;
    QJsonObject cleanup;
    int measures = 0;
    int previews = 0;
    int releases = 0;
    int cleanups = 0;
    bool previewBusy = false;
    bool emptyPartial = false;

    // Оставляем проверку сессии общей фикстуре. Обрабатываем только адреса
    // хранилища, обычное открытие приложения получает штатные тестовые ответы.
    StorageFixture() {
        server.extra = [this](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (!path.startsWith("/api/system/storage")) {
                return {};
            }

            const auto body = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4))
                                  .object();
            if (path.endsWith("/settings")) {
                if (request.startsWith("POST ")) {
                    edit = body;
                }
                return settings();
            }
            if (path.endsWith("/storage")) {
                return summary();
            }
            return action(path, body);
        };
    }
};
