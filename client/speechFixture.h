#pragma once

#include "connection_fixture.h"

/**
 * Подключённая машина для проверки двух карточек речи. Запросы проходят
 * через Qt и Go до тестового HTTP-сервера. Загрузки моделей и доступа к микрофону нет.
 */
class SpeechFixture final {
    // Whisper подготовлен для встреч. Готовность диктовки меняется только
    // после операции с отдельным журналом TinyASR.
    QByteArray settings() const {
        return QByteArray(R"({
            "settings":{"engine":"tinyasr","videoEngine":"whisper","language":"ru",
                "videoLanguage":null,"dictionary":"","quality":"balanced","videoQuality":"balanced",
                "model":null,"videoModel":null,"device":"cpu","computeType":null,
                "resident":false,"keepAliveMin":5,"conditionOnPreviousText":true,"vadSilenceMs":500},
            "capabilities":{"local":{"ready":%1},"video":{"ready":true},"cuda":{"state":"no_device"},
                "drivers":[
                    {"api":1,"id":"whisper","label":"Whisper","scenarios":["dictation","video"],
                        "options":["quality","model","compute","context","vad","dictionary"],
                        "languages":["ru","en","uk","auto"],"models":["medium","small"],
                        "defaultModel":"medium","selected":{"dictation":"medium","video":"medium"},
                        "readyModels":["medium"]},
                    {"api":1,"id":"tinyasr","label":"Telegram TinyASR","scenarios":["dictation","video"],
                        "options":["dictionary"],"languages":["ru","en","uk","auto"],
                        "models":["en-ru-uk"],"defaultModel":"en-ru-uk",
                        "selected":{"dictation":"en-ru-uk","video":"en-ru-uk"},"readyModels":[%2]}
                ]}})").replace("%1", installed ? "true" : "false")
            .replace("%2", installed ? "\"en-ru-uk\"" : "");
    }

    // Первая выдача состояния после POST уже завершена. Клиенту нужно
    // получить обновлённый каталог, чтобы показать готовность выбранной модели.
    QByteArray state() const {
        if (actions.isEmpty()) {
            return R"({"managed":true,"installed":false,"job":null})";
        }

        return QByteArray(R"({"managed":true,"installed":%1,
            "job":{"status":"succeeded","stage":"done","operation":"%2"}})")
            .replace("%1", installed ? "true" : "false")
            .replace("%2", installed ? "install" : "uninstall");
    }

public:
    ConnectionFixture server;
    QList<QJsonObject> actions;
    bool installed = false;
    int whisperReads = 0;
    int tinyReads = 0;

    // Имя движка передаётся в query при чтении журнала и в теле при записи.
    // Отсутствие идентификатора на новом сервере должно обнаружиться в тесте.
    SpeechFixture() {
        server.extra = [this](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (path == "/api/settings/speech") {
                return settings();
            }
            if (!path.startsWith("/api/settings/speech/installation")) {
                return {};
            }

            const auto url = request.split(' ').value(1);
            if (url.endsWith("?driver=whisper")) {
                ++whisperReads;
                return R"({"managed":true,"installed":true,"job":null})";
            }
            if (url.endsWith("?driver=tinyasr")) {
                ++tinyReads;
                return state();
            }
            if (request.startsWith("POST ")) {
                const auto body = request.mid(request.indexOf("\r\n\r\n") + 4);
                actions.append(QJsonDocument::fromJson(body).object());
                installed = path.endsWith("/install");
                return state();
            }
            return "{}";
        };
    }
};
