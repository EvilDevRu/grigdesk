#include "bridge.h"
#include "terminal/terminalScreen.h"
#include "terminal/terminalView.h"

#include <QClipboard>
#include <QDir>
#include <QQuickItem>
#include <QQuickWindow>
#include <QSettings>
#include <QTest>
#include <QTemporaryDir>
#include <QTextDocument>

/**
 * Делегаты списка принадлежат визуальному дереву. Поиск через parentItem
 * охватывает как сами строки, так и заголовки внутри ListView.
 */
static QQuickItem *findItem(QQuickItem *root, const QString &name) {
    if (root->objectName() == name) {
        return root;
    }

    for (auto *child : root->childItems()) {
        if (auto *found = findItem(child, name)) {
            return found;
        }
    }
    return nullptr;
}

class ChatTest final : public QObject {
    Q_OBJECT
    QQuickWindow *window = nullptr;
    QTemporaryDir config;

    QQuickItem *item(const QString &name) {
        return findItem(window->contentItem(), name);
    }

    /**
     * В режиме offscreen нет оконного менеджера. При переходе между окнами
     * указываем, какое из них получит клавиши после синтетического клика.
     */
    void activate(QQuickWindow *target) {
        window = target;
        window->requestActivate();
        QTRY_COMPARE(QGuiApplication::focusWindow(), window);
    }

    /**
     * Клик должен проходить через геометрию окна. Прямой вызов сигнала
     * скрыл бы перекрытие кнопки и ошибки переключения раскладки.
     */
    void click(const QString &name) {
        QTRY_VERIFY(item(name));
        QTest::qWait(45);
        auto *target = item(name);
        QVERIFY(target && target->isVisible());
        QVERIFY(target->isEnabled());
        const auto center = target->mapToScene(target->boundingRect().center()).toPoint();
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, center);
    }

    /**
     * Снимки создаются только по явной просьбе, в переданной папке.
     * Проверка всегда открывает встроенные тестовые данные.
     */
    void snapshot(const QString &name) {
        const auto path = qEnvironmentVariable("GRIGDESK_QT_SNAPSHOTS");
        if (path.isEmpty()) {
            return;
        }
        QTest::qWait(100);
        QVERIFY(window->grabWindow().save(QDir(path).filePath(name + ".png")));
    }

    /**
     * Движение идёт в координатах окна. Разделитель сам меняет своё положение
     * на каждом шаге, поэтому вычислять путь от предмета заново нельзя.
     */
    void drag(const QString &name, int distance) {
        auto *target = item(name);
        QVERIFY(target && target->isVisible());
        const auto center = target->mapToScene(target->boundingRect().center()).toPoint();
        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, center);
        for (int step = 1; step <= 4; ++step) {
            QTest::mouseMove(window, center + QPoint(distance * step / 4, 0), 12);
        }
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, center + QPoint(distance, 0));
    }

    /**
     * Используем виртуальное касание, чтобы проверить захват жеста в ListView.
     * Путь начинается внутри содержимого, не задевая редактор и кнопки меню.
     */
    void swipe(QPoint start, QPoint delta) {
        static auto *device = QTest::createTouchDevice();
        auto events = QTest::touchEvent(window, device, false);
        events.press(0, start, window).commit();
        for (int step = 1; step <= 6; ++step) {
            events.move(0, start + delta * step / 6, window).commit();
            QTest::qWait(12);
        }
        events.release(0, start + delta, window).commit();
    }

    void choose(const QString &name, Qt::Key key) {
        click(name);
        QTest::keyClick(window, key);
        QTest::keyClick(window, Qt::Key_Return);
    }

private slots:
    void initTestCase() {
        QCoreApplication::setApplicationVersion(QStringLiteral(GRIGDESK_CLIENT_VERSION));
        QVERIFY(config.isValid());
        QSettings::setPath(QSettings::NativeFormat, QSettings::SystemScope, config.path());
    }

    /**
     * У каждого сценария свой профиль. Задаём путь через QSettings,
     * поскольку Qt кэширует каталог из XDG_CONFIG_HOME при первом обращении.
     */
    void init() {
        const auto path = QDir(config.path()).filePath(QTest::currentTestFunction());
        QVERIFY(QDir().mkpath(path));
        QSettings::setPath(QSettings::NativeFormat, QSettings::UserScope, path);
    }

    /**
     * Принудительный язык должен иметь приоритет над сохранённым профилем.
     * Загрузка окна с таким параметром не меняет язык будущих запусков.
     */
    void startupLanguage() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true);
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
    }

    /**
     * Проверяем доступность всех восьми захватов и крайние размеры с открытой перепиской.
     * Пустое место между кнопками должно работать так же, как системный заголовок.
     */
    void windowChrome() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru");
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
     * Предпросмотр действует одновременно на оба окна. Отмена сохраняет прежний
     * вид, подтверждённая настройка остаётся при следующем запуске.
     */
    void windowFramePreference() {
        QTest::failOnWarning(QRegularExpression(".*"));
        {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "ru");
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            QTRY_VERIFY(window->property("ready").toBool());
            QTRY_VERIFY(item("rail-code"));
            click("rail-code");
            auto *panel = item("toolPanel");
            QVERIFY(panel && item("dock-search"));
            item("dock-search")->setProperty("text", "mobile");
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
            QCOMPARE(item("dock-search")->property("text").toString(), "mobile");

            click("dock-detach");
            QTRY_COMPARE(panel->window(), tool);
            QVERIFY(QTest::qWaitForWindowExposed(tool));
            QVERIFY(tool->close());
            QTRY_COMPARE(panel->window(), window);
            QTRY_VERIFY(!tool->isVisible());
            activate(main);
            QCOMPARE(item("dock-search")->property("text").toString(), "mobile");
            click("settings");
            click("pref-systemFrame");
            click("applySettings");
            QTRY_VERIFY(!window->flags().testFlag(Qt::FramelessWindowHint));
        }
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true);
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
     * Доска и песочницы загружаются по требованию. При переходе остаются
     * только настройки списка, при возврате получаем свежие данные.
     */
    void moduleLifecycle() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru");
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
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 2);
        const auto search = QStringLiteral("Мобильная");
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
        click("section-refresh");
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
        loadClient(engine, 0, "ru");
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
        loadClient(engine, 0, "ru");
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
        loadClient(engine, 0, "en", true);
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
        loadClient(engine, 0, "ru");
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
        loadClient(engine, 0, "ru");
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("rail-code"));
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
                                "browser", "inbox", "security-audit"}) {
            click(QString("rail-") + name);
            QTRY_COMPARE(section->property("page").toString(), name);
            QVERIFY(section->isVisible());
            QVERIFY(!item("conversation")->isVisible());
            if (QString(name) != "browser") {
                QTRY_VERIFY(item("section-list")->property("count").toInt() > 0);
            }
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

        for (const auto &name : {"shelf", "ssh", "db", "docker", "terminal", "performance-audit",
                                "s2-emulator", "studio3d", "code"}) {
            click(QString("rail-") + name);
            QTRY_COMPARE(dock->property("page").toString(), name);
            QVERIFY(dock->isVisible() && item("conversation")->isVisible());
            if (QString(name) != "terminal") {
                QTRY_VERIFY(item("dock-list")->property("count").toInt() > 0);
            }
        }
        snapshot("dock");
        click("dock-row-0");
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        QCOMPARE(item("formRepo")->property("value").toString(), "mobile");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("dock-expand");
        QTRY_VERIFY(!item("conversation")->isVisible());
        click("dock-expand");
        QTRY_VERIFY(item("conversation")->isVisible());
        click("rail-code");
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
        QTRY_VERIFY(item("entry-code"));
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
        QTRY_VERIFY(item("entry-code"));
        QCOMPARE(item("menuSearch")->property("text").toString(), "");
        click("entry-code");
        QTRY_VERIFY(dock->isVisible());
        click("dock-close");
        QTRY_VERIFY(item("conversation")->isVisible());
    }

    /**
     * Витрина использует тот же черновик, что и форма. Изменение радиуса
     * до подтверждения видно в самом чате, закрытие возвращает исходный вид.
     */
    void uiKit() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru");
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
            loadClient(engine, 0, "ru");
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
        loadClient(engine, 0, "ru");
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
        loadClient(engine, 0, "ru");
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("rail-code"));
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
        click("toggle-code");
        QTRY_VERIFY(!item("rail-code"));
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(window->color(), original);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.0);
        QTRY_VERIFY(item("rail-board") && item("rail-code"));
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
        loadClient(engine, 0, "ru");
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("rail-code"));
        window->resize(1440, 900);
        const auto draft = QStringLiteral("А если при отправке пропадёт сеть?");
        item("input")->setProperty("text", draft);
        snapshot("chat");
        drag("listDivider", 38);
        QTRY_COMPARE(window->property("listWidth").toInt(), 358);
        click("rail-code");
        snapshot("chat-dock");
        drag("dockDivider", -42);
        QTRY_COMPARE(window->property("dockWidth").toInt(), 346);
        click("rail-ssh");
        QTRY_COMPARE(window->property("dockWidth").toInt(), 304);
        click("rail-code");
        QTRY_COMPARE(window->property("dockWidth").toInt(), 346);
        item("dock-search")->setProperty("text", "mobile");
        auto *panel = item("toolPanel");
        click("dock-detach");
        QTRY_VERIFY(panel->window() != window);
        auto *other = panel->window();
        QVERIFY(other && QTest::qWaitForWindowExposed(other));
        QCOMPARE(findItem(other->contentItem(), "dock-search")->property("text").toString(), "mobile");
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
        QCOMPARE(item("dock-search")->property("text").toString(), "mobile");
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
        loadClient(engine, 0, "ru");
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
        click("section-connection");
        QCOMPARE(item("clientVersion")->property("text").toString(),
                 QStringLiteral("GrigDesk Qt  ") + QCoreApplication::applicationVersion());
        snapshot("connection");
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
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        QVERIFY(item("toolPanel")->isVisible());
        click("rail-chats");
        click("dock-close");
        QTRY_COMPARE(thread->property("count").toInt(), 3);
    }

    /**
     * Сохраняем язык, оформление и ширины обычными действиями в окне.
     * После уничтожения первого движка новый читает тот же профиль с диска.
     */
    void reopen() {
        QTest::failOnWarning(QRegularExpression(".*"));
        {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "ru");
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            QTRY_VERIFY(window->property("ready").toBool());
            QCOMPARE(window->property("language").toString(), "ru");

            drag("listDivider", 38);
            QTRY_COMPARE(window->property("listWidth").toInt(), 358);
            click("rail-code");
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
        loadClient(engine, 0, "ru");
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        QCOMPARE(root->property("language").toString(), "en");
        QCOMPARE(root->property("prefs").toMap().value("density").toInt(), 0);
        QCOMPARE(root->property("prefs").toMap().value("theme").toInt(), 1);
        const auto widths = root->property("widths").toMap();
        QCOMPARE(widths.value("list").toInt(), 358);
        QCOMPARE(widths.value("tool:code").toInt(), 346);
    }
};

QTEST_MAIN(ChatTest)
#include "smoke.moc"
