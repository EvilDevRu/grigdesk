#include "windowTest.h"
#include "terminal/terminalView.h"

#include <QClipboard>

class DockerTest final : public WindowTest {
    Q_OBJECT

    /**
     * Проверка всегда работает с автономным движком. Открываем плагин
     * через реестр, не подставляя свойства напрямую в тестируемую панель.
     */
    void openDocker(QQmlApplicationEngine &engine, const QString &language = "ru") {
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, 0, language, true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        window->resize(1440, 900);
        click("rail-docker");
        QTRY_VERIFY(item("docker-panel"));
        QTRY_VERIFY(item("docker-panel")->property("ready").toBool());
        QTRY_VERIFY(item("docker-row-atlas-api"));
    }

    /**
     * Сквозная проверка с временной оконной сессией. Реальные Fastify и
     * нормализаторы работают поверх изолированного примера Docker Engine.
     */
    void serverJournal(int port) {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, port, "en", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("localMode").toBool());
        QTRY_VERIFY(item("rail-docker"));
        window->resize(1440, 900);
        click("rail-docker");
        QTRY_VERIFY(item("docker-row-qt-fixture-api"));
        click("dock-expand");
        click("docker-row-qt-fixture-api");
        QTRY_VERIFY(item("docker-log-list"));
        QTRY_COMPARE(item("docker-log-list")->property("count").toInt(), 2);
        click("docker-line-1");
        QTRY_COMPARE(item("docker-marked")->property("text").toString(), "No sample for this line");
        click("docker-line-2");
        QTRY_VERIFY(item("docker-marked")->property("text").toString().contains("25 %"));
        QVERIFY(item("docker-marked")->property("text").toString().contains("12 MB"));
        snapshot("docker-fastify");
        click("docker-tab-inspect");
        QTRY_VERIFY(item("docker-facts"));
        QTRY_VERIFY(item("docker-facts")->property("count").toInt() >= 5);
        click("docker-tab-terminal");
        QTRY_VERIFY(item("docker-terminal"));
        auto *screen = qobject_cast<TerminalView *>(item("docker-terminal"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(screen->findNext("fixture-ready"));
        auto *panel = item("docker-panel");
        QVERIFY(panel);
        QCOMPARE(panel->property("selectedId").toString(), QString(64, 'a'));
        click("docker-project-fixture");
        click("docker-action-stop");
        click("docker-confirm");
        QTRY_VERIFY(item("docker-confirm-rows") && item("docker-confirm-rows")->isVisible());
        QTRY_COMPARE(item("docker-confirm-rows")->property("count").toInt(), 1);
        click("docker-cancel");
        QTRY_COMPARE(item("docker-primary")->property("symbol").toString(), "play");
        QTRY_COMPARE(screen->phase(), "idle");
        click("docker-category-images");
        QTRY_VERIFY(item("docker-resources"));
        QTRY_COMPARE(item("docker-resources")->property("count").toInt(), 2);
        click("docker-resource-1");
        click("docker-resource-remove");
        click("docker-confirm");
        QTRY_VERIFY(window->property("switchingBlocked").toBool());
        click("dock-close");
        QTRY_VERIFY(!item("docker-panel"));
        click("rail-docker");
        QTRY_VERIFY(item("docker-panel"));
        QTRY_VERIFY(!window->property("switchingBlocked").toBool());
        QTRY_VERIFY(item("docker-resources"));
        QTRY_COMPARE_WITH_TIMEOUT(item("docker-resources")->property("count").toInt(), 1, 1500);
        QTRY_VERIFY(item("docker-resources")->isVisible());
        if (!item("docker-category-cleanup")) {
            click("dock-expand");
        }
        click("docker-category-cleanup");
        QTRY_VERIFY(item("docker-clean") && item("docker-clean")->isVisible());
        QVERIFY(!item("docker-prune-volumes")->isEnabled());
        click("docker-prune-images");
        click("docker-prune-buildCache");
        click("docker-clean");
        QTRY_VERIFY(item("docker-confirm") && item("docker-confirm")->isVisible());
        click("docker-confirm");
        auto *writer = window->property("dockerWriter").value<QObject *>();
        QVERIFY(writer);
        QTRY_VERIFY(writer->property("partial").toBool());
        QTRY_VERIFY(item("docker-confirm-rows") && item("docker-confirm-rows")->isVisible());
        QTRY_COMPARE(item("docker-confirm-rows")->property("count").toInt(), 2);
        snapshot("docker-partial");
        click("docker-cancel");
        click("dock-close");
    }

private slots:
    /**
     * Без явной фикстуры работаем только в памяти. Порт тестового сервера
     * живёт в отдельном дочернем процессе, ключ окна создаёт сама фикстура.
     */
    void journal_data() {
        QTest::addColumn<int>("port");
        QTest::newRow("demo") << 0;
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_DOCKER_PORT");
        if (port > 0 && qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")) {
            QTest::newRow("fixture") << port;
        }
    }

    /**
     * Выбираем запись журнала и сверяем оба измерения одного среза.
     * Пауза и поиск не должны открыть журнал другого контейнера.
     */
    void journal() {
        QFETCH(int, port);
        if (port) {
            serverJournal(port);
            return;
        }

        QQmlApplicationEngine engine;
        openDocker(engine);
        QVERIFY(item("docker-panel"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 15);
        click("docker-group-north");
        click("docker-group-monitoring");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 9);
        snapshot("docker-dock", "toolPanel");
        item("dock-search")->setProperty("text", "north");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 4);
        item("dock-search")->setProperty("text", "");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 9);
        click("dock-expand");
        click("docker-group-north");
        click("docker-port-atlas-api");
        QCOMPARE(QGuiApplication::clipboard()->text(), "8080");
        QVERIFY(!item("docker-detail"));
        click("docker-row-atlas-api");
        QTRY_VERIFY(item("docker-detail"));
        QTRY_VERIFY(item("docker-panel")->property("split").toBool());
        QTRY_VERIFY(item("docker-log-list"));
        QTRY_COMPARE(item("docker-log-list")->property("count").toInt(), 20);
        QTRY_VERIFY(item("docker-line-9") && item("docker-line-9")->isVisible());
        click("docker-line-9");
        QTRY_VERIFY(item("docker-marked")->property("text").toString().contains("43 %"));
        QVERIFY(item("docker-marked")->property("text").toString().contains("243 МБ"));
        snapshot("docker-wide");
        click("docker-log-pause");
        QVERIFY(item("docker-logs")->property("paused").toBool());
        item("docker-log-search")->setProperty("text", "slow");
        QTRY_COMPARE(item("docker-log-list")->property("count").toInt(), 1);
        click("docker-log-copy");
        const auto text = QGuiApplication::clipboard()->text();
        QVERIFY(text.contains("WARN Slow query") && !text.contains("INFO"));
        click("docker-log-pause");
        click("docker-row-atlas-web");
        QTRY_COMPARE(item("docker-title")->property("text").toString(), "atlas-web");
        QTRY_COMPARE(item("docker-log-list")->property("count").toInt(), 0);
        item("docker-log-search")->setProperty("text", "");
        QTRY_COMPARE(item("docker-log-list")->property("count").toInt(), 2);
        click("docker-tab-inspect");
        QTRY_VERIFY(item("docker-facts"));
        QTRY_VERIFY(item("docker-facts")->property("count").toInt() > 5);
        snapshot("docker-inspect");
        click("docker-close-detail");
        QTRY_VERIFY(!item("docker-detail"));
    }

    /**
     * Фильтр оставляет один контейнер, но действие над Compose всё равно
     * относится к шести. Отмена сохраняет и состояние, и видимую выборку.
     */
    void compose() {
        QQmlApplicationEngine engine;
        openDocker(engine);
        QVERIFY(item("docker-panel"));
        window->resize(390, 844);
        QTRY_VERIFY(!item("leftRail")->isVisible());
        snapshot("docker-phone-list");
        click("docker-row-atlas-api");
        QTRY_VERIFY(item("docker-log-list"));
        QTRY_COMPARE(item("docker-log-list")->property("count").toInt(), 20);
        click("docker-log-follow");
        auto *log = item("docker-log-list");
        QVERIFY(QMetaObject::invokeMethod(log, "positionViewAtIndex", Q_ARG(int, 8), Q_ARG(int, 1)));
        QTRY_VERIFY(item("docker-line-9") && item("docker-line-9")->isVisible());
        click("docker-line-9");
        QTRY_VERIFY(item("docker-marked")->property("text").toString().contains("43 %"));
        snapshot("docker-phone-detail");
        click("docker-back");
        item("dock-search")->setProperty("text", "8080");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        click("docker-project-atlas");
        click("docker-action-stop");
        QTRY_VERIFY(item("docker-confirm-rows"));
        QTRY_COMPARE(item("docker-confirm-rows")->property("count").toInt(), 8);
        snapshot("docker-phone-confirm");
        click("docker-cancel");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(item("dock-search")->property("text").toString(), "8080");
        click("docker-row-atlas-api");
        QTRY_VERIFY(item("docker-stop") && item("docker-stop")->isVisible());
        window->resize(320, 568);
        snapshot("docker-small");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("dock-list")->isVisible());
    }

    /**
     * Вкладка терминала создаёт новое присоединение только по нажатию.
     * Команду из буфера можно отклонить, ввод передаём только в пример.
     */
    void terminal() {
        QQmlApplicationEngine engine;
        openDocker(engine, "en");
        QVERIFY(item("docker-panel"));
        click("dock-expand");
        click("docker-row-atlas-api");
        click("docker-tab-terminal");
        QTRY_VERIFY(item("docker-terminal"));
        auto *screen = qobject_cast<TerminalView *>(item("docker-terminal"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(screen->findNext("atlas-api"));
        screen->clearSelection();
        screen->forceActiveFocus();
        QGuiApplication::clipboard()->setText("whoami");
        QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(item("docker-insert") && item("docker-insert")->isEnabled());
        snapshot("docker-paste");
        click("docker-insert");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(screen->findNext("whoami"));
        snapshot("docker-terminal");
        click("docker-tab-logs");
        QTRY_VERIFY(!item("docker-terminal"));
        click("docker-row-atlas-mailpit");
        click("docker-tab-terminal");
        QTRY_VERIFY(item("docker-terminal"));
        QCOMPARE(item("docker-terminal")->property("phase").toString(), "idle");
    }

    /**
     * Отделение в Linux переносит тот же объект панели. Остановка,
     * запуск и отмена подтверждения относятся к одному выбранному ID.
     */
    void lifecycle() {
        QQmlApplicationEngine engine;
        openDocker(engine);
        auto *panel = item("docker-panel");
        QVERIFY(panel);
        item("dock-search")->setProperty("text", "8080");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        click("docker-row-atlas-api");
        click("dock-detach");
        auto *main = window;
        QTRY_VERIFY(panel->window() != main);
        auto *other = panel->window();
        QVERIFY(other && QTest::qWaitForWindowExposed(other));
        activate(other);
        QCOMPARE(item("docker-panel"), panel);
        QTRY_VERIFY(item("docker-title"));
        snapshot("docker-detached");
        click("docker-stop");
        QTRY_VERIFY(item("docker-confirm") && item("docker-confirm")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!main->property("dialogOpen").toBool());
        QVERIFY(item("docker-stop")->isVisible());
        click("docker-stop");
        click("docker-confirm");
        QTRY_VERIFY(!item("docker-stop")->isVisible());
        QTRY_VERIFY(item("docker-logs")->property("ended").toBool());
        QTRY_VERIFY(item("docker-primary")->isEnabled());
        QCOMPARE(item("docker-primary")->property("symbol").toString(), "play");
        click("docker-primary");
        click("docker-confirm");
        QTRY_VERIFY(item("docker-stop")->isVisible());
        QTRY_VERIFY(!item("docker-logs")->property("ended").toBool());
        QTRY_COMPARE(item("docker-log-list")->property("count").toInt(), 20);
        click("docker-back");
        click("dock-detach");
        activate(main);
        QTRY_COMPARE(item("docker-panel"), panel);
        QCOMPARE(item("dock-search")->property("text").toString(), "8080");
        click("dock-close");
        click("rail-docker");
        QTRY_VERIFY(item("dock-search"));
        QCOMPARE(item("dock-search")->property("text").toString(), "8080");
    }

    /**
     * Другие инвентарные вкладки читаются из общего обзора. Расчёт места
     * запускается отдельно и не выбирает цели удаления за человека.
     */
    void resources() {
        QQmlApplicationEngine engine;
        openDocker(engine);
        QVERIFY(item("docker-panel"));
        click("dock-expand");
        QTRY_VERIFY(item("docker-category-images"));

        const auto search = itemBounds("dock-search");

        QVERIFY(!search.isEmpty());
        click("docker-category-images");
        QTRY_VERIFY(item("docker-resources"));
        QTRY_COMPARE(item("docker-resources")->property("count").toInt(), 28);
        QTRY_COMPARE(itemBounds("docker-resource-search").topLeft(), search.topLeft());
        QCOMPARE(itemBounds("docker-resource-search").height(), search.height());
        click("docker-resource-0");
        QTRY_VERIFY(item("docker-resource-remove")->isVisible());
        QVERIFY(!item("docker-resource-remove")->isEnabled());
        click("docker-resource-back");
        click("docker-category-volumes");
        QTRY_COMPARE(item("docker-resources")->property("count").toInt(), 8);
        QTRY_COMPARE(itemBounds("docker-resource-search").topLeft(), search.topLeft());
        click("docker-category-networks");
        QTRY_COMPARE(item("docker-resources")->property("count").toInt(), 6);
        QTRY_COMPARE(itemBounds("docker-resource-search").topLeft(), search.topLeft());
        click("docker-category-cleanup");
        QTRY_VERIFY(item("docker-clean") && item("docker-clean")->isVisible());
        QVERIFY(!item("docker-clean")->isEnabled());
        QVERIFY(!item("docker-prune-volumes")->isEnabled());
        click("docker-prune-images");
        click("docker-prune-buildCache");
        QTRY_VERIFY(item("docker-clean")->isEnabled());
        snapshot("docker-cleanup");
        click("docker-clean");
        QTRY_VERIFY(item("docker-confirm-rows"));
        QCOMPARE(item("docker-confirm-rows")->property("count").toInt(), 2);
        click("docker-confirm");
        QTRY_VERIFY(item("docker-confirm-rows") && item("docker-confirm-rows")->isVisible());
        QTRY_VERIFY(!item("docker-confirm")->isVisible());
        snapshot("docker-report");
        click("docker-cancel");
        click("docker-category-images");
        QTRY_VERIFY(item("docker-resources"));
        QTRY_COMPARE(item("docker-resources")->property("count").toInt(), 26);
    }
};

QTEST_MAIN(DockerTest)
#include "dockerTest.moc"
