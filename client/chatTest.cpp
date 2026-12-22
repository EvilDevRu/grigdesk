#include "windowTest.h"
#include "connection_fixture.h"
#include "chat/images.h"

#include <QBuffer>
#include <QClipboard>
#include <QDateTime>
#include <QUrlQuery>

class HistoryTest final : public WindowTest {
    Q_OBJECT

    /**
     * Встроенные проект и каталог дают настоящий экран без личного профиля.
     * Для проверок ленты заменяем только полученную порцию истории.
     */
    void open(QQmlApplicationEngine &engine, const QString &language = "ru") {
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, 0, language, true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1370, 980);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("messageProvider-4"));
    }

    /**
     * Даты всегда относятся к одному дню, независимо от часового пояса машины.
     * Настройки следующего хода в тесте отличаются от автора исторического ответа.
     */
    QVariantMap row(const QString &role, const QString &text, int minute = 31) {
        const auto day = QDate::currentDate();
        const auto stamp = QDateTime(day, QTime(17, minute)).toMSecsSinceEpoch();
        return {
            {"role", role},
            {"text", text},
            {"files", QVariantList{}},
            {"actions", QVariantList{}},
            {"changed", ""},
            {"provider", ""},
            {"modelName", ""},
            {"actualModel", ""},
            {"runId", ""},
            {"blockId", ""},
            {"sentAt", stamp},
            {"stopped", false},
            {"startedAt", 0}
        };
    }

    QVariantMap tool(const QString &name, qint64 at, const QString &status = "done") {
        return {
            {"title", name},
            {"at", at},
            {"status", status}
        };
    }

    /**
     * Доставляем снимок через тот же сигнал, что и асинхронный адаптер.
     * Тест не использует настройки машины и не читает историю настоящих чатов.
     */
    void replace(const QVariantList &rows) {
        auto readers = window->property("readers").toMap();
        auto *history = readers.value("history").value<PageReader *>();
        QVERIFY(history);
        auto chat = window->property("selected").toMap();
        chat["title"] = "Проверка импорта";
        QVERIFY(!chat.value("id").toString().isEmpty());
        history->received({
            {"chat", chat},
            {"rows", rows},
            {"cursor", ""}
        });
        QTest::qWait(100);
    }

    /**
     * При входе по ключу окно загружается через оболочку подключения.
     * Читаем карточку только после завершения входа и открытия рабочей области.
     */
    void openServer(QQmlApplicationEngine &engine, int port, int width) {
        window = nullptr;
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(width, 960);
        QTRY_VERIFY(item("card-0"));
        click("card-0");
        QTRY_VERIFY(window->property("ready").toBool());
    }

    /**
     * Моделируем порции по двадцать реплик. После добавления сообщения
     * границы сдвигаются, а после очистки прежние курсоры теряют смысл.
     */
    static QByteArray historyWindow(int total, const QByteArray &request) {
        const auto url = QUrl::fromEncoded(request.split(' ').value(1));
        const QUrlQuery query(url);
        const auto before = query.queryItemValue("before");
        const auto limit = query.queryItemValue("limit").toInt();
        const int end = before.isEmpty() ? total : before.toInt();
        const int offset = qMax(0, end - (limit ? qMin(20, limit) : 20));
        QJsonArray rows;
        for (int i = offset; i < end; ++i) {
            rows.append(QJsonObject{
                {"role", "user"},
                {"text", QString("Строка №%1.").arg(i + 1)}
            });
        }
        return QJsonDocument(QJsonObject{
            {"chat", QJsonObject{
                {"id", "release"},
                {"revision", total ? total : 42},
                {"messages", rows}
            }},
            {"window", QJsonObject{
                {"offset", offset},
                {"end", end},
                {"total", total},
                {"historyEpoch", total ? 0 : 1},
                {"hasOlder", offset > 0},
                {"before", offset ? QString::number(offset) : QString()}
            }}
        }).toJson();
    }

private slots:
    /**
     * Проверяем видимый результат поиска на ранней странице. Обрыв потока
     * скрывает очистку истории, которую окно обнаружит только после подписки.
     */
    void remoteHistory() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        int total = 40;
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [&total](const QByteArray &path, const QByteArray &request) {
            return path == "/api/chat/store/chat/release" ? historyWindow(total, request) : QByteArray();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window);
        QTRY_VERIFY(fixture.events);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        thread->setProperty("follow", false);
        QVERIFY(QMetaObject::invokeMethod(thread, "positionViewAtBeginning"));
        QTRY_VERIFY(itemBounds("thread").contains(itemBounds("older").center()));
        click("older");
        QTRY_COMPARE(thread->property("count").toInt(), 40);
        const auto top = itemBounds("thread").top();
        click("find");
        auto *search = item("searchMessages");
        QVERIFY(search);
        QTRY_VERIFY(itemBounds("thread").top() > top);
        search->setProperty("text", "Строка №5.");
        QTRY_VERIFY(item("message-4") && item("message-4")->property("hit").toBool());
        item("input")->setProperty("text", "Черновик");
        const auto anchor = itemBounds("message-4");
        QVERIFY(itemBounds("thread").contains(anchor.center()));

        total++;
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\"}\n\n");
        QTRY_COMPARE(thread->property("count").toInt(), 41);
        QTRY_VERIFY(item("message-4") && item("message-4")->property("hit").toBool());
        QVERIFY(QMetaObject::invokeMethod(thread, "forceLayout"));
        QVERIFY(qAbs(itemBounds("message-4").y() - anchor.y()) < 2);
        QCOMPARE(search->property("text").toString(), "Строка №5.");

        fixture.events->disconnectFromHost();
        fixture.events = nullptr;
        total = 0;
        QTRY_VERIFY(fixture.events);
        QTRY_COMPARE(thread->property("count").toInt(), 0);
        QCOMPARE(window->property("chatId").toString(), "release");
        QCOMPARE(item("input")->property("text").toString(), "Черновик");
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\",\"gone\":true}\n\n");
        QTRY_VERIFY(window->property("chatId").toString().isEmpty());
    }

    /**
     * Два окна с разными профилями подключены к одному изолированному серверу.
     * Второе уточняет первый ход и само начинает следующий без обновления экрана.
     */
    void sharedConversation() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
                || qEnvironmentVariableIsEmpty("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        const bool phone = qEnvironmentVariable("GRIGDESK_QT_TEST_DEVICE") == "phone";
        const auto scenario = qEnvironmentVariable("GRIGDESK_QT_TEST_SCENARIO");
        const bool parallel = scenario == "parallel";
        const bool reconnect = scenario == "reconnect";
        const bool queued = parallel || scenario == "queue";
        QQmlApplicationEngine engine;
        openServer(engine, port, phone != reconnect ? 410 : 1370);
        QVERIFY(window);
        QCOMPARE(window->property("chatId").toString(), "qt-shared");

        const QString request = "Вопрос с компьютера";
        const QString note = "Уточнение с телефона";
        const QString next = "Второй вопрос с телефона";
        const QString draft = "Сохранённый черновик";
        auto *input = item("input");
        QVERIFY(input);
        input->setProperty("text", phone ? (queued ? next : note) : request);
        QTRY_VERIFY(item("send")->isEnabled());
        if (phone && !parallel) {
            QTRY_VERIFY_WITH_TIMEOUT(item("message-0"), 12000);
            QCOMPARE(item("message-0")->property("text").toString(), request);
            if (queued) {
                QTRY_COMPARE(item("composer")->property("actionText").toString(),
                             "Отправить после текущего хода");
            } else {
                QTRY_VERIFY(item("composer")->property("immediate").toBool());
            }
            QVERIFY(!item("stopTurn")->isVisible());
            QCOMPARE(input->property("text").toString(), queued ? next : note);
        }
        click("send");
        QTRY_VERIFY_WITH_TIMEOUT(input->property("text").toString().isEmpty(), 10000);
        if (queued) {
            QTRY_VERIFY_WITH_TIMEOUT(item("message-3"), 12000);
            QCOMPARE(item("thread")->property("count").toInt(), 4);
            const QStringList expected{request, next, "Общий итог", "Второй итог"};
            for (int i = 0; i < expected.size(); ++i) {
                const auto name = QString("message-%1").arg(i);
                QTRY_VERIFY(item(name));
                QCOMPARE(item(name)->property("text").toString(), expected.at(i));
            }
            return;
        }
        if (!phone) {
            input->setProperty("text", draft);
            if (reconnect) {
                QTRY_VERIFY(item("stopTurn")->isVisible());
                const auto stop = itemBounds("stopTurn");
                const auto send = itemBounds("send");
                QVERIFY(!stop.intersects(send));
                QVERIFY(itemBounds("composer").contains(send));
                QVERIFY(itemBounds("composer").contains(stop));
            }
        }
        QTRY_VERIFY_WITH_TIMEOUT(item("message-2"), 12000);
        QTRY_VERIFY(item("message-1"));
        QCOMPARE(item("message-1")->property("text").toString(), note);
        QCOMPARE(item("message-2")->property("text").toString(), "Общий итог");
        if (phone) {
            QTRY_VERIFY(!item("composer")->property("immediate").toBool());
            input->setProperty("text", next);
            QTRY_VERIFY(item("send")->isEnabled());
            click("send");
        }
        QTRY_VERIFY_WITH_TIMEOUT(item("message-4"), 12000);
        QTRY_VERIFY(item("message-3"));
        QCOMPARE(item("message-3")->property("text").toString(), next);
        QCOMPARE(item("message-4")->property("text").toString(), "Второй итог");
        QCOMPARE(item("thread")->property("count").toInt(), 5);
        QTRY_COMPARE(input->property("text").toString(), phone ? QString() : draft);
    }

    /**
     * Только HTTP(S) без данных входа получает активную ссылку. Подпись ссылки
     * и тег изображения не могут добавить к HTML новый ресурс или обработчик.
     */
    void markup() {
        PageReader reader(0, this);
        const QVariantMap style{
            {"size", 15},
            {"space", 10},
            {"leading", 124},
            {"link", QColor("#83bbff")},
            {"code", QColor("#252a34")}
        };
        const auto parts = reader.markdown(
            "**Вывод**\n"
            "[Ссылка](https://example.test/x?a=b&c=d) [локальная](file:///a)\n\n"
            "<img src='http://invalid'> `x < y`\n\n"
            "> [!WARNING]\n> Не меняйте очередь.\n\n"
            "```ts file.ts\n  a < b\n\n  c\n```\n\n"
            "```ts\nother\n```\n", style);
        QCOMPARE(parts.size(), 4);
        const auto html = parts[0].toMap().value("html").toString();
        QVERIFY(html.contains("color:#83bbff"));
        QVERIFY(html.contains("background-color:#252a34"));
        QVERIFY(html.contains("x &lt; y"));
        QVERIFY(html.contains("a=b&amp;c=d"));
        QVERIFY(!html.contains("<img", Qt::CaseInsensitive));
        QVERIFY(!html.contains("file:"));
        QCOMPARE(parts[1].toMap().value("tone").toString(), "Warning");
        QCOMPARE(parts[2].toMap().value("source").toString(), "  a < b\n\n  c");
        QCOMPARE(parts[3].toMap().value("source").toString(), "other");
        QVERIFY(reader.markdown(QString(300000, 'x'), style).isEmpty());
        QVERIFY(reader.markdown(QString("a\r").repeated(4097), style).isEmpty());
        QVERIFY(reader.markdown(QString("> цитата\n\nтекст\n\n").repeated(70), style).isEmpty());
        const auto header = QString("|h").repeated(33) + "|\n" + QString("|---").repeated(33) + "|\n";
        QVERIFY(reader.markdown(header + "|1|2|\n", style).isEmpty());
        const auto wideCode = reader.markdown("```txt\n" + header + "```", style);
        QCOMPARE(wideCode.size(), 1);
        QCOMPARE(wideCode.first().toMap().value("kind").toString(), "code");
    }

    /**
     * Длинный закрытый ход остаётся доступным в поиске. Позиция совпадения
     * должна оказаться внутри видимой области, даже когда оно в конце ленты.
     */
    void lookup() {
        QQmlApplicationEngine engine;
        open(engine);
        auto answer = row("assistant", "Готово");
        answer["runId"] = "run";
        answer["modelName"] = "GPT-5.3";
        QVariantList actions;
        for (int i = 0; i < 80; ++i) {
            actions.append(tool("read-" + QString::number(i), 0));
        }
        answer["actions"] = actions;
        replace({answer, row("user", "Спасибо")});

        click("find");
        auto *search = item("searchMessages");
        QVERIFY(search && search->isVisible());
        search->setProperty("text", "READ-70");
        QTRY_VERIFY(item("matchedStep"));
        auto *thread = item("thread");
        const auto visible = [this, thread]() {
            auto *hit = item("matchedStep");
            if (!hit) {
                return false;
            }
            const auto y = hit->mapToItem(thread, QPointF()).y();
            return y >= 0 && y + hit->height() <= thread->height();
        };
        QTRY_VERIFY(visible());
        snapshot("history-search", "thread");
        QVERIFY(visible());
        search->setProperty("text", "Спасибо");
        QTRY_VERIFY(!item("matchedStep"));
        QTRY_VERIFY(item("message-1")->property("hit").toBool());

        answer["actions"] = QVariantList{
            tool("grigdesk_help", 0),
            tool("grigdesk_help", 0),
            tool("grigdesk_help", 0, "failed")
        };
        replace({answer});
        search->setProperty("text", "Справка");
        QTRY_VERIFY(item("matchedStep"));
        QTRY_VERIFY(item("message-0")->property("failedAction").toBool());
        QCOMPARE(item("matchedStep")->property("index").toInt(), 0);
        search->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("matchedStep")->property("index").toInt(), 1);
        QVERIFY(item("matchedStep")->isVisible());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("matchedStep")->property("status").toString(), "failed");
        QVERIFY(item("matchedStep")->isVisible());
    }

    /**
     * Системная заметка, остановка и ошибка не подписываются активной моделью.
     * Отключение оформления сохраняет весь исходник и убирает сетку таблицы.
     */
    void states() {
        QQmlApplicationEngine engine;
        open(engine, "en");
        auto stopped = row("assistant", "> [!TIP]\n> Inspect the saved draft first.");
        stopped["stopped"] = true;
        stopped["provider"] = "custom";
        stopped["modelName"] = "Model A";
        const auto failure = row("error", "The connection closed. Your changes are still in the draft.");
        replace({row("note", "Workspace changed"), stopped, failure});
        QCOMPARE(item("messageAuthor-0")->property("text").toString(), "System message");
        QCOMPARE(item("messageAuthor-1")->property("text").toString(), "custom");
        QCOMPARE(item("messageAuthor-2")->property("text").toString(), "Error");
        snapshot("history-states", "thread");
        replace({row("assistant", "| Test | Result |\n|---|---|\n| 1 | Pass |")});
        QTRY_VERIFY(item("messageTable"));
        QCOMPARE(item("messageAuthor-0")->property("text").toString(), "Agent");
        QCOMPARE(item("messageProvider-0")->property("provider").toString(), "");
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["markdown"] = false;
        QVERIFY(profile->setProperty("prefs", prefs));
        QTRY_VERIFY(!item("messageTable"));
    }

    /**
     * Одну строку инструментов заменяет раскрываемый список. Проверяем
     * ширину таблицы, автора, доступность пояснения и исходный Markdown в буфере.
     */
    void answer() {
        QQmlApplicationEngine engine;
        open(engine);
        auto question = row("user", "Проверь оба импорта. Нужно перезапускать очередь?", 29);
        auto note = row("assistant", "Сверю журналы обоих импортов через [SSH](https://example.test).", 30);
        note["intermediate"] = true;
        note["runId"] = "one";
        note["blockId"] = "p";
        const QString source =
            "## Перезапускать очередь не нужно\n\n"
            "Проверил сервер через [SSH GrigDesk](https://example.test). Обновление уже установлено.\n\n"
            "| Импорт | Прочитано | Состояние |\n"
            "| --- | ---: | --- |\n"
            "| **Яндекс** №12 | **16** / 241 | В работе |\n"
            "| **Google** №13 | **0** / 209 | Повтор в 17:50 |\n\n"
            "**Яндекс** за три минуты прочитал ещё 11 дат. На одну дату уходит 12–15 секунд.\n\n"
            "**Google** дважды получил `HTTP 502` до выкладки. Повтор запустится автоматически.\n\n"
            "Все три прокси включены, блокировок нет.";
        auto answer = row("assistant", source);
        const auto end = answer.value("sentAt").toLongLong();
        answer["runId"] = "one";
        answer["startedAt"] = end - 134000;
        answer["modelName"] = "GPT-5.3";
        answer["actions"] = QVariantList{
            tool("grigdesk_help", end - 120000),
            tool("grigdesk_help", end - 112000),
            tool("grigdesk_help", end - 108000),
            QVariantMap{
                {"anchor", "p"},
                {"at", end - 60000}
            },
            tool("supervised_ssh", end - 30000)
        };

        replace({question, note, answer});
        QCOMPARE(item("thread")->property("count").toInt(), 2);
        QTRY_VERIFY(item("messageTable"));
        QTRY_VERIFY(item("progress-1"));
        auto *toggle = item("progress-1");
        QVERIFY(toggle->width() > 160);
        const auto initial = item("message-1")->height();
        QCOMPARE(item("messageProvider-1")->property("provider").toString(), "Codex");
        snapshot("history", "thread");
        click("progress-1");
        QTRY_VERIFY(item("message-1")->property("opened").toBool());
        QTRY_VERIFY(item("message-1")->height() > initial);
        snapshot("progress", "thread");
        const auto grouped = item("message-1")->height();
        QTRY_VERIFY(item("toolSeries-0") && item("toolSeries-0")->isVisible());
        QCOMPARE(item("toolSeries-0")->property("text").toString(), "×3");
        click("toolSeries-0");
        QTRY_VERIFY(item("message-1")->height() > grouped);
        click("toolSeries-0");
        QTRY_COMPARE(item("message-1")->height(), grouped);
        click("progress-1");
        QTRY_COMPARE(item("message-1")->height(), initial);
        click("copyMessage-1");
        QCOMPARE(QGuiApplication::clipboard()->text(), source);
        click("replyMessage-1");
        QTRY_VERIFY(item("input")->property("text").toString().startsWith("> ## "));
        item("input")->setProperty("text", "");
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["theme"] = 1;
        prefs["tint"] = 1;
        QVERIFY(profile->setProperty("prefs", prefs));
        window->resize(390, 1080);
        QTRY_VERIFY(item("messageTable")->property("compact").toBool());
        snapshot("narrow", "thread");
    }

    /**
     * Блок с диффом имеет отдельное действие копирования. Проверяем пробелы
     * в исходнике и независимость автора от выбранной для нового вопроса модели.
     */
    void code() {
        QQmlApplicationEngine engine;
        open(engine);
        auto request = row("user", "Покажи изменения алгоритма повтора.", 29);
        request["files"] = QVariantList{"импорт, декабрь.csv", "описание.txt"};
        auto answer = row("assistant",
            "### Пауза между попытками растёт\n\n"
            "Первый повтор пройдёт через **30 секунд**, второй — через **минуту**.\n\n"
            "```ts retry.ts\n"
            "export function retryDelay(attempt: number) {\n"
            "  const delay = 30_000 * 2 ** attempt\n"
            "  return Math.min(delay, 120_000)\n"
            "}\n"
            "```\n\n"
            "Теперь при `HTTP 502` задержку вычисляет функция `retryDelay`.\n\n"
            "```diff import.ts\n"
            " if (response.status === 502) {\n"
            "-  await wait(30_000)\n"
            "+  await wait(retryDelay(attempt))\n"
            " }\n"
            "```\n");
        answer["modelName"] = "Sonnet 4.6";
        replace({request, answer});
        QTRY_VERIFY(item("messageCode"));
        QCOMPARE(item("messageProvider-1")->property("provider").toString(), "Claude");
        QCOMPARE(item("composerProvider")->property("provider").toString(), "Codex");
        snapshot("code", "thread");
        click("copyCode");
        const auto text = QGuiApplication::clipboard()->text();
        QVERIFY(text.startsWith("export function"));
        QVERIFY(text.contains("\n  const delay"));
        QVERIFY(text.endsWith("\n}"));
    }

    /**
     * У простой цепочки есть два представления и общий исходник. Если граф
     * не линейный, нельзя показать обманчивую последовательность вместо ветвей.
     */
    void diagram() {
        QQmlApplicationEngine engine;
        open(engine);
        const QString chain = "flowchart LR\nA[HTTP 502] --> B[Пауза] --> C[Повтор] --> D[Импорт]";
        auto answer = row("assistant", "## Как обрабатывается ошибка\n\n"
            "> [!NOTE]\n> Импорт продолжится с последней сохранённой страницы.\n\n"
            "```mermaid\n" + chain + "\n```");
        answer["provider"] = "deepseek";
        answer["modelName"] = "DeepSeek";
        replace({answer});
        QTRY_VERIFY(item("messageDiagram"));
        QVERIFY(!item("messageDiagram")->property("stacked").toBool());
        snapshot("history-diagram", "thread");
        click("toggleDiagram");
        QTRY_VERIFY(!item("messageDiagram"));
        QVERIFY(item("codeSource")->isVisible());
        QCOMPARE(item("codeSource")->property("text").toString(), chain);
        click("toggleDiagram");
        window->resize(340, 900);
        QTRY_VERIFY(item("messageDiagram"));
        QTRY_VERIFY(item("messageDiagram")->property("stacked").toBool());
        replace({row("assistant", "```mermaid\nflowchart LR\nA --> B\nA --> C\n```")});
        QVERIFY(!item("messageDiagram"));
        QVERIFY(item("codeSource")->isVisible());
    }

    /**
     * У длинного кода своя прокрутка. Проверяем, что сворачивание не удалило
     * конец ответа, а широкая таблица не расширяет ленту даже при крупном тексте.
     */
    void overflow() {
        QQmlApplicationEngine engine;
        open(engine);
        window->resize(340, 1000);
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["size"] = 20;
        QVERIFY(profile->setProperty("prefs", prefs));

        const auto longLine = QString(500, 'x');
        const auto source = longLine + "\n" + QString("return 1;\n").repeated(36) + "return 2;";
        auto message = row("assistant", "```js\n" + source + "\n```");
        message["provider"] = "custom";
        message["modelName"] = longLine;
        replace({message});
        auto *thread = item("thread");
        auto *code = item("messageCode");
        QVERIFY(code);
        QVERIFY(code->width() <= thread->width());
        const auto height = code->height();
        click("copyCode");
        QCOMPARE(QGuiApplication::clipboard()->text(), source);
        click("expandCode");
        QTRY_VERIFY(code->height() > height);

        const QString table = "| A | B | C | D | E | F | G | H |\n"
            "|---|---|---|---|---|---|---|---|\n";
        const auto record = QString("| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |\n");
        replace({row("assistant", table + record.repeated(35))});
        QTRY_VERIFY(item("messageTable"));
        QVERIFY(item("messageTable")->width() <= thread->width());
        snapshot("history-wide-table", "thread");
    }

    /**
     * Запрос проходит через изолированный сервер, настоящую очередь истории
     * и декодер. Просмотрщик должен открывать тот же кадр без второго чтения.
     */
    void picture() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(180, 180).save(&png, "PNG"));
        fixture.respond("/api/chat/atlas/image", png.data(), "image/png");
        int requests = 0;
        fixture.extra = [&requests](const QByteArray &path, const QByteArray &) {
            if (path == "/api/chat/atlas/image") {
                ++requests;
            }
            return QByteArray{};
        };

        QQmlApplicationEngine engine;
        open(engine);
        auto readers = window->property("readers").toMap();
        auto *reader = readers.value("history").value<PageReader *>();
        QVERIFY(reader);
        reader->usePort(fixture.port);
        auto answer = row("assistant", "## Иконка приложения\n\n![Логотип](art/icon.png)");
        answer["provider"] = "Codex";
        replace({answer});
        QTRY_VERIFY(item("messageImage"));
        QTRY_VERIFY(item("messageImage")->property("ready").toBool());
        QCOMPARE(requests, 1);
        click("chatOpenImage");
        QTRY_VERIFY(item("chatCloseImage") && item("chatCloseImage")->isVisible());
        snapshot("picture");
        click("chatCloseImage");
        QCOMPARE(requests, 1);

        replace({row("assistant", "![Чужой адрес](https://example.test/other.jpg)")});
        QTRY_VERIFY(item("messageImage"));
        QVERIFY(!item("messageImage")->property("ready").toBool());
        QCOMPARE(requests, 1);
        QCOMPARE(item("messageImage")->property("title").toString(), "Чужой адрес");
        QBuffer thumbnail;
        QVERIFY(thumbnail.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(40, 40).save(&thumbnail, "PNG"));
        fixture.respond("/api/chat/atlas/image", thumbnail.data(), "image/png");
        replace({row("assistant", QString("![Логотип](art/icon.png)\n\n").repeated(5))});
        QTRY_COMPARE(requests, 5);
        QTRY_VERIFY(item("chatLoadImage"));
        click("chatLoadImage");
        QTRY_COMPARE(requests, 6);
        QVERIFY(!item("chatLoadImage"));
        QVERIFY(decodeChatImage("<svg/>").isNull());
        QVERIFY(decodeChatImage("not an image").isNull());
    }
};

QTEST_MAIN(HistoryTest)
#include "chatTest.moc"
