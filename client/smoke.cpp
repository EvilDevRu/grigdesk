#include "windowTest.h"
#include "terminal/terminalScreen.h"
#include "terminal/terminalView.h"
#include "settingsFixture.h"

#include <QBuffer>
#include <QClipboard>

class ChatTest final : public WindowTest {
    Q_OBJECT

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

    // Сначала показываем поле в области прокрутки, чтобы центр клика
    // не совпал с закреплённой кнопкой действия на маленьком экране.
    void scrollToSetting(const QString &name) {
        QTest::qWait(50);
        auto *area = item("settingsScroll");
        auto *field = item(name);
        QVERIFY2(area && field, qPrintable(name));
        const auto top = field->mapToItem(area, QPointF()).y();
        const auto current = area->property("contentY").toReal();
        const auto last = area->property("contentHeight").toReal() - area->height();
        const auto next = qMax(0., qMin(last, current + top - area->height() / 3));
        area->setProperty("contentY", next);
    }

    /**
     * Меню вкладок заменяет строку кнопок в узком или низком окне.
     * Переход проверяется тем же вводом, что используется с клавиатуры.
     */
    void settingsTab(int tab) {
        QTest::qWait(45);
        auto *choice = item("settingsTabs");
        if (choice && choice->isVisible()) {
            click("settingsTabs");
            QTest::keyClick(window, Qt::Key_Home);
            for (int step = 0; step < tab; ++step) {
                QTest::keyClick(window, Qt::Key_Down);
            }
            QTest::keyClick(window, Qt::Key_Return);
        } else if (item("customize-left")) {
            click(tab ? "customize-right" : "customize-left");
        } else {
            click(QString("settingsTab-%1").arg(tab));
        }
    }

    // Снимки делаются до ввода синтетического ключа. Ввод проверяется
    // настоящим событием клавиатуры, ответ завершает только эту попытку.
    void checkProfileWizard(SettingsFixture &fixture) {
        click("section-agents");
        settingsTab(1);
        QTRY_VERIFY(item("settingsAddProfile") && item("settingsAddProfile")->isEnabled());
        snapshot("preferences-profiles", "settingsSurface");
        window->resize(390, 844);
        QTRY_VERIFY(item("settingsAgentChoice") && item("settingsAgentChoice")->isVisible());
        snapshot("preferences-profiles-phone");
        window->resize(1440, 960);
        QTRY_VERIFY(!item("settingsAgentChoice")->isVisible());
        click("settingsAddProfile");
        QTRY_VERIFY(item("settingsProfileName") && item("settingsProfileName")->isVisible());
        item("settingsProfileName")->setProperty("text", "Atlas");
        snapshot("preferences-profile-add", "settingsSurface");
        click("settingsDialogProceed");
        QTRY_VERIFY(item("settingsCredential-token") && item("settingsCredential-token")->isVisible());
        auto *input = item("settingsCredential-token");
        QVERIFY(input->property("echoMode").toInt() != 0);
        snapshot("preferences-profile-input", "settingsSurface");
        click("settingsCredential-token");
        QTest::keyClick(window, Qt::Key_Q);
        QTRY_VERIFY(item("settingsDialogProceed")->isEnabled());
        click("settingsDialogProceed");
        QTRY_COMPARE(fixture.submitted, 1);
        QTRY_VERIFY(!item("settingsCredential-token"));
        click("settingsDialogProceed");
        QTRY_VERIFY(!item("settingsProfileName") || !item("settingsProfileName")->isVisible());
        QVERIFY(!item("reviewSettings")->isVisible());
    }

    // Секрет видит только тестовый обработчик. После пробы поле остаётся
    // доступным для сохранения, при закрытии форма полностью уничтожается.
    void checkChannelForms(SettingsFixture &fixture) {
        click("section-integrations");
        QTRY_VERIFY(item("setupTracker-atlas") && item("setupTracker-atlas")->isVisible());
        click("setupTracker-atlas");
        QTRY_VERIFY(item("trackerField-secret") && item("trackerField-secret")->isVisible());
        QVERIFY(item("trackerField-secret")->property("echoMode").toInt() != 0);
        snapshot("preferences-tracker", "settingsSurface");
        click("trackerField-secret");
        QTest::keyClick(window, Qt::Key_Q);
        click("trackerTest");
        QTRY_COMPARE(fixture.checked, 1);
        QCOMPARE(fixture.configured, 0);
        QTRY_VERIFY(item("settingsDialogProceed")->isEnabled());
        click("settingsDialogProceed");
        QTRY_COMPARE(fixture.configured, 1);
        QTRY_VERIFY(!item("trackerField-secret"));
        settingsTab(1);
        QTRY_VERIFY(item("channelConnect") && item("channelConnect")->isEnabled());
        click("channelConnect");
        QTRY_VERIFY(item("channelToken") && item("channelToken")->isVisible());
        QVERIFY(item("channelToken")->property("echoMode").toInt() != 0);
        snapshot("preferences-github", "settingsSurface");
        item("channelRepo")->setProperty("text", "sample");
        click("channelToken");
        QTest::keyClick(window, Qt::Key_Q);
        item("channelOwner")->setProperty("text", "sample-owner");
        QTRY_VERIFY(item("settingsDialogProceed")->isEnabled());
        item("channelOwner")->setProperty("text", "sample owner");
        QTRY_VERIFY(item("channelGithubInvalid")->isVisible());
        QVERIFY(!item("settingsDialogProceed")->isEnabled());
        QTest::keyClick(window, Qt::Key_Return);
        QCOMPARE(fixture.githubConnects, 0);
        click("settingsDialogCancel");
        settingsTab(2);
        QTRY_VERIFY(item("channelDisconnect") && item("channelDisconnect")->isEnabled());
        click("channelDisconnect");
        click("settings-cancel");
    }

    // Установка завершилась на другой странице, когда список уже был
    // загружен. Состояние очереди и навигация должны обновиться по одному разу.
    void checkPackageAfterSection(SettingsFixture &fixture) {
        auto *search = item("settingsSearch");
        QVERIFY(search);
        search->setProperty("text", QStringLiteral("Отчёты по проектам"));
        QTRY_VERIFY(item("result-reports/enabled"));
        search->setProperty("text", "");
        QVERIFY(!item("rail-published"));

        const auto reads = fixture.pluginReads;
        fixture.finishedAway = true;
        click("section-plugins");
        QTRY_VERIFY(item("plugin-published") && item("plugin-published")->isVisible());
        QTRY_VERIFY(item("rail-published") && item("rail-published")->isVisible());
        QCOMPARE(fixture.pluginReads, reads + 2);

        click("reloadPlugins");
        QTRY_COMPARE(fixture.pluginReads, reads + 4);
        fixture.finishedAway = false;
    }

    // Отказ в диалоге проверки пакета не отправляет apply и позволяет
    // вернуться к той же операции без второго запроса загрузки.
    void checkPackageReview(SettingsFixture &fixture) {
        click("section-plugins");
        QTRY_VERIFY(item("packageAdd") && item("packageAdd")->isEnabled());
        click("packageAdd");
        QTRY_VERIFY(item("packageUrl") && item("packageUrl")->isVisible());
        item("packageUrl")->setProperty("text", "https://example.org/plugins/issues.git");
        click("settingsDialogProceed");
        QTRY_VERIFY(item("packageVersion") && item("packageVersion")->isVisible());
        snapshot("preferences-plugin-install", "settingsSurface");
        click("settingsDialogProceed");
        QTRY_COMPARE(fixture.prepared, 1);
        QTRY_VERIFY(item("packageReview") && item("packageReview")->isVisible());
        click("packageReview");
        snapshot("preferences-plugin-review", "settingsSurface");
        click("settings-cancel");
        QCOMPARE(fixture.applied, 0);
        click("packageReview");
        click("settings-confirm");
        QTRY_COMPARE(fixture.applied, 1);
        QCOMPARE(fixture.prepared, 1);
        QTRY_VERIFY(!item("packageReview")->isVisible());
        QTRY_VERIFY(item("pref-reports/field/completed"));
        snapshot("preferences-plugins", "settingsSurface");
        window->resize(390, 844);
        QTRY_VERIFY(item("settingsPluginChoice") && item("settingsPluginChoice")->isVisible());
        snapshot("preferences-plugins-phone");
        window->resize(1440, 960);
        QTRY_VERIFY(!item("settingsPluginChoice")->isVisible());
        click("pref-reports/field/completed");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(fixture.saved, 1);
        QVERIFY(fixture.completed);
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
        snapshot("connection-lost");
        fixture.listen();
        QTRY_VERIFY_WITH_TIMEOUT(window->property("connected").toBool(), 8500);
        QTRY_VERIFY(item("send")->isEnabled());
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
        settingsTab(2);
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
        settingsTab(2);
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
        settingsTab(2);
        choose("pref-language", Qt::Key_Down);
        settingsTab(0);
        click("theme-1");
        settingsTab(1);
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
            settingsTab(2);
            click("pref-systemFrame");
            QTRY_VERIFY(!window->flags().testFlag(Qt::FramelessWindowHint));
            QTRY_VERIFY(!tool->flags().testFlag(Qt::FramelessWindowHint));
            QVERIFY(!controls->isVisible() && !item("windowControls")->isVisible());
            QVERIFY(!item("windowDrag")->isVisible());
            QVERIFY(!window->property("prefs").toMap().value("systemFrame").toBool());
            QTest::keyClick(window, Qt::Key_Escape);
            click("settings-confirm");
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
            settingsTab(2);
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
        settingsTab(2);
        QVERIFY(item("pref-systemFrame")->property("checked").toBool());
        click("resetSettings");
        click("applySettings");
        QTRY_VERIFY(window->flags().testFlag(Qt::FramelessWindowHint));
        QTRY_VERIFY(item("windowControls")->isVisible());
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
        settingsTab(1);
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
        settingsTab(1);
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
        settingsTab(2);
        choose("pref-language", Qt::Key_Down);
        settingsTab(0);
        click("theme-1");
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "en");
        click("board-kanban");
        QTRY_VERIFY(item("board-cards-doing"));
        snapshot("tasks-light");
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
        click("settingsSection");
        click("section-about");
        settingsTab(2);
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
     * Общий черновик охватывает несколько вкладок и оба хранилища. На сервер
     * уходит только подтверждённая часть, затронутую строку можно снять отдельно.
     */
    void settingsDraft() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        click("tint-1");
        snapshot("preferences-style", "settingsSurface");
        click("section-messages");
        choose("pref-preferred", Qt::Key_Down);
        snapshot("preferences-chat", "settingsSurface");
        click("section-automation");
        QTRY_VERIFY(item("pref-pipelineAutoStart") && item("pref-pipelineAutoStart")->isVisible());
        const auto first = item("pref-pipelineAutoStart")->property("checked").toBool();
        click("pref-pipelineAutoStart");
        QTRY_COMPARE(item("pref-pipelineAutoStart")->property("checked").toBool(), !first);
        snapshot("preferences-automation", "settingsSurface");
        click("reviewSettings");
        QTRY_VERIFY(item("undo-preferred") && item("undo-pipelineAutoStart"));
        snapshot("preferences-changes", "settingsSurface");
        click("undo-preferred");
        QTRY_VERIFY(!item("undo-preferred"));
        click("result-pipelineAutoStart");
        QTRY_VERIFY(item("pref-pipelineAutoStart"));
        QCOMPARE(item("pref-pipelineAutoStart")->property("checked").toBool(), !first);
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(window->property("prefs").toMap().value("tint").toInt(), 1);
        QCOMPARE(window->property("prefs").toMap().value("preferred").toString(), "");
        click("settings");
        click("section-automation");
        QTRY_VERIFY(item("pref-pipelineAutoStart") && item("pref-pipelineAutoStart")->isVisible());
        QCOMPARE(item("pref-pipelineAutoStart")->property("checked").toBool(), !first);
        click("pref-pipelineAutoStart");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    // Системное закрытие оставляет черновик до явного решения. После
    // подтверждения закрывается главное окно и профиль сохраняет прежнюю тему.
    void settingsWindowClose() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(window->property("ready").toBool());
        const auto theme = window->property("prefs").toMap().value("theme").toInt();
        click("settings");
        click("section-appearance");
        click(QString("theme-%1").arg((theme + 1) % 4));
        QTRY_VERIFY(item("reviewSettings") && item("reviewSettings")->isVisible());

        window->close();
        QTRY_VERIFY(item("settings-confirm") && item("settings-confirm")->isVisible());
        QVERIFY(window->isVisible());
        window->close();
        QTRY_VERIFY(!item("settings-confirm") || !item("settings-confirm")->isVisible());
        QVERIFY(window->isVisible());
        window->close();
        click("settings-confirm");
        QTRY_VERIFY(!window->isVisible());
        QCOMPARE(window->property("prefs").toMap().value("theme").toInt(), theme);
    }

    /**
     * Тестовый HTTP-сервер проверяет сквозной путь от доступного элемента
     * на экране до подтверждения сервера. Реальные установки не участвуют.
     */
    void settingsOnline() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        SettingsFixture fixture;
        fixture.server.install();
        fixture.server.listen();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(item("card-0"));
        click("settings");
        checkProfileWizard(fixture);
        QVERIFY(!QTest::currentTestFailed());
        click("section-connection");
        settingsTab(1);
        QTRY_VERIFY(item("pairDevice") && item("pairDevice")->isEnabled());
        snapshot("preferences-devices", "settingsSurface");
        click("pairDevice");
        QTRY_VERIFY(item("settingsPairName") && item("settingsPairName")->isVisible());
        item("settingsPairName")->setProperty("text", QStringLiteral("Планшет"));
        click("settingsDialogProceed");
        QTRY_VERIFY(item("settingsPairAddress")->property("readOnly").toBool());
        click("settingsDialogProceed");
        auto *clipboard = QGuiApplication::clipboard();
        QTRY_VERIFY(clipboard->text().contains("synth-pair-window-settings"));
        clipboard->clear();
        click("settingsDialogCancel");
        for (const auto &query : {QStringLiteral("synth-pair-window-settings"), QStringLiteral("Команда")}) {
            item("settingsSearch")->setProperty("text", query);
            QTRY_VERIFY(item("settingsResults"));
            QTRY_COMPARE(item("settingsResults")->property("resultCount").toInt(), 0);
        }
        item("settingsSearch")->setProperty("text", "");
        checkChannelForms(fixture);
        QVERIFY(!QTest::currentTestFailed());
        checkPackageAfterSection(fixture);
        QVERIFY(!QTest::currentTestFailed());
        checkPackageReview(fixture);
    }

    /**
     * На всех страницах проверяются в том числе пустые ответы автономного
     * режима, недоступные действия и совместимость со второй локалью.
     */
    void settingsSections() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        const QList<QPair<QString, int>> sections = {
            {"appearance", 3}, {"sidebars", 2}, {"messages", 3}, {"editor", 2},
            {"alerts", 2}, {"shortcuts", 2},
            {"automation", 5}, {"integrations", 5}, {"tools", 4}, {"speech", 3}, {"plugins", 2},
            {"system", 5}, {"connection", 3}, {"agents", 7}, {"about", 3}
        };
        for (const auto &[name, count] : sections) {
            click("section-" + name);
            QTRY_COMPARE(item("settingsHeader")->property("tabCount").toInt(), count);
            if (name == "sidebars") {
                QCOMPARE(item("customize-left")->property("text").toString(), "Left menu");
            }
            for (int i = 0; i < count; ++i) {
                if (i) {
                    settingsTab(i);
                }
                QTest::qWait(70);
                snapshot(QString("preferences-%1-%2").arg(name).arg(i), "settingsSurface");
            }
        }
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    /**
     * Поиск переводит на конкретную настройку, даже когда меню и страница
     * не помещаются рядом. Назад сначала закрывает результаты поиска.
     */
    void settingsPhone() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        window->resize(390, 844);
        QTest::keyClick(window, Qt::Key_Comma, Qt::ControlModifier);
        QTRY_VERIFY(item("settingsSection") && item("settingsSection")->isVisible());
        snapshot("preferences-phone");
        click("settingsFindButton");
        QTRY_VERIFY(item("settingsSearch")->hasActiveFocus());
        item("settingsSearch")->setProperty("text", "Порог сжатия");
        QTRY_VERIFY(item("result-stageAutoCompactWindow"));
        snapshot("preferences-phone-search");
        click("result-stageAutoCompactWindow");
        QTRY_VERIFY(item("pref-stageAutoCompactWindow") && item("pref-stageAutoCompactWindow")->isVisible());
        QTRY_VERIFY(item("settingsTabs")->isVisible() && !item("settingsTab-0")->isVisible());
        QTRY_VERIFY(item("pref-stageAutoCompactWindow")->hasActiveFocus());
        snapshot("preferences-phone-field");
        click("pref-chatLiveSessions");
        click("reviewSettings");
        QTRY_VERIFY(item("undo-chatLiveSessions"));
        snapshot("preferences-phone-review");
        click("closeSettings");
        click("settings-cancel");
        QVERIFY(window->property("dialogOpen").toBool());
        click("closeSettings");
        click("settings-confirm");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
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
            settingsTab(1);
            choose("pref-weight", Qt::Key_End);
            settingsTab(2);
            choose("pref-motion", Qt::Key_Home);
            settingsTab(0);
            choose("pref-rounding", Qt::Key_Up);
            settingsTab(1);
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
        click("theme-3");
        QTRY_COMPARE(window->color(), QColor(Qt::black));
        QCOMPARE(window->property("prefs").toMap().value("theme").toInt(), 0);
        click("tint-2");
        click("density-2");
        settingsTab(1);
        choose("pref-scale", Qt::Key_Down);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.1);
        click("section-messages");
        settingsTab(1);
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
        click("settings-confirm");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(window->color(), original);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.0);
        QTRY_VERIFY(item("rail-board") && item("rail-shelf"));
        QTRY_COMPARE(item("thread")->width(), 780);
        click("settings");
        click("theme-3");
        click("tint-2");
        click("applySettings");
        QTRY_COMPARE(window->color(), QColor(Qt::black));
        snapshot("oled");
        click("settings");
        click("theme-2");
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
        settingsTab(2);
        QTRY_VERIFY(item("pref-language") && item("pref-language")->width() > 150);
        QTRY_VERIFY(item("pref-language")->mapToScene(QPointF()).x() < 1000);
        settingsTab(0);
        snapshot("settings");
        click("density-0");
        click("section-messages");
        snapshot("settings-messages");
        QVERIFY(item("section-connection"));
        click("section-about");
        QCOMPARE(item("clientVersion")->property("text").toString(),
                 QStringLiteral("GrigDesk Qt  ") + QCoreApplication::applicationVersion());
        snapshot("about");
        click("section-agents");
        snapshot("agents");
        item("settingsSearch")->setProperty("text", "Клавиши");
        QTRY_VERIFY(item("result-keyNew"));
        snapshot("settings-hotkeys-search", "settingsSurface");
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
        settingsTab(2);
        choose("pref-language", Qt::Key_Down);
        settingsTab(0);
        scrollToSetting("pref-density");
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
        click("theme-1");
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
            settingsTab(2);
            choose("pref-language", Qt::Key_Down);
            settingsTab(0);
            click("density-0");
            click("theme-1");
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
