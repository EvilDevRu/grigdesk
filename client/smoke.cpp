#include "windowTest.h"
#include "terminal/terminalScreen.h"
#include "terminal/terminalView.h"
#include "connection_fixture.h"

#include <QBuffer>
#include <QClipboard>
#include <QCryptographicHash>

class ChatTest final : public WindowTest {
    Q_OBJECT

    /**
     * Скрипты временного профиля создают только запись реестра и тестовый журнал.
     * При смене задания его новый вывод должен заменить предыдущий на экране.
     */
    void sandboxService(int port) {
        QQmlApplicationEngine engine;
        loadClient(engine, port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 900);
        QTRY_VERIFY(item("rail-sandboxes") && item("rail-sandboxes")->isEnabled());
        click("rail-sandboxes");
        QTRY_VERIFY(item("sandbox-new") && item("sandbox-new")->isEnabled());
        click("sandbox-new");
        click("sandbox-confirm");
        QTRY_VERIFY_WITH_TIMEOUT(item("sandbox-row-900"), 10000);
        QTRY_VERIFY_WITH_TIMEOUT(item("sandbox-action-check") && item("sandbox-action-check")->isEnabled(),
                                 10000);
        click("sandbox-copy-api");
        QCOMPARE(QGuiApplication::clipboard()->text(), "http://sandbox.example:8092");
        click("sandbox-action-check");
        QTRY_VERIFY(item("sandbox-argument-n"));
        item("sandbox-argument-n")->setProperty("text", "77");
        click("sandbox-confirm");
        QTRY_VERIFY_WITH_TIMEOUT(item("sandbox-log-output")
            && item("sandbox-log-output")->property("text").toString().contains("verified 77"), 10000);
        QTRY_VERIFY_WITH_TIMEOUT(item("sandbox-removal")->isEnabled(), 10000);
        snapshot("sandbox-local");
        click("sandbox-removal");
        click("sandbox-keep");
        click("sandbox-confirm");
        QTRY_VERIFY_WITH_TIMEOUT(item("sandbox-log-output")
            && item("sandbox-log-output")->property("text").toString().contains("mode keep"), 10000);
        QTRY_VERIFY_WITH_TIMEOUT(!item("operation-sandboxes"), 10000);
        QVERIFY(!item("sandbox-removal")->isVisible());
    }

    /**
     * Проверяем обе ступени подтверждения режима. Форма для ручного
     * открытия доступна только при включённом сервере и выбранном чате.
     */
    void browserControls(const QString &url) {
        QTRY_VERIFY(item("browserEnable")->isVisible());
        QTRY_VERIFY(item("browserEnable")->isEnabled());
        click("browserEnable");
        QTRY_VERIFY(item("browserConfirm")->isVisible());
        snapshot("browser-start");
        click("browserEnable");
        QVERIFY(!item("browserConfirm")->isVisible());
        QVERIFY(!item("browserPrepare")->isVisible());
        click("browserEnable");
        click("browserConfirm");
        QTRY_VERIFY(item("browserPrepare")->isVisible());
        QTRY_VERIFY(item("browserPrepare")->isEnabled());
        click("browserPrepare");
        QTRY_VERIFY(item("browserAddress")->isVisible());
        item("browserAddress")->setProperty("text", url);
        QTRY_VERIFY(item("browserOpen")->isEnabled());
        click("browserOpen");
        QTRY_VERIFY(item("browserInput")->isVisible());
        QTRY_VERIFY(item("browserCanvas")->property("enabled").toBool());
        snapshot("browser-prepared");
        drag("dockDivider", 232);
        QTRY_VERIFY(item("browserOrigin")->isVisible());
        QVERIFY(item("browserOrigin")->property("text").toString().contains(QUrl(url).authority()));
        snapshot("browser-narrow");
        click("browserEnable");
        QTRY_VERIFY(item("browserConfirm")->isVisible());
        click("browserConfirm");
        QTRY_VERIFY(!item("browserPrepare")->isVisible());
        QTRY_VERIFY(!item("browserFrame")->isVisible());
    }

    /**
     * Проверяем окно запуска отдельно от рабочего. Нулевой порт при обычном
     * входе не должен загружать демонстрационные разговоры.
     */
    void startup(QQmlApplicationEngine &engine) {
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, 0, "ru", true);
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        window = root->property("landing").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QVERIFY(!root->property("workspace").value<QObject *>());
    }

private slots:
    /**
     * Нет регистрации сервера. Привязка требует явного чтения буфера,
     * затем подтверждения адреса. Отмена не открывает сетевую сессию.
     */
    void clientOnly() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QQmlApplicationEngine engine;
        startup(engine);
        QTRY_VERIFY(item("pastePairing") && item("pastePairing")->isVisible());
        QVERIFY(!item("list"));
        snapshot("client-only");
        QGuiApplication::clipboard()->setText("invalid");
        click("pastePairing");
        QTRY_VERIFY(item("pairProblem")->isVisible());
        window->resize(320, 400);
        snapshot("pair-invalid");

        QGuiApplication::clipboard()->setText("GRIGDESK:PAIR:1:ATAAAAQBED5QAAICAMCAKBQHBAEQUCYMBUHA6EARCI"
            "JRIFIWC4MBSGQ3DQOR4HYAAEBAGBAFAYDQQCIKBMGA2DQPCAIREEYUCULBO");
        QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier);
        QTRY_VERIFY(item("confirmPairing")->isVisible());
        QCOMPARE(item("pairAddress")->property("text").toString(), "192.0.2.1:8443");
        window->resize(540, 360);
        snapshot("pair-confirm");
        click("cancelPairing");
        QTRY_VERIFY(item("pastePairing")->isVisible());
        QVERIFY(!item("pairAddress")->isVisible());
    }

    /**
     * Повреждённая установка требует исправления или явного выбора другой
     * машины. Повтор заново читает описание и не подставляет демо.
     */
    void failedInstallation() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        ConnectionFixture fixture;
        fixture.install(true);
        QQmlApplicationEngine engine;
        startup(engine);
        QTRY_VERIFY(item("retryConnection") && item("retryConnection")->isVisible());
        QVERIFY(!item("pastePairing")->isVisible());
        snapshot("launch-error");
        click("retryConnection");
        QTRY_VERIFY(item("retryConnection")->isVisible());
        click("otherComputer");
        QTRY_VERIFY(item("pastePairing")->isVisible());
        click("cancelPairing");
        QTRY_VERIFY(item("retryConnection")->isVisible());
        QCOMPARE(fixture.launches(), 0);
    }

    /**
     * У работающего сервера уже есть слушатель. Успешный вход использует
     * ровно его, не создавая ребёнка и не показывая ручной выбор.
     */
    void runningInstallation() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true);
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QCOMPARE(window->property("port").toInt(), fixture.port);
        QTRY_VERIFY(item("card-0"));
        QCOMPARE(fixture.launches(), 0);
        QTRY_VERIFY(item("resourceCpu") && item("resourceCpu")->property("text").toString() == "42%");
        QTRY_COMPARE(item("taskTimers")->property("reference").toString(), "#73");
        window->resize(390, 700);
        QTRY_VERIFY(item("connectionStatus") && item("connectionStatus")->isVisible());
        click("connectionStatus");
        QTRY_VERIFY(item("computer-1") && item("computer-1")->isVisible());
        QCOMPARE(item("computer-1")->property("text").toString(), "This computer");
        const auto bounds = item("computer-1")->mapRectToScene(item("computer-1")->boundingRect());
        QVERIFY(bounds.left() >= 0 && bounds.right() <= window->width());
        snapshot("connection-narrow");
        click("addComputer");
        QTRY_VERIFY(item("pastePairing")->isVisible());
        snapshot("add-computer");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    /**
     * Остановленная установка переходит от заставки к рабочей области.
     * Порт скрыт до запроса сведений. Потеря связи сохраняет ввод и выбор.
     */
    void automaticConnection() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        QQmlApplicationEngine engine;
        startup(engine);
        auto *root = engine.rootObjects().first();
        auto *splash = window;
        QTRY_COMPARE(fixture.launches(), 1);
        QTRY_VERIFY(item("splash")->isVisible());
        QVERIFY(!item("pastePairing")->isVisible());
        QTest::qWait(840);
        snapshot("local-launch");
        fixture.listen();
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QVERIFY(!splash->isVisible());
        QCOMPARE(window->property("port").toInt(), fixture.port);
        QCOMPARE(item("connectionStatus")->property("text").toString(), "Этот компьютер");
        QTRY_VERIFY(item("card-0"));
        click("card-0");
        QTRY_VERIFY(window->property("ready").toBool());
        item("input")->setProperty("text", "Проверить первый запуск");
        QTRY_VERIFY(item("send")->isEnabled());
        click("connectionStatus");
        QTRY_VERIFY(item("computer-1") && item("computer-1")->isVisible());
        QVERIFY(item("computer-1")->property("selected").toBool());
        QVERIFY(!item("connectionAddress")->isVisible());
        snapshot("connection-menu");
        click("connectionInfo");
        QVERIFY(item("connectionAddress")->isVisible());
        QCOMPARE(item("connectionAddress")->property("text").toString(),
                 "127.0.0.1:" + QString::number(fixture.port));
        click("addComputer");
        QTRY_VERIFY(item("pastePairing")->isVisible());
        click("cancelPairing");
        click("reconnect");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(item("input")->property("text").toString(), "Проверить первый запуск");
        fixture.disconnect();
        QTRY_VERIFY_WITH_TIMEOUT(!window->property("connected").toBool(), 8500);
        QVERIFY(!item("send")->isEnabled());
        QVERIFY(!item("timer-toggle")->isEnabled());
        snapshot("connection-lost");
        fixture.listen();
        QTRY_VERIFY_WITH_TIMEOUT(window->property("connected").toBool(), 8500);
        QTRY_VERIFY(item("send")->isEnabled());
        QTRY_VERIFY(item("timer-toggle")->isEnabled());
        QCOMPARE(item("taskTimers")->property("reference").toString(), "#73");
        QCOMPARE(item("input")->property("text").toString(), "Проверить первый запуск");
        QCOMPARE(window->property("chatId").toString(), "release");
        QCOMPARE(fixture.launches(), 1);
    }

    /**
     * Принудительный язык должен иметь приоритет над сохранённым профилем.
     * Загрузка окна с таким параметром не меняет язык будущих запусков.
     */
    void startupLanguage() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        QTRY_VERIFY(root->property("ready").toBool());
        QCOMPARE(root->property("language").toString(), "en");
        QCOMPARE(root->property("localMode").toBool(), false);
    }

    /**
     * Картинки и HTML из истории не должны превратить открытие чата в чтение
     * файла или сетевого адреса, в том числе при форматировании Markdown.
     */
    void markdown() {
        PageReader reader(0, this);
        const auto html = reader.markdown("**ok** ![hint](file:///missing) <img src='http://invalid'>", 15);
        QVERIFY(!html.contains("<img", Qt::CaseInsensitive));
        QVERIFY(html.contains("hint"));
        QVERIFY(!reader.openWebLink("https://example.test/"));

        PageReader local(1, this);
        QVERIFY(!local.openWebLink("file:///missing"));
        QVERIFY(!local.openWebLink("javascript:void(0)"));
        QVERIFY(!local.openWebLink("https://user@example.test/"));
        QVERIFY(!local.openWebLink("http:///page"));
    }

    /**
     * Каталог может обновиться уже после появления строк чата. Подставляем
     * встроенный знак только первому проекту и проверяем возврат к букве.
     */
    void projectIcons() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        const auto avatarVisible = [this](const QString &name, bool withImage) {
            auto *tile = item(name);
            return tile && tile->isVisible() && tile->property("hasImage").toBool() == withImage;
        };
        QTRY_VERIFY(avatarVisible("railAvatar-atlas", false));
        QTRY_VERIFY(item("chatProvider-0"));
        QTRY_VERIFY(item("chatProject-0"));
        QTRY_COMPARE(item("chatProject-0")->property("text").toString(), "Atlas");

        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initial = catalog->property("projects");
        auto projects = initial.value<QJSValue>().toVariant().toList();
        QVERIFY(!projects.isEmpty());
        auto atlas = projects.first().toMap();
        QCOMPARE(atlas.value("id").toString(), "atlas");
        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(64, 64).save(&png, "PNG"));
        atlas["icon"] = "data:image/png;base64," + QString::fromLatin1(png.data().toBase64());
        atlas["title"] = "Atlas Mobile";
        projects[0] = atlas;
        QVERIFY(catalog->setProperty("projects", projects));

        QTRY_VERIFY(avatarVisible("railAvatar-atlas", true));
        QTRY_COMPARE(item("chatProject-0")->property("text").toString(), "Atlas Mobile");
        QCOMPARE(item("chatProvider-0")->property("provider").toString(), "Codex");
        snapshot("project-icons");
        click("rail-editor");
        QTRY_VERIFY(avatarVisible("editor-project-icon", true));
        click("rail-projects");
        QTRY_VERIFY(avatarVisible("section-rowAvatar-0", true));
        click("section-row-0");
        QTRY_VERIFY(avatarVisible("railAvatar-atlas", true));
        QTRY_VERIFY(item("railAvatar-atlas")->property("selected").toBool());
        QTRY_VERIFY(item("chatProject-0") && !item("chatProject-0")->isVisible());
        QTRY_VERIFY(item("chatProvider-0") && item("chatProvider-0")->isVisible());
        QVERIFY(item("chatPreview-0"));
        QVERIFY(!item("chatPreview-0")->property("text").toString().startsWith("·"));
        snapshot("project-selected");

        QVERIFY(catalog->setProperty("projects", initial));
        QTRY_VERIFY(avatarVisible("railAvatar-atlas", false));
        click("railAvatar-atlas");
        QTRY_VERIFY(item("chatProject-0") && item("chatProject-0")->isVisible());
        QTRY_COMPARE(item("chatProject-0")->property("text").toString(), "Atlas");
    }

    /**
     * Первый чат в демо открыт и прочитан, второй ждёт чтения. У них разные
     * исполнители. Отключение превью сохраняет знак и выделение времени.
     */
    void chatRows() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("chatProvider-0") && item("chatProvider-1"));
        QCOMPARE(item("chatProvider-0")->property("provider").toString(), "Codex");
        QCOMPARE(item("chatProvider-1")->property("provider").toString(), "Claude");
        QVERIFY(item("chatStamp-0") && item("chatStamp-1"));
        QCOMPARE(item("chatStamp-0")->property("color").value<QColor>().alpha(), 0);
        QCOMPARE(item("chatStamp-1")->property("color").value<QColor>().alpha(), 255);
        QVERIFY(item("chatTitle-0") && item("chatTitle-1"));
        const auto read = item("chatTitle-0")->property("font").value<QFont>();
        const auto unread = item("chatTitle-1")->property("font").value<QFont>();
        QVERIFY(unread.weight() > read.weight());
        QVERIFY(item("chatProject-1") && item("chatProject-1")->isVisible());
        QCOMPARE(item("chatProject-1")->property("text").toString(), "North");
        const auto initial = item("chatStamp-1")->property("color").value<QColor>();
        click("settings");
        click("tint-1");
        click("applySettings");
        const auto accent = item("chatStamp-1")->property("color").value<QColor>();
        QVERIFY(accent != initial);
        snapshot("chat-rows");

        click("actions");
        click("menu-unread");
        QTRY_VERIFY(item("chatStamp-0") && item("chatStamp-0")->property("color").value<QColor>() == accent);
        QTRY_VERIFY(window->property("ready").toBool());
        click("actions");
        click("menu-unread");
        QTRY_VERIFY(item("chatStamp-0") && !item("chatStamp-0")->property("color").value<QColor>().alpha());
        QTRY_VERIFY(window->property("ready").toBool());

        click("settings");
        click("section-messages");
        click("pref-modelsInList");
        click("applySettings");
        QTRY_VERIFY(item("chatModel-1") && item("chatModel-1")->isVisible());
        QCOMPARE(item("chatModel-1")->property("text").toString(), "Sonnet 4.6");
        snapshot("chat-models");

        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initialProjects = catalog->property("projects");
        auto projects = initialProjects.value<QJSValue>().toVariant().toList();
        QVERIFY(!projects.isEmpty());
        auto project = projects.first().toMap();
        project["title"] = "Проект с длинным названием для проверки ширины строки";
        projects[0] = project;
        QVERIFY(catalog->setProperty("projects", projects));
        QTRY_VERIFY(item("chatProject-0")->property("truncated").toBool());
        QVERIFY(item("chatPreview-0")->width() > 0);
        QVERIFY(item("chatModel-0")->isVisible());
        QVERIFY(catalog->setProperty("projects", initialProjects));

        click("settings");
        click("section-messages");
        click("pref-preview");
        click("applySettings");
        QTRY_VERIFY(!item("chatProject-1")->isVisible());
        QVERIFY(!item("chatModel-1")->isVisible());
        QVERIFY(item("chatProvider-1")->isVisible());
        QCOMPARE(item("chatStamp-1")->property("color").value<QColor>().alpha(), 255);
        snapshot("chat-compact");
    }

    /**
     * Общая кнопка открывает кэш из Go и запрашивает первый замер только для Qwen.
     * Проверяем границы панели, сохранность чата и работу в узком окне с прокруткой.
     */
    void providerLimits() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("providerLimits") && item("providerLimits")->isVisible());
        const auto chat = window->property("chatId");

        window->resize(1060, 620);
        QTRY_VERIFY(!item("providerOverflow")->isVisible());
        click("providerLimits");
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        QTRY_VERIFY(item("usage-Qwen"));
        QVERIFY(item("usage-Codex") && item("usage-Claude"));
        QVERIFY(item("usage-Qwen")->property("missing").toBool());
        const auto original = item("usage-Codex")->property("status");
        snapshot("usage-wide");

        click("usageRefresh-Qwen");
        QTRY_VERIFY(!item("usage-Qwen")->property("missing").toBool());
        QCOMPARE(item("usage-Codex")->property("status"), original);
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(window->property("chatId"), chat);

        window->resize(320, 340);
        QTRY_COMPARE(item("mainBar")->width(), 320);
        QTRY_VERIFY(item("providerOverflow")->isVisible());
        click("providerLimits");
        QTRY_VERIFY(item("usage-Qwen"));
        QVERIFY(!item("usage-Qwen")->property("missing").toBool());
        auto *list = item("usageList");
        QTRY_VERIFY(list->property("contentHeight").toDouble() > list->height());
        QVERIFY(list->setProperty("contentY", list->property("contentHeight").toDouble() - list->height()));
        snapshot("usage-small");
        click("usageClose");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        window->resize(1180, 780);
        QTRY_COMPARE(item("mainBar")->width(), 1180);
        click("settings");
        choose("pref-language", Qt::Key_Down);
        choose("pref-theme", Qt::Key_Down);
        choose("pref-scale", Qt::Key_End);
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "en");
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
        click("providerLimits");
        QTRY_VERIFY(item("usage-Claude"));
        auto *panel = item("usagePanel");
        const auto rect = panel->mapRectToScene(panel->boundingRect());
        QVERIFY(rect.left() >= 0 && rect.right() <= window->width());
        QVERIFY(rect.top() > 0 && rect.bottom() <= window->height());
        snapshot("usage-light");
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, QPoint(24, 120));
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(window->property("chatId"), chat);
    }

    /**
     * Проверяем доступность всех восьми захватов и крайние размеры с открытой перепиской.
     * Пустое место между кнопками должно работать так же, как системный заголовок.
     */
    void windowChrome() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QVERIFY(window->flags().testFlag(Qt::FramelessWindowHint));
        const int edges[] = {
            Qt::LeftEdge, Qt::TopEdge, Qt::RightEdge, Qt::BottomEdge,
            Qt::TopEdge | Qt::LeftEdge, Qt::TopEdge | Qt::RightEdge,
            Qt::BottomEdge | Qt::LeftEdge, Qt::BottomEdge | Qt::RightEdge
        };
        for (const int edge : edges) {
            const auto name = QStringLiteral("windowEdge-%1").arg(edge);
            QTRY_VERIFY(item(name) && item(name)->isVisible());
            QVERIFY(item(name)->width() > 0 && item(name)->height() > 0);
        }

        const auto initial = window->size();
        const auto chat = window->property("chatId");
        const QPoint title(380, 20);
        QTest::mouseDClick(window, Qt::LeftButton, Qt::NoModifier, title);
        QTRY_COMPARE(window->visibility(), QWindow::Maximized);
        QTRY_VERIFY(!item(QStringLiteral("windowEdge-%1").arg(Qt::RightEdge)));
        QCOMPARE(item("windowMaximize")->property("symbol").toString(), "restore");
        click("windowMaximize");
        QTRY_COMPARE(window->visibility(), QWindow::Windowed);
        QTRY_COMPARE(window->size(), initial);

        click("windowMinimize");
        QTRY_COMPARE(window->visibility(), QWindow::Minimized);
        window->showNormal();
        QVERIFY(QTest::qWaitForWindowExposed(window));
        for (const int width : {320, 390, 540, 630, 900, 1360}) {
            window->resize(width, 630);
            QTRY_VERIFY(item("mainBar")->isVisible());
            QTRY_COMPARE(item("mainBar")->width(), width);
            auto *settings = item("settings");
            auto *controls = item("windowControls");
            QVERIFY(settings->isVisible() && controls->isVisible());
            const auto settingsEnd = settings->mapToScene({settings->width(), 0}).x();
            QVERIFY(settingsEnd <= controls->mapToScene({}).x());
            QVERIFY(controls->mapToScene({controls->width(), 0}).x() <= width);
            QCOMPARE(window->property("chatId"), chat);
        }
        click("windowClose");
        QTRY_VERIFY(!window->isVisible());
    }

    /**
     * Нажатие по самой шкале и по компактному значку должно открывать одну панель.
     * Закрытие не уводит из разговора и возвращает фокус в заголовок.
     */
    void resources() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        auto *button = item("resources");
        QVERIFY(button && item("resourceCpu") && item("resourceRam"));
        QTRY_COMPARE(item("resourceCpu")->property("text").toString(), "24%");
        QTRY_COMPARE(item("resourceRam")->property("text").toString(), "61%");
        QVERIFY(!button->property("compact").toBool());
        snapshot("resources", "mainBar");

        const auto chat = window->property("chatId");
        click("resources");
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        QTRY_VERIFY(item("detailMemory") && item("detailMemory")->isVisible());
        QCOMPARE(item("detailProcessor")->property("text").toString(), QStringLiteral("16 потоков · 54 °C"));
        QCOMPARE(item("detailMemory")->property("text").toString(), QStringLiteral("19,5 из 32 ГБ"));
        QCOMPARE(item("resourceAvailable")->property("reading").toString(), QStringLiteral("12,5 ГБ"));
        QCOMPARE(item("resourceSwap")->property("reading").toString(), QStringLiteral("0,6 из 8 ГБ"));
        snapshot("resources-open", "resourceContent");

        for (const int width : {900, 630, 390, 320}) {
            window->resize(width, 340);
            QTRY_COMPARE(item("mainBar")->width(), width);
            auto *panel = item("resourceContent");
            QVERIFY(panel && panel->isVisible());
            const auto rect = panel->mapRectToScene(panel->boundingRect());
            QVERIFY(rect.left() >= 0 && rect.right() <= width);
            QVERIFY(rect.top() > item("mainBar")->height() && rect.bottom() <= window->height());
            const auto right = button->mapToScene({button->width(), 0}).x();
            QVERIFY(right <= item("connectionStatus")->mapToScene({}).x());
            QTRY_VERIFY(!item("detailProcessor")->property("truncated").toBool());
            QTRY_VERIFY(!item("detailMemory")->property("truncated").toBool());
        }
        snapshot("resources-small");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(button->hasActiveFocus());
        QVERIFY(item("resourcePulse")->isVisible());
        QVERIFY(!item("resourceCpu")->isVisible());
        click("resources");
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        click("closeResources");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("resources");
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, QPoint(2, 200));
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(window->property("chatId"), chat);

        // При одновременной работе агента, БД и редактора панель не должна
        // забирать клики у настроек, сворачивания и закрытия окна.
        auto *jobs = window->property("operations").value<QObject *>();
        auto *nav = item("mainBar")->property("nav").value<QObject *>();
        QVariantList active;
        for (const auto *name : {"chat", "shield", "code"}) {
            active.append(QVariantMap{
                {"symbol", name},
                {"label", "Фоновая операция"},
                {"description", "Фоновая операция"}
            });
        }
        QVERIFY(nav && nav->setProperty("error", "offline"));
        QVERIFY(jobs && jobs->setProperty("active", active));
        QTRY_VERIFY(item("operation-code") && item("operation-code")->isVisible());
        for (const int width : {320, 390, 630, 860, 1100}) {
            window->resize(width, 420);
            QTRY_COMPARE(item("mainBar")->width(), width);
            auto *settings = item("settings");
            auto *controls = item("windowControls");
            QTRY_VERIFY(settings->mapToScene({settings->width(), 0}).x() <= controls->mapToScene({}).x());
            QVERIFY(button->width() >= 24);
        }
    }

    /**
     * Предпросмотр действует одновременно на оба окна. Отмена сохраняет прежний
     * вид, подтверждённая настройка остаётся при следующем запуске.
     */
    void windowFramePreference() {
        QTest::failOnWarning(QRegularExpression(".*"));
        {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "ru", false, true);
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            QTRY_VERIFY(window->property("ready").toBool());
            QTRY_VERIFY(item("rail-shelf"));
            click("rail-shelf");
            auto *panel = item("toolPanel");
            QVERIFY(panel && item("dock-search"));
            item("dock-search")->setProperty("text", "План");
            click("dock-detach");
            QTRY_VERIFY(panel->window() != window);
            auto *tool = panel->window();
            QVERIFY(tool && QTest::qWaitForWindowExposed(tool));
            QVERIFY(tool->flags().testFlag(Qt::FramelessWindowHint));
            auto *controls = findItem(tool->contentItem(), "windowControls");
            QVERIFY(controls && controls->isVisible());
            QVERIFY(!findItem(tool->contentItem(), "dock-close")->isVisible());
            auto *attach = findItem(tool->contentItem(), "dock-detach");
            QVERIFY(attach->mapToScene({attach->width(), 0}).x() < controls->mapToScene({}).x());

            auto *main = window;
            activate(main);
            click("settings");
            click("pref-systemFrame");
            QTRY_VERIFY(!window->flags().testFlag(Qt::FramelessWindowHint));
            QTRY_VERIFY(!tool->flags().testFlag(Qt::FramelessWindowHint));
            QVERIFY(!controls->isVisible() && !item("windowControls")->isVisible());
            QVERIFY(!item("windowDrag")->isVisible());
            QVERIFY(!window->property("prefs").toMap().value("systemFrame").toBool());
            QTest::keyClick(window, Qt::Key_Escape);
            QTRY_VERIFY(!window->property("dialogOpen").toBool());
            QTRY_VERIFY(window->flags().testFlag(Qt::FramelessWindowHint));
            QTRY_VERIFY(tool->flags().testFlag(Qt::FramelessWindowHint));
            QTRY_VERIFY(controls->isVisible());
            activate(tool);
            snapshot("tool-window");
            click("windowClose");
            QTRY_COMPARE(panel->window(), main);
            activate(main);
            QCOMPARE(item("dock-search")->property("text").toString(), "План");

            click("dock-detach");
            QTRY_COMPARE(panel->window(), tool);
            QVERIFY(QTest::qWaitForWindowExposed(tool));
            QVERIFY(tool->close());
            QTRY_COMPARE(panel->window(), window);
            QTRY_VERIFY(!tool->isVisible());
            activate(main);
            QCOMPARE(item("dock-search")->property("text").toString(), "План");
            click("settings");
            click("pref-systemFrame");
            click("applySettings");
            QTRY_VERIFY(!window->flags().testFlag(Qt::FramelessWindowHint));
        }
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QVERIFY(!window->flags().testFlag(Qt::FramelessWindowHint));
        QVERIFY(!item("windowControls")->isVisible());
        click("settings");
        QVERIFY(item("pref-systemFrame")->property("checked").toBool());
        click("resetSettings");
        click("applySettings");
        QTRY_VERIFY(window->flags().testFlag(Qt::FramelessWindowHint));
        QTRY_VERIFY(item("windowControls")->isVisible());
    }

    /**
     * Проходим путь от очереди к решению в изолированном примере.
     * Открытие графа, документа и отмена решения не меняют прогон.
     */
    void pipelineViews() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-pipeline");
        QTRY_VERIFY(item("section-list"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 7);
        QTRY_VERIFY(item("pipeline-preview-0"));
        QTRY_VERIFY(item("pipeline-action-approve") && item("pipeline-action-approve")->isEnabled());
        snapshot("pipeline");
        click("pipeline-returns");
        QVERIFY(!item("pipeline-returns")->property("selected").toBool());
        click("pipeline-returns");
        QVERIFY(item("pipeline-returns")->property("selected").toBool());
        click("pipeline-action-approve");
        QTRY_VERIFY(item("pipeline-confirm"));
        snapshot("pipeline-approve");
        click("pipeline-cancel");
        click("pipeline-action-reject");
        QTRY_VERIFY(item("pipeline-input") && item("pipeline-input")->isVisible());
        item("pipeline-input")->setProperty("text", QStringLiteral("Проверь возврат к списку."));
        snapshot("pipeline-reject");
        click("pipeline-cancel");
        click("pipeline-preview-0");
        QTRY_VERIFY(item("pipeline-lines"));
        QTRY_VERIFY(item("pipeline-lines")->property("count").toInt() > 0);
        snapshot("pipeline-changes");
        click("pipeline-tab-journal");
        QTRY_VERIFY(item("pipeline-journal"));
        snapshot("pipeline-journal");
        click("pipeline-step-plan");
        QTRY_VERIFY(item("pipeline-tab-runners"));
        click("pipeline-tab-runners");
        QTRY_VERIFY(item("pipeline-runners"));
        snapshot("pipeline-runner");
        click("pipeline-action-current");
        click("pipeline-expand");
        QTRY_VERIFY(item("pipeline-map-plan"));
        snapshot("pipeline-route");
        click("pipeline-map-close");
        click("section-row-2");
        QTRY_VERIFY(item("pipeline-action-apply"));
        snapshot("pipeline-stop");
        click("pipeline-tab-result");
        click("pipeline-action-goto");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QVERIFY(!item("pipeline-input")->isVisible());
        snapshot("pipeline-repeat");
        click("pipeline-cancel");
        click("pipeline-step-implement");
        click("pipeline-action-goto");
        QTRY_VERIFY(item("pipeline-input") && item("pipeline-input")->isVisible());
        click("pipeline-cancel");
        click("pipeline-action-current");
        click("pipeline-action-custom");
        QTRY_VERIFY(item("pipeline-input"));
        QVERIFY(!item("pipeline-confirm")->isEnabled());
        item("pipeline-input")->setProperty("text", QStringLiteral("Учти язык в настройках."));
        QTRY_VERIFY(item("pipeline-confirm")->isEnabled());
        snapshot("pipeline-custom");
        click("pipeline-cancel");

        window->resize(390, 844);
        QTRY_VERIFY(item("pipeline-back")->isVisible());
        snapshot("pipeline-phone-stop");
        click("pipeline-back");
        QTRY_VERIFY(!item("pipeline-detail"));
        snapshot("pipeline-phone-list");
        click("section-row-0");
        QTRY_VERIFY(item("pipeline-action-approve") && item("pipeline-action-approve")->isEnabled());
        QTRY_VERIFY(item("pipeline-check-tests") && item("pipeline-check-tests")->isVisible());
        snapshot("pipeline-phone");
        click("pipeline-tab-changes");
        QTRY_VERIFY(item("pipeline-file-0"));
        click("pipeline-file-0");
        QTRY_VERIFY(item("pipeline-lines") && item("pipeline-lines")->isVisible());
        snapshot("pipeline-phone-changes");
        click("pipeline-files-back");
        click("pipeline-tab-result");
        click("pipeline-stages");
        QTRY_VERIFY(item("pipeline-stage-list"));
        snapshot("pipeline-phone-route");
        click("pipeline-map-close");
        window->resize(320, 460);
        snapshot("pipeline-narrow");
        click("pipeline-action-reject");
        QTRY_VERIFY(item("pipeline-input") && item("pipeline-input")->isVisible());
        snapshot("pipeline-narrow-reject");
        click("pipeline-cancel");
        window->resize(1024, 768);
        snapshot("pipeline-tablet");
        window->resize(1440, 900);
        click("pipeline-filter-running");
        QTRY_VERIFY(item("pipeline-action-stop"));
        snapshot("pipeline-live");
        click("pipeline-filter-all");
        click("section-row-0");
        QTRY_VERIFY(item("pipeline-preview-0"));
        click("settings");
        choose("pref-language", Qt::Key_Down);
        choose("pref-theme", Qt::Key_Down);
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "en");
        snapshot("pipeline-light");
    }

    /**
     * Все записи ограничены демонстрационными задачами. После решения
     * у того же номера должны смениться действие и активный этап.
     */
    void pipelineDecisions() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-pipeline");
        QTRY_VERIFY(item("pipeline-search"));
        item("pipeline-search")->setProperty("text", "#24");
        QTRY_VERIFY(item("pipeline-step-gate_plan"));
        QTRY_VERIFY(item("pipeline-action-approve") && item("pipeline-action-approve")->isEnabled());
        snapshot("pipeline-plan");
        click("pipeline-action-approve");
        click("pipeline-confirm");
        QTRY_VERIFY(item("pipeline-action-stop") && item("pipeline-action-stop")->isEnabled());
        QTRY_VERIFY(item("pipeline-step-implement")->property("active").toBool());
        click("pipeline-action-stop");
        click("pipeline-confirm");
        QTRY_VERIFY(item("pipeline-action-resume") && item("pipeline-action-resume")->isEnabled());
        click("pipeline-action-resume");
        click("pipeline-confirm");
        QTRY_VERIFY(item("pipeline-action-stop") && item("pipeline-action-stop")->isEnabled());

        item("pipeline-search")->setProperty("text", "#36");
        QTRY_VERIFY(item("pipeline-action-apply") && item("pipeline-action-apply")->isEnabled());
        click("pipeline-action-apply");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        snapshot("pipeline-apply");
        click("pipeline-confirm");
        QTRY_VERIFY(item("pipeline-action-stop") && item("pipeline-action-stop")->isEnabled());
        QTRY_VERIFY(item("pipeline-step-implement")->property("active").toBool());
        QVERIFY(!item("pipeline-tab-arbiter"));
    }

    /**
     * Два ряда этапов приходят с настоящего HTTP-входа тестовой установки.
     * При смене визита через SSE уже открытая форма теряет право отправки.
     * Новое решение отправляет проверенный отчёт и отдельно обрабатывает
     * успешную запись при неудачном старте следующего этапа.
     */
    void pipelineRefresh() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        fixture.install();
        fixture.keepEvents = true;
        fixture.reads["/api/tasks"] = R"({
            "tasks": [{
                "task": "9007199254740993123",
                "title": "Проверка обновления маршрута",
                "profile": "sample",
                "attempt": "a_11111111111111111111111111111111",
                "stages": ["SCOUT", "PLAN", "GATE_ACCEPT"],
                "stageMap": {"GATE_ACCEPT": {"status": "waiting"}}
            }]
        })";

        const QByteArray base = "/api/tasks/9007199254740993123/";
        const QByteArray state = base + "mobile-state";
        fixture.reads[state] = R"({
            "running": false,
            "identity": {
                "profile": "sample",
                "attempt": "a_11111111111111111111111111111111",
                "sequence": 27,
                "headEventHash": "1111111111111111111111111111111111111111111111111111111111111111",
                "node": "gate_accept",
                "state": "paused",
                "orchPid": 0,
                "terminal": null,
                "stop": null
            }
        })";
        fixture.reads[base + "graph"] = R"({
            "task": "9007199254740993123",
            "profile": "sample",
            "route": "feature",
            "readOnly": false,
            "nodes": {
                "scout": ["agent", "Разведка"],
                "plan": ["agent", "План"],
                "gate_plan": ["human", "План принят"],
                "implement": ["agent", "Реализация"],
                "tests": ["code", "Проверки"],
                "review": ["agent", "Ревью"],
                "audit": ["agent", "Аудит"],
                "browser": ["agent", "В браузере"],
                "gate_accept": ["human", "Приёмка"],
                "ship": ["agent", "Публикация"]
            },
            "keys": {"gate_accept": "GATE_ACCEPT"},
            "progress": {"current": "gate_accept"},
            "pos": {
                "scout": [0,0], "plan": [1,0], "gate_plan": [2,0],
                "implement": [3,0], "tests": [4,0], "review": [5,0],
                "audit": [5,1], "browser": [4,1], "gate_accept": [3,1], "ship": [2,1]
            },
            "statuses": {
                "scout":"done", "plan":"done", "gate_plan":"done", "implement":"done",
                "tests":"done", "review":"done", "audit":"done", "browser":"done", "gate_accept":"wait"
            },
            "edges": [
                ["scout","plan","","plain","h"],
                ["plan","gate_plan","","plain","h"],
                ["gate_plan","implement","","plain","h"],
                ["implement","tests","","plain","h"],
                ["tests","review","","plain","h"],
                ["review","audit","","plain","v"],
                ["audit","browser","","plain","h"],
                ["browser","gate_accept","","plain","h"],
                ["gate_accept","ship","","plain","h"],
                ["review","implement","review","fail","arc_up"],
                ["browser","implement","fix","fail","arc_down"],
                ["gate_accept","browser","reject","fail","arc_down"]
            ],
            "loops": {"review":1, "browser":2}
        })";
        fixture.reads[base + "doc/report"] = R"({"text":"Проверки пройдены."})";
        fixture.reads[base + "doc/ship"] = R"({"text":"Публикация ещё не началась."})";
        fixture.reads[base + "diff"] = R"({"repos":[]})";

        int decisions = 0;
        fixture.post = [&](const QByteArray &path, const QJsonObject &body, QByteArray &response) {
            QCOMPARE(path, base + "gate/GATE_ACCEPT/approve");
            const auto current = QJsonDocument::fromJson(fixture.reads[state]).object();
            const auto identity = current.value("identity").toObject();
            QCOMPARE(identity.value("sequence").toInt(), 28);
            QCOMPARE(body["expectedMobile"].toObject(), identity);
            const auto basis = body["expectedBasis"].toObject();
            QCOMPARE(basis["name"].toString(), "report");
            const auto hash = QCryptographicHash::hash("\"Проверки пройдены.\"", QCryptographicHash::Sha256);
            QCOMPARE(basis["hash"].toString().toLatin1(), hash.toHex());
            QVERIFY(!body.contains("comment"));
            ++decisions;

            fixture.reads[state].replace("\"sequence\": 28", "\"sequence\": 29");
            fixture.reads[state].replace("\"node\": \"gate_accept\"", "\"node\": \"ship\"");
            fixture.reads[base + "graph"].replace("\"gate_accept\":\"wait\"", "\"gate_accept\":\"done\"");
            fixture.reads[base + "graph"].replace("\"current\": \"gate_accept\"", "\"current\": \"ship\"");
            fixture.reads["/api/tasks"].replace("\"status\": \"waiting\"", "\"status\": \"approved\"");
            response = R"({"ok":true,"key":"GATE_ACCEPT","value":"approved","resumed":false})";
        };
        fixture.listen();

        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(item("rail-pipeline") && item("rail-pipeline")->isEnabled());
        click("rail-pipeline");
        QTRY_VERIFY(item("pipeline-action-approve") && item("pipeline-action-approve")->isEnabled());
        snapshot("pipeline-long");
        click("pipeline-expand");
        QTRY_VERIFY(item("pipeline-map-audit"));
        snapshot("pipeline-long-map");
        click("pipeline-map-close");
        click("pipeline-action-reject");
        QTRY_VERIFY(item("pipeline-input") && item("pipeline-input")->isVisible());
        item("pipeline-input")->setProperty("text", QStringLiteral("Сохранить текст."));
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QTRY_VERIFY(fixture.events);
        fixture.reads[state].replace("\"sequence\": 27", "\"sequence\": 28");
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_VERIFY(!item("pipeline-confirm")->isEnabled());
        QCOMPARE(item("pipeline-input")->property("text").toString(), "Сохранить текст.");
        snapshot("pipeline-expired");
        click("pipeline-cancel");
        QCOMPARE(decisions, 0);
        QTRY_VERIFY(item("pipeline-action-approve") && item("pipeline-action-approve")->isEnabled());
        click("pipeline-action-approve");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        click("pipeline-confirm");
        QTRY_VERIFY(item("pipeline-action-resume") && item("pipeline-action-resume")->isEnabled());
        QCOMPARE(decisions, 1);
        QVERIFY(item("pipeline-step-ship")->property("active").toBool());
        QTRY_COMPARE(item("pipeline-report")->property("source").toString(), "Публикация ещё не началась.");
        snapshot("pipeline-saved");
    }

    /**
     * Оба представления должны показывать один набор задач. Совпадающие
     * номера различаются по источнику, карточка сохраняет контекст поиска.
     */
    void boardViews() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-board");
        QTRY_VERIFY(item("section-list"));
        const auto count = [this]() { return item("section-list")->property("count").toInt(); };
        QTRY_COMPARE(count(), 12);
        snapshot("tasks-list");
        click("section-row-0");
        QTRY_VERIFY(item("board-detail-title"));
        QTRY_VERIFY(item("board-check-1"));
        snapshot("tasks-detail");
        click("board-sources");
        QTRY_VERIFY(item("board-source-jira"));
        snapshot("tasks-sources");
        click("board-source-jira");
        QTRY_COMPARE(count(), 7);
        click("board-select-all");
        QTRY_COMPARE(count(), 12);
        click("board-close-sources");
        click("board-detail-close");
        QTRY_VERIFY(!item("board-detail"));
        click("board-kanban");
        QTRY_VERIFY(item("board-cards-doing"));
        QTRY_COMPARE(item("board-cards-doing")->property("count").toInt(), 3);
        snapshot("tasks-kanban");
        click("board-card-bitrix-1842");
        QTRY_VERIFY(item("board-detail-title"));
        QTRY_VERIFY(item("board-detail-title")->property("text").toString().contains("доставке"));
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("board-detail"));

        click("settings");
        choose("pref-scale", Qt::Key_Down);
        click("applySettings");
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.1);
        auto *columns = item("board-columns");
        QVERIFY(columns);
        const auto initialWidth = columns->width();
        window->resize(1200, 800);
        QTRY_VERIFY(columns->width() < initialWidth);
        QTRY_VERIFY(!columns->property("atXEnd").toBool());
        const auto wide = columns->width();
        const auto start = columns->mapToScene({wide * 0.8, columns->height() / 2}).toPoint();
        swipe(start, {qRound(-wide * 0.65), 0});
        QTRY_VERIFY(columns->property("atXEnd").toBool());
        QTRY_VERIFY(!columns->property("moving").toBool());
        click("board-card-bitrix-1790");
        QTRY_VERIFY(item("board-detail-title"));
        QTRY_VERIFY(columns->width() < wide);
        QTRY_VERIFY(columns->property("atXEnd").toBool());
        snapshot("tasks-kanban-done-detail");
        click("board-detail-close");
        QTRY_VERIFY(!item("board-detail"));
        QTRY_COMPARE(columns->width(), wide);
        QTRY_VERIFY(columns->property("atXEnd").toBool());
        QVERIFY(!columns->property("atXBeginning").toBool());
        snapshot("tasks-kanban-done");
        window->resize(1360, 900);
        click("settings");
        choose("pref-scale", Qt::Key_Up);
        click("applySettings");
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.0);

        click("board-list");
        QTest::keyClick(window, Qt::Key_F, Qt::ControlModifier);
        QTRY_VERIFY(item("section-search")->hasActiveFocus());
        item("section-search")->setProperty("text", "#1842");
        QTRY_COMPARE(count(), 2);
        click("board-role-review");
        QTRY_COMPARE(count(), 0);
        click("board-empty-action");
        QTRY_COMPARE(count(), 12);
        click("board-favorites");
        QTRY_COMPARE(count(), 3);
        click("board-favorites");
        click("board-fresh");
        QTRY_COMPARE(count(), 2);
        click("board-fresh");
        click("board-filters");
        snapshot("tasks-filters");
        click("board-toggle-overdue");
        QTRY_COMPARE(count(), 1);
        click("board-reset");
        click("board-close-filters");
        QTRY_COMPARE(count(), 12);
        QTest::keyClick(window, Qt::Key_F, Qt::ControlModifier);
        QTRY_VERIFY(item("section-search")->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_7);
        QTRY_COMPARE(item("section-search")->property("text").toString(), "7");
        click("board-filters");
        click("board-reset");
        click("board-close-filters");
        QTRY_COMPARE(item("section-search")->property("text").toString(), "");
        QTRY_COMPARE(count(), 12);
        click("board-new");
        QTRY_VERIFY(item("board-create-title"));
        snapshot("tasks-create");
        click("board-create-close");
        window->resize(392, 850);
        QTRY_VERIFY(!item("section-refresh")->isVisible());
        snapshot("tasks-phone");
        click("section-row-0");
        QTRY_VERIFY(item("board-check-2"));
        snapshot("tasks-phone-detail");
        click("board-back");
        click("board-kanban");
        click("board-lane-doing");
        QTRY_VERIFY(item("board-card-discript-1842"));
        snapshot("tasks-phone-kanban");
        swipe({330, 400}, {-255, 0});
        QTRY_VERIFY(item("board-lane-review")->property("selected").toBool());
        click("board-lane-doing");
        window->resize(320, 500);
        snapshot("tasks-narrow");
        click("board-list");
        click("board-sources");
        QTRY_VERIFY(item("board-close-sources"));
        click("board-close-sources");
        click("board-filters");
        QTRY_VERIFY(item("board-close-filters"));
        click("board-close-filters");
        window->resize(1050, 675);
        snapshot("tasks-medium");
        window->resize(980, 680);
        snapshot("tasks-tablet");
        window->resize(760, 540);
        snapshot("tasks-small-desktop");
        window->resize(1360, 900);
        click("settings");
        choose("pref-language", Qt::Key_Down);
        choose("pref-theme", Qt::Key_Down);
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "en");
        click("board-kanban");
        QTRY_VERIFY(item("board-cards-doing"));
        snapshot("tasks-light");
    }

    /**
     * Пауза и продолжение из чата не загружают доску. Второй таймер
     * запускаем у задачи в работе, чтобы сохранить колонки демонстрации.
     */
    void boardTimers() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1120, 690);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("timer-toggle") && item("timer-toggle")->isEnabled());
        QTRY_VERIFY(item("timer-elapsed")->isVisible());
        auto *strip = item("taskTimers");
        const auto chat = window->property("chatId");
        const auto draft = QStringLiteral("Сохранить текст при паузе");
        item("input")->setProperty("text", draft);
        QCOMPARE(strip->property("reference").toString(), "#1842");
        QVERIFY(strip->property("hint").toString().contains("Сохранять фильтры"));
        auto *toggle = item("timer-toggle");
        QTRY_COMPARE(toggle->property("symbol").toString(), "pause");
        QTRY_VERIFY(toggle->width() == toggle->height());
        const auto runningWidth = strip->width();
        const auto position = toggle->mapToScene(toggle->boundingRect().center()).toPoint();
        snapshot("timer-chat", "mainBar");

        click("timer-toggle");
        QTRY_VERIFY(strip->property("paused").toBool());
        QTRY_COMPARE(toggle->property("symbol").toString(), "play");
        QVERIFY(toggle->property("text").toString().isEmpty());
        QVERIFY(toggle->property("description").toString().contains("Продолжить"));
        QTRY_VERIFY(strip->width() < runningWidth);
        QTRY_COMPARE(toggle->mapToScene(toggle->boundingRect().center()).toPoint(), position);
        const auto pausedWidth = strip->width();
        snapshot("timer-paused", "mainBar");
        click("timer-toggle");
        QTRY_VERIFY(item("timer-elapsed")->isVisible());
        QCOMPARE(window->property("chatId"), chat);
        QCOMPARE(item("input")->property("text").toString(), draft);
        QVERIFY(!item("boardPage"));

        click("timer-open");
        QTRY_VERIFY(item("board-detail-title"));
        QTRY_VERIFY(item("board-detail-title")->property("text").toString().contains("Сохранять"));
        click("board-detail-close");
        item("section-search")->setProperty("text", "по артикулу");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("section-row-0");
        QTRY_VERIFY(item("board-timer") && item("board-timer")->isEnabled());
        click("board-timer");
        QTRY_COMPARE(strip->property("count").toInt(), 2);
        QTRY_VERIFY(item("timer-count") && item("timer-count")->isVisible());
        QCOMPARE(item("timer-count")->property("text").toString(), "2");
        QVERIFY(item("timer-open")->property("description").toString().contains("2 таймера"));
        QVERIFY(!toggle->isVisible());
        QTRY_VERIFY(strip->width() < pausedWidth);
        click("board-detail-close");
        item("section-search")->setProperty("text", "короткому коду");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("rail-chats");
        QTRY_VERIFY(!item("boardPage"));
        snapshot("timer-count", "mainBar");
        click("timer-open");
        QTRY_VERIFY(item("board-close-timers") && item("board-close-timers")->isVisible());
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 2);
        QTRY_VERIFY(item("board-pause-discript-1842") && item("board-pause-discript-1822"));
        snapshot("timers-list");
        window->resize(392, 740);
        QTRY_COMPARE(item("mainBar")->width(), 392);
        QTRY_VERIFY(item("timer-count")->isVisible());
        QTRY_VERIFY(item("board-pause-discript-1822") && item("board-pause-discript-1822")->isVisible());
        snapshot("timers-phone");
        window->resize(320, 568);
        QTRY_COMPARE(item("mainBar")->width(), 320);
        QTRY_VERIFY(item("providerLimits")->isVisible() && item("timer-open")->isVisible());
        QVERIFY(item("resources")->isVisible());
        const auto provider = item("providerLimits");
        const auto providerEnd = provider->mapToScene({provider->width(), 0}).x();
        QVERIFY(providerEnd <= strip->mapToScene({}).x());
        QVERIFY(strip->mapToScene({strip->width(), 0}).x() <= item("resources")->mapToScene({}).x());
        snapshot("timers-small");
        window->resize(1120, 690);
        click("board-kanban");
        QTRY_VERIFY(item("board-columns"));
        snapshot("timers-kanban");
        click("board-list");
        click("board-pause-discript-1822");
        QTRY_COMPARE(strip->property("count").toInt(), 1);
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        QVERIFY(strip->property("hint").toString().contains("Сохранять фильтры"));
        QVERIFY(!item("board-detail"));
        click("board-close-timers");
        QTRY_VERIFY(item("section-search")->isVisible());
        QCOMPARE(item("section-search")->property("text").toString(), "короткому коду");
        click("rail-chats");
        QTRY_VERIFY(!item("boardPage"));
        QCOMPARE(item("input")->property("text").toString(), draft);
        item("input")->setProperty("text", "");
    }

    /**
     * Реальные делегаты проверяют фильтрацию, узкий экран, копирование и переход
     * в конкретную рабочую копию. Данные и журнал принадлежат только примеру.
     */
    void sandboxNavigation() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-sandboxes");
        QTRY_VERIFY(item("sandbox-row-12") && item("sandbox-title"));
        QTRY_VERIFY(item("sandbox-log-output")->property("text").toString().contains("#12"));
        QTRY_VERIFY(item("sandbox-editor-1") && item("sandbox-editor-1")->isVisible());
        QVERIFY(!item("sandbox-removal")->isVisible());
        snapshot("sandbox-desktop");

        click("sandbox-copy-site");
        QCOMPARE(QGuiApplication::clipboard()->text(), "http://127.0.0.1:4303");
        click("sandbox-copy-path-1");
        QCOMPARE(QGuiApplication::clipboard()->text(), "/demo/atlas/api");
        click("sandbox-copy-task");
        QCOMPARE(QGuiApplication::clipboard()->text(), "12");
        click("sandbox-action-dataset");
        QTRY_VERIFY(item("sandbox-argument-project"));
        QVERIFY(!item("sandbox-confirm")->isEnabled());
        item("sandbox-argument-project")->setProperty("text", "01");
        QVERIFY(!item("sandbox-confirm")->isEnabled());
        item("sandbox-argument-project")->setProperty("text", "42");
        QTRY_VERIFY(item("sandbox-confirm")->isEnabled());
        snapshot("sandbox-run-form");
        click("sandbox-cancel");

        QTest::keyClick(window, Qt::Key_F, Qt::ControlModifier);
        QTRY_VERIFY(item("section-search")->hasActiveFocus());
        item("section-search")->setProperty("text", "/demo/harbor");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        QTRY_VERIFY(item("sandbox-log-output")->property("text").toString().contains("#24"));
        snapshot("sandbox-error");
        item("section-search")->setProperty("text", "no_such_stand");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 0);
        click("sandbox-empty-action");
        QTRY_VERIFY(item("sandbox-row-12"));

        window->resize(390, 844);
        QTRY_VERIFY(!item("sandboxesPage")->property("split").toBool());
        snapshot("sandbox-mobile");
        click("sandbox-row-12");
        QTRY_VERIFY(item("section-back")->isVisible());
        snapshot("sandbox-mobile-detail");
        click("section-back");
        window->resize(320, 568);
        click("sandbox-new");
        QTRY_VERIFY(item("sandbox-number") && item("sandbox-number")->isVisible());
        snapshot("sandbox-mobile-create");
        click("sandbox-cancel");
        window->resize(390, 844);
        click("sandbox-history");
        QTRY_VERIFY(item("sandbox-row-990002"));
        click("sandbox-row-990002");
        QTRY_VERIFY(item("sandbox-log-output")->property("text").toString().contains("#990002"));
        snapshot("sandbox-history");
        click("section-back");
        click("sandbox-history");
        window->resize(1360, 900);
        click("sandbox-row-12");
        click("sandbox-editor-1");
        QTRY_VERIFY(item("editor-page") && item("editor-page")->isVisible());
        click("editor-scope");
        QTRY_COMPARE(item("editor-root")->property("value").toString(), "/demo/atlas/api");
    }

    /**
     * Переход в другую рабочую копию не должен терять правку. Сначала
     * отменяем запрос, затем повторяем выбор и проверяем фактический путь.
     */
    void sandboxEditor() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-editor");
        const QString file = "editor-input-app/Pricing/Discount.php";
        QTRY_VERIFY(item(file) && item(file)->isVisible());
        item(file)->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_A);
        QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
        const auto text = item(file)->property("text");
        click("rail-sandboxes");
        QTRY_VERIFY(item("sandbox-editor-1"));
        click("sandbox-editor-1");
        QTRY_VERIFY(item("editor-cancel") && item("editor-cancel")->isVisible());
        click("editor-cancel");
        QVERIFY(item("editor-page")->property("dirty").toBool());
        QCOMPARE(item(file)->property("text"), text);
        click("rail-sandboxes");
        click("sandbox-editor-1");
        click("editor-confirm");
        QTRY_VERIFY(!item("editor-page")->property("dirty").toBool());
        click("editor-scope");
        QTRY_COMPARE(item("editor-root")->property("value").toString(), "/demo/atlas/api");
    }

    /**
     * Смена языка и темы в открытом разделе не сбрасывает номер стенда.
     * Узкая раскладка сохраняет возможность открыть и отменить подтверждение.
     */
    void sandboxAppearance() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-sandboxes");
        QTRY_VERIFY(item("sandbox-row-12"));
        click("sandbox-row-12");
        click("settings");
        choose("pref-language", Qt::Key_Down);
        choose("pref-theme", Qt::Key_Down);
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "en");
        QTRY_COMPARE(item("sandbox-new")->property("text").toString(), "Start sandbox");
        QTRY_VERIFY(item("sandbox-title")->property("text").toString().contains("#12"));
        snapshot("sandbox-light");
        window->resize(980, 650);
        snapshot("sandbox-tablet");
        window->resize(320, 568);
        QTRY_VERIFY(item("section-back")->isVisible());
        snapshot("sandbox-narrow");
        click("sandbox-new");
        QTRY_VERIFY(item("sandbox-confirm") && item("sandbox-confirm")->isEnabled());
        snapshot("sandbox-narrow-form");
        click("sandbox-cancel");
        click("section-back");
        QTRY_VERIFY(item("section-search")->isVisible());
    }

    /**
     * Вне интеграционного сценария окно открывает только автономный пример.
     * Адрес и ключ создаёт тест с отдельным профилем и короткой сессией.
     */
    void sandboxLifecycle_data() {
        QTest::addColumn<int>("port");
        QTest::newRow("demo") << 0;
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_SANDBOX_PORT");
        if (port > 0 && qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")) {
            QTest::newRow("service") << port;
        }
    }

    /**
     * Подъём сначала существует только в журнале. Его можно найти из шапки
     * после выгрузки страницы. Удаление требует нового явного подтверждения.
     */
    void sandboxLifecycle() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QFETCH(int, port);
        if (port) {
            sandboxService(port);
            return;
        }
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-sandboxes");
        QTRY_VERIFY(item("sandbox-new") && item("sandbox-new")->isEnabled());
        click("sandbox-new");
        QTRY_VERIFY(item("sandbox-number"));
        item("sandbox-number")->setProperty("text", "012");
        QVERIFY(!item("sandbox-confirm")->isEnabled());
        item("sandbox-number")->setProperty("text", "12");
        QVERIFY(!item("sandbox-confirm")->isEnabled());
        item("sandbox-number")->setProperty("text", "9223372036854775808");
        QTRY_VERIFY(item("sandbox-confirm")->isEnabled());
        snapshot("sandbox-create");
        click("sandbox-confirm");
        QTRY_VERIFY(item("operation-sandboxes") && item("sandbox-progress")->isVisible());
        QTRY_VERIFY(item("sandbox-row-9223372036854775808"));
        snapshot("sandbox-starting");
        click("rail-chats");
        QTRY_VERIFY(!item("sandboxesPage"));
        QVERIFY(window->property("switchingBlocked").toBool());
        click("operation-sandboxes");
        QTRY_VERIFY(item("sandbox-title"));
        QTRY_VERIFY(item("sandbox-title")->property("text").toString().contains("9223372036854775808"));
        QTRY_VERIFY_WITH_TIMEOUT(!item("operation-sandboxes"), 12000);
        QTRY_VERIFY(item("sandbox-removal")->isVisible());
        QVERIFY(!window->property("switchingBlocked").toBool());
        click("sandbox-removal");
        click("sandbox-force");
        QTRY_VERIFY(item("sandbox-confirm") && item("sandbox-confirm")->isEnabled());
        snapshot("sandbox-remove");
        click("sandbox-cancel");
        QVERIFY(!item("operation-sandboxes"));
        click("sandbox-keep");
        click("sandbox-confirm");
        QTRY_VERIFY(item("operation-sandboxes"));
        QTRY_VERIFY_WITH_TIMEOUT(!item("operation-sandboxes"), 12000);
        QTRY_VERIFY(item("sandbox-log-output")->property("text").toString().contains("down"));
        QVERIFY(!item("sandbox-removal")->isVisible());
    }

    /**
     * Доска и песочницы загружаются по требованию. При переходе остаются
     * только настройки списка, при возврате получаем свежие данные.
     */
    void moduleLifecycle() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QVERIFY(!item("boardPage") && !item("sandboxesPage"));
        const auto chat = window->property("chatId");
        const auto draft = QStringLiteral("Текст до перехода");
        item("input")->setProperty("text", draft);
        click("rail-board");
        QTRY_VERIFY(item("boardPage") && item("section-list") && item("section-search"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 12);
        const auto search = QStringLiteral("короткому коду");
        item("section-search")->setProperty("text", search);
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("rail-sandboxes");
        QTRY_VERIFY(item("sandboxesPage") && !item("boardPage") && item("section-search"));
        QCOMPARE(item("section-search")->property("text").toString(), "");
        item("section-search")->setProperty("text", "harbor");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        snapshot("sandboxes");
        click("rail-board");
        QTRY_VERIFY(item("boardPage") && !item("sandboxesPage") && item("section-search"));
        QCOMPARE(item("section-search")->property("text").toString(), search);
        QTRY_VERIFY(item("section-refresh") && item("section-refresh")->isEnabled());
        click("section-refresh");
        QTRY_VERIFY(item("section-refresh")->isEnabled());
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        snapshot("board");
        click("rail-chats");
        QTRY_VERIFY(!item("boardPage") && !item("sandboxesPage"));
        QCOMPARE(window->property("chatId"), chat);
        QCOMPARE(item("input")->property("text").toString(), draft);
        item("input")->setProperty("text", "");
    }

    /**
     * Данные между фрагментами не теряют кодировку. Проверяем курсор,
     * служебные клавиши, историю, скрытые символы и дополнительный экран.
     */
    void terminalScreen() {
        TerminalScreen screen({24, 4});
        const auto text = QStringLiteral("Москва").toUtf8();
        screen.feed(text.left(3));
        screen.feed(text.mid(3));
        QCOMPARE(screen.text(0, 24), QStringLiteral("Москва"));
        screen.feed("\r\n\x1b[31mred\x1b[0m\x1b[8msecret\x1b[0m");
        QCOMPARE(screen.text(24, 48), "red");
        QCOMPARE(screen.cursor(), QPoint(9, 1));
        screen.feed("\x1b[?1049halt");
        QVERIFY(!screen.text(0, 96).contains("red"));
        screen.feed("\x1b[?1049l");
        QVERIFY(screen.text(0, 96).contains("red"));
        screen.feed("\r\n1\r\n2\r\n3\r\n4\r\n5");
        QVERIFY(screen.stored() > 0);
        screen.resize({30, 8});
        QVERIFY(screen.text(0, 240).contains("5"));

        QKeyEvent up(QEvent::KeyPress, Qt::Key_Up, Qt::NoModifier);
        QKeyEvent interrupt(QEvent::KeyPress, Qt::Key_C, Qt::ControlModifier);
        QKeyEvent enter(QEvent::KeyPress, Qt::Key_Return, Qt::NoModifier);
        QCOMPARE(screen.key(up), QByteArray("\x1b[A"));
        screen.feed("\x1b[?1h");
        QCOMPARE(screen.key(up), QByteArray("\x1bOA"));
        QCOMPARE(screen.key(interrupt), QByteArray("\x03"));
        QCOMPARE(screen.key(enter), QByteArray("\r"));
    }

    /**
     * Пример через настоящий мост Qt и Go воспроизводит вход, чтение,
     * смену панели и явный выход. Снаружи не требуется ни сеть, ни профиль.
     */
    void sshPanel() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-ssh");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 7);
        snapshot("ssh-list");
        auto *search = item("dock-search");
        QVERIFY(search);
        search->setProperty("text", "harbor");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("ssh-profile-edge");
        QTRY_VERIFY(item("ssh-old-key") && item("ssh-old-key")->isVisible());
        QVERIFY(!item("ssh-password")->isVisible());
        QVERIFY(!item("ssh-connect")->isVisible());
        snapshot("ssh-key-changed");
        click("ssh-profile-edge");
        search->setProperty("text", "stage");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("ssh-profile-stage");
        QTRY_VERIFY(item("ssh-trust") && item("ssh-trust")->isVisible());
        QVERIFY(!item("ssh-old-key")->isVisible());
        snapshot("ssh-key-new");
        click("ssh-trust");
        QTRY_VERIFY(item("ssh-connect")->isEnabled());
        QVERIFY(!item("ssh-password")->isVisible());
        click("ssh-connect");
        auto *input = item("input");
        QVERIFY(input);
        input->forceActiveFocus();
        auto *screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(screen->findNext("active"));
        QVERIFY(input->hasActiveFocus());
        screen->clearSelection();
        click("ssh-screen");
        QTest::keyClick(window, Qt::Key_P);
        QTest::keyClick(window, Qt::Key_W);
        QTest::keyClick(window, Qt::Key_D);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(screen->findNext("/home/dev"));
        const QString draft = QStringLiteral("Проверь каталог");
        item("input")->setProperty("text", draft);
        snapshot("ssh-selection");
        click("ssh-quote");
        QTRY_COMPARE(item("input")->property("text").toString(), draft + "\n\n> /home/dev\n");
        click("ssh-undo");
        QTRY_COMPARE(item("input")->property("text").toString(), draft);
        click("dock-close");
        QTRY_VERIFY(!item("ssh-screen"));
        click("rail-ssh");
        screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(screen->findNext("/home/dev"));
        screen->clearSelection();
        click("dock-expand");
        QTRY_VERIFY(item("dock-list")->isVisible() && screen->isVisible());
        item("dock-search")->setProperty("text", "");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 8);
        snapshot("ssh-expanded");
        click("ssh-session-demo-1");
        QTRY_VERIFY(screen->findNext("deploy@api"));
        QVERIFY(!screen->findNext("/home/dev"));
        click("dock-expand");
        QTRY_VERIFY(!item("dock-list")->isVisible());
        snapshot("ssh-terminal");
        click("ssh-session-action");
        QTRY_VERIFY(item("ssh-cancel-decision")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("ssh-cancel-decision") && !item("ssh-cancel-decision")->isVisible());
        QCOMPARE(screen->phase(), "online");
        click("ssh-back");
        search = item("dock-search");
        search->setProperty("text", "stage");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        click("ssh-session-demo-3");
        QTRY_COMPARE(screen->phase(), "online");
        click("ssh-session-action");
        snapshot("ssh-end");
        click("ssh-confirm");
        QTRY_VERIFY(item("dock-list")->isVisible());
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
    }

    /**
     * Фрагмент из чата появляется в отдельном просмотре. Даже после
     * вставки ответ команды нельзя получить без физического нажатия Enter.
     */
    void sshExchange() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        click("card-1");
        QTRY_COMPARE(window->property("chatId").toString(), "north");
        click("ssh-stage-1-0");
        click("ssh-session-demo-2");
        auto *screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(item("ssh-preview")->isVisible());
        QCOMPARE(item("ssh-preview")->property("text").toString(), "hostname");
        snapshot("ssh-preview");
        click("ssh-confirm");
        QTRY_VERIFY(screen->findNext("hostname"));
        QVERIFY(!screen->findNext("dev.north.test"));
        QVERIFY(!screen->insert("one\rtwo"));
        QVERIFY(!screen->insert("one\ntwo"));
        QVERIFY(!screen->insert("one\ttwo"));
        QVERIFY(!screen->insert("\x1b[2J"));
        QVERIFY(!screen->insert(QStringLiteral("a\u202eb")));
        QVERIFY(!screen->insert(QString(4097, 'x')));
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(screen->findNext("dev.north.test"));
        snapshot("ssh-quote");
        click("ssh-quote");
        QTRY_COMPARE(item("input")->property("text").toString(), "> dev.north.test\n");
        snapshot("ssh-draft");
        item("input")->setProperty("text", "ok");
        QTRY_VERIFY(!item("ssh-undo")->isVisible());
        click("dock-close");
    }

    /**
     * Неопубликованный профиль не должен влиять на список. Отдельно
     * проверяем порт, изменение реквизитов и явное подтверждение удаления.
     */
    void sshProfiles() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-ssh");
        click("ssh-add");
        QTRY_VERIFY(item("ssh-label"));
        QVERIFY(!item("ssh-save")->isEnabled());
        item("ssh-label")->setProperty("text", "Console");
        item("ssh-role")->setProperty("text", "qa");
        item("ssh-host")->setProperty("text", "console.atlas.test");
        item("ssh-user")->setProperty("text", "operator");
        item("ssh-port")->setProperty("text", "65536");
        QVERIFY(!item("ssh-save")->isEnabled());
        item("ssh-port")->setProperty("text", "2202");
        snapshot("ssh-profile");
        click("ssh-save");
        QTRY_VERIFY(!item("ssh-save"));
        auto *search = item("dock-search");
        search->setProperty("text", "console.atlas.test");
        auto *list = item("dock-list");
        QTRY_COMPARE(list->property("count").toInt(), 1);
        const auto first = list->mapToScene({list->width() / 2, 65}).toPoint();
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, first);
        click("ssh-edit");
        QCOMPARE(item("ssh-port")->property("text").toString(), "2202");
        item("ssh-label")->setProperty("text", "Metrics");
        click("ssh-save");
        QTRY_VERIFY(!item("ssh-save"));
        search->setProperty("text", "Metrics");
        QTRY_COMPARE(list->property("count").toInt(), 1);
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, first);
        click("ssh-edit");
        click("ssh-remove");
        QTRY_VERIFY(item("ssh-confirm-remove")->isVisible());
        QCOMPARE(list->property("count").toInt(), 1);
        snapshot("ssh-remove");
        click("ssh-confirm-remove");
        QTRY_COMPARE(list->property("count").toInt(), 0);
        search->setProperty("text", "");
        QTRY_COMPARE(list->property("count").toInt(), 7);
        window->resize(340, 620);
        snapshot("ssh-phone");
        click("ssh-session-demo-1");
        auto *screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(screen->findNext("load: 0.21, 0.16, 0.11"));
        screen->clearSelection();
        snapshot("ssh-phone-terminal");
        const auto start = screen->mapToScene({14, 8}).toPoint();
        QTest::mouseDClick(window, Qt::LeftButton, Qt::NoModifier, start);
        QTRY_COMPARE(screen->selection(), "GrigDesk");
        QTest::keyClick(window, Qt::Key_C, Qt::ControlModifier | Qt::ShiftModifier);
        QCOMPARE(QGuiApplication::clipboard()->text(), "GrigDesk");
        click("ssh-clear-selection");
        click("ssh-screen");
        QTest::keyClick(window, Qt::Key_F, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(item("ssh-find-input")->isVisible());
        item("ssh-find-input")->setProperty("text", "Memory");
        click("ssh-find-next");
        QTRY_COMPARE(screen->selection(), "Memory");
        snapshot("ssh-phone-search");
    }

    /**
     * При отделении панели сохраняется тот же терминал. Повторный вход
     * создаёт другую сессию. Её удалённое завершение оставляет доступ к выводу.
     */
    void sshSessionLife() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-ssh");
        click("ssh-profile-api");
        click("ssh-connect");
        auto *screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(item("ssh-title")->property("text").toString().contains("#2"));
        click("dock-detach");
        auto *main = window;
        QTRY_VERIFY(screen->window() != main);
        auto *secondary = screen->window();
        QVERIFY(secondary && QTest::qWaitForWindowExposed(secondary));
        activate(secondary);
        QCOMPARE(item("ssh-screen"), screen);
        QCOMPARE(screen->phase(), "online");
        snapshot("ssh-detached");
        click("dock-detach");
        activate(main);
        QTRY_COMPARE(item("ssh-screen"), screen);
        click("ssh-screen");
        QTest::keyClick(window, Qt::Key_E);
        QTest::keyClick(window, Qt::Key_X);
        QTest::keyClick(window, Qt::Key_I);
        QTest::keyClick(window, Qt::Key_T);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("ssh-status")->property("text").toString(), QStringLiteral("Сессия завершена"));
        QVERIFY(!screen->insert("pwd"));
        QVERIFY(screen->findNext("exit"));
        screen->clearSelection();
        snapshot("ssh-ended");
        click("ssh-session-action");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 7);
        click("ssh-session-demo-1");
        QTRY_COMPARE(screen->phase(), "online");
        QVERIFY(!screen->findNext("exit"));
        QVERIFY(screen->hasActiveFocus());
        const auto modifiers = Qt::ControlModifier | Qt::ShiftModifier;
        QKeyEvent shifted(QEvent::ShortcutOverride, Qt::Key_Dollar, modifiers);
        shifted.ignore();
        QCoreApplication::sendEvent(screen, &shifted);
        QVERIFY(!shifted.isAccepted());
        QTest::keyClick(window, Qt::Key_4, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(!item("ssh-screen"));
    }

    /**
     * Проверяем обе крайние панели отдельно от полосы проектов. Состояние
     * редактора переживает переходы, смену ширины и возврат из полноэкранного дока.
     */
    void sideMenus() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("rail-shelf"));
        auto *left = item("leftRail");
        auto *right = item("rightRail");
        auto *section = item("sectionPanel");
        auto *dock = item("toolPanel");
        QVERIFY(left && right && section && dock);
        QVERIFY(left->isVisible() && right->isVisible());
        QVERIFY(item("rail-chats")->property("selected").toBool());
        QVERIFY(left->mapToScene(QPointF()).x() < 1);
        QVERIFY(right->mapToScene(QPointF(right->width(), 0)).x() >= window->width() - 1);
        const auto chat = window->property("chatId");
        const auto draft = QStringLiteral("Черновик для смены раздела");
        item("input")->setProperty("text", draft);

        for (const auto &name : {"board", "pipeline", "sandboxes", "routes", "projects",
                                "inbox", "security-audit"}) {
            click(QString("rail-") + name);
            QTRY_COMPARE(section->property("page").toString(), name);
            QVERIFY(section->isVisible());
            QVERIFY(!item("conversation")->isVisible());
            QTRY_VERIFY(item("section-list")->property("count").toInt() > 0);
        }
        click("rail-pipeline");
        click("section-row-0");
        QTRY_VERIFY(item("pipeline-detail") && item("pipeline-detail")->isVisible());
        QVERIFY(!window->property("dialogOpen").toBool());
        click("pipeline-chat");
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        QCOMPARE(item("formTask")->property("value").toString(), "12");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("rail-projects");
        snapshot("projects");
        click("section-row-0");
        QTRY_COMPARE(item("sidebar")->property("project").toString(), "atlas");
        QTRY_VERIFY(item("conversation")->isVisible());
        click("rail-tools");
        QTRY_VERIFY(item("entry-telegram"));
        snapshot("tools");
        click("entry-telegram");
        QTRY_COMPARE(section->property("page").toString(), "telegram");
        click("rail-chats");

        for (const auto &name : {"ssh", "db", "docker", "terminal", "performance-audit",
                                "s2-emulator", "studio3d", "shelf"}) {
            click(QString("rail-") + name);
            QTRY_COMPARE(dock->property("page").toString(), name);
            QVERIFY(dock->isVisible() && item("conversation")->isVisible());
            if (QString(name) != "terminal") {
                QTRY_VERIFY(item("dock-list")->property("count").toInt() > 0);
            }
        }
        snapshot("dock");
        click("dock-expand");
        QTRY_VERIFY(!item("conversation")->isVisible());
        click("dock-expand");
        QTRY_VERIFY(item("conversation")->isVisible());
        click("rail-shelf");
        QTRY_VERIFY(!dock->isVisible());
        QTest::keyClick(window, Qt::Key_6, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_COMPARE(dock->property("page").toString(), "docker");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 3);
        item("dock-search")->setProperty("text", "postgres");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        window->resize(900, 650);
        QTRY_VERIFY(!item("conversation")->isVisible());
        snapshot("tablet-dock");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!dock->isVisible());
        window->resize(390, 844);
        QTRY_VERIFY(!left->isVisible() && !right->isVisible());
        click("phone-sections");
        QTRY_VERIFY(item("entry-board"));
        snapshot("phone-sections");
        click("entry-board");
        QTRY_COMPARE(section->property("page").toString(), "board");
        click("phone-chats");
        QTRY_VERIFY(item("conversation")->isVisible());
        click("phone-dock");
        QTRY_VERIFY(item("entry-shelf"));
        snapshot("phone-tools");
        item("menuSearch")->setProperty("text", "Базы");
        QTRY_COMPARE(item("sectionList")->property("count").toInt(), 1);
        click("entry-db");
        QTRY_COMPARE(dock->property("page").toString(), "db");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        snapshot("phone-db");
        QTest::keyClick(window, Qt::Key_Left, Qt::AltModifier);
        QTRY_VERIFY(item("conversation")->isVisible());
        QCOMPARE(window->property("chatId"), chat);
        QCOMPARE(item("input")->property("text").toString(), draft);
        window->resize(320, 568);
        click("phone-dock");
        QTRY_VERIFY(item("entry-shelf"));
        QCOMPARE(item("menuSearch")->property("text").toString(), "");
        click("entry-shelf");
        QTRY_VERIFY(dock->isVisible());
        click("dock-close");
        QTRY_VERIFY(item("conversation")->isVisible());
    }

    /**
     * Два этапа требуют разных нажатий. После выдачи допуска проверяем
     * и отказ от отправки данных без выбора хотя бы одной колонки.
     */
    void database() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1370, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-db");
        QTRY_VERIFY(item("db-entry-0"));
        snapshot("db-catalog", "databasePanel");
        click("db-drivers");
        QTRY_VERIFY(item("db-driver-mysql"));
        snapshot("db-drivers", "databasePanel");
        click("db-driver-redis");
        QTRY_VERIFY(item("db-port"));
        QTRY_COMPARE(item("db-port")->property("text").toString(), "6379");
        click("db-ssh");
        snapshot("db-setup", "databasePanel");
        click("dock-back");
        click("db-entry-0");
        QTRY_VERIFY(item("db-submit") && item("db-submit")->isEnabled());
        QVERIFY(item("db-tunnel")->isVisible());
        snapshot("db-connection", "databasePanel");
        click("db-open-ssh");
        click("db-probe");
        QTRY_VERIFY(item("db-trust") && item("db-trust")->isVisible());
        snapshot("db-key", "databasePanel");
        click("db-trust");
        QTRY_VERIFY(item("db-login-ssh")->isVisible());
        click("db-login-ssh");
        QTRY_VERIFY(item("db-submit") && item("db-submit")->isEnabled());
        QTRY_COMPARE(item("db-tunnel")->property("count").toInt(), 2);
        click("db-stop-ssh");
        click("db-confirm");
        QTRY_VERIFY(item("db-submit") && item("db-submit")->isEnabled());
        QTRY_COMPARE(item("db-tunnel")->property("count").toInt(), 1);
        click("db-submit");
        QTRY_VERIFY(item("db-table-0"));
        snapshot("db-schema", "databasePanel");
        click("db-table-0");
        QTRY_VERIFY(item("db-row-0"));
        snapshot("db-data", "databasePanel");
        click("dock-expand");
        snapshot("db-wide", "databasePanel");
        click("db-row-0");
        QTRY_VERIFY(item("db-field-back")->isVisible());
        click("dock-expand");
        snapshot("db-record", "databasePanel");
        click("db-field-back");
        click("db-mode-structure");
        QTRY_VERIFY(item("db-row-0"));
        snapshot("db-structure", "databasePanel");
        click("db-console");
        QTRY_VERIFY(item("db-statement")->isVisible());
        item("db-statement")->setProperty("text", "SELECT id, status FROM orders LIMIT 10");
        click("db-run");
        QTRY_VERIFY(item("db-statement")->property("readOnly").toBool());
        snapshot("db-confirm-query", "databasePanel");
        click("db-run");
        QTRY_VERIFY(item("db-row-0"));
        snapshot("db-query", "databasePanel");
        click("dock-back");
        QTRY_VERIFY(item("db-table-0"));
        click("db-access");
        QTRY_VERIFY(item("db-grant") && item("db-grant")->isEnabled());
        snapshot("db-grant", "databasePanel");
        click("db-grant");
        QTRY_VERIFY(item("db-access-action") && item("db-access-action")->isVisible());
        QTRY_COMPARE(item("db-access-action")->property("text").toString(), "Отозвать");
        click("db-access");
        QTRY_VERIFY(item("db-example") && item("db-example")->isVisible());
        click("db-example");
        QTRY_VERIFY(item("db-pending")->isVisible());
        click("dock-close");
        QTRY_VERIFY(!item("databasePanel"));
        click("operation-shield");
        QTRY_VERIFY(item("db-approve") && item("db-approve")->isEnabled());
        snapshot("db-approve", "databasePanel");
        click("db-approve");
        QTRY_VERIFY(item("db-pending")->isVisible());
        click("db-pending");
        QTRY_VERIFY(item("db-approve") && item("db-approve")->isVisible());
        QTRY_VERIFY(item("db-column-1"));
        QVERIFY(!item("db-approve")->isEnabled());
        click("db-column-1");
        QTRY_VERIFY(item("db-approve")->isEnabled());
        click("dock-back");
        QTRY_VERIFY(item("db-pending")->isVisible());
        click("db-pending");
        QTRY_VERIFY(item("db-approve") && item("db-approve")->isVisible());
        QVERIFY(!item("db-approve")->isEnabled());
        click("db-column-1");
        QTRY_VERIFY(item("db-approve")->isEnabled());
        QTRY_VERIFY(item("db-chosen")->property("text").toString().contains("http_code"));
        snapshot("db-release", "databasePanel");
        window->resize(390, 844);
        snapshot("db-release-phone", "databasePanel");
        click("db-row-0");
        QTRY_VERIFY(item("db-field-back")->isVisible());
        QTest::keyClick(window, Qt::Key_Left, Qt::AltModifier);
        QTRY_VERIFY(item("db-approve") && item("db-approve")->isVisible());
        window->resize(1370, 900);
        click("db-approve");
        QTRY_VERIFY(item("db-access-action")->isVisible() && !item("db-pending")->isVisible());
        click("db-access-action");
        QTRY_COMPARE(item("db-access-action")->property("text").toString(), "Настроить");
        click("db-disconnect");
        click("db-confirm");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
    }

    /**
     * Создание и удаление профиля проходят через настоящие поля формы.
     * Прямое соединение не требует туннеля, сессия сохраняется при смене ширины.
     */
    void databaseDirect() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1250, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-db");
        QTRY_VERIFY(item("db-entry-0"));
        click("db-new");
        QTRY_VERIFY(item("db-label"));
        item("db-label")->setProperty("text", "stock");
        item("db-host")->setProperty("text", "localhost");
        item("db-user")->setProperty("text", "reader");
        item("db-name")->setProperty("text", "catalog");
        click("db-prod");
        QTRY_VERIFY(item("db-prod")->property("checked").toBool());
        QVERIFY(item("db-direct")->property("selected").toBool());
        QVERIFY(item("db-read")->property("checked").toBool());
        QTRY_VERIFY(item("db-submit")->isEnabled());
        click("db-submit");
        QTRY_COMPARE(item("databasePanel")->property("screen").toString(), "connect");
        QVERIFY(!item("db-tunnel")->isVisible());
        click("db-submit");
        QTRY_VERIFY(item("db-table-0"));
        click("dock-close");
        QTRY_VERIFY(!item("databasePanel"));
        click("rail-db");
        QTRY_VERIFY(item("db-table-0") && item("db-table-0")->isEnabled());
        window->resize(320, 568);
        QTRY_VERIFY(!item("conversation")->isVisible());
        snapshot("db-phone-en", "databasePanel");
        click("db-table-0");
        QTRY_VERIFY(item("db-row-0"));
        window->resize(320, 340);
        snapshot("db-small", "databasePanel");
        QTest::keyClick(window, Qt::Key_Left, Qt::AltModifier);
        QTRY_VERIFY(item("db-table-0"));
        window->resize(1250, 900);
        click("db-disconnect");
        click("db-confirm");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 3);
        click("db-entry-2");
        QTRY_VERIFY(item("db-label"));
        QCOMPARE(item("db-label")->property("text").toString(), "stock");
        item("db-password")->setProperty("text", "sample");
        click("db-profile");
        QTRY_COMPARE(item("db-password")->property("text").toString(), "");
        click("db-remove");
        click("db-confirm");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
    }

    /**
     * Витрина использует тот же черновик, что и форма. Изменение радиуса
     * до подтверждения видно в самом чате, закрытие возвращает исходный вид.
     */
    void uiKit() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("composer"));
        const auto regularRadius = item("composer")->property("radius").toInt();
        QCOMPARE(regularRadius, 9);
        click("settings");
        QVERIFY(!item("kit-rounding"));
        click("section-uiKit");
        QTRY_VERIFY(item("kit-rounding"));
        QTest::qWait(150);
        snapshot("ui-kit");
        choose("kit-rounding", Qt::Key_Home);
        QTRY_COMPARE(item("composer")->property("radius").toInt(), 0);
        QCOMPARE(window->property("prefs").toMap().value("rounding").toInt(), 2);
        click("kit-tint-2");
        click("kit-toggle");
        QTRY_VERIFY(!item("kit-toggle")->property("checked").toBool());
        click("kit-plus");
        QTRY_COMPARE(item("kit-progress")->property("value").toDouble(), 0.7);
        click("kit-input");
        QTest::keyClick(window, Qt::Key_A);
        click("kit-show");
        QTRY_VERIFY(item("kit-notice")->isVisible());
        QCOMPARE(item("kit-notice")->property("message").toString(), "a");
        choose("kit-state", Qt::Key_End);
        QTRY_VERIFY(!item("kit-progress")->isVisible());
        choose("kit-theme", Qt::Key_Down);
        snapshot("kit-light");
        click("section-appearance");
        QTRY_VERIFY(!item("kit-rounding"));
        QCOMPARE(item("pref-rounding")->property("currentIndex").toInt(), 0);
        click("cancelSettings");
        QTRY_COMPARE(item("composer")->property("radius").toInt(), regularRadius);

        window->resize(390, 844);
        QTest::keyClick(window, Qt::Key_Comma, Qt::ControlModifier);
        QTRY_VERIFY(item("settingsSection") && item("settingsSection")->isVisible());
        choose("settingsSection", Qt::Key_End);
        QTRY_VERIFY(item("kit-rounding"));
        choose("kit-rounding", Qt::Key_End);
        snapshot("phone-kit");
        click("kit-show");
        auto *scroll = item("settingsScroll");
        auto *notice = item("kit-notice");
        QVERIFY(scroll && notice);
        QTRY_VERIFY(notice->isVisible());
        QTRY_VERIFY(notice->mapToItem(scroll, {0, notice->height()}).y() <= scroll->height());
        snapshot("phone-kit-notice");
        click("applySettings");
        QTRY_COMPARE(window->property("prefs").toMap().value("rounding").toInt(), 3);
        window->resize(1360, 860);
        QTRY_COMPARE(item("composer")->property("radius").toInt(), 17);
        click("settings");
        click("resetSettings");
        click("applySettings");
        QTRY_COMPARE(item("composer")->property("radius").toInt(), regularRadius);
    }

    /**
     * Неполный цвет не должен попасть в профиль и нарушить отрисовку темы.
     * После перезапуска масштаб сохраняется и подстраивается под высоту окна.
     */
    void styleProfile() {
        QTest::failOnWarning(QRegularExpression(".*"));
        {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "ru", false, true);
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            QTRY_VERIFY(window->property("ready").toBool());
            click("settings");
            click("pref-customAccent");
            QTest::keyClick(window, '#');
            QTRY_VERIFY(!item("applySettings")->isEnabled());
            click("section-uiKit");
            click("fixAccent");
            QTRY_VERIFY(item("pref-customAccent")->hasActiveFocus());
            for (const char digit : QByteArray("91cdef")) {
                QTest::keyClick(window, digit);
            }
            QTRY_VERIFY(item("applySettings")->isEnabled());
            choose("pref-weight", Qt::Key_End);
            choose("pref-motion", Qt::Key_Home);
            choose("pref-rounding", Qt::Key_Up);
            choose("pref-scale", Qt::Key_End);
            QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
            snapshot("kit-scale");
            click("applySettings");
            QTRY_VERIFY(!window->property("dialogOpen").toBool());
        }

        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        const auto prefs = window->property("prefs").toMap();
        QCOMPARE(prefs.value("rounding").toInt(), 1);
        QCOMPARE(prefs.value("motion").toInt(), 0);
        QCOMPARE(prefs.value("weight").toInt(), 2);
        QCOMPARE(prefs.value("customAccent").toString(), "#91cdef");
        QCOMPARE(prefs.value("scale").toInt(), 150);
        const auto original = window->size();
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
        window->resize(original.width(), 340);
        QTRY_COMPARE(window->contentItem()->height(), 340);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.0);
        window->resize(original.width(), 425);
        QTRY_COMPARE(window->contentItem()->height(), 425);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.25);
        window->resize(original);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);

        click("settings");
        click("tint-1");
        QTRY_COMPARE(item("pref-customAccent")->property("text").toString(), "");
        click("resetSettings");
        click("applySettings");
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.0);
    }

    /**
     * Временный просмотр меняет размеры и палитру всех видимых частей окна.
     * После отмены возвращаются и скрытые пункты, и выбранный инструмент.
     */
    void appearance() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("rail-shelf"));
        const auto original = window->color();
        QTRY_COMPARE(item("thread")->width(), 780);
        QCOMPARE(item("composer")->width(), item("thread")->width());
        click("settings");
        choose("pref-theme", Qt::Key_End);
        QTRY_COMPARE(window->color(), QColor(Qt::black));
        QCOMPARE(window->property("prefs").toMap().value("theme").toInt(), 0);
        click("tint-2");
        choose("pref-density", Qt::Key_Down);
        choose("pref-scale", Qt::Key_Down);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.1);
        click("section-messages");
        choose("pref-measure", Qt::Key_Up);
        QTRY_COMPARE(item("composer")->width(), 620);
        click("section-sidebars");
        snapshot("settings-menu");
        click("down-board");
        QTRY_VERIFY(item("rail-board")->mapToScene({}).y() > item("rail-pipeline")->mapToScene({}).y());
        click("toggle-board");
        QTRY_VERIFY(!item("rail-board"));
        click("customize-right");
        click("toggle-shelf");
        QTRY_VERIFY(!item("rail-shelf"));
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(window->color(), original);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.0);
        QTRY_VERIFY(item("rail-board") && item("rail-shelf"));
        QTRY_COMPARE(item("thread")->width(), 780);
        click("settings");
        choose("pref-theme", Qt::Key_End);
        click("tint-2");
        click("applySettings");
        QTRY_COMPARE(window->color(), QColor(Qt::black));
        snapshot("oled");
        click("settings");
        choose("pref-theme", Qt::Key_Up);
        QTRY_COMPARE(window->property("appearance").toMap().value("theme").toInt(), 2);
        click("resetSettings");
        click("applySettings");
        QTRY_COMPARE(window->color(), original);
    }

    /**
     * Окно инструмента переносит существующий список с поиском. Размеры дока
     * запоминаются раздельно, а фокус не закрывает разговор и его черновик.
     */
    void layout() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("rail-shelf"));
        window->resize(1440, 900);
        const auto draft = QStringLiteral("А если при отправке пропадёт сеть?");
        item("input")->setProperty("text", draft);
        snapshot("chat");
        drag("listDivider", 38);
        QTRY_COMPARE(window->property("listWidth").toInt(), 358);
        click("rail-shelf");
        snapshot("chat-dock");
        drag("dockDivider", -42);
        QTRY_COMPARE(window->property("dockWidth").toInt(), 346);
        click("rail-ssh");
        QTRY_COMPARE(window->property("dockWidth").toInt(), 304);
        click("rail-shelf");
        QTRY_COMPARE(window->property("dockWidth").toInt(), 346);
        const auto shelfSearch = QStringLiteral("по складам");
        item("dock-search")->setProperty("text", shelfSearch);
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        auto *panel = item("toolPanel");
        click("dock-detach");
        QTRY_VERIFY(panel->window() != window);
        auto *other = panel->window();
        QVERIFY(other && QTest::qWaitForWindowExposed(other));
        QCOMPARE(findItem(other->contentItem(), "dock-search")->property("text").toString(), shelfSearch);
        QVERIFY(other->close());
        QTRY_COMPARE(panel->window(), window);
        activate(window);
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("focusMode");
        QTRY_VERIFY(!panel->isVisible() && !item("leftRail")->isVisible());
        QVERIFY(!item("rightRail")->isVisible() && !item("sidebar")->isVisible());
        QCOMPARE(item("input")->property("text").toString(), draft);
        snapshot("focus");
        QTest::keyClick(window, Qt::Key_F, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(panel->isVisible() && item("leftRail")->isVisible());
        QCOMPARE(item("dock-search")->property("text").toString(), shelfSearch);
        click("dock-close");

        window->resize(390, 844);
        QTRY_VERIFY(!item("sidebar")->isVisible());
        QTRY_VERIFY(item("thread")->property("atYEnd").toBool());
        snapshot("phone-draft");
        swipe({48, 221}, {208, 8});
        QTRY_VERIFY(item("sidebar")->isVisible());
        QVERIFY(!item("conversation")->isVisible());
        swipe({325, 280}, {-210, 0});
        QTRY_VERIFY(item("conversation")->isVisible());
        QCOMPARE(item("input")->property("text").toString(), draft);
        QCOMPARE(window->property("chatId").toString(), "atlas");
        QTest::keyClick(window, Qt::Key_Back);
        QTRY_VERIFY(item("sidebar")->isVisible());
    }

    /**
     * Одно окно последовательно проходит широкую и компактную раскладку.
     * Обе страницы запрашиваются через настоящий мост Qt → Go без сервера.
     */
    void navigate() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window);
        QVERIFY(QTest::qWaitForWindowExposed(window));

        auto *list = item("list");
        auto *thread = item("thread");
        QVERIFY(list && thread);
        QTRY_COMPARE(list->property("count").toInt(), 8);
        QTRY_COMPARE(thread->property("count").toInt(), 5);
        snapshot("desktop");
        click("unread");
        QTRY_COMPARE(list->property("count").toInt(), 2);
        click("unread");
        QTRY_COMPARE(list->property("count").toInt(), 8);
        window->resize(1920, 1080);
        snapshot("wide");
        window->resize(1360, 860);
        QTest::qWait(100);
        click("settings");
        QTRY_VERIFY(item("pref-language") && item("pref-language")->width() > 150);
        QTRY_VERIFY(item("pref-language")->mapToScene(QPointF()).x() < 1000);
        snapshot("settings");
        choose("pref-density", Qt::Key_Up);
        click("section-messages");
        snapshot("settings-messages");
        QVERIFY(!item("section-connection"));
        click("section-about");
        QCOMPARE(item("clientVersion")->property("text").toString(),
                 QStringLiteral("GrigDesk Qt  ") + QCoreApplication::applicationVersion());
        snapshot("about");
        click("section-agents");
        snapshot("agents");
        item("settingsSearch")->setProperty("text", "Клавиши");
        QTRY_VERIFY(item("section-shortcuts"));
        click("cancelSettings");
        QCOMPARE(window->property("prefs").toMap().value("density").toInt(), 1);
        click("options");
        snapshot("options");
        choose("model", Qt::Key_Down);
        click("saveOptions");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(thread->property("count").toInt(), 5);
        QTRY_COMPARE(window->property("selected").toMap().value("model").toString(), "Sonnet 4.6");
        QTRY_VERIFY(item("chatProvider-0") && item("chatProvider-0")->property("provider") == "Claude");
        click("context");
        snapshot("context");
        click("saveOptions");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        item("input")->setProperty("text", "Проверка черновика");
        click("card-1");
        QTRY_COMPARE(thread->property("count").toInt(), 2);
        QCOMPARE(item("input")->property("text").toString(), "");
        click("card-0");
        QTRY_COMPARE(thread->property("count").toInt(), 5);
        QCOMPARE(item("input")->property("text").toString(), "Проверка черновика");
        item("input")->setProperty("text", "");
        click("actions");
        click("menu-reload");
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(thread->property("count").toInt(), 5);
        click("refreshList");
        QTRY_VERIFY(item("refreshList")->isEnabled());
        QCOMPARE(list->property("count").toInt(), 8);

        QTRY_VERIFY(item("more")->isVisible());
        QTRY_COMPARE(list->property("count").toInt(), 8);
        QVERIFY(QMetaObject::invokeMethod(list, "forceLayout"));
        QVERIFY(QMetaObject::invokeMethod(list, "positionViewAtEnd"));
        click("more");
        QTRY_COMPARE(list->property("count").toInt(), 9);
        QVERIFY(QMetaObject::invokeMethod(list, "positionViewAtBeginning"));
        thread->setProperty("contentY", thread->property("originY"));
        QTest::qWait(50);
        click("older");
        QTRY_COMPARE(thread->property("count").toInt(), 8);

        window->resize(390, 844);
        QTRY_VERIFY(!item("sidebar")->isVisible());
        QVERIFY(item("conversation")->isVisible());
        click("back");
        QTRY_VERIFY(item("sidebar")->isVisible());
        QCOMPARE(thread->property("count").toInt(), 0);
        snapshot("phone-list");
        click("card-0");
        QTRY_COMPARE(thread->property("count").toInt(), 5);
        snapshot("phone-chat");

        click("find");
        auto *search = item("searchMessages");
        QVERIFY(search);
        search->setProperty("text", "архив");
        QTRY_COMPARE(item("conversation")->property("current").toInt(), 0);
        click("back");
        click("archive");
        QTRY_COMPARE(list->property("count").toInt(), 1);
        click("active");
        QTRY_COMPARE(list->property("count").toInt(), 8);

        auto *filter = item("searchChats");
        QVERIFY(filter);
        filter->setProperty("text", "несуществующий запрос");
        QTRY_VERIFY(item("refreshList")->isEnabled());
        QCOMPARE(list->property("count").toInt(), 0);
        filter->setProperty("text", "план");
        filter->setProperty("text", "планшете");
        QTRY_COMPARE(list->property("count").toInt(), 1);
        click("card-0");
        QTRY_COMPARE(thread->property("count").toInt(), 2);

        window->resize(320, 568);
        click("actions");
        click("menu-settings");
        snapshot("phone-settings");
        choose("pref-language", Qt::Key_Down);
        choose("pref-density", Qt::Key_Up);
        click("applySettings");
        QCOMPARE(window->property("language").toString(), "en");
        snapshot("compact-en");
        click("back");
        QCOMPARE(filter->property("text").toString(), "планшете");

        window->resize(1360, 860);
        QTest::qWait(80);
        click("newChat");
        snapshot("create");
        item("chatTitle")->setProperty("text", "Test");
        click("saveOptions");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(list->property("count").toInt(), 8);
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(thread->property("count").toInt(), 0);
        auto *input = item("input");
        input->setProperty("text", "Hello");
        click("send");
        QTRY_COMPARE(thread->property("count").toInt(), 1);
        QCOMPARE(input->property("text").toString(), "");
        click("rename");
        item("chatTitle")->setProperty("text", "Renamed");
        click("saveOptions");
        QTRY_COMPARE(window->property("selected").toMap().value("title").toString(), "Renamed");
        click("actions");
        snapshot("actions");
        click("menu-pin");
        QTRY_VERIFY(window->property("selected").toMap().value("pinned").toBool());
        click("actions");
        click("menu-archive");
        QTRY_COMPARE(window->property("chatId").toString(), "");
        click("archive");
        QTRY_COMPARE(list->property("count").toInt(), 2);
        click("card-0");
        QTRY_COMPARE(thread->property("count").toInt(), 1);
        click("restore");
        QTRY_COMPARE(list->property("count").toInt(), 1);
        click("active");
        QTRY_COMPARE(list->property("count").toInt(), 8);
        click("card-0");
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        choose("pref-theme", Qt::Key_Down);
        click("applySettings");
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
        snapshot("light");
        click("input");
        QTest::keyClick(window, Qt::Key_A);
        QTest::keyClick(window, Qt::Key_Return, Qt::ShiftModifier);
        QTRY_VERIFY(input->property("text").toString().contains("\n"));
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(thread->property("count").toInt(), 2);
        QCOMPARE(input->property("text").toString(), "");

        const auto example = QStringLiteral("https://example.test/guide\n```bash\necho ok\n```");
        input->setProperty("text", example);
        click("send");
        QTRY_COMPARE(thread->property("count").toInt(), 3);
        click("rail-terminal");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("rail-browser");
        QTRY_VERIFY(item("browserPanel") && item("browserLinks"));
        QTRY_COMPARE(item("browserLinks")->property("count").toInt(), 1);
        QVERIFY(item("toolPanel")->isVisible());
        QVERIFY(item("conversation")->isVisible());
        QVERIFY(!item("browserEnable")->isVisible());
        snapshot("browser-dock");
        click("dock-close");
        QTRY_COMPARE(thread->property("count").toInt(), 3);
    }

    /**
     * Этот сценарий запускает только тест серверного Chromium. Передаётся порт
     * синтетического API с временным ключом, обычные прогоны остаются автономными.
     */
    void serverBrowser() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_BROWSER_PORT");
        if (!port || !qEnvironmentVariableIsSet("GRIGDESK_QT_TEST_BROWSER_KEY")) {
            QSKIP("Нужна локальная фикстура browser-server.test.mts");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        QCOMPARE(qgetenv("GRIGDESK_WINDOW_KEY_PATH"), qgetenv("GRIGDESK_QT_TEST_BROWSER_KEY"));
        QQmlApplicationEngine engine;
        loadClient(engine, port, "ru");
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        click("card-0");
        QTRY_VERIFY(window->property("ready").toBool());
        const auto url = qEnvironmentVariable("GRIGDESK_QT_TEST_BROWSER_URL");
        if (!url.isEmpty()) {
            QVERIFY(url.startsWith("http://127.0.0.1:"));
            click("rail-browser");
            QTRY_VERIFY(item("browserFrame"));
            browserControls(url);
            return;
        }

        QVERIFY(!item("watchBrowser")->isVisible());
        item("input")->setProperty("text", QStringLiteral("Покажи открытую страницу."));
        QTRY_VERIFY(item("send")->isEnabled());
        click("send");
        QTRY_VERIFY(item("watchBrowser")->isVisible());
        snapshot("browser-watch");
        click("watchBrowser");
        QTRY_VERIFY(item("browserFrame"));
        QTRY_COMPARE(item("browserFrame")->property("status").toInt(), 1);
        QVERIFY(!item("watchBrowser")->isVisible());
        QVERIFY(item("browserPanel")->width() > 400);
        snapshot("browser-agent");

        QTRY_VERIFY(item("browserTake")->isEnabled());
        click("browserTake");
        QTRY_VERIFY(item("browserInput")->isVisible());
        QTRY_VERIFY(item("browserCanvas")->property("enabled").toBool());
        QTRY_COMPARE(item("browserFrame")->property("status").toInt(), 1);
        snapshot("browser-manual");
        click("browserCanvas");
        QTRY_VERIFY(item("browserCanvas")->property("enabled").toBool());
        click("browserInput");
        QTRY_VERIFY(item("browserInput")->hasActiveFocus());
        item("browserInput")->setProperty("text", QStringLiteral("Тест Qt"));
        QTRY_VERIFY(item("browserInsert")->isEnabled());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("browserInput")->property("text").toString(), "");
        QTRY_VERIFY(item("browserCanvas")->property("enabled").toBool());
        QTRY_VERIFY(item("browserTake")->isEnabled());
        click("browserTake");
        QTRY_VERIFY(!item("browserInput")->isVisible());
        QTRY_COMPARE(item("browserFrame")->property("status").toInt(), 1);
        click("dock-expand");
        snapshot("browser-expanded");
        click("dock-close");
        QTRY_VERIFY(!item("toolPanel")->isVisible());
    }

    /**
     * Сохраняем язык, оформление и ширины обычными действиями в окне.
     * После уничтожения первого движка новый читает тот же профиль с диска.
     */
    void reopen() {
        QTest::failOnWarning(QRegularExpression(".*"));
        {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "ru", false, true);
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            QTRY_VERIFY(window->property("ready").toBool());
            QCOMPARE(window->property("language").toString(), "ru");

            drag("listDivider", 38);
            QTRY_COMPARE(window->property("listWidth").toInt(), 358);
            click("rail-shelf");
            QTRY_VERIFY(item("dockDivider") && item("dockDivider")->isVisible());
            drag("dockDivider", -42);
            QTRY_COMPARE(window->property("dockWidth").toInt(), 346);
            click("dock-close");
            click("settings");
            choose("pref-language", Qt::Key_Down);
            choose("pref-density", Qt::Key_Up);
            choose("pref-theme", Qt::Key_Down);
            click("applySettings");
            QTRY_COMPARE(window->property("language").toString(), "en");
        }

        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        QCOMPARE(root->property("language").toString(), "en");
        QCOMPARE(root->property("prefs").toMap().value("density").toInt(), 0);
        QCOMPARE(root->property("prefs").toMap().value("theme").toInt(), 1);
        const auto widths = root->property("widths").toMap();
        QCOMPARE(widths.value("list").toInt(), 358);
        QCOMPARE(widths.value("tool:shelf").toInt(), 346);
    }

    /**
     * Демо обрабатывает действия через те же очереди, что и Linux с сервером.
     * Проверяем подтверждения команд, смену карточки и возврат из обсуждения.
     */
    void boardActions() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-board");
        QTRY_VERIFY(item("section-list"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 12);
        click("section-row-0");
        QTRY_VERIFY(item("board-check-3") && item("board-check-3")->isEnabled());
        click("board-check-3");
        QTRY_VERIFY(item("board-check-3") && item("board-check-3")->property("checked").toBool());
        QTRY_COMPARE(item("board-check-progress")->property("text").toString(), "3 из 3");
        QTRY_VERIFY(item("board-timer")->isEnabled());
        click("board-timer");
        QTRY_COMPARE(item("board-timer")->property("text").toString(), "Запустить");
        QTRY_VERIFY(item("board-timer")->isEnabled());
        click("board-timer");
        QTRY_COMPARE(item("board-timer")->property("text").toString(), "Пауза");
        QTRY_VERIFY(item("board-detail-star")->isEnabled());
        click("board-detail-star");
        QTRY_VERIFY(!item("board-detail-star")->property("marked").toBool());
        QTRY_VERIFY(item("board-shelf")->isEnabled());
        click("board-shelf");
        QTRY_VERIFY(item("board-shelf")->property("selected").toBool());
        click("rail-shelf");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        click("board-shelf");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("rail-shelf");
        click("board-tab-comments");
        QTRY_VERIFY(item("board-comments"));
        QTRY_COMPARE(item("board-comments")->property("count").toInt(), 3);
        auto *editor = item("board-comment-text");
        QVERIFY(editor);
        editor->setProperty("text", QStringLiteral("Проверено"));
        snapshot("tasks-comments");
        click("board-send-comment");
        QTRY_COMPARE(item("board-comments")->property("count").toInt(), 4);
        QTRY_COMPARE(item("board-comment-text")->property("text").toString(), "");
        click("board-tab-analysis");
        QTRY_VERIFY(item("board-analyze") && item("board-analyze")->isEnabled());
        click("board-analyze");
        QTRY_VERIFY(item("board-confirm") && item("board-confirm")->isEnabled());
        click("board-confirm");
        QTRY_COMPARE(item("board-analyze")->property("text").toString(), "Оценить заново");
        snapshot("tasks-analysis");
        click("board-tab-overview");
        click("board-transition");
        QTRY_VERIFY(item("board-cancel"));
        click("board-cancel");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("board-transition");
        QTRY_VERIFY(item("board-confirm") && item("board-confirm")->isEnabled());
        click("board-confirm");
        QTRY_COMPARE(item("board-transition")->property("text").toString(), "Возобновить");
        QTRY_VERIFY(item("board-transition")->isEnabled());
        click("board-transition");
        click("board-confirm");
        QTRY_COMPARE(item("board-transition")->property("text").toString(), "Завершить");

        click("section-row-1");
        QTRY_VERIFY(!item("board-transition")->isVisible());
        QVERIFY(!item("board-timer")->isVisible());
        const auto text = QStringLiteral("Сохранённый черновик ответа");
        click("board-tab-comments");
        QTRY_VERIFY(item("board-comment-text"));
        item("board-comment-text")->setProperty("text", text);
        click("section-row-0");
        click("board-tab-comments");
        QTRY_VERIFY(item("board-comment-text"));
        QTRY_COMPARE(item("board-comment-text")->property("text").toString(), "");
        click("section-row-1");
        click("board-tab-comments");
        QTRY_VERIFY(item("board-comment-text"));
        QTRY_COMPARE(item("board-comment-text")->property("text").toString(), text);
        click("board-detail-close");

        click("board-new");
        QTRY_VERIFY(item("board-create-title"));
        item("board-create-title")->setProperty("text", "Проверка создания");
        item("board-create-description")->setProperty("text", "Описание");
        QTRY_VERIFY(item("board-create-project")->isEnabled());
        choose("board-create-project", Qt::Key_Down);
        QTRY_COMPARE(item("board-create-project")->property("value").toString(), "1");
        choose("board-create-source", Qt::Key_Down);
        QTRY_COMPARE(item("board-create-project")->property("value").toString(), "");
        QTRY_COMPARE(item("board-create-title")->property("text").toString(), "Проверка создания");
        QTRY_VERIFY(item("board-create-submit")->isEnabled());
        click("board-create-submit");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 13);
        QTRY_VERIFY(item("board-detail-title"));
        QTRY_COMPARE(item("board-detail-title")->property("text").toString(), "Проверка создания");
    }
};

QTEST_MAIN(ChatTest)
#include "smoke.moc"
