#include "windowTest.h"

#include <QBuffer>
#include <QImageReader>
#include <QInputMethodEvent>
#include <QJSValue>
#include <QSignalSpy>

class ProjectsTest final : public WindowTest {
    Q_OBJECT

    QObject *session() {
        return window->property("projectSession").value<QObject *>();
    }

    /**
     * Новое окно использует отдельный профиль. Порт передаёт только
     * интеграционный тест с собственным временным сервером и ключом.
     */
    void start(QQmlApplicationEngine &engine, int port = 0, const QString &language = "ru") {
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, port, language, false, port == 0);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        if (port) {
            QTRY_VERIFY(root->property("workspace").value<QObject *>());
            root = root->property("workspace").value<QObject *>();
        }
        window = qobject_cast<QQuickWindow *>(root);
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(item("rail-projects"));
        click("rail-projects");
        QTRY_VERIFY(item("projects-page"));
        QTRY_VERIFY(item("section-row-0"));
        QTRY_VERIFY(session()->property("ready").toBool());
    }

    /**
     * Ввод проходит через метод ввода Qt, чтобы проверить транслитерацию
     * и обработчики пользовательских изменений, а не только привязки text.
     */
    void input(const QString &name, const QString &value) {
        click(name);
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QInputMethodEvent event;
        event.setCommitString(value);
        QVERIFY(window->activeFocusItem());
        QCoreApplication::sendEvent(window->activeFocusItem(), &event);
        QTRY_COMPARE(item(name)->property("text").toString(), value);
    }

    /**
     * Ввод проходит через обе стадии подтверждения. Ждём окончания действия
     * на сервере до переключения группы и проверяем первичный ответ модуля.
     */
    void changeSetting(const QString &itemName, const QString &before, const QString &after) {
        click(itemName);
        QTRY_VERIFY(item("project-value-0"));
        QTRY_COMPARE(item("project-value-0")->property("text").toString(), before);
        input("project-value-0", after);
        click("project-config-apply");
        click("project-config-apply");
        QTRY_VERIFY_WITH_TIMEOUT(!session()->property("writing").toBool(), 20000);
        QCOMPARE(session()->property("failure").toString(), "");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    /**
     * Временный сервер держит четыре дерева одного репозитория и намеренно
     * изменяет паспорт между чтением и первой записью. Повтор возможен только
     * после сверки. Все последующие записи затрагивают лишь эту фикстуру.
     */
    void localRegistry(int port) {
        QQmlApplicationEngine engine;
        start(engine, port);
        QTRY_COMPARE(session()->property("selected").toString(), "atlas");
        QTRY_VERIFY(item("project-copy-client") && item("project-copy-api"));
        QTRY_COMPARE(item("project-copy-client")->property("branch").toString(), "main");
        QTRY_COMPARE(item("project-copy-api")->property("branch").toString(), "feature/catalog");
        QTRY_VERIFY(item("project-copy-api")->property("known").toBool());
        snapshot("projects-local");
        click("project-changed");
        QTRY_COMPARE(item("project-copies")->property("count").toInt(), 2);
        click("project-changed");
        auto *events = session()->property("events").value<QObject *>();
        QVERIFY(events);
        QSignalSpy opened(events, SIGNAL(compose(QVariant)));

        click("project-copy-api");
        click("project-action-chat");
        QTRY_COMPARE(opened.size(), 1);
        const auto source = opened.front().front();
        const auto fields = source.canConvert<QJSValue>()
            ? source.value<QJSValue>().toVariant().toMap() : source.toMap();

        QCOMPARE(fields.value("project").toString(), "atlas");
        QCOMPARE(fields.value("repo").toString(), "api");
        QVERIFY(!fields.contains("worktree"));
        // Формы создания больше нет: без доступной модели разговор не создаётся,
        // но выбор проекта и репозитория уже передан в штатный сценарий.
        QVERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(session()->property("selected").toString(), "atlas");

        click("project-copy-api");
        click("project-action-changes");
        QTRY_VERIFY(item("editor-page") && item("editor-page")->isVisible());
        auto *editor = item("editor-page")->property("session").value<QObject *>();
        QVERIFY(editor);
        QTRY_VERIFY(editor->property("root").toString().endsWith("/api tree"));
        click("rail-projects");
        QTRY_VERIFY(session()->property("ready").toBool());
        click("project-tab-1");
        input("project-title", "Atlas Client");
        click("project-save");
        QTRY_COMPARE(session()->property("failure").toString(), "projectConflict");
        QCOMPARE(item("project-title")->property("text").toString(), "Atlas Client");
        snapshot("projects-conflict");
        click("project-revert");
        click("project-confirm");
        QTRY_VERIFY(item("project-title") && item("project-title")->property("text") == "Updated");
        input("project-title", "Atlas Client");
        click("project-save");
        QTRY_VERIFY(!session()->property("dirty").toBool());
        click("project-tab-0");
        click("project-add-copy");
        input("project-dir", qEnvironmentVariable("GRIGDESK_QT_TEST_FOLDER"));
        QTRY_COMPARE(item("project-key")->property("text").toString(), "docs");
        click("project-check-path");
        QTRY_VERIFY(item("project-check-path")->isEnabled());
        click("project-apply-copy");
        click("project-save");
        QTRY_VERIFY(!session()->property("dirty").toBool());
        QTRY_VERIFY(item("project-copy-docs"));
        click("project-tab-2");
        QTRY_VERIFY(item("project-link-github"));
        QVERIFY(!item("project-lifecycle")->isEnabled());
        snapshot("projects-blocked");
        click("project-tab-3");
        changeSetting("project-config-1", "high", "medium");
        click("project-factory-tab-1");
        changeSetting("project-config-0", "codex", "kimi");
        click("project-factory-tab-2");
        changeSetting("project-config-0", "Atlas", "Mobile");

        click("project-new");
        input("project-title", "Temporary");
        click("project-save");
        QTRY_VERIFY(!session()->property("dirty").toBool());
        click("project-tab-2");
        QTRY_VERIFY(item("project-lifecycle") && item("project-lifecycle")->isEnabled());
        click("project-lifecycle");
        click("project-confirm");
        QTRY_VERIFY(session()->property("archive").toBool());
        click("project-chat");
        click("project-confirm");
        QTRY_VERIFY(!session()->property("archive").toBool());
        click("project-tab-2");
        QTRY_VERIFY(item("project-lifecycle") && item("project-lifecycle")->isEnabled());
        click("project-lifecycle");
        click("project-confirm");
        QTRY_VERIFY(session()->property("archive").toBool());
        click("project-tab-2");
        QTRY_VERIFY(item("project-lifecycle") && item("project-lifecycle")->isEnabled());
        click("project-lifecycle");
        click("project-confirm");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 0);
    }

private slots:
    /**
     * Вторую строку регистрирует только тест с отдельным портом и каталогом.
     * Обычный CTest использует встроенные проекты без сетевых обращений.
     */
    void navigation_data() {
        QTest::addColumn<int>("port");
        QTest::newRow("demo") << 0;
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_PROJECTS_PORT");
        if (port > 0 && qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")
                && qEnvironmentVariableIsSet("GRIGDESK_QT_TEST_FOLDER")) {
            QTest::newRow("server") << port;
        }
    }

    /**
     * Фильтры ищут и по путям, и по веткам. Передача папки в чат
     * открывает форму без отправки, в редактор — именно её Git.
     */
    void navigation() {
        QFETCH(int, port);
        if (port) {
            localRegistry(port);
            return;
        }

        QQmlApplicationEngine engine;
        start(engine);
        QTRY_VERIFY(item("project-copy-mobile") && item("project-copy-api"));
        QTRY_VERIFY(item("project-changed")->isVisible());
        snapshot("projects-desktop");
        input("project-search", "/north/");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("section-row-0");
        QTRY_VERIFY(item("project-copy-catalog"));
        item("project-search")->setProperty("text", "");
        click("section-row-0");
        QTRY_VERIFY(item("project-copy-mobile"));
        input("project-copy-search", "api");
        QTRY_COMPARE(item("project-copies")->property("count").toInt(), 1);
        input("project-copy-search", "feature/discount");
        QTRY_COMPARE(item("project-copies")->property("count").toInt(), 2);
        click("project-changed");
        click("project-copy-api");
        const auto previousChat = window->property("chatId");
        click("project-action-chat");
        QTRY_VERIFY(window->property("chatId") != previousChat);
        QTRY_VERIFY(window->property("ready").toBool());
        const auto created = window->property("selected").toMap()
            .value("workdir").toMap();
        QCOMPARE(created.value("projectId").toString(), "atlas");
        QCOMPARE(created.value("repoKey").toString(), "api");
        QVERIFY(!created.contains("worktreePath"));
        QVERIFY(!window->property("dialogOpen").toBool());
        click("rail-projects");
        QTRY_VERIFY(session()->property("ready").toBool());
        click("project-copy-api");
        click("project-action-changes");
        QTRY_VERIFY(item("editor-page") && item("editor-page")->isVisible());
        auto *editor = item("editor-page")->property("session").value<QObject *>();
        QVERIFY(editor);
        QTRY_COMPARE(editor->property("root").toString(), "/demo/atlas/api");
        QTRY_COMPARE(item("editor-page")->property("panel").toString(), "git");
    }

    /**
     * Находясь в редакторе меняем файл. Переход через паспорт в другую
     * копию должен спросить подтверждение, а отмена — сохранить редакцию.
     */
    void unsavedEditor() {
        QQmlApplicationEngine engine;
        start(engine);
        click("project-editor");
        const auto file = "editor-input-app/Pricing/Discount.php";
        QTRY_VERIFY(item(file));
        item(file)->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_X);
        QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
        click("rail-projects");
        QTRY_VERIFY(session()->property("ready").toBool());
        click("project-editor");
        QTRY_VERIFY(item("editor-page")->isVisible());
        QVERIFY(!window->property("dialogOpen").toBool());
        click("rail-projects");
        QTRY_VERIFY(session()->property("ready").toBool());
        click("project-edit-api");
        click("editor-cancel");
        QVERIFY(item("editor-page")->property("dirty").toBool());
        auto *editor = item("editor-page")->property("session").value<QObject *>();
        QVERIFY(editor);
        QCOMPARE(editor->property("root").toString(), "/demo/atlas/mobile");
        click("rail-projects");
        QTRY_VERIFY(session()->property("ready").toBool());
        click("project-edit-api");
        click("editor-confirm");
        QTRY_COMPARE(editor->property("root").toString(), "/demo/atlas/api");
    }

    /**
     * Несколько веток и длинные пути в одном проекте проверяют сортировку
     * списка независимо от порядка полей паспорта. Файлы на диске не нужны.
     */
    void manyCopies() {
        QQmlApplicationEngine engine;
        start(engine);
        auto *state = session();
        auto rows = state->property("projects").value<QJSValue>().toVariant().toList();
        const QStringList keys{
            "desktop", "docs", "server", "engine", "web", "plugin-metrics",
            "db-mysql", "routes", "terminal", "tools", "client"
        };
        QVariantList repos;
        QVariantList statuses;

        for (const auto &key : keys) {
            const QString dir = "/demo/grigdesk/" + key;
            const auto branch = key == "client" ? "dev" : key == "web" ? "feature/projects" : "main";
            const int count = key == "web" ? 9 : key == "server" ? 3 : 0;

            repos.append(QVariantMap{
                {"key", key},
                {"dir", dir},
                {"exists", true}
            });
            statuses.append(QVariantMap{
                {"key", key},
                {"dir", dir},
                {"state", "git"},
                {"branch", branch},
                {"files", count},
                {"fresh", key == "web" ? count : 0}
            });
        }

        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(64, 64).save(&png, "PNG"));

        const QVariantMap entry{
            {"id", "grigdesk"},
            {"title", "GrigDesk"},
            {"description", "Qt · API"},
            {"revision", 2},
            {"tags", QStringList{"qt", "api"}},
            {"icon", "data:image/png;base64," + QString::fromLatin1(png.data().toBase64())},
            {"profile", QVariantMap{{"present", false}}},
            {"repos", repos},
            {"defaultRepoKey", "client"}
        };

        QVERIFY(!rows.isEmpty());
        rows.prepend(entry);
        QVERIFY(state->setProperty("projects", rows));
        QVERIFY(state->setProperty("selected", "grigdesk"));
        QVERIFY(QMetaObject::invokeMethod(state, "reset", Q_ARG(QVariant, entry),
                                           Q_ARG(QVariant, false), Q_ARG(QVariant, false)));
        QVERIFY(state->setProperty("statuses", statuses));
        QTRY_COMPARE(item("project-copies")->property("count").toInt(), 11);
        QTRY_VERIFY(item("project-icon")->property("hasImage").toBool());
        QTRY_VERIFY(item("project-copy-client") && item("project-copy-web") && item("project-copy-tools"));
        QTRY_VERIFY(item("project-copy-client")->y() < item("project-copy-web")->y());
        QCOMPARE(item("project-copy-server")->property("status").toString(), "3 файла");
        QCOMPARE(item("project-copy-web")->property("status").toString(), "9 новых");
        snapshot("projects-overview");

        click("project-changed");
        QTRY_COMPARE(item("project-copies")->property("count").toInt(), 2);
        input("project-copy-search", "feature/");
        QTRY_COMPARE(item("project-copies")->property("count").toInt(), 1);
        click("project-copy-web");
        click("project-action-primary");
        QTRY_VERIFY(state->property("dirty").toBool());
        auto *form = state->property("form").value<QObject *>();

        QVERIFY(form);
        QCOMPARE(form->property("primary").toString(), "web");
        const auto saved = form->property("repos").value<QJSValue>().toVariant().toList();

        QCOMPARE(saved.size(), 11);
        QCOMPARE(saved.front().toMap().value("key").toString(), "desktop");
    }

    /**
     * Граница списка запоминается при выгрузке раздела. При увеличении
     * масштаба вкладки и действия должны остаться в пределах самого окна.
     */
    void layout() {
        QQmlApplicationEngine engine;
        start(engine);
        auto *page = item("projects-page");
        const int initial = page->property("sidebar").toInt();

        drag("project-divider", 65);
        QTRY_VERIFY(page->property("sidebar").toInt() > initial);
        const int adjusted = page->property("sidebar").toInt();

        click("rail-chats");
        click("rail-projects");
        QTRY_VERIFY(item("projects-page"));
        QTRY_COMPARE(item("projects-page")->property("sidebar").toInt(), adjusted);
        QTRY_VERIFY(!itemBounds("project-tab-3").isEmpty() && item("project-copy-api"));

        const auto first = itemBounds("project-tab-0");
        const auto last = itemBounds("project-tab-3");

        QVERIFY(!first.isEmpty() && !last.isEmpty());
        QCOMPARE(itemBounds("project-new").center().y(), itemBounds("project-chat").center().y());
        QCOMPARE(itemBounds("project-search").center().y(), first.center().y());
        click("project-tab-1");
        QTRY_COMPARE(session()->property("tab").toInt(), 1);
        QTRY_VERIFY(item("project-title") && item("project-title")->isVisible());
        QCOMPARE(itemBounds("project-tab-0"), first);
        QCOMPARE(itemBounds("project-tab-3"), last);
        click("project-tab-0");

        click("settings");
        click("settingsTab-2");
        choose("pref-language", Qt::Key_Down);
        click("settingsTab-0");
        click("theme-1");
        click("density-0");
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "en");
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
        QTRY_COMPARE(window->property("prefs").toMap().value("density").toInt(), 0);
        QTRY_VERIFY(item("project-copy-api"));
        snapshot("projects-light");

        click("settings");
        click("settingsTab-1");
        choose("pref-scale", Qt::Key_End);
        click("applySettings");
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
        QTRY_VERIFY(item("project-copy-api") && item("project-copy-api")->isVisible());
        QTRY_COMPARE(itemBounds("project-search").center().y(), itemBounds("project-tab-0").center().y());

        const QStringList controls{
            "project-tab-0", "project-tab-3", "project-chat", "project-add-copy", "project-copy-api"
        };

        for (const auto &name : controls) {
            auto *control = item(name);
            QVERIFY2(control && control->isVisible(), qPrintable(name));
            const auto rect = control->mapRectToScene(control->boundingRect());

            QVERIFY2(rect.left() >= 0 && rect.right() <= window->width(), qPrintable(name));
            QVERIFY2(rect.top() >= 0 && rect.bottom() <= window->height(), qPrintable(name));
        }

        snapshot("projects-scale");
        click("project-copy-api");
        QTRY_VERIFY(item("project-action-edit"));
        click("project-action-edit");
        QTRY_COMPARE(item("project-key")->property("text").toString(), "api");
        input("project-key", "temporary");
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Backspace);
        click("project-dir");
        QTRY_COMPARE(item("project-key")->property("text").toString(), "api");
    }

    /**
     * На узком экране список и карточка сменяют друг друга. Проверяем
     * выход из нижней панели, возврат к списку и отдельный раздел архива.
     */
    void narrow() {
        QQmlApplicationEngine engine;
        start(engine);
        window->resize(390, 844);
        QTRY_VERIFY(item("section-list")->isVisible());
        snapshot("projects-list-phone");
        click("section-row-0");
        QTRY_VERIFY(item("project-copy-mobile") && item("project-copy-mobile")->isVisible());
        snapshot("projects-phone");
        click("project-copy-mobile");
        QTRY_VERIFY(item("project-action-chat"));
        QVERIFY(!item("project-action-edit")->isVisible());
        snapshot("projects-actions-phone");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("project-back");
        click("project-archive");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("section-row-0");
        QTRY_VERIFY(item("project-chat")->isVisible());
        QVERIFY(!item("project-editor")->isVisible());
        click("project-tab-2");
        QTRY_VERIFY(item("project-lifecycle") && item("project-lifecycle")->isEnabled());
        snapshot("projects-archive-phone");
        window->resize(320, 570);
        snapshot("projects-small");
    }

    /**
     * Несохранённая правка переживает уход в другой раздел. Переключение
     * карточки и смена подключения не должны выбрасывать текст без решения.
     */
    void draft() {
        QQmlApplicationEngine engine;
        start(engine);
        click("project-tab-1");
        QTRY_VERIFY(item("project-title"));
        snapshot("projects-passport");
        input("project-title", "Atlas Plus");
        QTRY_VERIFY(window->property("switchingBlocked").toBool());
        click("rail-chats");
        click("rail-projects");
        QTRY_VERIFY(item("project-title"));
        QCOMPARE(item("project-title")->property("text").toString(), "Atlas Plus");
        click("section-row-1");
        click("project-cancel");
        QCOMPARE(item("project-title")->property("text").toString(), "Atlas Plus");
        click("project-revert");
        click("project-confirm");
        QTRY_VERIFY(item("project-title") && item("project-title")->property("text") == "Atlas");
        QTRY_VERIFY(!window->property("switchingBlocked").toBool());
        click("project-tab-2");
        QTRY_VERIFY(item("project-link-routes"));
        snapshot("projects-links");
        click("project-tab-3");
        QTRY_VERIFY(item("project-config-0"));
        snapshot("projects-factory");
        click("project-config-0");
        QTRY_VERIFY(item("project-config-cancel"));
        snapshot("projects-model");
        click("project-config-cancel");
        click("project-factory-tab-2");
        click("project-config-0");
        input("project-value-0", "Mobile");
        click("project-config-apply");
        snapshot("projects-confirm");
        click("project-config-apply");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("project-config-0");
        QTRY_COMPARE(item("project-value-0")->property("text").toString(), "Mobile");
        click("project-config-cancel");
    }

    /**
     * Создаём проект только в памяти. Сохраняем новую папку, проверяем
     * архив и восстановление, затем удаляем только тестовую регистрацию.
     */
    void lifecycle() {
        QQmlApplicationEngine engine;
        start(engine, 0, "en");
        click("project-new");
        input("project-title", "Клиент 2026");
        QTRY_COMPARE(item("project-id")->property("text").toString(), "klient-2026");
        input("project-tags", "qt, demo");
        click("project-passport-add");
        input("project-dir", "/demo/web");
        QTRY_COMPARE(item("project-key")->property("text").toString(), "web");
        snapshot("projects-folder");
        click("project-apply-copy");
        click("project-save");
        QTRY_VERIFY(item("project-copy-web"));
        QTRY_VERIFY(!session()->property("dirty").toBool());
        QCOMPARE(session()->property("selected").toString(), "klient-2026");
        click("project-add-copy");
        input("project-dir", "/demo/another/web");
        QTRY_COMPARE(item("project-key")->property("text").toString(), "web-2");
        click("project-apply-copy");
        click("project-copy-web-2");
        click("project-action-primary");
        click("project-save");
        QTRY_VERIFY(!session()->property("dirty").toBool());
        const auto earlierChat = window->property("chatId");
        click("project-chat");
        QTRY_VERIFY(window->property("chatId") != earlierChat);
        QTRY_VERIFY(window->property("ready").toBool());
        const auto chatWorkdir = window->property("selected").toMap()
            .value("workdir").toMap();
        QCOMPARE(chatWorkdir.value("projectId").toString(), "klient-2026");
        QCOMPARE(chatWorkdir.value("repoKey").toString(), "web-2");
        QVERIFY(!window->property("dialogOpen").toBool());
        click("rail-projects");
        QTRY_COMPARE(session()->property("selected").toString(), "klient-2026");
        QTRY_VERIFY(session()->property("ready").toBool());
        for (int step = 0; step < 2; ++step) {
            click("project-tab-2");
            QTRY_VERIFY(item("project-lifecycle") && item("project-lifecycle")->isEnabled());
            click("project-lifecycle");
            click("project-confirm");
            QTRY_VERIFY(session()->property("archive").toBool());
            if (!step) {
                click("project-chat");
                click("project-confirm");
                QTRY_VERIFY(!session()->property("archive").toBool());
            }
        }
        click("project-tab-2");
        QTRY_VERIFY(item("project-lifecycle") && item("project-lifecycle")->isEnabled());
        click("project-lifecycle");
        click("project-confirm");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
    }

    /**
     * Импорт иконки принимает локальный файл, а в паспорт отдаёт только PNG.
     * Путь или сетевой адрес нельзя использовать напрямую как источник Image.
     */
    void icon() {
        PageReader reader(0, this);
        const auto formats = QImageReader::supportedImageFormats();

        QVERIFY(reader.projectIconFilter().contains("*.png"));
        QCOMPARE(reader.projectIconFilter().contains("*.jpg"), formats.contains("jpeg"));
        QCOMPARE(reader.projectIconFilter().contains("*.webp"), formats.contains("webp"));
        QVERIFY(!reader.projectIconFilter().contains("svg"));
        QVERIFY(reader.projectIcon(QUrl("file:relative.png")).isEmpty());
        QVERIFY(reader.projectIcon(QUrl("https://example.test/image.png")).isEmpty());
        QVERIFY(reader.projectIcon(QUrl("file://remote/share/icon.png")).isEmpty());
        const auto path = QDir(config.path()).filePath("icon.png");
        QVERIFY(QImage(":/icon.png").scaled(180, 90).save(path, "PNG"));
        const auto data = reader.projectIcon(QUrl::fromLocalFile(path));
        QVERIFY(data.startsWith("data:image/png;base64,"));
        const auto decoded = QByteArray::fromBase64(data.section(',', 1).toLatin1());
        QCOMPARE(QImage::fromData(decoded).size(), QSize(64, 32));

        QImage strip(4096, 1, QImage::Format_RGB32);
        strip.fill(Qt::red);
        QVERIFY(strip.save(path, "PNG"));
        const auto thin = reader.projectIcon(QUrl::fromLocalFile(path));
        const auto bytes = QByteArray::fromBase64(thin.section(',', 1).toLatin1());

        QCOMPARE(QImage::fromData(bytes).size(), QSize(64, 1));
        QVERIFY(strip.scaled(4097, 1).save(path, "PNG"));
        QVERIFY(reader.projectIcon(QUrl::fromLocalFile(path)).isEmpty());

        QFile oversized(path);
        QVERIFY(oversized.open(QIODevice::WriteOnly));
        QVERIFY(oversized.resize(5 * 1024 * 1024 + 1));
        oversized.close();
        QVERIFY(reader.projectIcon(QUrl::fromLocalFile(path)).isEmpty());
    }
};

QTEST_MAIN(ProjectsTest)
#include "projectsTest.moc"
