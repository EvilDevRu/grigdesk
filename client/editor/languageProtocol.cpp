#include "languageClient.h"

#include <QFileInfo>
#include <QJsonArray>
#include <QRegularExpression>
#include <QUrl>

QJsonObject LanguageClient::folder() const {
    const auto location = QUrl::fromLocalFile(root).toString(QUrl::FullyEncoded);
    return {{"uri", location}, {"name", QFileInfo(root).fileName()}};
}

void LanguageClient::notify(const QString &method, const QJsonObject &params) {
    transmit({{"jsonrpc", "2.0"}, {"method", method}, {"params", params}});
}

/**
 * От старого запроса может прийти ответ после переключения вкладки.
 * На каждое действие нужен один актуальный идентификатор и версия текста.
 */
void LanguageClient::request(const QString &method, const QJsonObject &params, const QString &action) {
    const auto pending = requests.keys();
    for (const int id : pending) {
        if (requests.value(id).action == action) {
            requests.remove(id);
            notify("$/cancelRequest", {{"id", id}});
        }
    }
    const int id = ++serial;
    requests[id] = {action, version};
    transmit({{"jsonrpc", "2.0"}, {"method", method}, {"params", params}, {"id", id}});
}

/**
 * Координаты LSP и QTextDocument согласованы по UTF-16. Не объявляем
 * применение правок, выполнение команд, фрагменты с переменными и запуск задач.
 */
void LanguageClient::announce() {
    const QJsonObject general{{"positionEncodings", QJsonArray{"utf-16"}}};
    const QJsonObject items{{"snippetSupport", false}, {"documentationFormat", QJsonArray{"plaintext"}}};
    const QJsonObject completion{{"completionItem", items}};
    const QJsonObject editor{
        {"completion", completion},
        {"definition", QJsonObject{{"linkSupport", true}}},
        {"references", QJsonObject{}},
        {"publishDiagnostics", QJsonObject{{"versionSupport", true}}},
        {"synchronization", QJsonObject{{"didSave", true}}}
    };
    const QJsonObject capabilities{{"general", general}, {"textDocument", editor}};
    const QJsonObject params{
        {"processId", QJsonValue::Null},
        {"clientInfo", QJsonObject{{"name", GRIGDESK_APP_NAME}}},
        {"rootUri", folder().value("uri")},
        {"rootPath", root},
        {"workspaceFolders", QJsonArray{folder()}},
        {"capabilities", capabilities}
    };
    request("initialize", params, "initialize");
}

/**
 * Смена активного документа отзывает и текущую диагностику, и результаты
 * запросов старой версии, даже если позже вновь выбрали тот же файл.
 */
void LanguageClient::disconnectDocument() {
    if (uri.isEmpty()) {
        return;
    }
    notify("textDocument/didClose", {{"textDocument", QJsonObject{{"uri", uri}}}});
    ++version;
    document.clear();
    text.clear();
    uri.clear();
    issues.clear();
    emit diagnostics();
    emit stateChanged();
}

/**
 * Отправляем уведомление после подтверждения записи. Включение полного
 * содержимого зависит от возможностей, объявленных в initialize.
 */
void LanguageClient::saved() {
    if (!saveNotification || uri.isEmpty()) {
        return;
    }
    QJsonObject params{{"textDocument", QJsonObject{{"uri", uri}}}};
    if (saveText) {
        params["text"] = text;
    }
    notify("textDocument/didSave", params);
}

/**
 * Команда задаётся коротким идентификатором интерфейса. URI может
 * принадлежать только документу, который открылся в текущей сессии.
 */
void LanguageClient::query(const QString &action, int line, int column) {
    if (!initialized || uri.isEmpty() || line < 1 || column < 1) {
        return;
    }
    QJsonObject params{
        {"textDocument", QJsonObject{{"uri", uri}}},
        {"position", QJsonObject{{"line", line - 1}, {"character", column - 1}}}
    };
    if (action == "references") {
        params["context"] = QJsonObject{{"includeDeclaration", true}};
    } else if (action != "completion" && action != "definition") {
        return;
    }
    request("textDocument/" + action, params, action);
}

/**
 * Запросы со стороны сервера ограничены информацией о папке и параметрах.
 * Ответы с командами, ссылками и требованиями записи не исполняются.
 */
void LanguageClient::dispatch(const QJsonObject &message) {
    const auto method = message.value("method").toString();
    const auto params = message.value("params").toObject();
    if (method.isEmpty()) {
        respond(message);
        return;
    }
    if (!message.contains("id")) {
        if (method == "textDocument/publishDiagnostics") {
            publish(params);
        }
        return;
    }

    QJsonObject reply{{"jsonrpc", "2.0"}, {"id", message["id"]}};
    if (method == "workspace/workspaceFolders") {
        reply["result"] = QJsonArray{folder()};
    } else if (method == "workspace/configuration") {
        QJsonArray configs;
        const auto count = params.value("items").toArray().size();
        for (int i = 0; i < count && i < 128; ++i) {
            configs.append(QJsonValue::Null);
        }
        reply["result"] = configs;
    } else if (method == "workspace/applyEdit") {
        reply["result"] = QJsonObject{{"applied", false}};
    } else if (method == "window/workDoneProgress/create") {
        reply["result"] = QJsonValue::Null;
    } else {
        reply["error"] = QJsonObject{{"code", -32601}, {"message", "Method not found"}};
    }
    transmit(reply);
}

/**
 * Строка диагностики считается обычным текстом. Результат ограничен
 * активным документом и его последней отправленной редакцией.
 */
void LanguageClient::publish(const QJsonObject &params) {
    if (document.isEmpty() || relativePath(params.value("uri").toString()) != document ||
        params.value("version").toInt(version) != version) {
        return;
    }
    issues.clear();
    const auto list = params.value("diagnostics").toArray();
    for (const auto &entry : list) {
        const auto issue = entry.toObject();
        const auto pos = issue["range"].toObject()["start"].toObject();
        const auto message = issue["message"].toString().left(1200);
        const int row = pos.value("line").toInt(-1);
        const int column = pos.value("character").toInt(-1);
        if (message.isEmpty() || row < 0 || column < 0 || row > 1500000 || column > 1500000) {
            continue;
        }
        issues.append(QVariantMap{
            {"line", row + 1},
            {"column", column + 1},
            {"message", message},
            {"severity", issue["severity"].toInt(1)}
        });
        if (issues.size() >= 500) {
            break;
        }
    }
    emit diagnostics();
}

namespace {

/**
 * Предлагаем только имена. Не используем команды, дополнительные правки
 * и сниппеты с переменными, которые сервер может прислать вместе с подсказкой.
 */
QStringList identifiers(const QJsonValue &result) {
    const auto list = result.isArray() ? result.toArray() : result.toObject()["items"].toArray();
    static const QRegularExpression allowed(QStringLiteral(R"(^[\p{L}_$][\p{L}\d_$]{0,127}$)"));
    QStringList names;
    for (const auto &value : list) {
        const auto item = value.toObject();
        const auto insertion = item.value("insertText").toString();
        const auto name = insertion.isEmpty() ? item.value("label").toString() : insertion;
        if (allowed.match(name).hasMatch() && !names.contains(name)) {
            names.append(name);
        }
        if (names.size() >= 200) {
            break;
        }
    }
    return names;
}
}

/**
 * Переходы к декларациям и использованиям поддерживают Location и LocationLink.
 * Редактор открывает только разрешённый сервером путь через обычный канал чтения.
 */
void LanguageClient::respond(const QJsonObject &message) {
    const auto id = message.value("id").toInt(-1);
    if (!requests.contains(id)) {
        return;
    }
    const auto item = requests.take(id);
    const auto result = message.value("result");
    if (item.action == "initialize") {
        timeout.stop();
        const auto capabilities = result.toObject().value("capabilities").toObject();
        const auto encoding = capabilities.value("positionEncoding").toString("utf-16");
        if (!result.isObject() || encoding != "utf-16") {
            abort();
            return;
        }
        const auto sync = capabilities.value("textDocumentSync");
        incremental = sync.toInt(sync.toObject()["change"].toInt()) == 2;
        const auto save = sync.toObject().value("save");
        saveNotification = save.isObject() || save.toBool();
        saveText = save.toObject()["includeText"].toBool();
        initialized = true;
        notify("initialized", {});
        emit stateChanged();
        return;
    }
    if (item.version != version || document.isEmpty()) {
        return;
    }
    if (item.action == "completion") {
        emit suggestions(identifiers(result));
        return;
    }

    const auto list = result.isArray() ? result.toArray() : QJsonArray{result};
    QVariantList hits;
    for (const auto &value : list) {
        const auto location = value.toObject();
        const auto target = location["uri"].toString(location["targetUri"].toString());
        const auto path = relativePath(target);
        auto range = location.value("range").toObject();
        if (range.isEmpty()) {
            range = location["targetSelectionRange"].toObject();
        }
        const auto pos = range["start"].toObject();
        const int row = pos.value("line").toInt(-1);
        const int col = pos.value("character").toInt(-1);
        if (path.isEmpty() || row < 0 || col < 0 || row > 1500000 || col > 1500000) {
            continue;
        }
        hits.append(QVariantMap{{"path", path}, {"line", row + 1}, {"column", col + 1}});
        if (hits.size() >= 500) {
            break;
        }
    }
    emit locations(item.action, hits);
}
