#include "windowTest.h"

#include <QInputMethodEvent>
#include <QJSValue>

class RoutesTest final : public WindowTest {
    Q_OBJECT

    /**
     * У каждого теста свой экземпляр оболочки. Данные автономных
     * проектов не обращаются к каталогу, чату или конвейеру пользователя.
     */
    void start(QQmlApplicationEngine &engine, const QString &language = "ru") {
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, 0, language, false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("rail-routes"));
    }

    /**
     * Используем адресную карточку из первого трекера. В другом
     * источнике у примера есть задача с таким же номером.
     */
    void preview() {
        click("rail-board");
        QTRY_VERIFY(item("section-list"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 12);
        click("section-row-0");
        QTRY_VERIFY(!itemBounds("task-route-preview").isEmpty());
        QTRY_VERIFY(item("task-route-preview")->isEnabled());
        snapshot("route-task");
        click("task-route-preview");
        QTRY_VERIFY(!itemBounds("route-launch").isEmpty());
        click("route-show-preview");
        QTRY_VERIFY(!itemBounds("route-prepare").isEmpty());
    }

    /**
     * В Compact и Full один выбор. Номер шага не подменяем индексом
     * после изменения размера окна или возврата с детального экрана.
     */
    QString selected() {
        auto *title = item("route-step-title");
        return title ? title->property("text").toString() : QString();
    }

    /**
     * Ключ и порт передаёт отдельный процесс теста. Даже при возникновении
     * ошибки не используем ни поиск сервера, ни данные запущенного окна.
     */
    void connectFixture(QQmlApplicationEngine &engine, int port) {
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, port, "ru", false, false);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = qobject_cast<QQuickWindow *>(root->property("workspace").value<QObject *>());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(item("rail-routes"));
    }

private slots:
    /**
     * Сервер отдаёт карту только после повтора. В обеих раскладках
     * до получения карты видна причина отказа и нельзя создать маршрут.
     */
    void serverNeedsMap() {
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_ROUTES_PORT");
        if (!port || !qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна отдельная серверная фикстура маршрутов");
        }
        QQmlApplicationEngine engine;
        connectFixture(engine, port);
        QVERIFY(window);
        click("rail-routes");
        for (const int width : {1360, 392}) {
            window->resize(width, 800);
            QTRY_VERIFY(!itemBounds("route-empty-message").isEmpty());
            QTRY_VERIFY(item("route-empty-message") && item("route-empty-message")
                            ->property("text").toString().contains("обновите сервер GrigDesk"));
            QVERIFY(itemBounds("route-new").isEmpty());
            QVERIFY(itemBounds("section-search").isEmpty());
            snapshot(QStringLiteral("route-no-map-%1").arg(width));
        }
        QTRY_VERIFY(!itemBounds("route-empty-action").isEmpty());
        QCOMPARE(item("route-empty-action")->property("text").toString(), "Повторить");
        click("route-empty-action");
        QTRY_VERIFY(!itemBounds("section-row-0").isEmpty());
        QTRY_VERIFY(!itemBounds("route-new").isEmpty());
        QVERIFY(itemBounds("route-empty-message").isEmpty());
    }

    /**
     * В сетевом сценарии авторство и публикация идут через настоящий модуль
     * редактора. Управляемый исполнитель видит только тестовый чат проекта.
     */
    void serverAuthoring() {
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_ROUTES_PORT");
        if (!port || !qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна отдельная серверная фикстура маршрутов");
        }
        QQmlApplicationEngine engine;
        connectFixture(engine, port);
        QVERIFY(window);
        click("rail-routes");
        QTRY_VERIFY_WITH_TIMEOUT(!itemBounds("route-new").isEmpty(), 9000);
        click("route-new");
        QTRY_VERIFY_WITH_TIMEOUT(item("route-request") && item("route-request")->isEnabled(), 9000);
        click("route-request");
        QInputMethodEvent input;
        input.setCommitString("Собери результат, запусти проверки проекта и дождись моей приёмки.");
        QCoreApplication::sendEvent(window->activeFocusItem(), &input);
        snapshot("route-authoring");
        QTRY_VERIFY(item("route-ask") && item("route-ask")->isEnabled());
        click("route-ask");
        QTRY_VERIFY_WITH_TIMEOUT(item("route-agent-answer") && item("route-agent-answer")->isVisible(), 9000);
        QTRY_COMPARE(item("route-agent-answer")->property("text").toString(), "Что делать при ошибке?");
        QTRY_VERIFY(item("route-request") && item("route-request")->isEnabled());
        QCOMPARE(item("route-request")->property("text").toString(), QString());
        click("route-request");
        QInputMethodEvent response;
        response.setCommitString("Остановись и передай задачу мне.");
        QCoreApplication::sendEvent(window->activeFocusItem(), &response);
        QTRY_VERIFY(item("route-ask") && item("route-ask")->isEnabled());
        snapshot("route-clarification");
        click("route-ask");
        QTRY_VERIFY_WITH_TIMEOUT(item("route-review") && item("route-review")->isVisible(), 15000);
        snapshot("route-from-agent");
        click("route-review");
        QTRY_VERIFY(item("route-publish") && item("route-publish")->isEnabled());
        snapshot("route-server-review");
        click("route-publish");
        QTRY_VERIFY_WITH_TIMEOUT(!itemBounds("route-new").isEmpty(), 15000);
        QTRY_VERIFY(item("route-badge"));
        QTRY_COMPARE(item("route-badge")->property("labelText").toString(), "Опубликован");
        QTRY_VERIFY(item("route-title"));
        QTRY_COMPARE(item("route-title")->property("text").toString(), "Быстрый маршрут");
        snapshot("route-server-saved");
        click("rail-chats");
        click("rail-routes");
        QTRY_VERIFY(item("route-title"));
        QTRY_COMPARE(item("route-title")->property("text").toString(), "Быстрый маршрут");
        snapshot("route-server-catalog");
    }

    /**
     * Окно создаёт обычный пустой чат. Открытая карточка становится
     * контекстом первого сообщения только после явного нажатия «Отправить».
     */
    void serverDiscussion() {
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_ROUTES_PORT");
        if (!port || !qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна отдельная серверная фикстура обсуждения");
        }
        QQmlApplicationEngine engine;
        connectFixture(engine, port);
        QVERIFY(window);
        click("rail-board");
        QTRY_VERIFY(item("section-list"));
        QTRY_COMPARE_WITH_TIMEOUT(item("section-list")->property("count").toInt(), 1, 12000);
        click("section-row-0");
        QTRY_VERIFY_WITH_TIMEOUT(item("board-discuss") && item("board-discuss")->isEnabled(), 12000);
        click("board-discuss");
        QTRY_VERIFY_WITH_TIMEOUT(!itemBounds("discussion-title").isEmpty(), 12000);
        QTRY_COMPARE(item("chat-task")->property("text").toString(), "#42");
        QTRY_VERIFY(item("composer")->property("editable").toBool());
        QCOMPARE(item("input")->property("text").toString(), "");
        QVERIFY(!item("message-0"));
        item("input")->setProperty("text", QStringLiteral("Что требуется в этой задаче?"));
        QTRY_VERIFY(item("send")->isEnabled());
        click("send");
        QTRY_VERIFY_WITH_TIMEOUT(!itemBounds("message-1").isEmpty(), 12000);
        QTRY_VERIFY(item("composer")->property("editable").toBool());
        snapshot("discussion-reply");
    }

    /**
     * Источник доски отличается от основного источника сервера. Проверяем
     * и переход из карточки, и принятие квитанции реального launch API.
     */
    void serverLaunch() {
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_ROUTES_PORT");
        if (!port || !qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна отдельная серверная фикстура запуска");
        }
        QQmlApplicationEngine engine;
        connectFixture(engine, port);
        QVERIFY(window);
        click("rail-board");
        QTRY_VERIFY(item("section-list"));
        QTRY_COMPARE_WITH_TIMEOUT(item("section-list")->property("count").toInt(), 1, 12000);
        click("section-row-0");
        QTRY_VERIFY_WITH_TIMEOUT(item("task-route-preview"), 12000);
        QTRY_VERIFY(item("task-route-preview")->isEnabled());
        click("task-route-preview");
        QTRY_VERIFY_WITH_TIMEOUT(item("route-launch"), 12000);
        QTRY_VERIFY(item("route-check-none"));
        click("route-check-none");
        QTRY_VERIFY(item("route-launch") && item("route-launch")->isEnabled());
        snapshot("route-server-launch");
        click("route-launch");
        QTRY_VERIFY_WITH_TIMEOUT(item("pipelinePage") ||
                                 !itemBounds("route-empty-action").isEmpty(), 15000);
        if (!item("pipelinePage")) {
            snapshot("route-server-confirmed");
            click("route-empty-action");
            QTRY_VERIFY(item("pipelinePage"));
        }
    }

    void catalog() {
        QQmlApplicationEngine engine;
        start(engine);
        const auto projects = itemBounds("rail-projects");
        const auto pipeline = itemBounds("rail-pipeline");
        const auto routes = itemBounds("rail-routes");
        QVERIFY(projects.bottom() < pipeline.top());
        QVERIFY(pipeline.bottom() < routes.top());
        QVERIFY(pipeline.top() - projects.bottom() > routes.top() - pipeline.bottom());
        click("rail-routes");
        QTRY_VERIFY(item("route-stage-verify"));
        click("route-stage-verify");
        QTRY_COMPARE(selected(), "Тесты");
        snapshot("routes");
        click("route-outcome-1");
        QTRY_COMPARE(selected(), "Исправление");
        click("route-returns");
        snapshot("route-returns");
        click("route-returns");
        click("route-list");
        click("route-row-verify");
        QTRY_COMPARE(selected(), "Тесты");
        click("route-step-details");
        QTRY_VERIFY(!itemBounds("route-form-title").isEmpty());
        snapshot("route-step");
        click("route-cancel");
        click("route-chart");
        click("route-environment");
        QTRY_VERIFY(!itemBounds("route-form-title").isEmpty());
        snapshot("route-environment");
        click("section-back");
        click("section-row-0");
        click("route-stage-verify");
        window->resize(390, 844);
        QTRY_VERIFY(item("route-row-verify"));
        QTRY_COMPARE(selected(), "Тесты");
        snapshot("routes-phone");
        click("section-back");
        QTRY_VERIFY(!itemBounds("section-search").isEmpty());
        snapshot("routes-phone-list");
        click("section-row-1");
        QTRY_VERIFY(item("route-title"));
        QTRY_COMPARE(item("route-title")->property("text").toString(), "Небольшая правка");
        window->resize(1100, 720);
        QTRY_VERIFY(!itemBounds("route-diagram").isEmpty());
        snapshot("routes-compact");
    }

    /**
     * Новые схемы остаются черновиками до отдельной публикации. Проверяем
     * отмену просмотра, повторное открытие и смену проекта без утери правок.
     */
    void authoring() {
        QQmlApplicationEngine engine;
        start(engine);
        click("rail-routes");
        QTRY_VERIFY(item("route-example-0"));
        click("route-example-0");
        QTRY_VERIFY(item("route-ask"));
        snapshot("route-edit");
        click("route-ask");
        QTRY_VERIFY(item("route-stage-gate_cause"));
        QTRY_COMPARE(selected(), "Согласование");
        snapshot("route-draft");
        click("section-back");
        QTRY_VERIFY(!item("route-stage-gate_cause"));
        click("route-open-draft");
        QTRY_VERIFY(item("route-stage-gate_cause"));
        click("route-review");
        QTRY_VERIFY(item("route-publish") && item("route-publish")->isEnabled());
        snapshot("route-review");
        click("route-publish");
        QTRY_VERIFY(!itemBounds("route-new").isEmpty() && item("route-new")->isEnabled());
        QTRY_VERIFY(item("route-stage-gate_cause"));
        snapshot("route-saved");
        click("route-new");
        QTRY_VERIFY(item("route-ask") && item("route-ask")->isEnabled());
        click("route-ask");
        QTRY_VERIFY(item("route-stage-red"));
        snapshot("route-new");
        click("route-review");
        click("route-publish");
        QTRY_VERIFY(item("section-list"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 4);
        QTRY_VERIFY(!itemBounds("route-new").isEmpty());
    }

    /**
     * Проверяем, что новый маршрут можно начать с карточки, отменить
     * и опубликовать. В конце ждём предпросмотр той же задачи без запуска.
     */
    void fromTask() {
        QQmlApplicationEngine engine;
        start(engine);
        preview();
        choose("route-project", Qt::Key_Down);
        QTRY_COMPARE(item("route-project")->property("value").toString(), "north");
        QTRY_VERIFY(item("route-new") && item("route-new")->isEnabled());
        click("route-new");
        QTRY_VERIFY(item("route-ask") && item("route-ask")->isEnabled());
        click("route-cancel");
        QTRY_VERIFY(!itemBounds("route-prepare").isEmpty());
        click("route-new");
        QTRY_VERIFY(item("route-ask") && item("route-ask")->isEnabled());
        click("route-ask");
        QTRY_VERIFY(item("route-stage-red"));
        click("route-review");
        QTRY_VERIFY(item("route-publish") && item("route-publish")->isEnabled());
        click("route-publish");
        QTRY_VERIFY(!itemBounds("route-prepare").isEmpty());
        QTRY_VERIFY(item("route-stage-red"));
        QCOMPARE(item("route-project")->property("value").toString(), "north");
        snapshot("route-task-created");
        click("section-back");
        QTRY_VERIFY(!itemBounds("task-route-preview").isEmpty());
    }

    void environments() {
        QQmlApplicationEngine engine;
        start(engine, "en");
        click("rail-routes");
        QTRY_VERIFY(item("route-stage-verify"));
        choose("route-project", Qt::Key_Down);
        QTRY_VERIFY(item("route-stage-verify") && !item("route-stage-browser"));
        click("route-stage-verify");
        snapshot("route-library");
        choose("route-project", Qt::Key_Down);
        QTRY_VERIFY(item("route-stage-browser"));
        click("route-environment");
        QTRY_VERIFY(item("route-form-title"));
        snapshot("route-shared");
        click("route-cancel");
        click("rail-projects");
        QTRY_VERIFY(item("project-copy-mobile"));
    }

    /**
     * Открытие обсуждения не пишет в трекер и не отправляет сообщение.
     * Из чата возвращаемся на исходную доску, проверяя совпадающий номер.
     */
    void discuss() {
        QQmlApplicationEngine engine;
        start(engine);
        click("rail-board");
        QTRY_VERIFY(item("section-list"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 12);
        click("section-row-0");
        QTRY_VERIFY(item("task-route-preview") && item("task-route-preview")->isVisible());
        QTRY_VERIFY(item("board-discuss") && item("board-discuss")->isEnabled());
        QCOMPARE(item("task-route-preview")->property("text").toString(), "На конвейер");
        QCOMPARE(item("board-discuss")->property("text").toString(), "Обсудить с агентом");
        QVERIFY(!item("board-tab-analysis"));
        snapshot("discussion-actions");
        click("board-discuss");
        QTRY_VERIFY(item("chat-task"));
        QTRY_COMPARE(item("chat-task")->property("text").toString(), "#1842");
        QTRY_COMPARE(item("chat-project")->property("text").toString(), "Atlas");
        QTRY_VERIFY(!itemBounds("input").isEmpty());
        QTRY_COMPARE(item("input")->property("text").toString(), "");
        QVERIFY(!item("message-0"));
        QTRY_VERIFY(!itemBounds("discussion-title").isEmpty());
        QVERIFY(item("discussion-title")->property("text").toString().contains("Сохранять фильтры"));
        snapshot("discussion-chat");
        click("chat-task");
        QTRY_VERIFY(item("board-check-3") && item("board-check-3")->isEnabled());
        QTRY_VERIFY(item("task-route-preview") && item("task-route-preview")->isVisible());
        click("task-route-preview");
        QTRY_VERIFY(!itemBounds("route-launch").isEmpty());
        snapshot("discussion-launch");
        click("route-cancel");
        QTRY_VERIFY(!itemBounds("board-discuss").isEmpty());
        window->resize(390, 844);
        QTRY_VERIFY(!itemBounds("board-discuss").isEmpty());
        QTRY_VERIFY(!itemBounds("task-route-preview").isEmpty());
        QVERIFY(!itemBounds("board-discuss").intersects(itemBounds("task-route-preview")));
        snapshot("discussion-phone");
    }

    void launch() {
        QQmlApplicationEngine engine;
        start(engine);
        preview();
        click("route-stage-gate_accept");
        snapshot("route-preview");
        click("section-back");
        QTRY_VERIFY(!itemBounds("task-route-preview").isEmpty());
        click("task-route-preview");
        QTRY_VERIFY(!itemBounds("route-launch").isEmpty());
        click("route-show-preview");
        QTRY_VERIFY(!itemBounds("route-prepare").isEmpty());
        choose("route-project", Qt::Key_End);
        QTRY_COMPARE(item("route-project")->property("value").toString(), "studio");
        QTRY_VERIFY(item("route-prepare") && item("route-prepare")->isEnabled());
        click("route-prepare");
        QTRY_VERIFY(item("route-launch"));
        QVERIFY(!item("route-launch")->isEnabled());
        click("route-check-self");
        QTRY_VERIFY(item("route-launch")->isEnabled());
        snapshot("route-manual");
        QVERIFY(item("route-criteria"));
        auto *criteria = item("route-criteria");
        criteria->setProperty("text", QString(2001, 'a'));
        QTRY_VERIFY(!item("route-launch")->isEnabled());
        criteria->setProperty("text", QString("a\n").repeated(100));
        QTRY_VERIFY(!item("route-launch")->isEnabled());
        criteria->setProperty("text", QString("a\n").repeated(99));
        QTRY_VERIFY(item("route-launch")->isEnabled());
        click("route-cancel");
        choose("route-project", Qt::Key_Home);
        QTRY_COMPARE(item("route-project")->property("value").toString(), "atlas");
        QTRY_VERIFY(item("route-prepare") && item("route-prepare")->isEnabled());
        click("route-prepare");
        QTRY_VERIFY(item("route-launch") && item("route-launch")->isEnabled());
        click("route-remember");
        snapshot("route-launch");
        click("route-launch");
        QTRY_VERIFY(!itemBounds("pipeline-detail").isEmpty());
        QTRY_VERIFY(item("pipeline-step-gate_accept"));
        snapshot("route-pipeline");
    }
};

QTEST_MAIN(RoutesTest)
#include "routesTest.moc"
