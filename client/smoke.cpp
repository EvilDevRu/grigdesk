#include "windowTest.h"
#include "chat/textFormatter.h"
#include "audio/speechRecording.h"
#include "terminal/terminalScreen.h"
#include "terminal/terminalView.h"
#include "settingsFixture.h"
#include "speechFixture.h"
#include "storageFixture.h"
#include "agentInstallFixture.h"

#include <QAbstractTextDocumentLayout>
#include <QBuffer>
#include <QClipboard>
#include <QCryptographicHash>
#include <QDateTime>
#include <QFile>
#include <QFont>
#include <QPointer>
#include <QQmlExpression>
#include <QScreen>
#include <QScopeGuard>
#include <QSignalSpy>
#include <QStandardPaths>
#include <QTextBlock>
#include <QtMath>
#include <QtTest/qtestwheel.h>

#include <algorithm>

static QQuickItem *findItemByProperty(QQuickItem *root, const QString &prefix,
                                      const char *name, const QVariant &value) {
    if (root->objectName().startsWith(prefix) && root->property(name) == value) {
        return root;
    }
    for (auto *child : root->childItems()) {
        if (auto *found = findItemByProperty(child, prefix, name, value)) {
            return found;
        }
    }
    return nullptr;
}

class ChatTest final : public WindowTest {
    Q_OBJECT

    /**
     * Ненулевая прокрутка возможна и в конце совсем другого раздела.
     * Ищем самостоятельный заголовок в тексте и проверяем его положение в окне.
     */
    bool guideHeadingVisible(const QString &title) {
        auto *article = item("guideArticle");
        auto *quick = article ? article->property("textDocument").value<QQuickTextDocument *>() : nullptr;
        if (!quick || !quick->textDocument()) {
            return false;
        }

        auto *document = quick->textDocument();
        for (auto block = document->begin(); block.isValid(); block = block.next()) {
            if (block.text() == title) {
                const auto rect = document->documentLayout()->blockBoundingRect(block);
                return itemBounds("guideViewport").contains(article->mapToScene(rect.center()));
            }
        }
        return false;
    }

    /**
     * Ключ и пароль существуют только у одноразовой локальной базы фикстуры.
     * Проверка входа не передаёт пароль следующему открытию рабочей сессии.
     */
    void databaseLogin(bool probe) {
        click("db-entry-0");
        QTRY_VERIFY(item("db-password") && item("db-password")->isVisible());
        const auto password = qEnvironmentVariable("GRIGDESK_QT_TEST_DB_PASSWORD");
        QVERIFY(!password.isEmpty());
        if (probe) {
            item("db-password")->setProperty("text", password);
            click("db-test-connection");
            QTRY_VERIFY(item("db-test-result")->isVisible());
            QVERIFY(item("db-password")->property("text").toString().isEmpty());
            snapshot("mysql-connect", "databasePanel");
        }
        item("db-password")->setProperty("text", password);
        click("db-submit");
        QTRY_VERIFY(item("db-table-0"));
        QTRY_COMPARE(item("db-table-0")->property("text").toString(), "cache");
        click("db-table-0");
        QTRY_VERIFY(item("db-row-0"));
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 100);
    }

    /**
     * Итоговый набор SQL, свойства и фильтр живут в разных вкладках.
     * Во время переходов число запросов проверяется и на стороне Fastify.
     */
    void databaseBrowse() {
        click("db-row-0");
        QTRY_VERIFY(item("db-inspector")->isVisible());
        QTRY_VERIFY(item("db-json")->isVisible());
        QVERIFY(!item("db-edit-cell")->isVisible());
        const auto text = [this] { return item("db-value")->property("text").toString(); };
        QTRY_VERIFY(text().contains("9007199254740993") && text().contains('\n'));
        snapshot("mysql-data", "databasePanel");
        click("db-raw");
        QTRY_VERIFY(!text().contains('\n'));
        QTest::keyClick(window, Qt::Key_F4);
        QTRY_VERIFY(!item("db-inspector")->isVisible());
        click("db-as-text");
        QTRY_VERIFY(item("db-text-result")->isVisible());
        QTRY_VERIFY(item("db-text-result")->property("text").toString().contains("report:000"));
        click("db-copy-csv");
        QTRY_VERIFY(QGuiApplication::clipboard()->text().contains("\"key\",\"value\",\"expiration\""));
        click("db-as-grid");
        click("db-next");
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 25);
        QTRY_VERIFY(item("db-statement")->property("text").toString().endsWith("OFFSET 100"));
        click("db-prev");
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 100);
        item("db-where")->setProperty("text", "missing_column = 1");
        click("db-apply-where");
        QTRY_VERIFY(item("db-notice")->isVisible());
        QTRY_VERIFY(item("db-where")->isVisible());
        QCOMPARE(item("db-where")->property("text").toString(), "missing_column = 1");
        QCOMPARE(item("db-rows")->property("count").toInt(), 100);
        QCOMPARE(item("db-statement")->property("text").toString(), "SELECT * FROM `cache` LIMIT 100");
        snapshot("mysql-filter-error", "databasePanel");
        item("db-where")->setProperty("text", "expiration >= 1800000120");
        click("db-apply-where");
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 5);
        snapshot("mysql-where", "databasePanel");
        click("db-mode-structure");
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 3);
        click("db-section-columns");
        QTRY_COMPARE(item("db-column-0")->property("text").toString(), "name");
        QTRY_COMPARE(item("db-column-6")->property("text").toString(), "comment");
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 3);
        snapshot("mysql-columns", "databasePanel");
        click("db-section-indexes");
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 2);
        snapshot("mysql-indexes", "databasePanel");
        click("db-section-ddl");
        QTRY_VERIFY(item("db-ddl")->property("text").toString().contains("CREATE TABLE"));
        snapshot("mysql-ddl", "databasePanel");
        click("db-mode-diagram");
        QTRY_VERIFY(item("db-node-projects"));
        snapshot("mysql-links", "databasePanel");
        click("db-node-projects");
        QTRY_VERIFY(item("db-row-0") && item("db-row-0")->isVisible());
        click("db-tab-0");
        QTRY_VERIFY(item("db-node-projects"));
        click("db-mode-data");
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 5);
        click("db-open-sql");
        QTRY_VERIFY(item("db-tab-2"));
        QTRY_VERIFY(item("db-statement")->property("text").toString().contains("WHERE"));
        const QString sql = "SELECT c.*\nFROM projects.cache AS c\nORDER BY c.expiration\nLIMIT 12";
        item("db-statement")->setProperty("text", sql);
        click("db-run");
        QTRY_COMPARE(item("db-rows")->property("count").toInt(), 12);
        click("db-as-text");
        click("db-tab-0");
        QTRY_VERIFY(item("db-where")->isVisible());
        QCOMPARE(item("db-where")->property("text").toString(), "expiration >= 1800000120");
        QCOMPARE(item("db-rows")->property("count").toInt(), 5);
        click("db-tab-2");
        QTRY_VERIFY(item("db-text-result")->isVisible());
        QCOMPARE(item("db-statement")->property("text").toString(), sql);
        snapshot("mysql-sql", "databasePanel");
    }

    /**
     * Отдельный брокер фикстуры обращается к настоящему соединению.
     * Пока разрешена только схема, SQL до очереди подтверждений не дойдёт.
     */
    void databaseAgent() {
        click("db-agent-access");
        QTRY_VERIFY(item("db-grant") && item("db-grant")->isEnabled());
        QVERIFY(!item("db-permit-data")->property("checked").toBool());
        snapshot("mysql-access", "databasePanel");
        click("db-grant");
        QTRY_VERIFY(item("db-agent-access") && item("db-agent-access")->property("checked").toBool());
        QVERIFY(!item("db-read-access")->property("checked").toBool());
        click("db-read-access");
        QTRY_VERIFY(item("db-read-access")->property("checked").toBool());
        QTRY_VERIFY(item("db-pending")->isVisible());
        snapshot("mysql-pending", "databasePanel");
        click("db-pending");
        QTRY_VERIFY(item("db-approve") && item("db-approve")->isEnabled());
        snapshot("mysql-approve", "databasePanel");
        click("db-approve");
        QTRY_VERIFY(item("db-pending")->isVisible());
        click("db-pending");
        QTRY_VERIFY(item("db-approve") && item("db-approve")->isVisible());
        QTRY_VERIFY(item("db-column-2") && item("db-column-2")->isVisible());
        QVERIFY(!item("db-approve")->isEnabled());
        click("db-column-0");
        click("db-column-2");
        QTRY_VERIFY(item("db-approve")->isEnabled());
        snapshot("mysql-share", "databasePanel");
        click("db-approve");
        QTRY_VERIFY(item("db-agent-access") && item("db-agent-access")->isVisible());
        click("db-read-access");
        QTRY_VERIFY(!item("db-read-access")->property("checked").toBool());
        QVERIFY(item("db-agent-access")->property("checked").toBool());
        snapshot("mysql-schema-only", "databasePanel");
        click("db-agent-access");
        QTRY_VERIFY(!item("db-agent-access")->property("checked").toBool());
    }

    /**
     * Два изменения направлены в первую строку после обратной сортировки.
     * Во второй раз фикстура уже изменила значение параллельной записью.
     */
    void databaseWrite() {
        QVERIFY(!item("db-agent-access")->isEnabled());
        for (const auto &value : {QString("edited ' ?"), QString("stale")}) {
            click("db-column-2");
            click("db-column-2");
            click("db-row-0");
            QTRY_VERIFY(item("db-edit-cell") && item("db-edit-cell")->isVisible());
            click("db-edit-cell");
            QTRY_VERIFY(item("db-cell-after"));
            item("db-cell-after")->setProperty("text", value);
            click("db-preview-edit");
            QTRY_VERIFY(item("db-confirm-edit") && item("db-confirm-edit")->isVisible());
            QTRY_VERIFY(item("db-update-plan")->property("text").toString().contains("LIMIT 1"));
            if (value != "stale") {
                snapshot("mysql-edit", "databasePanel");
            }
            click("db-confirm-edit");
            QTRY_VERIFY(!item("db-cell-after"));
            QTRY_VERIFY(item("db-row-0") && item("db-row-0")->isVisible());
            QTRY_VERIFY(!item("db-inspector")->isVisible());
            click("db-as-text");
            const auto expected = value == "stale" ? "concurrent" : "edited ' ?";
            QTRY_VERIFY(item("db-text-result")->property("text").toString().contains(expected));
            click("db-as-grid");
        }
        snapshot("mysql-conflict", "databasePanel");
    }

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
        click("sandbox-editor");
        QTRY_VERIFY(item("sandbox-editor-notice") && item("sandbox-editor-notice")->isVisible());
        QVERIFY(item("sandbox-editor-notice")->property("message").toString()
            .contains(QStringLiteral("Скопируйте путь и добавьте папку в «Проектах»")));
        QVERIFY(!item("editor-page"));
        snapshot("sandbox-independent-clone");
        click("sandbox-copy-path-0");
        QCOMPARE(QGuiApplication::clipboard()->text(), "/demo/web-t900");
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
     * Новую вкладку можно подготовить сразу в выбранном чате.
     * После закрытия вкладки форма должна остаться доступной.
     */
    void browserControls(const QString &url) {
        QTRY_VERIFY(item("browserPrepare")->isVisible());
        QTRY_VERIFY(item("browserPrepare")->isEnabled());
        QVERIFY(!item("browserFrame")->isVisible());
        QVERIFY(!item("browserTabs")->isVisible());
        QVERIFY(!item("browserPrepare")->property("text").toString().isEmpty());
        snapshot("browser-empty");
        click("browserPrepare");
        QTRY_VERIFY(item("browserAddress")->isVisible());
        item("browserAddress")->setProperty("text", url);
        QTRY_VERIFY(item("browserOpen")->isEnabled());
        click("browserOpen");
        QTRY_VERIFY(item("browserInput")->isVisible());
        QTRY_VERIFY(item("browserCanvas")->property("enabled").toBool());
        QVERIFY(item("browserTabs")->isVisible());
        QVERIFY(item("browserPrepare")->property("text").toString().isEmpty());
        snapshot("browser-prepared");
        drag("dockDivider", 232);
        QTRY_VERIFY(item("browserOrigin")->isVisible());
        QVERIFY(item("browserOrigin")->property("text").toString().contains(QUrl(url).authority()));
        snapshot("browser-narrow");
        QTRY_VERIFY(item("browserClose")->isEnabled());
        click("browserClose");
        QTRY_VERIFY(item("browserPrepare")->isVisible());
        QTRY_VERIFY(!item("browserFrame")->isVisible());
        QTRY_VERIFY(!item("browserTabs")->isVisible());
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

    QString settingsTabName(int tab) {
        if (item("agentTab-0") && item("agentTab-0")->isVisible()) {
            return QString("agentTab-%1").arg(tab);
        }
        if (item("customize-left")) {
            return tab ? "customize-right" : "customize-left";
        }

        return QString("settingsTab-%1").arg(tab);
    }

    /**
     * В тесном окне раздел исполнителей сохраняет отдельные кнопки.
     * В остальных разделах выбираем пункт меню с клавиатуры.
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
        } else {
            click(settingsTabName(tab));
        }
    }

    /**
     * Сравниваем границы в системе координат окна. Изменение насыщенности
     * текста не должно сдвигать соседние вкладки или включать меню выбора.
     */
    QList<QRectF> settingsNavigation() {
        const auto choice = itemBounds("settingsTabs");

        if (!choice.isEmpty()) {
            return {choice};
        }

        const int count = item("settingsHeader")->property("tabCount").toInt();
        QList<QRectF> result;

        for (int i = 0; i < count; ++i) {
            const auto rect = itemBounds(settingsTabName(i));

            if (rect.isEmpty()) {
                return {};
            }

            result.append(rect);
        }

        return result;
    }

    // У трёх исполнителей разные возможности MCP. Во время замены
    // каталога старый ответ не должен появляться в новой карточке.
    void checkMcp() {
        click("section-agents");
        settingsTab(6);
        QTRY_VERIFY(item("settingsMcp-Local") && item("settingsMcp-Local")->isVisible());
        click("settingsAgent-studio");
        QTRY_VERIFY(item("settingsMcpHint")->isVisible());
        QCOMPARE(item("settingsMcpHint")->property("text").toString(),
                 QStringLiteral("Нет подключённых серверов MCP."));
        QVERIFY(!item("settingsMcp-Local"));
        click("settingsAgent-north");
        QCOMPARE(item("settingsMcpHint")->property("text").toString(),
                 QStringLiteral("Исполнитель не предоставляет список MCP."));
        click("settingsAgent-atlas");
        QTRY_VERIFY(item("settingsMcp-Local") && item("settingsMcp-Local")->isVisible());
        QVERIFY(!item("settingsMcpHint")->isVisible());
        snapshot("preferences-mcp", "settingsSurface");
    }

    // Снимки делаются до ввода синтетического ключа. Ввод проверяется
    // настоящим событием клавиатуры, ответ завершает только эту попытку.
    void checkProfileWizard(SettingsFixture &fixture) {
        settingsTab(1);
        QTRY_VERIFY(item("settingsAddProfile") && item("settingsAddProfile")->isEnabled());
        snapshot("preferences-profiles", "settingsSurface");
        window->resize(390, 844);
        QTRY_VERIFY(itemBounds("settingsScroll").contains(itemBounds("settingsAgent-studio")));
        QVERIFY(!item("settingsAgentChoice"));
        snapshot("preferences-profiles-phone");
        window->resize(1440, 960);
        QTRY_VERIFY(item("settingsAgent-atlas")->property("selected").toBool());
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
        QVERIFY(!item("pref-driver/atlas")->isEnabled());
        QVERIFY(!item("pref-driver/broken")->isEnabled());
        QVERIFY(item("pref-driver/plain")->isEnabled());
        click("pref-driver/plain");
        QTRY_VERIFY(item("pref-driver/plain")->property("checked").toBool());
        QTRY_COMPARE(item("pref-default")->property("value").toString(), "plain");
        snapshot("preferences-first-board", "settingsSurface");
        click("pref-driver/plain");
        QTRY_COMPARE(item("pref-default")->property("value").toString(), "");
        QCOMPARE(item("pref-default")->property("displayText").toString(), QStringLiteral("Не выбрано"));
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
        QTRY_VERIFY(item("pref-driver/atlas") && item("pref-driver/atlas")->isEnabled());
        QVERIFY(!item("pref-driver/broken")->isEnabled());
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
     * На телефоне пример открывается из формы привязки и не наследует
     * каталог рабочих черновиков. Выход снова даёт доступ к той же форме.
     */
    void mobileDemo() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QQmlApplicationEngine engine;
        startup(engine);
        auto *root = engine.rootObjects().first();
        auto *landing = window;
        const auto workspace = [root]() {
            return root->property("workspace").value<QQuickWindow *>();
        };
        // Мобильная геометрия на Linux. Не записываем параметры в хранилище
        // профиля и не меняем тему остальных тестовых движков.
        QQmlExpression mobile(qmlContext(landing), landing,
            "minimumWidth = minimumWidth; minimumHeight = minimumHeight; "
            "Skin.touch = true; DeviceProfile.prefs = Object.assign({}, "
            "DeviceProfile.prefs, {systemFrame: true})");
        mobile.evaluate();
        QVERIFY2(!mobile.hasError(), qPrintable(mobile.error().toString()));
        const QSize phone(432, 768);
        landing->resize(phone);
        QTRY_VERIFY(item("tryDemo") && item("tryDemo")->isVisible());
        QTRY_VERIFY(item("privacyPolicy") && item("privacyPolicy")->isVisible());
        snapshot("mobile-pairing");
        click("tryDemo");
        QTRY_VERIFY(workspace());
        activate(workspace());
        QCOMPARE(window->size(), phone);
        QCOMPARE(window->property("port").toInt(), 0);
        QVERIFY(!window->property("machines").value<QObject *>());
        QVERIFY(window->property("draftLocation").toUrl().isEmpty());
        QVERIFY(window->property("androidReleases").toString().isEmpty());
        QTRY_VERIFY(item("card-0") && item("card-0")->isVisible());
        snapshot("mobile-demo");
        click("card-0");
        QTRY_VERIFY(item("conversation")->isVisible());
        QTRY_VERIFY(item("thread")->property("count").toInt() > 0);
        snapshot("mobile-chat");
        click("phone-sections");
        QTRY_VERIFY(item("entry-board"));
        click("entry-board");
        QTRY_VERIFY(item("section-list") && item("section-list")->property("count").toInt() > 0);
        snapshot("mobile-tasks");
        click("section-row-0");
        QTRY_VERIFY(item("board-detail-title"));
        snapshot("mobile-task");
        click("phone-sections");
        QTRY_VERIFY(item("entry-pipeline"));
        click("entry-pipeline");
        QTRY_VERIFY(item("pipelinePage") && item("section-row-0"));
        snapshot("mobile-pipeline");
        click("section-row-0");
        QTRY_VERIFY(item("pipeline-check-tests"));
        snapshot("mobile-decision");
        click("phone-chats");
        QTRY_VERIFY(item("conversation")->isVisible());
        click("back");
        QTRY_VERIFY(item("connectionStatus")->isVisible());
        const QVariantList licenses{
            QVariantMap{{"id", "LGPL-3"}, {"label", "LGPL-3"}, {"text", "GNU LGPL"}},
            QVariantMap{{"id", "Go"}, {"label", "Go"}, {"text", "BSD"}}
        };
        QVERIFY(window->setProperty("androidLicenses", licenses));
        QVERIFY(QMetaObject::invokeMethod(window, "settings", Q_ARG(QVariant, "about")));
        QTRY_VERIFY(item("showLicenses"));
        scrollToSetting("showLicenses");
        click("showLicenses");
        QTRY_VERIFY(item("licenseText"));
        QCOMPARE(item("licenseText")->property("text").toString(), "GNU LGPL");
        scrollToSetting("licensePicker");
        choose("licensePicker", Qt::Key_End);
        QTRY_COMPARE(item("licenseText")->property("text").toString(), "BSD");
        snapshot("mobile-about");
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("connectionStatus");
        QTRY_VERIFY(!workspace());
        activate(landing);
        QTRY_VERIFY(item("pastePairing") && item("pastePairing")->isVisible());
        QVERIFY(item("tryDemo")->isEnabled());
    }

    /**
     * Дробная частота и разорванные границы чтения не меняют длину диктовки.
     * Длинную запись собираем из частей обратно с точностью до отсчёта.
     */
    void speechBuffer() {
        SpeechPcm mono;
        const auto extremes = QByteArray::fromHex("0080ff7f");
        QVERIFY(mono.convert(extremes.left(1)).isEmpty());
        QCOMPARE(mono.convert(extremes.mid(1)), extremes);

        SpeechPcm stereo(48000, 2);
        const auto frames = QByteArray::fromHex("040002000400020004000200");
        QVERIFY(stereo.convert(frames.left(7)).isEmpty());
        QCOMPARE(stereo.convert(frames.mid(7)), QByteArray::fromHex("0300"));

        SpeechPcm fractional(44100, 1);
        const auto second = QByteArray::fromHex("0080").repeated(44100);
        QByteArray converted;
        for (int i = 0; i < second.size(); i += 251) {
            converted.append(fractional.convert(second.mid(i, 251)));
        }
        QCOMPARE(converted, QByteArray::fromHex("0080").repeated(16000));

        SpeechRecording shortClip;
        QVERIFY(shortClip.append(extremes));
        QVERIFY(shortClip.rewind());
        QCOMPARE(shortClip.take(), extremes);
        QVERIFY(!shortClip.more());

        SpeechRecording recording;
        QByteArray original;
        for (int i = 0; i < 145; ++i) {
            const auto chunk = mono.convert(QByteArray(32000, i == 62 ? 0 : i + 1));
            original.append(chunk);
            QVERIFY(recording.append(chunk));
        }
        QCOMPARE(original.size(), 145 * 32000);
        QVERIFY(recording.rewind());
        auto restored = recording.take();
        QVERIFY(restored.size() > 62 * 32000 && restored.size() < 63 * 32000);
        while (recording.more()) {
            const auto part = recording.take();
            QVERIFY(part.size() >= 3200 && part.size() <= SpeechRecording::partBytes);
            QCOMPARE(part.size() % 2, 0);
            restored.append(part);
        }
        QCOMPARE(restored, original);

        SpeechRecording tail;
        const auto boundary = original.first(SpeechRecording::partBytes + 2);
        QVERIFY(tail.append(boundary));
        QVERIFY(tail.rewind());
        const auto first = tail.take();
        const auto last = tail.take();
        QVERIFY(last.size() >= 3200);
        QCOMPARE(first + last, boundary);
        QVERIFY(!tail.more());
    }

    /**
     * Окно получает статьи из ресурсов демонстрации без установленного сервера.
     * Проверяем доступ с клавиатуры, возврат, поиск и навигацию касанием на телефоне.
     */
    void guideReader() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1330, 850);
        QTRY_VERIFY(window->property("ready").toBool());
        QTest::keyClick(window, Qt::Key_F1);
        QTRY_VERIFY(item("guideSearch") && item("guideSearch")->isVisible());
        QTRY_VERIFY(item("guideList")->property("count").toInt() > 20);
        click("guide-installation");
        QTRY_VERIFY(item("guideArticle")->property("text").toString().contains("Установка"));
        snapshot("guide-linux");
        click("guideBack");
        QTRY_VERIFY(!item("guideBack")->isVisible());
        item("guideSearch")->setProperty("text", "Docker");
        click("guide-docker");
        QTRY_VERIFY(item("guideArticle")->property("text").toString().contains("Docker"));
        click("guideClose");
        QTRY_VERIFY(!window->property("guideOpen").toBool());

        window->resize(390, 844);
        click("help");
        QTRY_VERIFY(item("guideArticle") && item("guideArticle")->isVisible());
        QVERIFY(!item("guideSearch")->isVisible());
        click("guideContents");
        QTRY_VERIFY(item("guideSearch")->isVisible());
        QCOMPARE(item("guideSearch")->property("text").toString(), QString());
        click("guide-installation");
        QTRY_VERIFY(item("guideArticle")->isVisible());
        snapshot("guide-phone");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("guideOpen").toBool());

        window->resize(320, 568);
        click("settings");
        QTRY_VERIFY(item("settingsHelp") && item("settingsHelp")->isVisible());
        click("settingsHelp");
        QTRY_VERIFY(item("guideArticle") && item("guideArticle")->isVisible());
        QTRY_VERIFY(item("guideArticle")->property("text").toString().contains("Настройки"));
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("guideOpen").toBool());
        QVERIFY(item("settingsHelp")->isVisible());

        window->resize(1440, 960);
        QTRY_VERIFY(item("section-storage") && item("section-storage")->isVisible());
        click("section-storage");
        QTRY_VERIFY(item("storageFree"));
        QTest::keyClick(window, Qt::Key_F1);
        QTRY_VERIFY(item("guideArticle") && item("guideArticle")->isVisible());
        QTRY_VERIFY(item("guideArticle")->property("text").toString().contains("Измерить объём"));
        QTRY_VERIFY(guideHeadingVisible("Хранилище"));
        click("guideClose");
        QTRY_VERIFY(!window->property("guideOpen").toBool());
    }

    /**
     * Нет регистрации сервера. Привязка требует явного чтения буфера,
     * затем подтверждения адреса. Отмена не открывает сетевую сессию.
     */
    void clientOnly() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"tint":1,"language":"en"})"));
        prefs.sync();
        QQmlApplicationEngine engine;
        startup(engine);
        QTRY_VERIFY(item("pastePairing") && item("pastePairing")->isVisible());
        QCOMPARE(window->title(), QStringLiteral("GrigDesk"));
        QVERIFY(item("startupMark") && item("startupMark")->isVisible());
        QVERIFY(window->flags().testFlag(Qt::FramelessWindowHint));
        QVERIFY(item("windowControls")->isVisible());
        QVERIFY(item("windowDrag")->isVisible());
        const auto *profile = engine.rootObjects().first()->property("profile").value<QObject *>();
        QVERIFY(profile);
        QCOMPARE(profile->property("prefs").toMap().value("tint").toInt(), 1);
        QCOMPARE(profile->property("prefs").toMap().value("language").toString(), "ru");
        QVERIFY(!item("list"));
        snapshot("client-only");
        QGuiApplication::clipboard()->setText("invalid");
        click("pastePairing");
        QTRY_VERIFY(item("pairProblem")->isVisible());
        window->resize(320, 400);
        QTRY_VERIFY(itemBounds("startupMark").right() <= itemBounds("windowControls").left());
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
        QVERIFY(item("windowControls")->isVisible());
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
     * Ищет видимый объект с заданным текстом вне дерева кнопки: подсказка
     * создаётся всплывающим окном, поэтому обход элементов шапки её не видит.
     */
    bool hasVisibleText(QObject *root, const QString &fragment)
    {
        for (auto *child : root->children()) {
            if (child->property("visible").toBool()
                && child->property("text").toString().contains(fragment)) {
                return true;
            }
            if (hasVisibleText(child, fragment)) {
                return true;
            }
        }
        return false;
    }

    // У таймера меняется ширина при паузе и при смене числа задач.
    // Счётчики остаются слева, а разделитель стоит посередине зазора.
    bool countersBesideTimer() {
        const auto counts = itemBounds("pipelineCounters");
        const auto divider = itemBounds("pipelineSeparator");
        const auto timer = itemBounds("taskTimers");
        const auto spacing = item("boardAndPipeline")->property("spacing").toDouble()
            * window->property("zoom").toDouble();
        const auto gap = divider.isEmpty() ? spacing : 2 * spacing + divider.width();

        return !counts.isEmpty() && !timer.isEmpty() && qAbs(timer.left() - counts.right() - gap) <= 0.5
            && (divider.isEmpty() || qAbs(divider.left() - counts.right() - spacing) <= 0.5);
    }

    /**
     * Проверяет шапку после смены ширины, операций
     * или масштаба. available остаётся конечным, кнопка подключения занимает
     * ширину содержимого в пределах прежнего ограничения, в узкой шапке её
     * подпись скрыта, а видимые элементы не пересекаются и идут по порядку.
     */
    void checkWindowBar(const QString &context, const QString &title)
    {
        auto *bar = item("mainBar");
        QVERIFY2(bar && bar->isVisible(), qPrintable(context));
        QTRY_VERIFY2(qIsFinite(bar->property("available").toDouble()), qPrintable(context));
        auto *connection = item("connectionStatus");
        QVERIFY2(connection && connection->isVisible(), qPrintable(context));
        const auto connectionBounds = itemBounds("connectionStatus");
        QVERIFY2(!connectionBounds.isEmpty(), qPrintable(context));

        const bool small = bar->property("small").toBool();
        const double width = connection->width();
        const double implicit = connection->property("implicitWidth").toReal();
        if (small) {
            QVERIFY2(connection->property("text").toString().isEmpty(), qPrintable(context));
        } else {
            QVERIFY2(connection->property("text").toString() == title,
                qPrintable(context + " " + connection->property("text").toString()));
        }
        QVERIFY2(width <= implicit + 1.0,
            qPrintable(context + " " + QString::number(width) + " / " + QString::number(implicit)));
        if (!small) {
            const double limit = qMax(100.0, bar->property("available").toDouble() * 0.32);
            QVERIFY2(width <= limit + 1.0,
                qPrintable(context + " " + QString::number(width) + " / "
                    + QString::number(limit)));
            if (bar->width() >= 900 && limit >= implicit - 1.0
                && bar->property("extra").toInt() == 0) {
                QVERIFY2(qAbs(width - implicit) <= 1.0,
                    qPrintable(context + " " + QString::number(width) + " / "
                        + QString::number(implicit)));
            }
        }

        auto *nav = bar->property("nav").value<QObject *>();
        QVERIFY(nav && item("pipelineSeparator"));
        QCOMPARE(item("pipelineSeparator")->isVisible(),
            item("pipelineCounters")->isVisible() && !nav->property("phone").toBool());
        const QStringList order = {
            "windowMark", "collapseList", "focusMode", "providerLimits", "pipelineCounters",
            "taskTimers", "retryMenu",
            "operation-chat", "operation-shield", "operation-code",
            "resources", "connectionStatus", "notifications", "help", "settings", "windowControls"
        };
        QRectF previous;
        QString previousName;

        for (const QString &name : order) {
            auto *node = item(name);
            if (!node || !node->isVisible()) {
                continue;
            }
            const auto bounds = itemBounds(name);
            QVERIFY2(!bounds.isEmpty(), qPrintable(context + " " + name));
            QVERIFY2(bounds.left() >= -0.5 && bounds.right() <= window->width() + 0.5,
                qPrintable(context + " " + name + " " + QString::number(bounds.left())
                    + ".." + QString::number(bounds.right()) + " / "
                    + QString::number(window->width())));
            if (!previous.isEmpty()) {
                QVERIFY2(previous.right() <= bounds.left() + 1.0,
                    qPrintable(context + " " + previousName + " / " + name));
            }
            if (previousName == "pipelineCounters" && name == "taskTimers") {
                QVERIFY2(countersBesideTimer(), qPrintable(context));
            }
            // После сворачивания шкал лишнее место не должно оставаться слева от значка.
            if (previousName == "taskTimers" && name == "resources") {
                const auto leftGap = bounds.left() - previous.right();
                const auto rightGap = connectionBounds.left() - bounds.right();
                QVERIFY2(qAbs(leftGap - rightGap) <= 0.5, qPrintable(context + " resources"));
            }
            previous = bounds;
            previousName = name;
        }
        QVERIFY2(itemBounds("resources").right() <= connectionBounds.left() + 1.0,
            qPrintable(context + " resources"));
    }

    /**
     * У работающего сервера уже есть слушатель. Успешный вход использует
     * ровно его, не создавая ребёнка и не показывая ручной выбор. Шапка
     * проверяется на всех ширинах с операциями,
     * таймерами, масштабом, темами и обеими локалями.
     */
    void runningInstallation() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        // Пока исполнитель запускается, быстрый запрос получает пустой список.
        // Готовая модель должна попасть в шапку без открытия формы нового чата.
        int providerReads = 0;
        fixture.keepEvents = true;
        bool updateAvailable = false;
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (path == "/api/providers") {
                ++providerReads;
                if (request.startsWith("GET /api/providers?wait=1 ")) {
                    return QByteArray(R"({"providers":[{"id":"atlas","name":"Atlas","available":true,
                        "updateAvailable":)") + (updateAvailable ? "true" : "false")
                        + R"(,"models":[{"id":"one"}]}]})";
                }
            }
            return {};
        };
        fixture.install();
        fixture.listen();

        {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "en", true);
            QCOMPARE(engine.rootObjects().size(), 1);
            auto *root = engine.rootObjects().first();
            QTRY_VERIFY(root->property("workspace").value<QObject *>());
            window = root->property("workspace").value<QQuickWindow *>();
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            auto *profile = root->property("profile").value<QObject *>();
            QVERIFY(profile);
            QCOMPARE(window->property("profile").value<QObject *>(), profile);
            QCOMPARE(window->property("port").toInt(), fixture.port);
            QTRY_VERIFY(item("card-0"));
            QCOMPARE(fixture.launches(), 0);
            QTRY_VERIFY(item("resourceCpu")
                && item("resourceCpu")->property("text").toString() == "42%");
            QTRY_COMPARE(item("taskTimers")->property("reference").toString(), "#73");
            auto *connection = item("connectionStatus");
            QVERIFY(connection && connection->isVisible());
            for (const int width : {1320, 1600}) {
                window->resize(width, 700);
                QTRY_COMPARE(item("mainBar")->width(), width);
                QTRY_VERIFY(item("providerLimits") && item("providerLimits")->isVisible());
                QVERIFY(item("providerLimits")->property("description").toString().contains("Atlas"));
                QCOMPARE(providerReads, 1);
                QCOMPARE(connection->property("text").toString(), "This computer");
                QTRY_VERIFY(qAbs(connection->width() - connection->implicitWidth()) <= 1);
            }
            snapshot("provider-startup", "mainBar");

            // События проверки и установки лишь инвалидируют каталог.
            // Панель квот при смене обеих версий остаётся закрытой.
            QTRY_VERIFY(fixture.events);
            QVERIFY(item("providerUpdate-atlas") && !item("providerUpdate-atlas")->isVisible());
            updateAvailable = true;
            fixture.events->write("event: providers-update\ndata: {\"updates\":[]}\n\n");
            QTRY_VERIFY(item("providerUpdate-atlas") && item("providerUpdate-atlas")->isVisible());
            QVERIFY(item("providerLimits")->property("description").toString().contains("Update available"));
            snapshot("provider-update", "providerLimits");
            updateAvailable = false;
            fixture.events->write("event: providers-update\ndata: {\"installation\":\"atlas\"}\n\n");
            QTRY_VERIFY(item("providerUpdate-atlas") && !item("providerUpdate-atlas")->isVisible());
            QCOMPARE(providerReads, 3);

            for (const int width : {1920, 1600, 1440, 1320, 900, 630, 390, 320}) {
                window->resize(width, 700);
                QTRY_COMPARE(item("mainBar")->width(), width);
                checkWindowBar(QStringLiteral("en width %1").arg(width), "This computer");
                if (width <= 390) {
                    QVERIFY(item("mainBar")->property("small").toBool());
                }
                if (width == 1440) {
                    snapshot("bar-en", "mainBar");
                }
            }

            // Длинное имя машины сокращается пределом кнопки, полное имя
            // остаётся в подсказке, а меню открывается под её правым краем.
            auto *machines = window->property("machines").value<QObject *>();
            QVERIFY(machines);
            const auto originalComputers = machines->property("computers");
            const int originalCurrent = machines->property("current").toInt();
            const QString longName = QString::fromUtf8(
                "Длинное имя рабочей станции с уточнением подразделения и города");
            QVariantList list = originalComputers.toList();
            list.append(QVariantMap{{"id", 2}, {"name", longName},
                {"address", "192.0.2.1:8443"}});
            QVERIFY(machines->setProperty("computers", list));
            QVERIFY(machines->setProperty("current", 2));
            window->resize(900, 700);
            QTRY_COMPARE(item("mainBar")->width(), 900);
            checkWindowBar("en long name", longName);
            QVERIFY(connection->width() < connection->implicitWidth());
            const QString description = connection->property("description").toString();
            QVERIFY(description.contains(longName));
            activate(window);
            const auto center = itemBounds("connectionStatus").center().toPoint();
            QTest::mouseMove(window, QPoint(center.x(), center.y() + 80));
            QTest::mouseMove(window, center);
            QTRY_VERIFY_WITH_TIMEOUT(hasVisibleText(window, description), 3000);
            snapshot("connection-long-name");
            click("connectionStatus");
            QTRY_VERIFY(item("computer-1") && item("computer-1")->isVisible());
            const auto link = itemBounds("connectionStatus");
            const auto menu = itemBounds("connectionSurface");
            QVERIFY(!menu.isEmpty());
            QVERIFY(qAbs(menu.right() - link.right()) <= 2.0);
            QVERIFY(menu.top() >= item("mainBar")->height() - 1.0);
            QTest::keyClick(window, Qt::Key_Escape);
            QTRY_VERIFY(!window->property("dialogOpen").toBool());
            QVERIFY(machines->setProperty("current", originalCurrent));
            QVERIFY(machines->setProperty("computers", originalComputers));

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

            // Фоновые операции и таймер не ломают
            // порядок элементов и не растягивают кнопку подключения.
            window->resize(1440, 700);
            QTRY_COMPARE(item("mainBar")->width(), 1440);
            auto *jobs = window->property("operations").value<QObject *>();
            auto *nav = item("mainBar")->property("nav").value<QObject *>();
            QVERIFY(jobs && nav);
            QVERIFY(item("taskTimers") && item("taskTimers")->isVisible());
            QVariantList active;
            for (const auto *name : {"chat", "shield", "code"}) {
                active.append(QVariantMap{
                    {"symbol", name},
                    {"label", "Фоновая операция"},
                    {"description", "Фоновая операция"}
                });
            }
            QVERIFY(nav->setProperty("error", "offline"));
            QVERIFY(jobs->setProperty("active", active));
            for (const int width : {1920, 1440, 900, 630}) {
                window->resize(width, 700);
                QTRY_COMPARE(item("mainBar")->width(), width);
                checkWindowBar(QStringLiteral("en operations width %1").arg(width),
                    "This computer");
                if (width == 1440) {
                    snapshot("bar-en-operations", "mainBar");
                }
            }
            QCOMPARE(item("taskTimers")->property("reference").toString(), "#73");
            QVERIFY(jobs->setProperty("active", QVariantList{}));
            QVERIFY(nav->setProperty("error", ""));

            // Светлая тема в английской локали.
            window->resize(1200, 800);
            QTRY_COMPARE(item("mainBar")->width(), 1200);
            click("settings");
            settingsTab(0);
            click("theme-1");
            click("applySettings");
            QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
            for (const int width : {1440, 390}) {
                window->resize(width, 700);
                QTRY_COMPARE(item("mainBar")->width(), width);
                checkWindowBar(QStringLiteral("en light width %1").arg(width), "This computer");
                if (width == 1440) {
                    snapshot("bar-en-light", "mainBar");
                }
            }
        }

        {
            // Список хранится только в памяти окна. После перезапуска ни значки,
            // ни отметки обновления не появляются до ответа сервера.
            fixture.holdPath = "/api/providers";
            updateAvailable = true;
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "ru", false);
            QCOMPARE(engine.rootObjects().size(), 1);
            auto *root = engine.rootObjects().first();
            QTRY_VERIFY(root->property("workspace").value<QObject *>());
            window = root->property("workspace").value<QQuickWindow *>();
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            QCOMPARE(window->property("port").toInt(), fixture.port);
            QCOMPARE(fixture.launches(), 0);
            QTRY_VERIFY(item("card-0"));
            QTRY_COMPARE(item("taskTimers")->property("reference").toString(), "#73");

            window->resize(1200, 800);
            QTRY_COMPARE(item("mainBar")->width(), 1200);
            QTRY_COMPARE(fixture.held.size(), 1);
            QVERIFY(!item("providerLimits") || !item("providerLimits")->isVisible());
            QVERIFY(!item("providerUpdate-atlas"));
            fixture.holdPath.clear();
            QCOMPARE(fixture.release(), 1);
            QTRY_VERIFY(item("providerLimits") && item("providerLimits")->isVisible());
            QVERIFY(item("providerLimits")->property("description").toString().contains("Atlas"));
            QTRY_VERIFY(item("providerUpdate-atlas") && item("providerUpdate-atlas")->isVisible());
            updateAvailable = false;
            click("settings");
            settingsTab(0);
            click("theme-0");
            click("applySettings");
            QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 0);

            for (const int width : {1920, 1600, 1440, 1320, 900, 630, 390, 360, 320}) {
                window->resize(width, 700);
                QTRY_COMPARE(item("mainBar")->width(), width);
                checkWindowBar(QStringLiteral("ru dark width %1").arg(width), "Этот компьютер");
                if (width <= 390) {
                    QVERIFY(item("mainBar")->property("small").toBool());
                }
                if (width == 1440) {
                    snapshot("bar-ru-dark", "mainBar");
                }
            }

            // Панели открываются под своими кнопками и не сдвигают шапку.
            window->resize(1440, 700);
            QTRY_COMPARE(item("mainBar")->width(), 1440);
            click("resources");
            QTRY_VERIFY(window->property("dialogOpen").toBool());
            const auto resourcesPopup = itemBounds("resourcePopup");
            QVERIFY(!resourcesPopup.isEmpty());
            QVERIFY(resourcesPopup.top() >= item("mainBar")->height());
            QVERIFY(qAbs(resourcesPopup.center().x() - itemBounds("resources").center().x())
                <= 2.0);
            QTest::keyClick(window, Qt::Key_Escape);
            QTRY_VERIFY(!window->property("dialogOpen").toBool());

            click("connectionStatus");
            QTRY_VERIFY(item("computer-1") && item("computer-1")->isVisible());
            const auto connectionPopup = itemBounds("connectionSurface");
            QVERIFY(!connectionPopup.isEmpty());
            QVERIFY(connectionPopup.top() >= item("mainBar")->height());
            QVERIFY(qAbs(connectionPopup.right() - itemBounds("connectionStatus").right())
                <= 2.0);
            QTest::keyClick(window, Qt::Key_Escape);
            QTRY_VERIFY(!window->property("dialogOpen").toBool());

            // Свободное место шапки по-прежнему начинает перемещение окна.
            auto *drag = item("windowDrag");
            QVERIFY(drag && drag->isVisible());
            QCOMPARE(drag->width(), window->width());
            QVERIFY(qAbs(drag->height() - item("mainBar")->height()) <= 1);
            const auto left = qMax(itemBounds("collapseList").right(), itemBounds("focusMode").right());
            const auto right = itemBounds("providerLimits").left();
            QVERIFY(right - left >= 24);
            const QPoint grab(qRound((left + right) / 2), qRound(drag->height() / 2));
            QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, grab);
            QTest::mouseMove(window, grab + QPoint(24, 0));
            QTRY_VERIFY(drag->property("moving").toBool());
            QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, grab + QPoint(24, 0));

            window->resize(1200, 800);
            click("settings");
            settingsTab(0);
            click("theme-1");
            click("applySettings");
            QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
            for (const int width : {1920, 1600, 1440, 1320, 900, 630, 390, 320}) {
                window->resize(width, 700);
                QTRY_COMPARE(item("mainBar")->width(), width);
                checkWindowBar(QStringLiteral("ru light width %1").arg(width), "Этот компьютер");
                if (width == 1440) {
                    snapshot("bar-ru-light", "mainBar");
                }
            }

            // Масштаб 150 % меняет логическую ширину шапки. На узких окнах
            // приложение ограничивает масштаб по минимальному размеру.
            window->resize(1200, 800);
            click("settings");
            settingsTab(1);
            choose("pref-scale", Qt::Key_End);
            click("applySettings");
            QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
            for (const int width : {1920, 1600, 1440, 1320, 900, 630, 390, 320}) {
                window->resize(width, 700);
                const double limit = qMax(1.0, qMin(width / 320.0, 700.0 / 340.0));
                const double expected = qMin(1.5, limit);
                QTRY_COMPARE_WITH_TIMEOUT(window->property("zoom").toDouble(), expected, 3000);
                QTRY_COMPARE_WITH_TIMEOUT(item("mainBar")->width(),
                    qFloor(width / expected), 3000);
                checkWindowBar(QStringLiteral("ru light scale width %1").arg(width),
                    "Этот компьютер");
                if (width == 1440) {
                    QTRY_VERIFY(item("pipeline-count-running")->isVisible());
                    QVERIFY(item("pipeline-count-finished")->isVisible());
                    QVERIFY(item("timer-elapsed")->isVisible());
                    QVERIFY(item("timer-toggle")->isVisible());
                    snapshot("bar-ru-scaled", "mainBar");
                }
            }
        }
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
        QVERIFY(item("startupMark") && !item("startupMark")->isVisible());
        const auto *name = findItem(item("splash"), "wordmark");
        QVERIFY(name && name->isVisible());
        QCOMPARE(name->property("source").toUrl(), QUrl("qrc:/splash/grigdesk-wordmark-light.svg"));
        QCOMPARE(name->x(), name->parentItem()->width() * 0.06);
        QVERIFY(window->flags().testFlag(Qt::FramelessWindowHint));
        QVERIFY(!item("windowControls")->isVisible());
        QVERIFY(!item("windowDrag")->isVisible());
        QVERIFY(!item("pastePairing")->isVisible());

        const auto screen = window->screen()->geometry();
        const auto offset = window->geometry().center() - screen.center();

        QVERIFY(qAbs(offset.x()) <= 1 && qAbs(offset.y()) <= 1);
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
        QCOMPARE(item("pipeline-count-running")->property("value").toString(), "—");
        snapshot("connection-lost");
        fixture.listen();
        QTRY_VERIFY_WITH_TIMEOUT(window->property("connected").toBool(), 8500);
        QTRY_VERIFY(item("send")->isEnabled());
        QTRY_VERIFY(item("timer-toggle")->isEnabled());
        QTRY_COMPARE(item("pipeline-count-running")->property("value").toString(), "0");
        QCOMPARE(item("taskTimers")->property("reference").toString(), "#73");
        QCOMPARE(item("input")->property("text").toString(), "Проверить первый запуск");
        QCOMPARE(window->property("chatId").toString(), "release");
        QCOMPARE(fixture.launches(), 1);
    }

    /**
     * Отключение возвращает выбор без запуска сервера. Проверяем отмену
     * удаления, скрытие локальной установки и возврат через окно запуска.
     */
    void disconnectComputer() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        QCoreApplication::setOrganizationName("GrigDesk");
        const auto dir = QStandardPaths::writableLocation(QStandardPaths::AppDataLocation);
        const auto profiles = dir + "/computers.json";
        QVERIFY(!QFile::exists(profiles));
        const auto cleanup = qScopeGuard([profiles]() {
            QFile::remove(profiles);
        });

        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        auto *landing = root->property("landing").value<QQuickWindow *>();
        const auto workspace = [root]() {
            return root->property("workspace").value<QQuickWindow *>();
        };

        QTRY_VERIFY(workspace());
        activate(workspace());
        window->resize(1200, 800);
        QTRY_VERIFY(item("card-0"));
        click("connectionStatus");
        click("disconnectComputer");
        QTRY_VERIFY(!workspace());
        activate(landing);
        QTRY_VERIFY(item("savedComputer-1") && item("savedComputer-1")->isVisible());
        snapshot("saved-computers");
        click("savedComputer-1");

        QTRY_VERIFY(workspace());
        activate(workspace());
        window->resize(1200, 800);
        QTRY_VERIFY(item("card-0"));
        click("connectionStatus");
        click("removeCurrentComputer");
        click("removeComputer-cancel");
        QVERIFY(workspace());
        click("removeCurrentComputer");
        snapshot("remove-computer");
        click("removeComputer-confirm");
        QTRY_VERIFY(!workspace());
        activate(landing);
        QTRY_VERIFY(item("restoreLocal") && item("restoreLocal")->isVisible());
        QVERIFY(!item("savedComputer-1"));
        click("restoreLocal");
        QTRY_VERIFY(workspace());
        QCOMPARE(workspace()->property("port").toInt(), fixture.port);
        QCOMPARE(fixture.launches(), 0);
    }

    /**
     * Меню выдаёт два разных приглашения. Телефон требует подтверждения
     * своей попытки, а для компьютера приложение только копирует строку.
     */
    void deviceInvitations() {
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
        window->resize(1200, 800);
        QTRY_VERIFY(item("card-0"));

        auto *clipboard = QGuiApplication::clipboard();
        clipboard->setText("test");
        click("connectionStatus");
        snapshot("invite-menu", "connectionSurface");
        QCOMPARE(fixture.phoneCodes, 0);
        click("invitePhone");
        QTRY_VERIFY(item("inviteQr")->isVisible());
        QTRY_COMPARE(item("inviteQr")->property("status").toInt(), 1);
        auto *qr = item("inviteQr");
        const auto cells = qr->property("sourceSize").toSize().width();
        QCOMPARE(cells, 25 + 8);
        QTRY_VERIFY(qr->width() > 0);
        const auto rect = qr->mapRectToScene(qr->boundingRect());
        QCOMPARE(rect.width(), rect.height());
        QCOMPARE(qRound(rect.width() * window->devicePixelRatio()) % cells, 0);
        QCOMPARE(clipboard->text(), "test");
        snapshot("invite-qr", "connectionSurface");
        click("inviteCopy");
        QCOMPARE(clipboard->text(), "GRIGDESK:PHONE:2:REVNTw");
        clipboard->clear();

        QTRY_VERIFY(fixture.phoneChecks > 0);
        QVERIFY(item("inviteWaiting")->isVisible());
        QVERIFY(!item("inviteResult")->isVisible());
        fixture.phoneConnected = true;
        QTRY_VERIFY(item("inviteDone")->isVisible());
        QCOMPARE(item("inviteResult")->property("text").toString(), QStringLiteral("Телефон подключён"));
        QVERIFY(item("inviteQr")->property("source").toUrl().isEmpty());
        QVERIFY(!item("inviteCopy")->isVisible());
        QCOMPARE(fixture.phoneCodes, 1);
        snapshot("invite-success", "connectionSurface");
        click("inviteDevices");
        QTRY_VERIFY(item("pairDevice") && item("pairDevice")->isEnabled());
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        window->resize(390, 700);
        click("connectionStatus");
        click("inviteComputer");
        QTRY_VERIFY(item("menuPairName")->isVisible());
        QCOMPARE(item("menuPairAddress")->property("text").toString(), "192.0.2.1:8145");
        QVERIFY(!item("inviteCreate")->isEnabled());
        item("menuPairName")->setProperty("text", QStringLiteral("Ноутбук"));
        snapshot("invite-computer", "connectionSurface");
        click("inviteCreate");
        QTRY_VERIFY(item("inviteCopy")->isVisible());
        QVERIFY(!item("inviteQr")->isVisible());
        QVERIFY(!item("inviteResult")->isVisible());
        snapshot("invite-string", "connectionSurface");
        click("inviteCopy");
        QCOMPARE(clipboard->text(), "GRIGDESK:PAIR:1:synth-pair-window-settings");
        clipboard->clear();
        click("inviteBack");
        QTRY_VERIFY(item("invitePhone")->isVisible());
        QVERIFY(!item("inviteCopy")->isVisible());
        fixture.phoneConnected = false;
        fixture.phoneExpired = true;
        click("invitePhone");
        QTRY_VERIFY(item("inviteQr")->isVisible());
        snapshot("invite-narrow", "connectionSurface");
        QTRY_VERIFY(item("inviteRetry")->isVisible());
        QVERIFY(item("inviteQr")->property("source").toUrl().isEmpty());
        QVERIFY(!item("inviteCopy")->isVisible());
        QCOMPARE(fixture.phoneCodes, 2);
        snapshot("invite-expired", "connectionSurface");
        fixture.phoneExpired = false;
        click("inviteRetry");
        QTRY_VERIFY(item("inviteQr")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("connectionStatus");
        QVERIFY(item("inviteQr")->property("source").toUrl().isEmpty());
        QCOMPARE(fixture.phoneCodes, 3);
    }

    /**
     * Только локальная фикстура выдаёт порт и временную сессию. Изменяем
     * правила, разрешение поиска и часть обращения через реальные кнопки.
     */
    void telegramServer() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_TELEGRAM_PORT");
        if (!port || qEnvironmentVariableIsEmpty("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна фикстура tests/qt/telegram-server.test.mjs");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1380, 1000);
        click("rail-tools");
        click("entry-telegram");
        QTRY_VERIFY(item("tg-messages"));
        QTRY_COMPARE(item("tg-messages")->property("count").toInt(), 2);
        QTRY_COMPARE(item("tg-thread-title")->property("text").toString(), "Поставка");
        QTRY_VERIFY(item("tg-agent")->isEnabled());
        click("tg-notify");
        QTRY_VERIFY(item("tg-save")->isEnabled());
        QVERIFY(!item("tg-agent")->isEnabled());
        click("tg-save");
        QTRY_VERIFY(item("tg-agent")->isEnabled());
        QVERIFY(item("tg-notify")->property("checked").toBool());
        click("tg-agent");
        click("confirm-cancel");
        click("tg-agent");
        click("confirm-accept");
        QTRY_COMPARE(item("tg-agent")->property("text").toString(), "Разрешён");

        click("tg-add");
        click("tg-by-name");
        item("tg-new-name")->setProperty("text", "@sample_team");
        click("tg-new-go");
        QTRY_COMPARE(item("tg-thread-title")->property("text").toString(), "@sample_team");
        choose("tg-project", Qt::Key_Down);
        click("tg-automatic");
        QTRY_VERIFY(item("tg-confidence")->isVisible());
        QTRY_VERIFY(item("tg-save")->isEnabled());
        click("tg-save");
        QTRY_VERIFY(item("tg-remove")->isVisible() && item("tg-remove")->isEnabled());
        QTRY_COMPARE(item("tg-thread-title")->property("text").toString(), "@sample_team");
        QVERIFY(item("tg-automatic")->property("checked").toBool());
        click("tg-remove");
        click("confirm-accept");
        QTRY_COMPARE(item("tg-thread-title")->property("text").toString(), "Поставка");
        QTRY_COMPARE(item("tg-messages")->property("count").toInt(), 2);

        click("tg-bot");
        choose("tg-service", Qt::Key_End);
        click("confirm-accept");
        QTRY_COMPARE(item("tg-service")->property("value").toString(), "8741");
        click("tg-chats");
        QTRY_VERIFY(item("tg-open-inbox")->isVisible());
        snapshot("telegram-server");
        click("tg-open-inbox");
        QTRY_VERIFY(item("inbox-messages"));
        QTRY_COMPARE(item("inbox-messages")->property("count").toInt(), 2);
        QTRY_VERIFY(item("inbox-check-1") && item("inbox-check-1")->isEnabled());
        QVERIFY(!window->property("dialogOpen").toBool());
        QVERIFY(item("section-list")->isVisible());
        click("inbox-all");
        QVERIFY(!item("inbox-dismiss")->isEnabled() && !item("inbox-task")->isEnabled());
        click("inbox-all");
        click("inbox-check-1");
        QTRY_VERIFY(!item("inbox-check-1")->property("selected").toBool());
        snapshot("inbox-select");
        click("inbox-dismiss");
        click("confirm-accept");
        QTRY_VERIFY(item("inbox-check-0") && !item("inbox-check-0")->isVisible());
        QTRY_VERIFY(item("inbox-check-1") && item("inbox-check-1")->isVisible());
        QTRY_COMPARE(item("inbox-count-0")->property("text").toString(), "Осталось 1 из 2");
        snapshot("telegram-reviewed");
        click("inbox-reset-0");
        click("confirm-accept");
        QTRY_VERIFY(item("inbox-check-0") && item("inbox-check-0")->isVisible());
        click("inbox-check-0");
        QTRY_VERIFY(!item("inbox-check-0")->property("selected").toBool());
        click("inbox-task");
        QTRY_VERIFY(item("inbox-board-create") && !item("inbox-board-create")->isEnabled());
        click("inbox-board-support");
        click("inbox-board-cancel");
        QVERIFY(!item("inbox-check-0")->property("selected").toBool());
        click("inbox-task");
        QTRY_VERIFY(!item("inbox-board-create")->isEnabled());
        click("inbox-board-store");
        QTRY_VERIFY(item("inbox-board-project")->isEnabled());
        click("inbox-board-create");
        QTRY_COMPARE(item("inbox-receipt")->property("text").toString(),
                     "Создана задача №5150 на доске «Витрина»");
        QTRY_VERIFY(item("inbox-check-0") && item("inbox-check-0")->isVisible());
        QVERIFY(!item("inbox-check-1")->isVisible());
        QVERIFY(!item("inbox-reset-1")->isVisible());
        snapshot("telegram-task");
        click("inbox-dismiss");
        click("confirm-accept");
        QTRY_VERIFY(item("inbox-history")->property("selected").toBool());
        QTRY_VERIFY(item("inbox-reset-0") && item("inbox-reset-0")->isVisible());
        QVERIFY(!item("inbox-task")->isVisible());
        snapshot("inbox-mixed-history");
        click("inbox-reset-0");
        click("confirm-accept");
        QTRY_VERIFY(item("inbox-review")->property("selected").toBool());
        QTRY_VERIFY(item("inbox-check-0") && item("inbox-check-0")->isEnabled());
        QVERIFY(!item("inbox-check-1")->isVisible());
        window->resize(390, 844);
        QTRY_VERIFY(item("inbox-close")->isVisible());
        QVERIFY(!item("section-list")->isVisible());
        snapshot("inbox-phone-task");
        click("inbox-close");
        QTRY_VERIFY(item("section-list")->isVisible());
        window->resize(320, 570);
        click("section-row-0");
        QTRY_VERIFY(item("inbox-task")->isEnabled());
        QVERIFY(item("inbox-dismiss")->isVisible());
        snapshot("inbox-compact");
        click("inbox-task");
        click("inbox-board-cancel");
        click("inbox-close");
        window->resize(1380, 1000);
        QTRY_VERIFY(item("rail-tools")->isVisible());
        click("rail-tools");
        click("entry-telegram");
        QTRY_VERIFY(item("tg-messages"));
        QTRY_COMPARE(item("tg-messages")->property("count").toInt(), 2);
        click("tg-bot");
        QTRY_VERIFY(item("tg-intake")->property("checked").toBool());
        click("tg-intake");
        click("confirm-accept");
        QTRY_VERIFY(!item("tg-intake")->property("checked").toBool());
        QVERIFY(item("tg-disconnect")->isVisible());
    }

    /**
     * При смене адреса пользователь может вернуться к несохранённому
     * правилу. Проверяем развёрнутую форму на светлой теме с английским UI.
     */
    void telegramDraft() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 960);
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        click("theme-1");
        click("applySettings");
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
        click("rail-tools");
        click("entry-telegram");
        QTRY_VERIFY(item("tg-messages"));
        QTRY_COMPARE(item("tg-messages")->property("count").toInt(), 3);
        click("tg-add");
        click("tg-by-name");
        item("tg-new-name")->setProperty("text", "@sample_team");
        click("tg-new-go");
        QTRY_COMPARE(item("tg-thread-title")->property("text").toString(), "@sample_team");
        choose("tg-project", Qt::Key_Down);
        click("tg-automatic");
        QTRY_VERIFY(item("tg-confidence")->isVisible());
        snapshot("telegram-light");
        click("tg-row--1001951034501/124");
        click("confirm-cancel");
        QTRY_COMPARE(item("tg-thread-title")->property("text").toString(), "@sample_team");
        QVERIFY(item("tg-automatic")->property("checked").toBool());
        click("tg-row--1001951034501/124");
        click("confirm-accept");
        QTRY_COMPARE(item("tg-messages")->property("count").toInt(), 3);
    }

    /**
     * Раздел открывается из каталога инструментов. На узком экране каждая
     * ступень возврата сохраняет выбранную тему и её привязку.
     */
    void telegram() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-tools");
        click("entry-telegram");
        QTRY_VERIFY(item("telegram-page"));
        QTRY_COMPARE(item("tg-messages")->property("count").toInt(), 3);
        QTRY_COMPARE(item("tg-thread-title")->property("text").toString(), "Каталог");
        snapshot("telegram");
        click("tg-bot");
        QTRY_VERIFY(item("tg-service")->isVisible());
        QVERIFY(!item("tg-disconnect")->isEnabled());
        snapshot("telegram-bot");
        click("tg-chats");
        click("tg-uncovered");
        click("tg-row--1001951034505/0");
        QTRY_COMPARE(item("tg-thread-title")->property("text").toString(), "Дизайн-система");
        QVERIFY(!item("tg-save")->isEnabled());
        snapshot("telegram-new");
        click("tg-all");
        click("tg-row--1001951034501/124");
        QTRY_COMPARE(item("tg-messages")->property("count").toInt(), 3);
        window->resize(984, 735);
        QTRY_VERIFY(item("tg-edit")->isVisible());
        snapshot("telegram-medium");
        window->resize(390, 844);
        QTRY_VERIFY(item("tg-thread-back")->isVisible());
        snapshot("telegram-phone");
        click("tg-edit");
        QTRY_VERIFY(item("tg-rule-back")->isVisible());
        snapshot("telegram-rule");
        click("tg-rule-back");
        click("tg-thread-back");
        QTRY_VERIFY(item("tg-directory")->isVisible());
        snapshot("telegram-list");
        window->resize(320, 340);
        QTRY_COMPARE(itemBounds("tg-add").center().y(), itemBounds("tg-search").center().y());
        QVERIFY(itemBounds("tg-directory").height() >= itemBounds("tg-search").height());
        click("tg-add");
        QTRY_VERIFY(!itemBounds("tg-new-go").isEmpty());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(itemBounds("tg-new-go").isEmpty());
        window->resize(320, 570);
        QTRY_VERIFY(itemBounds("tg-add").top() >= itemBounds("tg-directory").bottom());
        click("tg-bot");
        snapshot("telegram-mini");
        window->resize(1360, 860);
        click("tg-chats");
        click("tg-open-inbox");
        QTRY_VERIFY(item("inbox-messages"));
        QTRY_COMPARE(item("inbox-messages")->property("count").toInt(), 3);
        snapshot("telegram-inbox");
    }

    /**
     * Пункт GitHub ведёт на экран репозитория. Демо не разрешает запись,
     * переход в очередь выбирает только Issues, в том числе в истории.
     */
    void github() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-tools");
        click("entry-github");
        QTRY_VERIFY(item("github-page"));
        QTRY_VERIFY(item("github-project") && item("github-project")->isVisible());
        QTRY_COMPARE(item("github-project")->property("value").toString(), "mayak-web");
        QVERIFY(!item("github-save")->isEnabled());
        QVERIFY(!item("github-intake")->isEnabled());
        QVERIFY(!item("github-settings")->isEnabled());
        QTRY_VERIFY(item("github-issue-1"));
        QTRY_VERIFY(itemBounds("github-flow").width() > 0);
        snapshot("github-demo");
        QTest::keyClick(window, Qt::Key_F1);
        QTRY_VERIFY(item("guideArticle") && item("guideArticle")->isVisible());
        QTRY_VERIFY(item("guideArticle")->property("text").toString().contains("Recent issues"));
        QTRY_VERIFY(guideHeadingVisible("GitHub Issues"));
        snapshot("github-guide");
        click("guideClose");
        QTRY_VERIFY(!window->property("guideOpen").toBool());
        window->resize(320, 740);
        QTRY_VERIFY(item("github-page")->width() <= 320);
        QTRY_VERIFY(itemBounds("github-flow").isEmpty());
        QTRY_VERIFY(itemBounds("github-rule").top() > itemBounds("github-recent").bottom());
        QTRY_VERIFY(itemBounds("github-inbox").bottom() < itemBounds("github-intake").top());
        snapshot("github-phone");
        window->resize(1360, 860);
        QTRY_VERIFY(item("github-page")->width() > 900);
        QTRY_VERIFY(itemBounds("github-recent").right() < itemBounds("github-rule").left());
        click("settings");
        click("theme-1");
        click("applySettings");
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
        snapshot("github-light");
        click("github-inbox");
        QTRY_VERIFY(item("inbox-page"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        QTRY_VERIFY(item("inbox-title")
            && item("inbox-title")->property("text").toString().contains("Фильтр"));
        click("inbox-history");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
    }

    /**
     * Настройка подключения, правило и активация независимы. Фикстура
     * отвечает только локально и не вызывает GitHub даже при подтверждении.
     */
    void githubIntake() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"tint":1})"));
        prefs.sync();
        SettingsFixture fixture;
        bool callbackReady = false;
        bool connected = false;
        bool confirmed = false;
        bool saved = false;
        bool truncated = false;
        int version = 0;
        const auto fallback = fixture.server.extra;
        fixture.server.extra = [&](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (path == "/api/plugins") {
                return R"({"plugins":[
                    {"id":"github","name":"GitHub","enabled":true,"system":true,"nav":{"path":"/github"}},
                    {"id":"inbox","name":"Входящие","enabled":true,"system":true,"nav":{"path":"/inbox"}}
                ]})";
            }
            if (path == "/api/projects") {
                return R"({"projects":[{"id":"shop","title":"Магазин"}]})";
            }
            if (path == "/api/github/status" && !callbackReady) {
                return R"({"configured":false,"connection":"disconnected",
                    "reason":"github_callback_unconfigured"})";
            }
            if (path == "/api/github/connect" && request.startsWith("POST ")) {
                ++fixture.githubConnects;
                connected = request.contains("\"owner\":\"shop\"") && request.contains("\"repo\":\"web\"");
            }
            if (connected && (path == "/api/github/status" || path == "/api/github/connect")) {
                if (!confirmed) {
                    return R"({"configured":true,"connection":"connecting","repositoryId":"12",
                        "fullName":"shop/web"})";
                }
                return R"({"configured":true,"connection":"connected","repositoryId":"12",
                    "fullName":"shop/web"})";
            }
            if (path == "/api/github/rules") {
                const auto rules = QByteArray(R"([{"repositoryId":"12","project":"shop","kind":"bug"}])");
                if (request.startsWith("PUT ")) {
                    saved = request.contains("\"project\":\"shop\"");
                    return QByteArray(R"({"ok":true,"rules":RULES})").replace("RULES", rules);
                }
                return QByteArray(R"({"policyFingerprint":"ghpol1:HASH","rules":RULES})")
                    .replace("HASH", QByteArray(64, saved ? 'a' : 'b'))
                    .replace("RULES", saved ? rules : QByteArray("[]"));
            }
            if (path == "/api/inbox/status") {
                const auto state = version == 0 ? "never_activated" : version == 1 ? "active" : "deactivated";
                return QByteArray(R"({"channels":[{"id":"github","plugin":"enabled","connection":"connected",
                    "readOnly":false,"participation":"STATE","activationVersion":VERSION}]})")
                    .replace("STATE", state).replace("VERSION", QByteArray::number(version));
            }
            if (path == "/api/inbox" && version > 0) {
                return QByteArray(R"({"channels":[{"id":"github","plugin":"enabled","connection":"connected",
                    "activationVersion":1}],"truncated":TRUNCATED,"items":[
                    {"ref":"filters","revision":"REV","channel":{"id":"github","label":"GitHub"},
                     "title":"Фильтр сбрасывается при возврате в каталог",
                     "source":{"title":"shop/web NUMBER318"},
                     "messages":[{"messageRef":"filter_msg","occurredAt":1797837720}]},
                    {"ref":"other","revision":"REV","channel":{"id":"telegram"},"title":"Telegram",
                     "messages":[{"messageRef":"other_msg","occurredAt":1797839950}]},
                    {"ref":"layout","revision":"REV","channel":{"id":"github","label":"GitHub"},
                     "title":"Выровнять отступы в карточке товара","source":{"title":"shop/web NUMBER314"},
                     "messages":[{"messageRef":"layout_msg","occurredAt":1797825120,
                         "decision":{"status":"dismissed"}}]},
                    {"ref":"stock","revision":"REV","channel":{"id":"github","label":"GitHub"},
                     "title":"Показывать наличие товара при выборе размера",
                     "source":{"title":"shop/web NUMBER316"},
                     "messages":[{"messageRef":"stock_msg","occurredAt":1797830520}]}
                ]})").replace("REV", "v1_" + QByteArray(43, 'a'))
                    .replace("NUMBER", "#")
                    .replace("TRUNCATED", truncated ? "true" : "false");
            }
            if (path == "/api/inbox/channels/github/activate" && saved && version == 0) {
                ++version;
                return R"({"channel":{"id":"github"},"activation":{"participation":"active"}})";
            }
            if (path == "/api/inbox/channels/github/deactivate" && version == 1) {
                ++version;
                return R"({"channel":{"id":"github"},"activation":{"participation":"deactivated"}})";
            }
            return fallback(path, request);
        };
        fixture.server.install();
        fixture.server.listen();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        auto *root = engine.rootObjects().first();
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1300, 860);
        QTRY_VERIFY(item("card-0"));
        click("rail-tools");
        click("entry-github");
        QTRY_VERIFY(item("github-settings") && item("github-settings")->isEnabled());
        QVERIFY(!item("github-project")->isVisible());
        QTRY_VERIFY(item("github-description")->property("text").toString()
            .contains("GRIGDESK_GITHUB_WEBHOOK_BASE_URL"));
        snapshot("github-callback");
        click("github-settings");
        QTRY_VERIFY(item("channelConnect") && item("channelConnect")->isVisible());
        QVERIFY(!item("channelConnect")->isEnabled());
        QCOMPARE(fixture.githubConnects, 0);
        callbackReady = true;
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(item("github-settings")->property("text").toString(), "Подключить GitHub");
        snapshot("github-disconnected");
        window->resize(320, 740);
        QTRY_VERIFY(itemBounds("github-inbox").top() > itemBounds("github-settings").bottom());
        QTRY_VERIFY(itemBounds("github-setup").top() > itemBounds("github-overview").bottom());
        snapshot("github-setup-phone");
        window->resize(1300, 860);
        QTRY_VERIFY(itemBounds("github-flow").width() > 0);
        click("github-settings");
        QTRY_VERIFY(item("channelConnect") && item("channelConnect")->isEnabled());
        QCOMPARE(fixture.githubConnects, 0);
        click("channelConnect");
        QTRY_VERIFY(item("channelToken") && item("channelToken")->isVisible());
        item("channelOwner")->setProperty("text", "shop");
        item("channelRepo")->setProperty("text", "web");
        item("channelToken")->setProperty("text", "demo");
        click("settingsDialogProceed");
        QTRY_VERIFY(connected);
        QTRY_VERIFY(!item("channelToken") || !item("channelToken")->isVisible());
        QCOMPARE(fixture.githubConnects, 1);
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        QTRY_VERIFY(item("github-description")->property("text").toString().contains("подтверждения"));
        QVERIFY(!item("github-project")->isVisible());
        snapshot("github-connecting");
        confirmed = true;
        QTRY_VERIFY_WITH_TIMEOUT(item("github-project")->isEnabled(), 10000);
        QCOMPARE(fixture.githubConnects, 1);
        snapshot("github-rule");
        QVERIFY(!item("github-intake")->isEnabled());
        click("github-project");
        QTest::keyClick(window, Qt::Key_End);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(item("github-save")->isEnabled());
        click("github-save");
        QTRY_VERIFY(saved);
        QTRY_VERIFY(item("github-intake")->isEnabled());
        QTRY_VERIFY(item("github-saved")->isVisible());
        click("github-wish");
        QTRY_COMPARE(item("github-kind")->property("value").toString(), "wish");
        QVERIFY(item("github-save")->isEnabled());
        QVERIFY(!item("github-intake")->isEnabled());
        click("github-cancel");
        QTRY_COMPARE(item("github-kind")->property("value").toString(), "bug");
        QVERIFY(item("github-intake")->isEnabled());
        snapshot("github-ready");
        click("github-intake");
        QTRY_COMPARE(item("confirm-accept")->property("text").toString(), "Включить приём");
        click("confirm-cancel");
        QCOMPARE(version, 0);
        click("github-intake");
        click("confirm-accept");
        QTRY_COMPARE(version, 1);
        QTRY_COMPARE(item("github-intake")->property("text").toString(), "Приостановить");
        QTRY_VERIFY(item("github-issue-2"));
        QVERIFY(!item("github-issue-3"));
        QTRY_COMPARE(item("github-count")->property("labelText").toString(), "К разбору · 2");
        QVERIFY(item("github-title-0")->property("text").toString().contains("Фильтр"));
        QVERIFY(item("github-title-1")->property("text").toString().contains("наличие"));
        snapshot("github-active");
        window->resize(1877, 683);
        QTRY_VERIFY(itemBounds("github-rule").bottom() <= window->height());
        QTRY_VERIFY(itemBounds("github-issue-2").bottom() <= window->height());
        snapshot("github-wide");
        window->resize(390, 844);
        QTRY_VERIFY(itemBounds("github-rule").top() > itemBounds("github-recent").bottom());
        snapshot("github-active-phone");
        window->resize(900, 750);
        QTRY_VERIFY(itemBounds("github-recent").right() < itemBounds("github-rule").left());
        snapshot("github-medium");
        window->resize(1300, 860);
        truncated = true;
        click("section-refresh");
        QTRY_VERIFY(!item("github-count")->isVisible());
        QVERIFY(item("github-issue-2")->isVisible());
        truncated = false;
        click("section-refresh");
        QTRY_VERIFY(item("github-count")->isVisible());
        click("github-intake");
        QTRY_COMPARE(item("confirm-accept")->property("text").toString(), "Приостановить");
        click("confirm-accept");
        QTRY_COMPARE(version, 2);
        QTRY_COMPARE(item("github-intake")->property("text").toString(), "Включить приём");
        snapshot("github-paused");
        window->resize(390, 844);
        QTRY_VERIFY(itemBounds("github-recent").top() > itemBounds("github-rule").bottom());
        window->resize(1300, 860);
        QTRY_VERIFY(itemBounds("github-recent").right() < itemBounds("github-rule").left());
        click("github-issue-2");
        QTRY_VERIFY(item("inbox-page"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        QTRY_VERIFY(item("inbox-title")
            && item("inbox-title")->property("text").toString().contains("отступы"));
    }

    /**
     * Демо использует настоящую проекцию очереди. У каждого примера есть
     * карточка, а действия записи остаются закрыты на обеих ширинах окна.
     */
    void inbox() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-inbox");
        QTRY_VERIFY(item("inbox-page"));
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 5);
        QTRY_COMPARE(item("inbox-messages")->property("count").toInt(), 3);
        QVERIFY(!item("inbox-task")->isVisible());
        snapshot("inbox");

        item("section-search")->setProperty("text", "github");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("section-row-0");
        QTRY_COMPARE(item("inbox-messages")->property("count").toInt(), 1);
        QVERIFY(item("inbox-title")->property("text").toString().contains("Фильтр"));
        QVERIFY(item("inbox-source")->isVisible() && !item("inbox-source")->isEnabled());
        snapshot("inbox-github");
        click("inbox-history");
        QTRY_VERIFY(item("inbox-title")->property("text").toString().contains("отступы"));
        QCOMPARE(item("inbox-messages")->property("count").toInt(), 1);
        item("section-search")->setProperty("text", "");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 2);
        click("section-row-0");
        QTRY_COMPARE(item("inbox-messages")->property("count").toInt(), 2);
        QVERIFY(!item("inbox-reset-1")->isVisible());
        snapshot("inbox-history");

        window->resize(390, 844);
        QTRY_VERIFY(item("inbox-close")->isVisible());
        click("inbox-close");
        click("inbox-review");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 5);
        snapshot("inbox-phone-list");
        click("section-row-0");
        QTRY_COMPARE(item("inbox-messages")->property("count").toInt(), 3);
        QVERIFY(!item("section-list")->isVisible());
        snapshot("inbox-phone");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("section-list")->isVisible());
    }

    /**
     * Проверяем независимость строк поиска и выбор обращения после выгрузки
     * раздела. Узкое окно должно сохранить доступ к заголовку и возврату.
     */
    void inboxMemory() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1240, 800);
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        click("theme-1");
        click("applySettings");
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
        click("rail-inbox");
        QTRY_VERIFY(item("inbox-title") && item("inbox-title")->isVisible());
        item("section-search")->setProperty("text", "mayak-erp");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("section-row-0");
        QTRY_VERIFY(item("inbox-title")->property("text").toString().contains("артикул"));
        click("rail-board");
        QTRY_VERIFY(!item("inbox-page"));
        click("rail-inbox");
        QTRY_VERIFY(item("inbox-title") && item("inbox-title")->isVisible());
        QTRY_COMPARE(item("section-search")->property("text").toString(), "mayak-erp");
        QTRY_VERIFY(item("inbox-title")->property("text").toString().contains("артикул"));
        item("section-search")->setProperty("text", "");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 5);
        snapshot("inbox-en");

        window->resize(320, 570);
        QTRY_VERIFY(item("inbox-close")->isVisible());
        click("inbox-close");
        QTRY_VERIFY(item("inbox-review")->isVisible());
        snapshot("inbox-mini");
        window->resize(930, 650);
        QTRY_VERIFY(item("inbox-title")->isVisible());
        QTRY_COMPARE(item("inbox-messages")->property("count").toInt(), 3);

        window->resize(1260, 840);
        click("settings");
        settingsTab(1);
        choose("pref-scale", Qt::Key_End);
        click("applySettings");
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
        QTRY_VERIFY(item("section-list")->isVisible() && item("inbox-title")->isVisible());
        snapshot("inbox-scale");
        window->resize(1200, 840);
        QTRY_VERIFY(item("inbox-close")->isVisible());
        QVERIFY(!item("section-list")->isVisible());
        QCOMPARE(item("inbox-messages")->property("count").toInt(), 3);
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
        TextFormatter formatter;
        const auto input = "**ok** ![hint](file:///missing) <img src='http://invalid'>";
        const auto blocks = formatter.messageBlocks(input, QVariantMap{});
        QCOMPARE(blocks.size(), 1);
        const auto html = blocks.first().toMap().value("html").toString();
        QVERIFY(!html.contains("<img", Qt::CaseInsensitive));
        QVERIFY(html.contains("hint"));
        QCOMPARE(formatter.preview(input), "ok hint <img src='http://invalid'>");
        const auto document = formatter.documentHtml(input, 15, Qt::blue, 0);
        QVERIFY(document.contains("hint") && !document.contains("<img", Qt::CaseInsensitive));
        QVERIFY(!reader.openWebLink("https://example.test/"));

        PageReader local(1, this);
        QVERIFY(!local.openWebLink("file:///missing"));
        QVERIFY(!local.openWebLink("javascript:void(0)"));
        QVERIFY(!local.openWebLink("https://user@example.test/"));
        QVERIFY(!local.openWebLink("http:///page"));
    }

    /**
     * Бейдж исполнителя закрашивается цветом строки: полупрозрачная поверхность
     * выбора или наведения ложится на фон боковой панели. Повторяем композицию Qt.tint.
     */
    static QColor rowTone(QQuickItem *card, const QColor &side) {
        const auto *surface = card->property("background").value<QObject *>();
        const auto color = surface->property("color").value<QColor>();
        const auto alpha = color.alphaF();
        return QColor::fromRgbF(side.redF() * (1 - alpha) + color.redF() * alpha,
            side.greenF() * (1 - alpha) + color.greenF() * alpha,
            side.blueF() * (1 - alpha) + color.blueF() * alpha);
    }

    /**
     * Считаем по кругу пробы, близкие к заданному цвету. Дуга занимает три четверти
     * оборота, поэтому при любом угле вращения освещена большая часть проб, но не все.
     */
    int ringCoverage(const QRectF &ring, const QColor &tone) {
        const auto frame = window->grabWindow();
        const auto scale = frame.devicePixelRatio();
        const auto center = ring.center();
        const auto radius = (ring.width() - 1.6) / 2;
        int lit = 0;
        for (int angle = 0; angle < 360; angle += 5) {
            const auto radians = qDegreesToRadians(angle);
            const auto x = qFloor(center.x() + radius * qCos(radians));
            const auto y = qFloor(center.y() + radius * qSin(radians));
            const auto pixel = frame.pixelColor(int(x * scale), int(y * scale));
            const auto distance = qAbs(pixel.redF() - tone.redF())
                + qAbs(pixel.greenF() - tone.greenF()) + qAbs(pixel.blueF() - tone.blueF());
            lit += distance < 0.25;
        }
        return lit;
    }

    /**
     * Подставляем в сеанс список работающих чатов так, как его заполняют
     * наблюдатели ходов. Строка списка должна показать кольцо по ключу чата.
     */
    void setRunningChats(QQmlApplicationEngine &engine, const QString &script) {
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *session = desk->property("session").value<QObject *>();
        QVERIFY(session);
        QQmlExpression turns(engine.rootContext(), session, "turns = " + script);
        turns.evaluate();
        QVERIFY2(!turns.hasError(), qPrintable(turns.error().toString()));
    }

    /**
     * Ключ чата строки списка — тот, по которому сеанс узнаёт работающие чаты.
     */
    QString chatKey(QQmlApplicationEngine &engine, int row) {
        auto *pages = item("sidebar")->property("pages").value<QObject *>();
        if (!pages) {
            return "";
        }
        QQmlExpression key(engine.rootContext(), pages, QString("get(%1).id").arg(row));
        const auto value = key.evaluate();
        if (key.hasError()) {
            qWarning() << key.error().toString();
            return "";
        }
        return value.toString();
    }

    /**
     * Знак строки: аватар проекта с бейджем в углу и кольцом внутри строки.
     * Бейдж и кольцо не заходят на заголовок, строка не меняет высоту при ходе.
     * В обеих темах при работе без запросов дуга использует текущий акцент.
     */
    void verifyChatTile(QQmlApplicationEngine &engine, int row) {
        const auto suffix = QString::number(row);
        const auto before = itemBounds("card-" + suffix);
        QVERIFY(item("chatRing-" + suffix) && !item("chatRing-" + suffix)->isVisible());
        const auto key = chatKey(engine, row);
        QVERIFY2(!key.isEmpty(), qPrintable("нет ключа чата для строки " + suffix));
        setRunningChats(engine, "[{chatId: '" + key + "'}]");
        QTRY_VERIFY(item("chatRing-" + suffix)->isVisible());
        const auto card = itemBounds("card-" + suffix);
        const auto avatar = itemBounds("chatAvatar-" + suffix);
        const auto badge = itemBounds("chatBadge-" + suffix);
        const auto ring = itemBounds("chatRing-" + suffix);
        QCOMPARE(card, before);
        QVERIFY(avatar.width() >= 28 && avatar.width() <= 30);
        QVERIFY(badge.width() >= 16 && badge.width() <= 18);
        QVERIFY(ring.width() > badge.width() && ring.width() <= badge.width() + 6);
        QVERIFY(badge.right() > avatar.right() && badge.bottom() > avatar.bottom());
        QVERIFY(badge.right() <= avatar.right() + 6);
        QVERIFY(card.contains(avatar) && card.contains(badge) && card.contains(ring));
        QVERIFY(ring.right() <= itemBounds("chatTitle-" + suffix).left());
        auto *tile = item("chatTile-" + suffix);
        QVERIFY(tile);

        QQmlExpression accent(qmlContext(tile), tile, "Skin.colors.accent");
        const auto tone = accent.evaluate().value<QColor>();

        QVERIFY2(tone.isValid(), qPrintable(accent.error().toString()));
        const auto lit = ringCoverage(ring, tone);
        QVERIFY2(lit >= 36 && lit <= 66, qPrintable(QString::number(lit)));
        setRunningChats(engine, "[]");
        QTRY_VERIFY(!item("chatRing-" + suffix)->isVisible());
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
        QTRY_VERIFY(avatarVisible("chatAvatar-0", false));
        QTRY_VERIFY(item("chatProvider-0"));
        QTRY_VERIFY(!itemBounds("chatPreview-0").isEmpty());
        QTRY_COMPARE(itemBounds("chatPreview-0").left(), itemBounds("chatTitle-0").left());
        const auto preview = item("chatPreview-0")->property("text").toString();
        QVERIFY(!preview.isEmpty() && !preview.startsWith("·") && !preview.startsWith("Atlas"));
        QCOMPARE(item("chatProvider-0")->property("provider").toString(), "Codex");
        QCOMPARE(item("chatAvatar-0")->property("project").toString(), "atlas");
        QCOMPARE(item("chatAvatar-0")->property("title").toString(), "Atlas");
        verifyChatTile(engine, 0);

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
        QTRY_VERIFY(avatarVisible("chatAvatar-0", true));
        QTRY_COMPARE(item("chatAvatar-0")->property("title").toString(), "Atlas Mobile");
        QCOMPARE(item("chatPreview-0")->property("text").toString(), preview);
        QCOMPARE(item("chatProvider-0")->property("provider").toString(), "Codex");
        // У второй строки другой проект: знак каталога не переходит к соседям.
        QTRY_VERIFY(avatarVisible("chatAvatar-1", false));
        QVERIFY(!item("chatAvatar-1")->property("project").toString().isEmpty());
        snapshot("project-icons");
        click("rail-editor");
        QTRY_VERIFY(avatarVisible("editor-project-icon", true));
        click("rail-projects");
        QTRY_VERIFY(avatarVisible("section-rowAvatar-0", true));
        click("project-chats-0");
        QTRY_VERIFY(avatarVisible("railAvatar-atlas", true));
        QTRY_VERIFY(item("railAvatar-atlas")->property("selected").toBool());
        QTRY_VERIFY(!itemBounds("chatProjectTitle").isEmpty());
        QTRY_VERIFY(item("chatProvider-0") && item("chatProvider-0")->isVisible());
        QVERIFY(item("chatPreview-0"));
        QVERIFY(!item("chatPreview-0")->property("text").toString().startsWith("·"));
        snapshot("project-selected");

        QVERIFY(catalog->setProperty("projects", initial));
        QTRY_VERIFY(avatarVisible("railAvatar-atlas", false));
        QTRY_VERIFY(avatarVisible("chatAvatar-0", false));
        click("railAvatar-atlas");
        QTRY_VERIFY(itemBounds("chatProjectTitle").isEmpty());
        QTRY_VERIFY(!itemBounds("chatPreview-0").isEmpty());
        QTRY_COMPARE(itemBounds("chatPreview-0").left(), itemBounds("chatTitle-0").left());
    }

    /**
     * Имя модели в строке, подсказке и меню зависит от доступного каталога.
     * Загрузка и потеря каталога не должны менять ключ сохранённого разговора.
     */
    void chatModelLabels() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("card-1") && item("chatModel-1"));
        activate(window);

        auto *sidebar = item("sidebar");
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(sidebar && catalog);
        QQmlExpression pair(engine.rootContext(), sidebar, R"(
            pages.setProperty(1, "provider", "deepseek")
            pages.setProperty(1, "modelName", '["service","flash"]')
        )");
        pair.evaluate();
        QVERIFY2(!pair.hasError(), qPrintable(pair.error().toString()));

        auto *row = item("card-1")->parentItem();
        const auto key = QStringLiteral(R"(["service","flash"])");
        QTRY_COMPARE(row->property("modelName").toString(), key);
        QCOMPARE(item("chatModel-1")->property("text").toString(), "flash");

        const auto previous = catalog->property("models");
        const QVariantMap entry{
            {"id", key},
            {"provider", "deepseek"},
            {"providerName", "DeepSeek"},
            {"name", "Flash Test"}
        };
        QVERIFY(catalog->setProperty("models", QVariantList{entry}));
        QTRY_COMPARE(item("chatModel-1")->property("text").toString(), "Flash Test");
        QCOMPARE(row->property("hint").toString(), "North · DeepSeek · Flash Test");

        const auto point = itemBounds("card-1").center().toPoint();
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, point);
        QTRY_VERIFY(!itemBounds("chat-menu-detail").isEmpty());
        QCOMPARE(item("chat-menu-detail")->property("text").toString(), "North · Flash Test");
        QVERIFY(catalog->setProperty("models", previous));
        QTRY_COMPARE(item("chat-menu-detail")->property("text").toString(), "North · flash");
        QCOMPARE(item("chatModel-1")->property("text").toString(), "flash");
        QCOMPARE(row->property("modelName").toString(), key);
    }

    /**
     * Первый чат в демо открыт и прочитан, второй ждёт чтения. У них разные
     * исполнители. Отключение превью сохраняет знак и выделение времени.
     * Знак строки — аватар проекта с бейджем исполнителя: кольцо работы появляется
     * по ключу чата, в том числе в невыбранных строках, и не меняет высоту строки.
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
        const auto tall = itemBounds("card-1").height();
        // Подложка бейджа повторяет цвет строки: у открытого чата — акцент поверх
        // фона панели, у остальных — сам фон. Полупрозрачной пленки над аватаром нет.
        const auto side = item("sidebar")->property("color").value<QColor>();
        QCOMPARE(item("chatBadge-1")->property("color").value<QColor>(), side);
        QCOMPARE(item("chatBadge-0")->property("color").value<QColor>(), rowTone(item("card-0"), side));
        QCOMPARE(item("chatBadge-0")->property("color").value<QColor>().alpha(), 255);
        verifyChatTile(engine, 1);
        verifyChatTile(engine, 0);
        // Два хода в невыбранных чатах видны одновременно, строки стоят на месте.
        const auto resources = itemBounds("resources");
        const auto north = itemBounds("card-1");
        const auto motion = itemBounds("card-2");
        setRunningChats(engine, "[{chatId: 'north'}, {chatId: 'motion'}]");
        QTRY_VERIFY(item("chatRing-1")->isVisible() && item("chatRing-2")->isVisible());
        QVERIFY(!item("chatRing-0")->isVisible());
        QCOMPARE(itemBounds("card-1"), north);
        QCOMPARE(itemBounds("card-2"), motion);
        QCOMPARE(itemBounds("resources"), resources);
        QVERIFY(!item("runningChatsButton"));
        snapshot("chat-running", "sidebar");

        // Запрос одного фонового чата не меняет цвет кольца в соседней строке.
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QQmlExpression waiting(engine.rootContext(), desk, R"(
            requests.queue.sync([{
                key: "q/1",
                kind: "question",
                chatKey: "north"
            }])
            requests.queue.dismissAll()
        )");

        waiting.evaluate();

        QVERIFY2(!waiting.hasError(), qPrintable(waiting.error().toString()));
        QTRY_VERIFY(item("chatTile-1")->property("waiting").toBool());
        QVERIFY(!item("chatTile-2")->property("waiting").toBool());

        snapshot("chat-waiting", "sidebar");

        QQmlExpression answered(engine.rootContext(), desk, "requests.queue.sync([])");

        answered.evaluate();

        QVERIFY2(!answered.hasError(), qPrintable(answered.error().toString()));
        QTRY_VERIFY(!item("chatTile-1")->property("waiting").toBool());
        QVERIFY(item("chatRing-1")->isVisible());

        setRunningChats(engine, "[]");
        QTRY_VERIFY(!item("chatRing-1")->isVisible() && !item("chatRing-2")->isVisible());
        QVERIFY(item("chatTitle-0") && item("chatTitle-1"));
        const auto read = item("chatTitle-0")->property("font").value<QFont>();
        const auto unread = item("chatTitle-1")->property("font").value<QFont>();
        QVERIFY(unread.weight() > read.weight());
        QVERIFY(!itemBounds("chatPreview-1").isEmpty());
        QCOMPARE(itemBounds("chatPreview-1").left(), itemBounds("chatTitle-1").left());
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
        const auto previewBounds = itemBounds("chatPreview-0");
        project["title"] = "Проект с длинным названием для проверки ширины строки";
        projects[0] = project;
        QVERIFY(catalog->setProperty("projects", projects));
        QTRY_COMPARE(item("chatAvatar-0")->property("title").toString(), project["title"].toString());
        QCOMPARE(itemBounds("chatPreview-0"), previewBounds);
        QVERIFY(item("chatPreview-0")->width() > 0);
        QVERIFY(item("chatModel-0")->isVisible());
        QVERIFY(catalog->setProperty("projects", initialProjects));

        click("settings");
        click("section-messages");
        settingsTab(2);
        click("pref-preview");
        click("applySettings");
        QTRY_VERIFY(!item("chatPreview-1")->isVisible());
        QVERIFY(!item("chatModel-1")->isVisible());
        QVERIFY(item("chatProvider-1")->isVisible());
        QCOMPARE(item("chatStamp-1")->property("color").value<QColor>().alpha(), 255);
        // Компактная строка ниже обычной, знак с кольцом остаётся внутри неё.
        QTRY_COMPARE(itemBounds("card-1").height(), 46.0);
        QVERIFY(itemBounds("card-1").height() < tall);
        verifyChatTile(engine, 1);
        snapshot("chat-compact");

        click("settings");
        click("theme-1");
        click("applySettings");
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
        const auto lightSide = item("sidebar")->property("color").value<QColor>();
        QVERIFY(lightSide != side);
        QCOMPARE(item("chatBadge-1")->property("color").value<QColor>(), lightSide);
        verifyChatTile(engine, 1);
        snapshot("chat-compact-light");

        // Непрочитанный чат отмечается после открытия в активном окне: акцент времени
        // и жирность названия снимаются, меню предлагает ручную отметку. Ручная отметка
        // в открытом чате сохраняется до следующего ответа или повторного открытия.
        activate(window);
        click("card-1");
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("chatStamp-1") && !item("chatStamp-1")->property("color").value<QColor>().alpha());
        QCOMPARE(item("chatTitle-1")->property("font").value<QFont>().weight(), read.weight());
        click("actions");
        QCOMPARE(item("menu-unread")->property("text").toString(), "Отметить непрочитанным");
        QTest::keyClick(window, Qt::Key_Escape);
        // Закрытие Popup может освободить его содержимое, а не только скрыть.
        QTRY_VERIFY(!item("menu-unread") || !item("menu-unread")->isVisible());
        click("actions");
        click("menu-unread");
        QTRY_VERIFY(item("chatStamp-1") && item("chatStamp-1")->property("color").value<QColor>().alpha());
        QTRY_VERIFY(window->property("ready").toBool());
        QTest::qWait(400);
        QVERIFY(item("chatStamp-1")->property("color").value<QColor>().alpha());
        snapshot("chat-read-mark");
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
        QTRY_VERIFY(item("resetToggle") && item("resetToggle")->isVisible());
        QTRY_VERIFY(item("resetStock")->property("text").toString().contains("2 банки"));
        QTRY_VERIFY(item("resetCountdown") && item("resetCountdown")->isVisible());
        QCOMPARE(item("resetScore")->property("text").toString(), QStringLiteral("93%"));
        snapshot("usage-wide", "usagePanel");
        click("resetToggle");
        QTRY_VERIFY(item("resetSummary")->property("expanded").toBool());
        snapshot("usage-forecast", "usagePanel");
        click("resetToggle");
        QTRY_VERIFY(!item("resetSummary")->property("expanded").toBool());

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
        click("providerLimits");
        click("usageSettings");
        QTRY_VERIFY(!item("usagePanel") || !item("usagePanel")->isVisible());
        QTRY_VERIFY(item("settingsAgentOverview") && item("settingsAgentOverview")->isVisible());
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(window->property("chatId"), chat);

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
        QTRY_VERIFY(item("resetToggle") && item("resetToggle")->isVisible());
        click("resetToggle");
        QTRY_VERIFY(item("resetSummary")->property("expanded").toBool());
        snapshot("usage-light", "usagePanel");
        click("resetToggle");
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, QPoint(24, 120));
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(window->property("chatId"), chat);

        // Профиль общий на процесс: возвращаем язык, тему и масштаб, чтобы
        // следующие сценарии считали раскладку при базовых единицах.
        click("settings");
        settingsTab(2);
        choose("pref-language", Qt::Key_Up);
        settingsTab(0);
        click("theme-0");
        settingsTab(1);
        // Шкала: 80, 90, 100… — базовые 100 % стоят третьими.
        choose("pref-scale", Qt::Key_Home);
        choose("pref-scale", Qt::Key_Down);
        choose("pref-scale", Qt::Key_Down);
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "ru");
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.0);
    }

    /**
     * Проверяем упакованный ресурс окна, чтобы подмена файла при сборке была видна тесту.
     * В просвете между крыльями фон темнее дуги внизу, а углы иконки прозрачные.
     */
    void applicationIcon() {
        const QImage icon(":/icon.png");
        const QColor wing("#bbaaff");

        QCOMPARE(icon.size(), QSize(512, 512));
        QCOMPARE(icon.pixelColor(160, 140), wing);
        QCOMPARE(icon.pixelColor(256, 280), wing);
        const QColor sky = icon.pixelColor(236, 228);
        const QColor arc = icon.pixelColor(350, 430);
        QCOMPARE(sky.alpha(), 255);
        QVERIFY(sky.lightness() < wing.lightness() / 2);
        QVERIFY(arc.blue() > sky.blue() + 100);
        QCOMPARE(icon.pixelColor(0, 0).alpha(), 0);
    }

    /**
     * В пустом чате и шапке один акцент уже во время предпросмотра.
     * После применения проверяем затухание градиента на свободной полосе над кнопками.
     */
    void windowAccent() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("sidebar"));
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *session = desk->property("session").value<QObject *>();
        QVERIFY(session && QMetaObject::invokeMethod(session, "clear"));
        QTRY_VERIFY(!itemBounds("emptyChatMark").isEmpty());
        QTRY_VERIFY(!itemBounds("windowMark").isEmpty());
        QTRY_VERIFY(!itemBounds("windowGlow").isEmpty());

        const auto markColor = [this]() {
            return item("windowMark")->property("ink").value<QColor>();
        };
        const auto original = markColor();
        click("settings");
        click("tint-1");
        QTRY_VERIFY(markColor() != original);
        QCOMPARE(item("emptyChatMark")->property("ink").value<QColor>(), markColor());
        QCOMPARE(item("windowGlow")->property("glow").value<QColor>().rgb(), markColor().rgb());
        QCOMPARE(window->property("prefs").toMap().value("tint").toInt(), 0);
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(window->property("prefs").toMap().value("tint").toInt(), 1);
        snapshot("accent-blue");

        const auto fading = [this](bool light) {
            const auto frame = window->grabWindow();
            const auto band = itemBounds("windowGlow");
            const auto brightness = [&](qreal fraction) {
                const QPointF point(band.left() + fraction * band.width(), band.top() + 3);
                return frame.pixelColor((point * frame.devicePixelRatio()).toPoint()).lightness();
            };
            const int start = brightness(0.03);
            const int center = brightness(0.5);
            const int end = brightness(0.98);
            return light ? start < center && center < end : start > center && center > end;
        };
        QTRY_VERIFY(fading(false));

        click("settings");
        click("theme-1");
        click("tint-2");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(fading(true));
        QCOMPARE(item("emptyChatMark")->property("ink").value<QColor>(), markColor());
        snapshot("accent-light");
    }

    /**
     * Без системного изменения размера захват продолжает следовать за курсором.
     * Противоположный край остаётся на месте, в том числе при достижении минимума.
     */
    void resizeWithoutWindowManager() {
        if (QGuiApplication::platformName() != "offscreen") {
            QSKIP("Нужна платформа offscreen без системного изменения размера");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));

        const auto edges = {Qt::Edges(Qt::LeftEdge), Qt::Edges(Qt::TopEdge), Qt::Edges(Qt::RightEdge),
            Qt::Edges(Qt::BottomEdge), Qt::TopEdge | Qt::LeftEdge, Qt::TopEdge | Qt::RightEdge,
            Qt::BottomEdge | Qt::LeftEdge, Qt::BottomEdge | Qt::RightEdge};
        for (const auto edge : edges) {
            const QRect start(100, 100, window->minimumWidth() + 50, window->minimumHeight() + 50);
            window->setGeometry(start);
            const auto name = QStringLiteral("windowEdge-%1").arg(int(edge));
            QTRY_VERIFY(!itemBounds(name).isEmpty());
            QTRY_COMPARE(item(name)->parentItem()->size(), QSizeF(start.size()));
            const auto center = itemBounds(name).center().toPoint();
            const auto global = window->mapToGlobal(center);
            const int dx = edge.testFlag(Qt::LeftEdge) - edge.testFlag(Qt::RightEdge);
            const int dy = edge.testFlag(Qt::TopEdge) - edge.testFlag(Qt::BottomEdge);

            QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, center);
            for (const int step : {15, 60}) {
                const auto point = window->mapFromGlobal(global + QPoint(dx * step, dy * step));
                const int sizeChange = qMin(step, 50);
                QTest::mouseMove(window, point);
                QCOMPARE(window->geometry(), start.adjusted(edge.testFlag(Qt::LeftEdge) * sizeChange,
                    edge.testFlag(Qt::TopEdge) * sizeChange, -edge.testFlag(Qt::RightEdge) * sizeChange,
                    -edge.testFlag(Qt::BottomEdge) * sizeChange));
            }
            const auto end = window->mapFromGlobal(global + QPoint(dx * 60, dy * 60));
            QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, end);
        }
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

        QTRY_VERIFY(!itemBounds("windowMark").isEmpty());
        QTRY_COMPARE(itemBounds("windowMark").center().x(), itemBounds("leftRail").center().x());
        QTRY_VERIFY(!itemBounds("railAvatar-atlas").isEmpty());
        QTRY_COMPARE(itemBounds("collapseList").center().x(), itemBounds("railAvatar-atlas").center().x());

        // Логотип поверх градиента пропускает двойной щелчок в рамку окна.
        // Остальная часть градиента может быть занята кнопками конвейера.
        const auto title = itemBounds("windowMark").center().toPoint();
        QVERIFY(itemBounds("windowGlow").contains(title));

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
            QCOMPARE(itemBounds("windowGlow").isEmpty(), itemBounds("windowMark").isEmpty());
            QVERIFY(itemBounds("windowGlow").width() <= width / 2.0);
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
     * Чтение строки раздела: путь, значение или полоса по индексу приоритетного
     * списка. Отсутствующая строка возвращает пустой текст.
     */
    QString diskText(int index, const char *name) {
        auto *row = item("resourceDisk-" + QString::number(index));
        auto *child = row ? findItem(row, name) : nullptr;
        return child ? child->property("text").toString() : QString();
    }

    int diskCount() {
        int count = 0;
        while (item("resourceDisk-" + QString::number(count))) {
            ++count;
        }
        return count;
    }

    /**
     * Нажатие по самой шкале и по компактному значку должно открывать одну панель.
     * Разделы идут в порядке приоритета, раскрываются внутри панели и сворачиваются
     * обратно. Закрытие не уводит из разговора и возвращает фокус в заголовок.
     */
    void resources() {
        QTest::failOnWarning(QRegularExpression(".*"));
        {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "ru", false, true);
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            QTRY_VERIFY(window->property("ready").toBool());
            // Размер окна сохраняется в профиле предыдущих сценариев, а раскладка
            // блока разделов проверяется при базовом размере приложения.
            window->resize(1360, 860);
            QTRY_COMPARE(item("mainBar")->width(), 1360);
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
            QCOMPARE(item("detailProcessor")->property("text").toString(),
                QStringLiteral("16 потоков · 54 °C"));
            QCOMPARE(item("detailMemory")->property("text").toString(), QStringLiteral("19,5 из 32 ГБ"));
            QCOMPARE(item("resourceAvailable")->property("reading").toString(), QStringLiteral("12,5 ГБ"));
            QCOMPARE(item("resourceSwap")->property("reading").toString(), QStringLiteral("0,6 из 8 ГБ"));
            QVERIFY(!item("resourceDisk"));
            snapshot("resources-open", "resourceContent");

            // Компактный блок показывает три приоритетных раздела: диск данных,
            // корневой и самый маленький из остальных. Одиночной строки диска нет.
            QTRY_COMPARE(diskCount(), 3);
            QCOMPARE(diskText(0, "resourceDiskPath"), QStringLiteral("/home"));
            QCOMPARE(diskText(1, "resourceDiskPath"), QStringLiteral("/"));
            QCOMPARE(diskText(2, "resourceDiskPath"), QStringLiteral("/var/lib/docker"));
            QCOMPARE(diskText(0, "resourceDiskFree"), QStringLiteral("15,2 ГБ"));
            QCOMPARE(diskText(1, "resourceDiskFree"), QStringLiteral("27,3 ГБ"));
            QCOMPARE(diskText(2, "resourceDiskFree"), QStringLiteral("8,4 ГБ"));
            QCOMPARE(findItem(item("resourceDisk-0"), "resourceDiskData")->property("text").toString(),
                     QStringLiteral("· GrigDesk"));
            QVERIFY(!findItem(item("resourceDisk-1"), "resourceDiskData")->isVisible());
            QCOMPARE(item("resourceDisksToggle")->property("text").toString(), QStringLiteral("Ещё 2 диска"));
            QVERIFY(!item("resourceDisksAlarm")->isVisible());
            QCOMPARE(findItem(item("resourceDisksHead"), "resourceDisksTitle")->property("text").toString(),
                     QStringLiteral("Диски"));
            auto *heading = findItem(item("resourceDisksHead"), "resourceFreeSpace");
            QCOMPARE(heading->property("text").toString(), QStringLiteral("Свободно"));

            // Значения выровнены по правому краю столбца, полосы занимают всю ширину,
            // путь не наезжает на значение. Цвет растёт критичнее: жёлтый, жёлтый, красный.
            // Раскладка колонки догоняет окно после смены размера не в первом кадре:
            // правый край заголовка берём уже по устоявшейся раскладке.
            QTRY_COMPARE(item("resourceDisks")->width(), item("resourceContent")->width());
            const auto right = heading->mapToScene({heading->width(), 0}).x();
            QColor fills[3];
            for (int i = 0; i < 3; ++i) {
                auto *row = item("resourceDisk-" + QString::number(i));
                auto *value = findItem(row, "resourceDiskFree");
                auto *path = findItem(row, "resourceDiskPath");
                auto *bar = findItem(row, "resourceDiskBar");
                QVERIFY(value && path && bar);
                QVERIFY(qAbs(value->mapToScene({value->width(), 0}).x() - right) < 1.0);
                QVERIFY(path->mapToScene({path->width(), 0}).x() <= value->mapToScene({0, 0}).x());
                QVERIFY(qAbs(bar->width() - item("resourceContent")->width()) < 1.0);
                QVERIFY(bar->height() >= 3 && bar->height() <= 4);
                fills[i] = bar->property("fill").value<QColor>();
                QCOMPARE(value->property("color").value<QColor>(), fills[i]);
            }
            QCOMPARE(fills[0], fills[1]);
            QVERIFY(fills[2] != fills[0]);

            // Раскрытие показывает все разделы и меняет кнопку на «Свернуть».
            click("resourceDisksToggle");
            QTRY_COMPARE(diskCount(), 5);
            QCOMPARE(item("resourceDisksToggle")->property("text").toString(), QStringLiteral("Свернуть"));
            QCOMPARE(item("resourceDisksArrow")->property("rotation").toReal(), 180.0);
            QCOMPARE(diskText(3, "resourceDiskPath"), QStringLiteral("/data"));
            QCOMPARE(diskText(4, "resourceDiskPath"), QStringLiteral("/srv/backup"));
            QCOMPARE(diskText(3, "resourceDiskFree"), QStringLiteral("412,7 ГБ"));
            QCOMPARE(diskText(4, "resourceDiskFree"), QStringLiteral("780,5 ГБ"));
            QVERIFY(findItem(item("resourceDisk-3"), "resourceDiskBar")->property("fill").value<QColor>()
                != fills[0]);
            snapshot("resources-expanded", "resourceContent");

            for (const int width : {900, 630, 390, 320}) {
                window->resize(width, 340);
                QTRY_COMPARE(item("mainBar")->width(), width);
                auto *panel = item("resourceContent");
                QVERIFY(panel && panel->isVisible());
                const auto rect = panel->mapRectToScene(panel->boundingRect());
                QVERIFY(rect.left() >= 0 && rect.right() <= width);
                QVERIFY(rect.top() > item("mainBar")->height() && rect.bottom() <= window->height());
                const auto edge = button->mapToScene({button->width(), 0}).x();
                QVERIFY(edge <= item("connectionStatus")->mapToScene({}).x());
                QTRY_VERIFY(!item("detailProcessor")->property("truncated").toBool());
                QTRY_VERIFY(!item("detailMemory")->property("truncated").toBool());

                // Нехватка высоты включает прокрутку под закреплённой шапкой.
                // Кнопка сворачивания и последний раздел остаются доступными.
                auto *view = item("resourceScroll");
                auto *toggle = item("resourceDisksToggle");
                auto *last = item("resourceDisk-4");
                QVERIFY(view && toggle && last);
                QTRY_VERIFY(view->property("contentHeight").toReal() > view->height());
                const auto frame = view->mapRectToScene(view->boundingRect());
                const auto top = item("closeResources")
                    ->mapToScene({0, item("closeResources")->height()}).y();
                QVERIFY(top <= frame.top());
                view->setProperty("contentY", 0.0);
                QTRY_COMPARE(view->property("contentY").toReal(), 0.0);
                QVERIFY(toggle->mapToScene({0, 0}).y() >= frame.bottom());
                view->setProperty("contentY", view->property("contentHeight").toReal() - view->height());
                QTRY_VERIFY(view->property("contentY").toReal() > 0);
                QVERIFY(toggle->mapRectToScene(toggle->boundingRect()).bottom() <= frame.bottom() + 1);
                QVERIFY(toggle->mapToScene({0, 0}).y() >= frame.top());
                QVERIFY(last->mapRectToScene(last->boundingRect()).bottom() <= frame.bottom() + 1);
                const auto closeTop = top - item("closeResources")->height();
                QVERIFY(qAbs(item("closeResources")->mapToScene({0, 0}).y() - closeTop) < 1.0);
                for (int i = 0; i < 5; ++i) {
                    auto *row = item("resourceDisk-" + QString::number(i));
                    auto *value = findItem(row, "resourceDiskFree");
                    auto *path = findItem(row, "resourceDiskPath");
                    QVERIFY(path->mapToScene({path->width(), 0}).x() <= value->mapToScene({0, 0}).x());
                    QVERIFY(qAbs(findItem(row, "resourceDiskBar")->width() - panel->width()) < 1.0);
                }
            }
            snapshot("resources-small", "resourceContent");
            QTest::keyClick(window, Qt::Key_Escape);
            QTRY_VERIFY(!window->property("dialogOpen").toBool());
            QTRY_VERIFY(button->hasActiveFocus());
            QVERIFY(item("resourcePulse")->isVisible());
            QVERIFY(!item("resourceCpu")->isVisible());

            // Повторное открытие начинается с трёх строк, закрытие сбрасывает раскрытие.
            window->resize(900, 700);
            QTRY_COMPARE(item("mainBar")->width(), 900);
            click("resources");
            QTRY_VERIFY(window->property("dialogOpen").toBool());
            QTRY_COMPARE(diskCount(), 3);
            QCOMPARE(item("resourceDisksToggle")->property("text").toString(), QStringLiteral("Ещё 2 диска"));
            click("resourceDisksToggle");
            QTRY_COMPARE(diskCount(), 5);
            click("closeResources");
            QTRY_VERIFY(!window->property("dialogOpen").toBool());
            click("resources");
            QTRY_VERIFY(window->property("dialogOpen").toBool());
            QTRY_COMPARE(diskCount(), 3);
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
                snapshot("resources-jobs-" + QString::number(width), "mainBar");
                QTRY_VERIFY(settings->mapToScene({settings->width(), 0}).x() <= controls->mapToScene({}).x());
                QVERIFY(button->width() >= 24);
            }
        }

        // Английская локаль меняет заголовок столбца, формы числа и кнопку сворачивания.
        {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "en", false, true);
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            QTRY_VERIFY(window->property("ready").toBool());
            click("resources");
            QTRY_VERIFY(window->property("dialogOpen").toBool());
            QTRY_COMPARE(diskCount(), 3);
            QCOMPARE(item("resourceDisksToggle")->property("text").toString(),
                QStringLiteral("2 more disks"));
            QCOMPARE(findItem(item("resourceDisksHead"), "resourceDisksTitle")->property("text").toString(),
                     QStringLiteral("Disks"));
            QCOMPARE(findItem(item("resourceDisksHead"), "resourceFreeSpace")->property("text").toString(),
                     QStringLiteral("Free"));
            QCOMPARE(diskText(0, "resourceDiskFree"), QStringLiteral("15.2 GB"));
            click("resourceDisksToggle");
            QTRY_COMPARE(diskCount(), 5);
            QCOMPARE(item("resourceDisksToggle")->property("text").toString(), QStringLiteral("Show less"));
            snapshot("resources-en", "resourceContent");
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
        if (ConnectionFixture::isolated()) {
            QQmlApplicationEngine engine;
            startup(engine);
            QTRY_VERIFY(item("pastePairing") && item("pastePairing")->isVisible());
            QVERIFY(!window->flags().testFlag(Qt::FramelessWindowHint));
            QVERIFY(!item("windowControls")->isVisible());
            QVERIFY(!item("windowDrag")->isVisible());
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
     * Счётчики всего окна открывают соответствующую выборку даже из другого
     * раздела. Поиск и проект внутри очереди сами по себе чисел в шапке не меняют.
     */
    void pipelineCounters() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1600, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        auto *strip = item("pipelineCounters");
        QVERIFY(strip && strip->isVisible());
        QTRY_COMPARE(item("pipeline-count-running")->property("value").toString(), "3");
        QCOMPARE(item("pipeline-count-waiting")->property("value").toString(), "2");
        QCOMPARE(item("pipeline-count-stopped")->property("value").toString(), "1");
        QCOMPARE(item("pipeline-count-finished")->property("value").toString(), "1");
        QTRY_COMPARE(strip->width(), strip->property("rowWidth").toReal());
        QVERIFY(strip->width() <= 6 * item("pipeline-open")->width());
        QVERIFY(item("pipeline-count-waiting")->property("description").toString().contains("Ждут вас"));
        const auto rowWidth = strip->width();
        QVERIFY(!item("pipelinePage"));
        QTRY_VERIFY(countersBesideTimer());
        snapshot("pipeline-counters", "boardAndPipeline");

        click("pipeline-count-waiting");
        QTRY_VERIFY(item("pipeline-status"));
        QTRY_COMPARE(item("pipeline-status")->property("value").toString(), "waiting");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 2);
        item("pipeline-search")->setProperty("text", "#12");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        choose("pipeline-project", Qt::Key_End);
        QTRY_VERIFY(!item("pipeline-project")->property("value").toString().isEmpty());
        QCOMPARE(item("pipeline-count-waiting")->property("value").toString(), "2");

        click("rail-chats");
        QTRY_VERIFY(!item("pipelinePage"));
        click("pipeline-count-running");
        QTRY_VERIFY(item("pipeline-search"));
        QCOMPARE(item("pipeline-search")->property("text").toString(), "");
        QCOMPARE(item("pipeline-project")->property("value").toString(), "");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 3);
        QTRY_COMPARE(item("pipeline-status")->property("value").toString(), "running");
        snapshot("pipeline-running", "mainBar");

        window->resize(1120, 700);
        QTRY_COMPARE(item("mainBar")->width(), 1120);
        QTRY_COMPARE(strip->width(), rowWidth);
        QTRY_VERIFY(countersBesideTimer());
        QTRY_VERIFY(item("pipeline-count-stopped")->isVisible());
        QVERIFY(item("pipeline-count-stopped")->property("description").toString().contains("Остановлены"));
        snapshot("pipeline-counters-short", "mainBar");
        click("pipeline-count-stopped");
        QTRY_COMPARE(item("pipeline-status")->property("value").toString(), "stopped");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("pipeline-count-finished");
        QTRY_COMPARE(item("pipeline-status")->property("value").toString(), "finished");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("pipeline-open");
        QTRY_COMPARE(item("pipeline-status")->property("value").toString(), "all");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 7);

        // Без активного таймера разделители по краям счётчиков остаются
        // на одной высоте, а справа от группы видна нагрузка компьютера.
        click("rail-chats");
        auto *timers = window->property("boardTimers").value<QObject *>();
        QVERIFY(timers && timers->setProperty("rows", QVariantList{}));
        QTRY_VERIFY(!item("taskTimers")->isVisible());
        QTRY_VERIFY(!itemBounds("providerSeparator").isEmpty());
        QTRY_COMPARE(itemBounds("pipelineSeparator").right(), itemBounds("boardAndPipeline").right());
        const auto left = itemBounds("providerSeparator");
        const auto right = itemBounds("pipelineSeparator");
        const auto counts = itemBounds("pipelineCounters");
        const auto connection = itemBounds("connectionSeparator");
        const auto gap = counts.left() - left.right();
        QCOMPARE(left.size(), right.size());
        QCOMPARE(left.top(), right.top());
        QVERIFY(gap > 0);
        QCOMPARE(left.left() - itemBounds("providerLimits").right(), gap);
        QCOMPARE(right.left() - counts.right(), gap);
        QCOMPARE(itemBounds("resources").left() - right.right(), gap);
        QCOMPARE(itemBounds("connectionStatus").left() - itemBounds("resources").right(), gap);
        QCOMPARE(connection.left() - itemBounds("connectionStatus").right(), gap);
        QCOMPARE(itemBounds("notifications").left() - connection.right(), gap);
        QCOMPARE(itemBounds("windowControls").left() - itemBounds("settings").right(), gap);

        // Меряем сами пары, чтобы невидимое место после короткого числа
        // не увеличивало зазор по сравнению со значками исполнителей.
        auto *icons = item("providerIcons");
        QVERIFY(icons && icons->isVisible());
        const auto iconGap = icons->property("spacing").toReal() * window->property("zoom").toReal();
        QRectF previous;
        for (const auto *group : {"running", "waiting", "stopped", "finished"}) {
            auto *button = item(QStringLiteral("pipeline-count-") + group);
            QVERIFY(button);
            auto *pair = findItem(button, "pipelinePair");
            QVERIFY(pair && pair->isVisible());
            const auto bounds = pair->mapRectToScene(pair->boundingRect());
            if (!previous.isEmpty()) {
                QCOMPARE(bounds.left() - previous.right(), iconGap);
            }
            previous = bounds;
        }
        snapshot("pipeline-without-timer", "mainBar");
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
        QCOMPARE(item("pipeline-action-approve")->property("text").toString(), "Принять результат");
        QTRY_COMPARE(itemBounds("pipeline-tab-result").left(), itemBounds("pipeline-title").left());
        QCOMPARE(item("pipeline-tab-result")->property("symbol").toString(), "file");
        QCOMPARE(item("pipeline-tab-journal")->property("symbol").toString(), "history");
        QTRY_VERIFY(!itemBounds("pipeline-step-review-boost").isEmpty());
        QCOMPARE(item("pipeline-step-review-provider")->property("provider").toString(), "claude");
        QCOMPARE(item("pipeline-step-review-caption")->property("text").toString(), "Sonnet 4.6");
        QVERIFY(!item("pipeline-step-review-caption")->property("truncated").toBool());
        const auto model = itemBounds("pipeline-step-review-caption");
        const auto boost = itemBounds("pipeline-step-review-boost");
        QVERIFY(itemBounds("pipeline-step-review-provider").right() < model.left());
        QVERIFY(model.right() < boost.left());
        QVERIFY(itemBounds("pipeline-step-review").contains(boost));
        QCOMPARE(item("pipeline-step-implement-caption")->property("text").toString(), "GPT-5.3");
        QVERIFY(!item("pipeline-step-implement-boost")->isVisible());
        QCOMPARE(item("pipeline-step-tests-caption")->property("text").toString(), "Команда");
        QCOMPARE(item("pipeline-step-gate_accept-caption")->property("text").toString(), "Вы");
        snapshot("pipeline", "pipeline-diagram");
        const auto step = itemBounds("pipeline-step-review");
        click("pipeline-models");
        QTRY_VERIFY(!item("pipeline-step-review-caption")->isVisible());
        QTRY_VERIFY(itemBounds("pipeline-step-review").height() < step.height());
        QCOMPARE(itemBounds("pipeline-step-review").center().x(), step.center().x());
        snapshot("pipeline-no-models");
        click("pipeline-hide-queue");
        QTRY_VERIFY(!item("pipeline-search")->isVisible());
        QVERIFY(!item("pipeline-models")->property("checked").toBool());
        click("pipeline-show-queue");
        QTRY_VERIFY(item("pipeline-search")->isVisible());
        click("pipeline-models");
        QTRY_VERIFY(item("pipeline-step-review-caption")->isVisible());
        click("pipeline-more");
        click("pipeline-action-down");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QCOMPARE(item("pipeline-confirm")->property("text").toString(), "Снести стенд");
        snapshot("pipeline-down", "pipeline-decision");
        click("pipeline-cancel");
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
        auto *resultTab = item("pipeline-tab-result");
        QVERIFY(resultTab);
        resultTab->setProperty("hoverEnabled", true);
        QTest::mouseMove(window, itemBounds("pipeline-tab-result").center().toPoint());
        QTRY_VERIFY(resultTab->property("hovered").toBool());
        QCOMPARE(resultTab->property("hoverColor").value<QColor>().alpha(), 0);
        QVERIFY(item("pipeline-tab-changes")->property("chosen").toBool());
        QVERIFY(item("pipeline-tab-changes")->property("filled").toBool());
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
        QTRY_VERIFY(!itemBounds("pipeline-map-review-boost").isEmpty());
        QCOMPARE(item("pipeline-map-review-caption")->property("text").toString(), "Sonnet 4.6");
        click("pipeline-returns");
        QVERIFY(!item("pipeline-returns")->property("selected").toBool());
        click("pipeline-returns");
        QVERIFY(item("pipeline-returns")->property("selected").toBool());
        snapshot("pipeline-route");
        click("pipeline-map-close");
        click("section-row-2");
        QTRY_VERIFY(item("pipeline-action-apply"));
        QCOMPARE(item("pipeline-tab-arbiter")->property("symbol").toString(), "scales");
        QTRY_VERIFY(item("pipeline-technical") && !item("pipeline-evidence")->isVisible());
        snapshot("pipeline-stop");
        click("pipeline-technical");
        QTRY_VERIFY(item("pipeline-evidence")->isVisible());
        snapshot("pipeline-evidence");
        click("pipeline-technical");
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
        click("pipeline-more");
        click("pipeline-action-down");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        snapshot("pipeline-phone-down");
        click("pipeline-cancel");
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
        QTRY_VERIFY(item("pipeline-tiny-stages") && item("pipeline-tiny-stages")->isVisible());
        QVERIFY(itemBounds("pipeline-more").bottom() <= itemBounds("pipeline-tiny-stages").top());
        snapshot("pipeline-narrow");
        click("pipeline-more");
        click("pipeline-action-down");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QTRY_VERIFY(QRectF(0, 0, 320, 460).contains(itemBounds("pipeline-confirm")));
        snapshot("pipeline-narrow-down");
        click("pipeline-cancel");
        click("pipeline-action-reject");
        QTRY_VERIFY(item("pipeline-input") && item("pipeline-input")->isVisible());
        snapshot("pipeline-narrow-reject");
        click("pipeline-cancel");
        window->resize(1024, 768);
        snapshot("pipeline-tablet");
        window->resize(1440, 900);
        click("pipeline-count-running");
        QTRY_VERIFY(item("pipeline-action-stop"));
        snapshot("pipeline-live");
        click("pipeline-more");
        click("pipeline-action-close");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QCOMPARE(item("pipeline-confirm")->property("text").toString(), "Остановить");
        snapshot("pipeline-stop-first", "pipeline-decision");
        click("pipeline-cancel");
        choose("pipeline-status", Qt::Key_End);
        QTRY_COMPARE(item("pipeline-status")->property("value").toString(), "finished");
        QTRY_VERIFY(item("pipeline-more") && item("pipeline-more")->isEnabled());
        snapshot("pipeline-finished");
        click("pipeline-more");
        click("pipeline-action-close");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QCOMPARE(item("pipeline-confirm")->property("text").toString(), "Закрыть конвейер");
        QVERIFY(item("pipeline-decision-hint")->property("text").toString().contains("Общий стенд"));
        snapshot("pipeline-close", "pipeline-decision");
        click("pipeline-cancel");
        click("section-row-0");
        window->resize(320, 460);
        QTRY_VERIFY(item("pipeline-back") && item("pipeline-back")->isVisible());
        snapshot("pipeline-narrow-finished");
        click("pipeline-more");
        click("pipeline-action-close");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QTRY_VERIFY(QRectF(0, 0, 320, 460).contains(itemBounds("pipeline-confirm")));
        snapshot("pipeline-narrow-close");
        click("pipeline-cancel");
        window->resize(1440, 900);
        QTRY_VERIFY(item("pipeline-status") && item("pipeline-status")->isVisible());
        choose("pipeline-status", Qt::Key_Home);
        click("section-row-0");
        QTRY_VERIFY(item("pipeline-preview-0"));
        click("settings");
        settingsTab(2);
        choose("pref-language", Qt::Key_Down);
        settingsTab(0);
        click("theme-1");
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "en");
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
        snapshot("pipeline-light");
        click("pipeline-more");
        click("pipeline-action-down");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QCOMPARE(item("pipeline-confirm")->property("text").toString(), "Remove sandbox");
        snapshot("pipeline-light-down", "pipeline-decision");
        click("pipeline-cancel");
        click("pipeline-count-running");
        QTRY_VERIFY(item("pipeline-action-stop") && item("pipeline-action-stop")->isEnabled());
        QCOMPARE(item("pipeline-action-stop")->property("text").toString(), "Stop pipeline");
        snapshot("pipeline-light-running");
    }

    /**
     * Из прошлого этапа останавливаем текущую попытку. Смена ревизии
     * отзывает подтверждение, а задержка ответа исключает повторную команду.
     */
    void pipelineLiveControls() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"tint":1})"));
        prefs.sync();
        ConnectionFixture fixture;
        fixture.install();
        fixture.keepEvents = true;

        const QByteArray base = "/api/tasks/2102/";
        const auto now = QDateTime::currentMSecsSinceEpoch();
        const auto tasks = QByteArrayLiteral("/api/tasks");
        const auto state = base + "mobile-state";
        const auto graph = base + "graph";
        QHash<QByteArray, QByteArray> reads;

        reads[tasks] = R"({"tasks":[
            {"task":2102,"profile":"atlas","attempt":"a_11111111111111111111111111111111",
             "title":"Исправить ошибку при сбросе проекта на странице «Проверка позиций»",
             "stages":["BROWSER"],"stageMap":{"BROWSER":{"status":"run"}},
             "updatedAt":START,"daemonAlive":true},
            {"task":2087,"profile":"atlas","title":"Устранить дубли строк на шаге «Ключевые слова»",
             "daemonAlive":true,"stages":["REVIEW"],"stageMap":{"REVIEW":{"status":"run"}}},
            {"task":2074,"profile":"atlas","title":"Проверить отправку уведомлений о сетевых ошибках",
             "result":"completed"}
        ]})";
        reads[tasks].replace("START", QByteArray::number(now - 222000));
        reads[state] = R"({"running":true,"identity":{
            "profile":"atlas","attempt":"a_11111111111111111111111111111111","sequence":15,
            "headEventHash":"1111111111111111111111111111111111111111111111111111111111111111",
            "node":"browser","state":"running","orchPid":123,"terminal":null,"stop":null
        }})";
        reads[graph] = R"({
            "task":2102,"profile":"atlas","route":"fix","readOnly":false,"daemonAlive":true,
            "workspaceMode":"isolated","fePort":"4303","progress":{"current":"browser"},
            "timing":{"workSec":630,"runningSinceMs":START},
            "nodes":{"scout":["agent","Разведка"],"plan":["agent","Причина и план"],
                "implement":["agent","Исправление"],"tests":["code","Проверки"],"review":["agent","Ревью"],
                "audit":["code","Перепроверка"],"browser":["agent","Приёмка на стенде"],
                "gate_accept":["human","Приёмка"],"ship":["agent","Публикация"],
                "sandbox":["code","Песочница"]},
            "pos":{"scout":[0,0],"plan":[1,0],"implement":[2,0],"tests":[3,0],"review":[4,0],
                "audit":[5,0],"browser":[6,0],"gate_accept":[7,0],"ship":[8,0],"sandbox":[2,1]},
            "edges":[["sandbox","implement","","plain"]],"keys":{"gate_accept":"GATE_ACCEPT"},
            "statuses":{"scout":"done","plan":"done","sandbox":"done","implement":"done",
                "tests":"done","review":"done","audit":"done","browser":"run"},
            "nodeMeta":{"scout":{"runner":{"actual":"codex","model":"GPT-5.3"}},
                "plan":{"runner":{"actual":"claude","model":"Sonnet 4.6"}},
                "implement":{"runner":{"actual":"codex","model":"GPT-5.3","speed":"fast"}},
                "tests":{"dur":48},"review":{"dur":136,"runner":{"actual":"claude","model":"Sonnet 4.6"}},
                "audit":{"dur":36},"browser":{"runner":{"actual":"codex","model":"GPT-5.3","speed":"fast"}},
                "ship":{"runner":{"primary":"codex","model":"GPT-5.3"}}}
        })";
        reads[graph].replace("START", QByteArray::number(now - 222000));
        reads[base + "activity"] = R"({"tail":[],"live":{"actions":[
            {"ts":"14:19:54","desc":"Проверил сброс проекта в обычной таблице. Ошибок Vue нет."},
            {"ts":"14:20:41","desc":"Проверил очистку данных и остановку фоновых запросов."},
            {"ts":"14:21:18","desc":"Сравниваю позиции по регионам после повторного выбора проекта."}
        ]}})";
        const auto report = QStringLiteral(
            "# Приёмка на стенде\n\n"
            "Проверка сброса проекта в трёх режимах таблицы. "
            "В консоли нет ошибок Vue и запросов без ID проекта.\n\n"
            "| Требование | Статус | Наблюдения и доказательства |\n"
            "| --- | --- | --- |\n"
            "| Очистка данных Pinia | Выполнено | Сразу после `$reset()` проект равен `null`. "
            "Таблица ещё на странице. [Девять наблюдений](https://example.org/report) |\n"
            "| Выход с открытой таблицей | Выполнено | "
            "Во всех трёх режимах открылась форма выбора проекта. |\n"
            "| Остановка запросов | Выполнено | После очистки нет новых запросов и отложенных ответов. |");
        reads[base + "doc/report"] = QJsonDocument(QJsonObject{{"text", report}}).toJson();
        reads[base + "diff"] = R"({"repos":[{"name":"web","files":[
            {"path":"src/positions/Table.vue","add":7,"del":3},
            {"path":"tests/positions/reset.spec.ts","add":22,"del":0}
        ]}]})";
        int stops = 0;
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (request.startsWith("POST ") && path == base + "stop") {
                ++stops;
                reads[tasks].replace("\"daemonAlive\":true}",
                                     "\"daemonAlive\":true,\"manualStop\":\"stopping\"}");

                return R"({"ok":true,"outcome":"stop_sent"})";
            }

            return reads.value(path);
        };
        fixture.listen();

        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1917, 1079);
        QTRY_VERIFY(fixture.events);
        click("rail-pipeline");
        const auto canStop = [&] {
            return item("pipeline-action-stop") && item("pipeline-action-stop")->isEnabled();
        };
        QTRY_VERIFY(canStop());
        QTRY_VERIFY(item("pipeline-activity-2") && !itemBounds("pipeline-action-time").isEmpty());
        QTRY_VERIFY(item("pipeline-report"));
        QTRY_COMPARE(item("pipeline-report")->property("source").toString(), report);
        auto *stop = item("pipeline-action-stop");
        QCOMPARE(stop->property("text").toString(), "Остановить конвейер");
        QVERIFY(stop->property("primary").toBool() && stop->property("filledSymbol").toBool());
        const auto fill = stop->property("primaryColor").value<QColor>();
        QVERIFY(fill.red() > fill.green() && fill.red() > fill.blue());
        QCOMPARE(item("pipeline-footer")->property("title").toString(), "Конвейер работает");
        QCOMPARE(item("pipeline-footer")->property("detail").toString(),
                 "Этап 7 из 9 · Приёмка на стенде");
        const auto html = item("pipeline-report")->property("text").toString();
        QVERIFY(html.contains("<thead>") && html.contains("bgcolor="));
        QVERIFY(html.contains("border-color:") && html.contains("https://example.org/report"));
        snapshot("pipeline-active", "pipeline-footer");

        click("section-row-0");
        window->resize(360, 760);
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-action-stop")));
        snapshot("pipeline-phone-running");
        window->resize(320, 460);
        QTRY_VERIFY(QRectF(0, 0, 320, 460).contains(itemBounds("pipeline-action-stop")));
        snapshot("pipeline-narrow-running");
        window->resize(1917, 1079);
        click("pipeline-step-tests");
        QTRY_VERIFY(canStop() && item("pipeline-action-current"));
        QTRY_COMPARE(item("pipeline-stage-outcome")->property("text").toString(), "Пройден · 48 с");
        snapshot("pipeline-browsing");
        window->resize(320, 460);
        QTRY_VERIFY(QRectF(0, 0, 320, 460).contains(itemBounds("pipeline-action-stop")));
        QTRY_VERIFY(QRectF(0, 0, 320, 460).contains(itemBounds("pipeline-action-current")));
        QVERIFY(!itemBounds("pipeline-action-stop").intersects(itemBounds("pipeline-action-current")));
        snapshot("pipeline-phone-browsing");
        window->resize(1917, 1079);
        click("pipeline-action-stop");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QVERIFY(item("pipeline-decision-subject")->property("text").toString().contains("Приёмка на стенде"));
        snapshot("pipeline-confirm-stop", "pipeline-decision");
        reads[state].replace("\"sequence\":15", "\"sequence\":16");
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_VERIFY(!item("pipeline-confirm")->isEnabled());
        click("pipeline-cancel");
        QCOMPARE(stops, 0);

        fixture.holdPath = base + "stop";
        click("pipeline-action-stop");
        click("pipeline-confirm");
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(!canStop());
        QTRY_VERIFY(item("pipeline-write-progress")->isVisible());
        QCOMPARE(item("pipeline-footer")->property("title").toString(), "Останавливаем конвейер…");
        snapshot("pipeline-stopping", "pipeline-footer");
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(stops, 1);
        QTRY_VERIFY(item("pipeline-footer") && item("pipeline-footer")->property("stopping").toBool()
            && !item("pipeline-footer")->property("busy").toBool());
        QVERIFY(!canStop());
        reads[tasks].replace("\"manualStop\":\"stopping\"", "\"manualStop\":\"unconfirmed\"");
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_VERIFY(canStop() && item("pipeline-footer")->property("unconfirmed").toBool());
        QCOMPARE(item("pipeline-footer")->property("title").toString(), "Остановка не подтверждена");
        QCOMPARE(stops, 1);
        snapshot("pipeline-unconfirmed", "pipeline-footer");

        reads[tasks].replace("\"daemonAlive\":true,\"manualStop\":\"unconfirmed\"",
                             "\"manualStop\":\"unconfirmed\"");
        reads[graph].replace("\"daemonAlive\":true", "\"daemonAlive\":false");
        reads[state].replace("\"running\":true", "\"running\":false");
        reads[state].replace("\"state\":\"running\"", "\"state\":\"paused\"");
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_VERIFY(item("pipeline-action-current") && !canStop()
            && item("pipeline-footer")->property("unconfirmed").toBool());
        QVERIFY(!item("pipeline-footer")->property("paused").toBool());
        reads[tasks].replace("\"manualStop\":\"unconfirmed\"", "\"manualStop\":\"stopped\"");
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_VERIFY(item("pipeline-footer") && item("pipeline-footer")->property("paused").toBool());
        QVERIFY(item("pipelinePage")->property("notice").toString().isEmpty());
        click("pipeline-action-current");
        QTRY_VERIFY(item("pipeline-action-resume") && item("pipeline-action-resume")->isEnabled());
        QCOMPARE(item("pipeline-footer")->property("title").toString(), "Конвейер остановлен вручную");
        QCOMPARE(item("pipeline-step-browser")->property("symbol").toString(), "pause");
        snapshot("pipeline-paused", "pipeline-footer");

        reads[tasks].replace("\"manualStop\":\"stopped\"", "\"stalledHuman\":true");
        reads[graph].replace("\"current\":\"browser\"", "\"current\":\"gate_accept\"");
        reads[graph].replace("\"browser\":\"run\"", "\"browser\":\"done\",\"gate_accept\":\"wait\"");
        reads[state].replace("\"node\":\"browser\"", "\"node\":\"gate_accept\"");
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_VERIFY(item("pipeline-action-approve") && item("pipeline-action-approve")->isEnabled());
        QTRY_COMPARE(item("pipeline-tab-changes")->property("number").toInt(), 2);
        QVERIFY(!canStop());
        snapshot("pipeline-review", "pipeline-footer");
        window->resize(360, 760);
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-action-approve")));
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-action-reject")));
        snapshot("pipeline-phone-review");
        QCOMPARE(stops, 1);
    }

    /**
     * С ворот открываем выбор этапа, с узла агента сразу настройки.
     * Сохранение выбора не перезапускает работающий процесс без подтверждения.
     */
    void pipelineRunners() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1600, 980);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-pipeline");
        QTRY_VERIFY(item("pipeline-search"));
        item("pipeline-search")->setProperty("text", "#12");
        QTRY_VERIFY(item("pipeline-action-approve"));
        click("pipeline-tab-runners");
        QTRY_VERIFY(item("pipeline-runner-stage-ship"));
        QVERIFY(!item("pipeline-runner-stage-tests"));
        snapshot("pipeline-agent-list");
        click("pipeline-runner-stage-ship");
        QTRY_VERIFY(item("pipeline-provider-claude") && item("pipeline-provider-claude")->isEnabled());
        click("pipeline-provider-claude");
        QTRY_VERIFY(item("pipeline-provider-claude")->property("selected").toBool());
        QTRY_VERIFY(item("pipeline-runner-model")->property("displayText").toString().contains("Sonnet"));
        QTRY_VERIFY(item("pipeline-runner-speed")->isEnabled());
        choose("pipeline-runner-speed", Qt::Key_End);
        QTRY_COMPARE(item("pipeline-runner-speed")->property("value").toString(), "=fast");
        QTRY_VERIFY(item("pipeline-runner-effort")->isEnabled());
        QTRY_VERIFY(!itemBounds("pipeline-step-ship-boost").isEmpty());
        QCOMPARE(item("pipeline-step-ship-caption")->property("text").toString(), "Sonnet 4.6");
        QCOMPARE(item("pipeline-step-ship-provider")->property("provider").toString(), "claude");
        choose("pipeline-runner-effort", Qt::Key_End);
        QTRY_COMPARE(item("pipeline-runner-effort")->property("value").toString(), "=high");
        QTRY_VERIFY(item("pipeline-runner-effort")->isEnabled());
        click("pipeline-step-plan");
        QTRY_VERIFY(item("pipeline-runner-speed")->isEnabled());
        QCOMPARE(item("pipeline-runner-speed")->property("value").toString(), "");
        click("pipeline-step-ship");
        QTRY_COMPARE(item("pipeline-runner-speed")->property("value").toString(), "=fast");
        QCOMPARE(item("pipeline-runner-effort")->property("value").toString(), "=high");
        snapshot("pipeline-next-runner");
        click("section-row-0");
        window->resize(360, 760);
        QTRY_VERIFY(item("pipeline-back") && item("pipeline-back")->isVisible());
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-tab-runners")));
        QTRY_VERIFY(itemBounds("pipeline-runners").contains(itemBounds("pipeline-runner-speed")));
        snapshot("pipeline-runner-phone");
        window->resize(1600, 980);
        QTRY_VERIFY(item("pipeline-search")->isVisible());
        item("pipeline-search")->setProperty("text", "#51");
        QTRY_VERIFY(item("pipeline-action-stop") && item("pipeline-action-stop")->isVisible());
        click("pipeline-open-runner");
        QTRY_VERIFY(item("pipeline-runner-model") && item("pipeline-runner-model")->isEnabled());
        choose("pipeline-runner-model", Qt::Key_End);
        QTRY_COMPARE(item("pipeline-runner-model")->property("value").toString(), "=Mini");
        QTRY_VERIFY(item("pipeline-runner-restart")->isEnabled());
        choose("pipeline-runner-speed", Qt::Key_End);
        QTRY_COMPARE(item("pipeline-runner-speed")->property("value").toString(), "=fast");
        QTRY_VERIFY(item("pipeline-runner-restart")->isEnabled());
        QCOMPARE(item("pipeline-step-implement-caption")->property("text").toString(), "GPT-5.3");
        QVERIFY(!item("pipeline-step-implement-boost")->isVisible());
        QCOMPARE(item("pipeline-runner-actual-model")->property("value").toString(), "GPT-5.3");
        snapshot("pipeline-runner-active");
        window->resize(1366, 768);
        QTRY_VERIFY(itemBounds("pipeline-runners").contains(itemBounds("pipeline-runner-speed")));
        snapshot("pipeline-runner-laptop");
        window->resize(1600, 980);
        QTRY_VERIFY(itemBounds("pipeline-runners").contains(itemBounds("pipeline-runner-restart")));
        click("pipeline-runner-restart");
        QTRY_VERIFY(item("confirm-accept"));
        snapshot("pipeline-runner-confirm");
        click("confirm-cancel");
        QTRY_VERIFY(!item("confirm-accept") || !item("confirm-accept")->isVisible());
        QCOMPARE(item("pipeline-runner-actual-model")->property("value").toString(), "GPT-5.3");
        click("pipeline-runner-restart");
        click("confirm-accept");
        QTRY_COMPARE(item("pipeline-runner-actual-model")->property("value").toString(), "Mini");
        QTRY_VERIFY(item("pipeline-runner-restart")->isEnabled());
        QTRY_VERIFY(!itemBounds("pipeline-step-implement-boost").isEmpty());
        QCOMPARE(item("pipeline-step-implement-caption")->property("text").toString(), "GPT Mini");
        snapshot("pipeline-runner-restarted");
        item("pipeline-search")->setProperty("text", "#29");
        QTRY_VERIFY(item("pipeline-more") && !item("pipeline-action-stop"));
        click("pipeline-tab-runners");
        QTRY_VERIFY(item("pipeline-runners"));
        QVERIFY(!item("pipeline-runner-model")->isVisible());
        QVERIFY(!item("pipeline-runner-refresh")->isVisible());
        snapshot("pipeline-runner-closed");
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
        click("pipeline-more");
        click("pipeline-action-close");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QCOMPARE(item("pipeline-confirm")->property("text").toString(), "Остановить");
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
     * Запрос до открытия окна, вопрос по событию и решение в другом окне
     * проходят через реальную подписку, очередь и клики по кнопкам Qt.
     */
    void chatNotifications() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        fixture.install();
        fixture.keepEvents = true;

        const auto version = QByteArray(64, 'b');
        const QByteArray command = R"({
            "pid": "p1",
            "version": "VERSION",
            "chatKey": "release",
            "chatTitle": "Подготовка релиза",
            "tool": "Bash",
            "input": {
                "command": "go test ./...",
                "cwd": "/work/app",
                "description": "Проверить сборку перед выпуском"
            }
        })";
        QByteArray question = R"json({
            "pid": "p2",
            "version": "VERSION",
            "chatKey": "release",
            "chatTitle": "Сборка приложения",
            "structured": true,
            "actions": ["accept", "cancel"],
            "source": "Codex",
            "questions": [{
                "key": "build",
                "question": "Какую сборку подготовить?\n\n![Пример](</run/Мой файл.png>)",
                "required": true,
                "inputType": "choice-or-text",
                "options": [
                    {"value":"debug", "label":"Отладочную"},
                    {"value":"release", "label":"Для выпуска"}
                ]
            }]
        })json";

        const QByteArray survey = R"({
            "pid": "p3",
            "version": "VERSION",
            "chatKey": "release",
            "chatTitle": "Подготовка релиза",
            "structured": true,
            "actions": ["accept", "cancel"],
            "source": "Codex",
            "questions": [{
                "key": "platform",
                "question": "Для какой системы собрать приложение?",
                "required": true,
                "inputType": "choice-or-text",
                "options": [{"label":"Linux"}, {"label":"Windows"}]
            }, {
                "key": "tests",
                "question": "Что проверить перед выпуском?",
                "required": true,
                "inputType": "multi-choice",
                "options": [
                    {"value":"install", "label":"Установку"},
                    {"value":"update", "label":"Обновление"}
                ]
            }, {
                "key": "name",
                "question": "Как назвать сборку?",
                "required": true,
                "inputType": "text"
            }]
        })";

        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(64, 64).save(&png, "PNG"));
        fixture.respond("/api/chat/release/image", png.data(), "image/png");
        int images = 0;
        QByteArrayList pending{command};
        QList<QJsonObject> decisions;
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (path == "/api/chat/release/image") {
                ++images;
            }
            if (path == "/api/chat/waiting") {
                return R"({"waiting":[)" + pending.join(',').replace("VERSION", version) + "]}";
            }
            if (path.startsWith("/api/chat/permission/") && request.startsWith("POST ")) {
                const auto payload = request.mid(request.indexOf("\r\n\r\n") + 4);

                decisions.append(QJsonDocument::fromJson(payload).object());
                pending.removeAll(path.endsWith("p3") ? survey : path.endsWith("p2") ? question : command);

                return R"({"ok":true})";
            }

            return {};
        };
        fixture.listen();

        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(fixture.events && !itemBounds("toast-p1").isEmpty());
        // Очередь запросов доступна и без серверного фильтра работающих чатов.
        QTRY_VERIFY(!itemBounds("chatRing-0").isEmpty());
        QCOMPARE(item("toast-p1")->property("message").toString(),
            "go test ./...\n/work/app\nПроверить сборку перед выпуском");
        QTRY_COMPARE(item("notificationCount")->property("text").toString(), "1");
        pending.append(question);
        fixture.events->write("event: chat-question\ndata: {}\n\n");
        QTRY_VERIFY(!itemBounds("toast-p2").isEmpty());
        snapshot("chat-requests", "toast-p1");

        click("toast-p1");
        QTRY_VERIFY(itemBounds("toast-p1").isEmpty());
        QCOMPARE(item("notificationCount")->property("text").toString(), "2");
        QVERIFY(decisions.isEmpty());
        click("notifications");
        QTRY_VERIFY(!itemBounds("notice-allow-p1").isEmpty());
        snapshot("chat-alerts", "notificationsPanel");
        click("notice-allow-p1");
        QTRY_COMPARE(decisions.size(), 1);
        QCOMPARE(decisions.first().value("allow"), QJsonValue(true));
        QCOMPARE(decisions.first().value("expectedVersion").toString().toLatin1(), version);
        QTRY_VERIFY(itemBounds("notice-p1").isEmpty());
        QVERIFY(!itemBounds("chatRing-0").isEmpty());

        click("notice-inspect-p2");
        QTRY_VERIFY(item("requestSubmit") && !item("requestSubmit")->isEnabled());
        QTRY_VERIFY(!itemBounds("chatOpenImage").isEmpty());
        QCOMPARE(item("requestTitle-0")->property("text").toString(), "Какую сборку подготовить? *");
        click("chatOpenImage");
        QTRY_VERIFY(itemBounds("requestSubmit").isEmpty());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!itemBounds("requestSubmit").isEmpty());
        QCOMPARE(images, 1);
        click("requestOption-0-1");
        snapshot("chat-question", "notificationsPanel");
        click("requestSubmit");
        QTRY_COMPARE(decisions.size(), 2);
        QCOMPARE(decisions.last().value("action").toString(), "accept");

        const auto answer = decisions.last().value("answers").toArray().first().toObject();

        QCOMPARE(answer.value("key").toString(), "build");
        QCOMPARE(answer.value("value").toString(), "release");
        QTRY_VERIFY(!itemBounds("notificationsStatus").isEmpty());
        click("notificationsClose");
        QTRY_VERIFY(itemBounds("chatRing-0").isEmpty());

        window->resize(390, 650);
        pending.append(command);
        fixture.events->write("event: chat-permission\ndata: {}\n\n");
        QTRY_VERIFY(!itemBounds("toast-deny-p1").isEmpty());
        snapshot("chat-request-phone");
        click("toast-inspect-p1");
        QTRY_VERIFY(!itemBounds("requestBody").isEmpty());
        QCOMPARE(item("requestBody")->property("text").toString(), "go test ./...");
        click("requestChat");
        QTRY_COMPARE(window->property("chatId").toString(), "release");
        QTRY_VERIFY(!itemBounds("inline-deny-p1").isEmpty());
        QCOMPARE(item("inline-requestBody")->property("text").toString(), "go test ./...");
        snapshot("chat-permission-inline-phone", "chatRequestPanel");
        QCOMPARE(decisions.size(), 2);
        pending.clear();
        fixture.events->write("event: chat-permission-done\ndata: {}\n\n");
        QTRY_VERIFY(itemBounds("notificationCount").isEmpty());
        QTRY_VERIFY(itemBounds("chatRequestPanel").isEmpty());
        pending.append(command);
        fixture.events->write("event: chat-permission\ndata: {}\n\n");
        QTRY_VERIFY(!itemBounds("inline-deny-p1").isEmpty());
        QVERIFY(itemBounds("toast-p1").isEmpty());
        click("inline-deny-p1");
        QTRY_COMPARE(decisions.size(), 3);
        QCOMPARE(decisions.last().value("allow"), QJsonValue(false));
        QTRY_VERIFY(itemBounds("chatRequestPanel").isEmpty());

        // Скрытый тост оставляет вопрос в чате. Выбор из анкеты не затрагивает
        // отдельный черновик обычного сообщения в том же разговоре.
        click("back");
        QTRY_VERIFY(!itemBounds("card-0").isEmpty());
        question.replace(R"json(Какую сборку подготовить?\n\n![Пример](</run/Мой файл.png>))json",
                         "На [снимке тестового окна](/run/shots/panel.png) верная сборка?");
        pending.append(question);
        fixture.events->write("event: chat-question\ndata: {}\n\n");
        QTRY_VERIFY(!itemBounds("toast-p2").isEmpty());
        click("toast-p2");
        QTRY_VERIFY(itemBounds("toast-p2").isEmpty());
        click("card-0");
        QTRY_VERIFY(!itemBounds("inline-requestOption-0-1").isEmpty());
        QTRY_VERIFY(!itemBounds("chatOpenImage").isEmpty());
        QCOMPARE(item("inline-requestTitle-0")->property("text").toString(),
                 "На снимке тестового окна верная сборка? *");
        QTRY_VERIFY(itemBounds("chatRequestPanel").contains(itemBounds("inline-requestSubmit")));
        QVERIFY(itemBounds("requestScroll").bottom() <= itemBounds("inline-requestSubmit").top());
        snapshot("chat-question-inline-phone", "chatRequestPanel");
        window->resize(1100, 780);
        QTRY_VERIFY(!itemBounds("input").isEmpty());
        item("input")->setProperty("text", "Черновик");
        click("inline-requestOption-0-1");
        click("chatOpenImage");
        QTRY_VERIFY(!itemBounds("chatCloseImage").isEmpty());
        click("chatCloseImage");
        QTRY_VERIFY(!itemBounds("inline-requestSubmit").isEmpty());
        QCOMPARE(item("input")->property("text").toString(), "Черновик");
        QCOMPARE(images, 2);
        snapshot("chat-question-inline", "chatRequestPanel");
        QCOMPARE(decisions.size(), 3);
        click("inline-requestSubmit");
        QTRY_COMPARE(decisions.size(), 4);
        QCOMPARE(decisions.last().value("answers").toArray().first().toObject(), answer);
        QCOMPARE(decisions.last().value("expectedVersion").toString().toLatin1(), version);
        QTRY_VERIFY(itemBounds("chatRequestPanel").isEmpty());
        QCOMPARE(item("input")->property("text").toString(), "Черновик");

        // Два запроса в одном чате и три вопроса в первой анкете. Отметки
        // считаем по вопросам, собственный текст заменяет выбранный вариант.
        window->resize(1280, 1100);
        pending.append(survey);
        pending.append(command);
        fixture.events->write("event: chat-question\ndata: {}\n\n");
        QTRY_VERIFY(!itemBounds("inline-requestOption-1-1").isEmpty());
        QCOMPARE(item("requestPosition")->property("text").toString(), "Запрос 1 из 2");
        click("inline-requestOption-0-0");
        click("inline-requestOption-1-0");
        click("inline-requestOption-1-1");
        QCOMPARE(item("inline-requestProgress")->property("text").toString(), "Заполнено 2 из 3");
        QVERIFY(!item("inline-requestSubmit")->isEnabled());
        snapshot("chat-survey", "chatRequestPanel");
        click("inline-requestOther-0");
        QTRY_VERIFY(item("inline-requestText-0")->hasActiveFocus());
        for (const char key : QByteArray("macOS")) {
            QTest::keyClick(window, key);
        }
        window->resize(390, 650);
        QTRY_VERIFY(itemBounds("chatRequestPanel").width() < 390);
        QTRY_VERIFY(itemBounds("requestScroll").contains(itemBounds("inline-requestText-0")));
        snapshot("chat-survey-other", "chatRequestPanel");

        // После прокрутки к последнему полю кнопка остаётся в том же месте,
        // а исходное сообщение и ответы на остальные вопросы не меняются.
        const auto submit = itemBounds("inline-requestSubmit");
        auto *scroll = item("requestScroll");
        const auto end = scroll->property("contentHeight").toReal() - scroll->height();

        QVERIFY(end > 0);
        QVERIFY(scroll->setProperty("contentY", end));
        QTRY_VERIFY(itemBounds("requestScroll").contains(itemBounds("inline-requestText-2")));
        item("inline-requestText-2")->setProperty("text", "Тестовая сборка");
        QTRY_COMPARE(item("inline-requestProgress")->property("text").toString(), "Заполнено 3 из 3");
        QCOMPARE(itemBounds("inline-requestSubmit"), submit);
        snapshot("chat-survey-end", "chatRequestPanel");
        click("inline-requestSubmit");
        QTRY_COMPARE(decisions.size(), 5);

        const auto results = decisions.last().value("answers").toArray();
        const auto checks = QJsonArray{"install", "update"};

        QCOMPARE(results.size(), 3);
        QCOMPARE(results[0].toObject().value("value").toString(), "macOS");
        QCOMPARE(results[1].toObject().value("value").toArray(), checks);
        QCOMPARE(results[2].toObject().value("value").toString(), "Тестовая сборка");
        QTRY_VERIFY(!itemBounds("inline-deny-p1").isEmpty());
        QCOMPARE(item("input")->property("text").toString(), "Черновик");
    }

    /**
     * У прерванной диагностики возможен новый автоматический ход. После его
     * исчерпания показываем ручной повтор, привязанный к прочитанной ревизии.
     */
    void pipelineArbiterRecovery() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        fixture.install();
        fixture.keepEvents = true;

        const QByteArray base = "/api/tasks/71/";
        const QByteArray start = base + "arbiter-conversations";
        const QByteArray current = start + "/current";
        const QByteArray id = "c_11111111111111111111111111111111";
        const QByteArray stop = R"({
            "task":"71","profile":"sample","attempt":"a_11111111111111111111111111111111",
            "node":"tests","stop":"human","stageSequence":9,
            "stageHeadHash":"1111111111111111111111111111111111111111111111111111111111111111"
        })";
        QHash<QByteArray, QByteArray> reads;
        reads["/api/tasks"] = R"({"tasks":[{
            "task":"71","title":"Проверить сборку приложения","profile":"sample","route":"feature",
            "attempt":"a_11111111111111111111111111111111","stalledHuman":true,
            "stages":["PLAN","TESTS","BUILD"],"stageMap":{"TESTS":{"status":"failed"}},
            "stall":{"node":"tests","stage":"TESTS","arbitrable":true}
        }]})";
        reads[base + "mobile-state"] = R"({"running":false,"identity":{
            "profile":"sample","attempt":"a_11111111111111111111111111111111","sequence":9,
            "headEventHash":"1111111111111111111111111111111111111111111111111111111111111111",
            "node":null,"state":"stopped","stop":"human","orchPid":0,"terminal":null
        }})";
        reads[base + "graph"] = R"({
            "task":"71","profile":"sample","route":"feature","readOnly":false,"workspaceMode":"isolated",
            "nodes":{"plan":["agent","План"],"tests":["agent","Тесты до кода"],"build":["agent","Сборка"]},
            "pos":{"plan":[0,0],"tests":[1,0],"build":[2,0]},"keys":{"tests":"TESTS"},
            "edges":[["plan","tests","","plain","h"],["tests","build","","plain","h"]],
            "statuses":{"plan":"done","tests":"stall"},"progress":{"current":"tests"},
            "stall":{"node":"tests","stage":"TESTS","arbitrable":true,"title":"Отказ среды исполнителя",
                "detail":"Рабочая папка доступна только для чтения."}
        })";
        reads[current] = QByteArray(R"({
            "identity":STOP,"state":"interrupted","conversationId":"ID",
            "nextAutoReview":"repair","canRetryRead":true,
            "capabilities":{"status":"supported","targets":[{"node":"tests","label":"Тесты до кода",
                "executorKind":"agent","acceptsInstruction":true,"resetNodes":["tests","build"]}]}
        })").replace("STOP", stop).replace("ID", id);
        reads[start + "/" + id] = QByteArray(R"({
            "identity":STOP,"id":"ID","state":"interrupted","revision":6,"decisionRevision":3,
            "messages":[{"author":"node","text":"Не удалось записать результат тестов."}],
            "operations":[{"kind":"diagnose","outcome":"failed","error":"bad_model_reply"}]
        })").replace("STOP", stop).replace("ID", id);
        QJsonObject posted;
        QJsonObject retryPosted;
        QJsonObject rebindPosted;
        QJsonObject stopped;
        const auto initialGraph = reads[base + "graph"];
        const auto initialQueue = reads["/api/tasks"];
        const auto conversation = start + "/" + id;
        const auto interrupted = reads[current];

        // После ручного повтора проверяем живой ход на длинном маршруте.
        // Вторая операция того же обсуждения должна отозвать старое подтверждение.
        const auto analyzing = [&] {
            reads["/api/tasks"].replace("\"stalledHuman\":true", "\"arbitrating\":{\"actor\":\"human\"}");
            reads[current].replace("\"interrupted\"", "\"analyzing\"");
            reads[conversation] = QByteArray(R"({
                "identity":STOP,"id":"ID","state":"analyzing","revision":7,"decisionRevision":5,
                "operations":[{"id":"one","kind":"start","outcome":"running"}],
                "messages":[{"author":"node","text":"Рабочая папка доступна только для чтения."},
                    {"author":"arbiter","text":"Тесты готовы. Проверяю, почему их не удалось сохранить."}]
            })").replace("STOP", stop).replace("ID", id);
            reads[base + "graph"] = R"({
                "task":"71","profile":"sample","route":"feature","readOnly":false,"fePort":"4303",
                "workspaceMode":"isolated",
                "nodes":{
                    "plan":["agent","План"],"review":["agent","Критика"],"gate_plan":["human","Утверждение"],
                    "sandbox":["code","Песочница"],"tests":["agent","Тесты до кода"],
                    "implement":["agent","Реализация"],"build":["code","Проверки"],
                    "browser":["agent","Проверка стенда"],"audit":["agent","Аудит"],
                    "gate_accept":["human","Приёмка"],"ship":["agent","Публикация"]
                },
                "pos":{"plan":[0,0],"review":[1,0],"gate_plan":[2,0],"sandbox":[3,0],"tests":[4,0],
                    "implement":[5,0],"build":[6,0],"browser":[7,0],"audit":[8,0],"gate_accept":[9,0],
                    "ship":[10,0]},
                "keys":{"tests":"TESTS"},"edges":[["sandbox","tests","готов","plain","h"]],
                "statuses":{"plan":"done","review":"done","gate_plan":"done",
                    "sandbox":"done","tests":"stall"},
                "nodeMeta":{
                    "plan":{"runner":{"actual":"codex","model":"GPT-5.3","speed":"fast"}},
                    "review":{"runner":{"actual":"claude","model":"Sonnet 4.6"}},
                    "tests":{"runner":{"actual":"codex","model":"GPT-5.3","speed":"fast"}},
                    "implement":{"runner":{"primary":"codex","models":{"codex":{"exact":"GPT-5.3"}}}},
                    "browser":{"runner":{"primary":"claude","models":{"claude":{"exact":"Sonnet 4.6"}}}},
                    "audit":{"runner":{"primary":"codex","models":{"codex":{"exact":"GPT-5.3"}}}},
                    "ship":{"runner":{"primary":"codex","models":{"codex":{"exact":"GPT-5.3"}}}}
                },
                "progress":{"current":"tests"},
                "stall":{"node":"tests","stage":"TESTS","arbitrable":true,"outcome":"failed",
                    "owner":"environment","since":"2026-01-21T11:24:00Z",
                    "title":"TESTS — не удалось записать файлы тестов",
                    "hint":"Для повтора выберите «Перейти сюда».",
                    "detail":"Рабочая папка доступна только для чтения."}
            })";
        };
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (path == start + "/stop" && request.startsWith("POST ")) {
                stopped = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4)).object();
                reads["/api/tasks"] = initialQueue;
                reads[current] = interrupted;
                reads[current].replace("\"nextAutoReview\":\"repair\",", "");
                reads[conversation].replace("\"analyzing\"", "\"interrupted\"");
                reads[conversation].replace("\"running\"", "\"failed\",\"error\":\"cancelled\"");
                return R"({"ok":true,"outcome":"stopped"})";
            }
            if (path == base + "runtime-rebind" && request.startsWith("POST ")) {
                rebindPosted = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4)).object();
                reads[base + "graph"] = initialGraph;
                return R"({"ok":true,"unpinned":true,"arbiterPrepared":true})";
            }
            if (path == start + "/retry" && request.startsWith("POST ")) {
                retryPosted = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4)).object();
                reads[base + "graph"] = initialGraph;
                return R"({"ok":true,"outcome":"scheduled"})";
            }
            if (path == start && request.startsWith("POST ")) {
                analyzing();
                posted = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4)).object();
                return QByteArray(R"({"operationId":"one","conversationId":"ID","operation":{
                    "id":"one","requestId":"REQUEST","kind":"start","outcome":"running"}})")
                    .replace("ID", id).replace("REQUEST", posted["requestId"].toString().toUtf8());
            }
            return reads.value(path);
        };
        fixture.listen();

        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1280, 800);
        QTRY_VERIFY(item("rail-pipeline") && item("rail-pipeline")->isEnabled());
        click("rail-pipeline");
        QTRY_VERIFY(item("pipeline-review-problem") && item("pipeline-review-problem")->isVisible());
        QVERIFY(item("pipeline-review-problem")->property("text").toString().contains("формате"));
        QTRY_VERIFY(item("pipeline-footer")->property("detail").toString().contains("повторит"));
        QVERIFY(!item("pipeline-action-start"));
        snapshot("pipeline-arbiter-pending");

        QTRY_VERIFY(fixture.events);
        const auto until = QDateTime::currentMSecsSinceEpoch() + 120000;
        const auto showDelay = [&](qint64 deadline) {
            auto graph = QJsonDocument::fromJson(initialGraph).object();
            auto stall = graph["stall"].toObject();
            stall["arbiterRetry"] = QJsonObject{
                {"reason", "runtime"}, {"until", deadline}, {"canRetryNow", true}
            };
            graph["stall"] = stall;
            reads[base + "graph"] = QJsonDocument(graph).toJson();
            fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        };
        showDelay(until);
        QTRY_VERIFY(item("pipeline-action-retryAuto") && item("pipeline-action-retryAuto")->isEnabled());
        QCOMPARE(item("pipeline-footer")->property("title").toString(), "Авторазбор запланирован");
        QVERIFY(item("pipeline-footer")->property("detail").toString().contains("Перепривязать движок"));
        QCOMPARE(item("pipeline-action-start")->property("text").toString(), "Вручную");
        snapshot("pipeline-arbiter-delayed");
        click("pipeline-action-retryAuto");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        showDelay(until + 1000);
        QTRY_VERIFY(!item("pipeline-confirm")->isEnabled());
        QVERIFY(retryPosted.isEmpty());
        click("pipeline-cancel");
        click("pipeline-action-retryAuto");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        click("pipeline-confirm");
        QTRY_COMPARE(retryPosted["retryUntil"].toInteger(), until + 1000);
        QCOMPARE(retryPosted.size(), 2);
        QCOMPARE(retryPosted["expectedMobile"].toObject()["sequence"].toInt(), 9);
        QVERIFY(posted.isEmpty());
        QTRY_VERIFY(item("pipeline-footer")->property("detail").toString().contains("повторит"));

        showDelay(until + 2000);
        QTRY_VERIFY(item("pipeline-action-rebind") && item("pipeline-action-rebind")->isVisible());
        click("section-row-0");
        window->resize(360, 760);
        QTRY_VERIFY(item("pipeline-back") && item("pipeline-back")->isVisible());
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-action-retryAuto")));
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-action-rebind")));
        snapshot("pipeline-arbiter-delayed-phone");
        click("pipeline-action-rebind");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QCOMPARE(item("pipeline-confirm")->property("text").toString(), "Перепривязать движок");
        snapshot("pipeline-arbiter-rebind-phone");
        click("pipeline-confirm");
        QTRY_COMPARE(rebindPosted["retryUntil"].toInteger(), until + 2000);
        QCOMPARE(rebindPosted.size(), 2);
        QCOMPARE(rebindPosted["expectedMobile"], retryPosted["expectedMobile"]);
        QTRY_VERIFY(item("pipeline-footer")->property("detail").toString().contains("повторит"));
        window->resize(1280, 800);

        reads[current].replace("\"nextAutoReview\":\"repair\",", "");
        fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        QTRY_VERIFY(item("pipeline-action-start") && item("pipeline-action-start")->isEnabled());
        QCOMPARE(item("pipeline-action-start")->property("text").toString(), "Повторить разбор");
        QVERIFY(item("pipeline-action-custom"));
        snapshot("pipeline-arbiter-retry");
        click("section-row-0");
        window->resize(360, 760);
        QTRY_VERIFY(item("pipeline-back") && item("pipeline-back")->isVisible());
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-action-start")));
        QVERIFY(itemBounds("pipeline-action-custom").right() <= itemBounds("pipeline-action-start").left());
        snapshot("pipeline-arbiter-retry-phone");
        click("pipeline-action-start");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QCOMPARE(item("pipeline-confirm")->property("text").toString(), "Повторить разбор");
        reads[start + "/" + id].replace("\"decisionRevision\":3", "\"decisionRevision\":4");
        fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        QTRY_VERIFY(!item("pipeline-confirm")->isEnabled());
        QVERIFY(posted.isEmpty());
        click("pipeline-cancel");
        click("pipeline-action-start");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        click("pipeline-confirm");
        QTRY_COMPARE(posted["decisionRevision"].toInt(), 4);
        QCOMPARE(posted["expectedStop"].toObject(), QJsonDocument::fromJson(stop).object());
        QCOMPARE(posted.size(), 3);

        QTRY_VERIFY(item("pipeline-stop-arbiter") && item("pipeline-stop-arbiter")->isVisible());
        QTRY_VERIFY(item("pipeline-issue-hint") && !item("pipeline-issue-hint")->isVisible());
        QTRY_VERIFY(item("pipeline-technical") && item("pipeline-technical")->isVisible());
        QTRY_VERIFY(!item("pipeline-footer")->isVisible());
        QTRY_VERIFY(item("pipeline-step-tests")->property("active").toBool());
        QTRY_VERIFY(itemBounds("pipeline-diagram").contains(itemBounds("pipeline-step-tests")));
        snapshot("pipeline-analyzing-phone");
        window->resize(1920, 1080);
        QTRY_VERIFY(item("pipeline-models")->isVisible());
        QTRY_VERIFY(!item("pipeline-step-review-caption")->property("truncated").toBool());
        QVERIFY(!item("pipeline-issue-hint")->isVisible());
        snapshot("pipeline-analyzing");
        click("pipeline-tab-result");
        QTRY_VERIFY(item("pipeline-result")
            && item("pipeline-result")->property("hint").toString() == "Арбитр разбирает сбой");
        click("pipeline-tab-arbiter");
        QTRY_VERIFY(item("pipeline-stop-arbiter") && item("pipeline-stop-arbiter")->isVisible());
        click("pipeline-stop-arbiter");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        reads[conversation].replace("\"one\"", "\"two\"");
        fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        QTRY_VERIFY(!item("pipeline-confirm")->isEnabled());
        QVERIFY(stopped.isEmpty());
        click("pipeline-cancel");
        click("pipeline-stop-arbiter");
        click("pipeline-confirm");
        QTRY_COMPARE(stopped["operationId"].toString(), "two");
        QCOMPARE(stopped.size(), 1);
        QTRY_VERIFY(item("pipeline-action-start") && item("pipeline-action-start")->isEnabled());
        QTRY_VERIFY(!item("pipeline-stop-arbiter")->isVisible());
        QTRY_VERIFY(item("pipeline-issue-hint")->isVisible());
        QVERIFY(item("pipeline-issue-hint")->property("text").toString().contains("Перейти сюда"));

        analyzing();
        reads[conversation].replace("\"analyzing\"", "\"applying\"");
        reads[conversation].replace("\"kind\":\"start\"", "\"kind\":\"apply\"");
        reads[current].replace("\"analyzing\"", "\"applying\"");
        fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        QTRY_VERIFY(item("pipeline-review-title")
            && item("pipeline-review-title")->property("text").toString() == "Применяется решение");
        QVERIFY(!item("pipeline-issue-hint")->isVisible());
        QVERIFY(item("pipeline-technical")->isVisible());

        // Если меняется только состояние разбора, ревизия графа прежняя.
        // «Результат» должен вернуть ручную подсказку и увидеть новый разбор без перехода на другую вкладку.
        click("pipeline-tab-result");
        QTRY_VERIFY(item("pipeline-result")
            && item("pipeline-result")->property("hint").toString() == "Применяется решение");
        reads["/api/tasks"] = initialQueue;
        reads[current].replace("\"applying\"", "\"interrupted\"");
        reads[conversation].replace("\"applying\"", "\"interrupted\"");
        reads[conversation].replace("\"running\"", "\"failed\",\"error\":\"cancelled\"");
        fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        QTRY_VERIFY(item("pipeline-result")->property("hint").toString().contains("Перейти сюда"));
        analyzing();
        fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        QTRY_COMPARE(item("pipeline-result")->property("hint").toString(), "Арбитр разбирает сбой");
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

        QHash<QByteArray, QByteArray> reads;
        reads["/api/tasks"] = R"({
            "tasks": [{
                "task": "9007199254740993123",
                "title": "Проверка обновления маршрута",
                "profile": "sample",
                "attempt": "a_11111111111111111111111111111111",
                "result": "human-rewind",
                "stages": ["SCOUT", "PLAN", "GATE_ACCEPT"],
                "stageMap": {"GATE_ACCEPT": {"status": "waiting"}}
            }]
        })";

        const QByteArray base = "/api/tasks/9007199254740993123/";
        const QByteArray state = base + "mobile-state";
        reads[state] = R"({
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
        reads[base + "graph"] = R"({
            "task": "9007199254740993123",
            "profile": "sample",
            "route": "feature",
            "readOnly": false,
            "workspaceMode": "isolated",
            "fePort": "4303",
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
        reads[base + "doc/report"] = R"({"text":"Проверки пройдены."})";
        reads[base + "doc/ship"] = R"({"text":"Публикация ещё не началась."})";
        reads[base + "diff"] = R"({"repos":[]})";

        const auto initialGate = reads[base + "graph"];
        QJsonObject gateRetry;
        QJsonObject gateRebind;
        int decisions = 0;
        int removals = 0;
        // Снос адресуется ровно той попытке, которую показало окно.
        // После её архивации новое чтение очереди должно убрать карточку.
        const auto removeStand = [&](const QByteArray &request) {
            const auto body = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4));
            const auto current = QJsonDocument::fromJson(reads[state]).object();
            QCOMPARE(body.object().size(), 2);
            QCOMPARE(body.object().value("expectedFePort").toString(), "4304");
            QCOMPARE(body.object().value("expectedMobile"), current.value("identity"));
            ++removals;
            reads["/api/tasks"] = R"({"tasks":[]})";
        };

        // Принятие допускается только для актуального отчёта, а тело запроса
        // проверяется после того, как фикстура прочитала его целиком.
        const auto approve = [&](const QByteArray &path, const QByteArray &request) {
            QCOMPARE(path, base + "gate/GATE_ACCEPT/approve");
            const auto boundary = request.indexOf("\r\n\r\n");
            const auto headers = request.left(boundary + 2).toLower();
            QVERIFY(headers.contains("content-type: application/json\r\n"));
            const auto origin = "origin: http://127.0.0.1:" + QByteArray::number(fixture.port) + "\r\n";
            QVERIFY(headers.contains(origin));
            const auto payload = QJsonDocument::fromJson(request.mid(boundary + 4));
            QVERIFY(payload.isObject());
            const auto body = payload.object();
            const auto current = QJsonDocument::fromJson(reads[state]).object();
            const auto identity = current.value("identity").toObject();
            QCOMPARE(identity.value("sequence").toInt(), 28);
            QCOMPARE(body["expectedMobile"].toObject(), identity);
            const auto basis = body["expectedBasis"].toObject();
            QCOMPARE(basis["name"].toString(), "report");
            const auto hash = QCryptographicHash::hash("\"Проверки пройдены.\"", QCryptographicHash::Sha256);
            QCOMPARE(basis["hash"].toString().toLatin1(), hash.toHex());
            QVERIFY(!body.contains("comment"));
            ++decisions;

            reads[state].replace("\"sequence\": 28", "\"sequence\": 29");
            reads[state].replace("\"node\": \"gate_accept\"", "\"node\": \"ship\"");
            reads[base + "graph"].replace("\"gate_accept\":\"wait\"", "\"gate_accept\":\"done\"");
            reads[base + "graph"].replace("\"current\": \"gate_accept\"", "\"current\": \"ship\"");
            reads["/api/tasks"].replace("\"status\": \"waiting\"", "\"status\": \"approved\"");
        };
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (request.startsWith("POST ")) {
                if (path == base + "arbiter-conversations/retry" || path == base + "runtime-rebind") {
                    const auto body = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4));
                    reads[base + "graph"] = initialGate;
                    if (path == base + "runtime-rebind") {
                        gateRebind = body.object();
                        return R"({"ok":true,"arbiterPrepared":true})";
                    }
                    gateRetry = body.object();
                    return R"({"ok":true,"outcome":"scheduled"})";
                }
                if (path == base + "sandbox/down") {
                    removeStand(request);
                    return R"({"ok":true,"archived":["pipeline"],"attempt":"abandoned"})";
                }
                approve(path, request);
                return R"({"ok":true,"key":"GATE_ACCEPT","value":"approved","resumed":false})";
            }
            return request.startsWith("GET ") ? reads.value(path) : QByteArray{};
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
        QTRY_COMPARE(item("pipeline-count-waiting")->property("value").toString(), "1");
        QTRY_VERIFY(fixture.events);
        const auto waiting = reads["/api/tasks"];
        reads["/api/tasks"] = R"({"tasks":[{"task":1,"daemonAlive":true}]})";
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_COMPARE(item("pipeline-count-running")->property("value").toString(), "1");
        QCOMPARE(item("pipeline-count-waiting")->property("value").toString(), "0");
        QVERIFY(!item("pipelinePage"));
        reads["/api/tasks"] = waiting;
        click("rail-pipeline");
        QTRY_VERIFY(item("pipeline-action-approve") && item("pipeline-action-approve")->isEnabled());
        QTRY_COMPARE(item("pipeline-count-waiting")->property("value").toString(), "1");
        snapshot("pipeline-long");
        click("section-row-0");
        window->resize(320, 600);
        QTRY_VERIFY(item("pipeline-stand") && item("pipeline-stand")->isVisible());
        QTRY_VERIFY(QRectF(0, 0, 320, 600).contains(itemBounds("pipeline-stand")));
        QTRY_VERIFY(QRectF(0, 0, 320, 600).contains(itemBounds("pipeline-title")));
        QTRY_VERIFY(QRectF(0, 0, 320, 600).contains(itemBounds("pipeline-more")));
        snapshot("pipeline-long-narrow");

        // Перепривязка и повтор на воротах сохраняют доступ к решению человека.
        // При смене срока уже открытая форма теряет право отправки.
        const auto until = QDateTime::currentMSecsSinceEpoch() + 120000;
        const auto gateDelay = [&](const QString &reason, qint64 deadline) {
            auto graph = QJsonDocument::fromJson(initialGate).object();
            graph["arbiterGate"] = QJsonObject{
                {"document", "report"},
                {"started", false},
                {"arbiterRetry", QJsonObject{
                    {"reason", reason}, {"until", deadline}, {"canRetryNow", true}
                }}
            };
            reads[base + "graph"] = QJsonDocument(graph).toJson();
            fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        };
        window->resize(360, 760);
        auto readyToPublish = QJsonDocument::fromJson(initialGate).object();
        readyToPublish["arbiterGate"] = QJsonObject{
            {"document", "report"}, {"started", true}, {"publicationPending", true}
        };
        reads[base + "graph"] = QJsonDocument(readyToPublish).toJson();
        fixture.events->write("event: arbiter-live\ndata: {}\n\n");
        QTRY_VERIFY(item("pipeline-publication-pending")
            && item("pipeline-publication-pending")->isVisible());
        QVERIFY(item("pipeline-action-approve")->isEnabled());
        QVERIFY(item("pipeline-action-reject")->isEnabled());
        snapshot("pipeline-publication-phone");
        gateDelay("runtime", until);
        QTRY_VERIFY(!item("pipeline-publication-pending")->isVisible());
        QTRY_VERIFY(item("pipeline-gate-retry") && item("pipeline-gate-retry")->isVisible());
        QTRY_VERIFY(item("pipeline-action-rebind") && item("pipeline-action-rebind")->isVisible());
        QTRY_VERIFY(item("pipeline-action-approve")->isEnabled());
        QTRY_VERIFY(item("pipeline-action-reject")->isEnabled());
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-action-rebind")));
        QTRY_VERIFY(QRectF(0, 0, 360, 760).contains(itemBounds("pipeline-gate-retry")));
        snapshot("pipeline-gate-retry-phone");
        click("pipeline-action-rebind");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        gateDelay("runtime", until + 1000);
        QTRY_VERIFY(!item("pipeline-confirm")->isEnabled());
        click("pipeline-cancel");
        QVERIFY(gateRebind.isEmpty());
        QTRY_VERIFY(item("pipeline-action-rebind") && item("pipeline-action-rebind")->isVisible());
        click("pipeline-action-rebind");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        click("pipeline-confirm");
        QTRY_COMPARE(gateRebind["retryUntil"].toInteger(), until + 1000);
        QCOMPARE(gateRebind.size(), 2);
        QCOMPARE(gateRebind["expectedMobile"], QJsonDocument::fromJson(reads[state]).object()["identity"]);
        QTRY_VERIFY(!item("pipeline-gate-retry") || !item("pipeline-gate-retry")->isVisible());
        window->resize(1440, 900);
        gateDelay("model", until + 2000);
        QTRY_VERIFY(item("pipeline-gate-retry") && item("pipeline-gate-retry")->isVisible());
        QTRY_VERIFY(!item("pipeline-action-rebind") || !item("pipeline-action-rebind")->isVisible());
        snapshot("pipeline-gate-retry");
        click("pipeline-gate-retry");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        click("pipeline-confirm");
        QTRY_COMPARE(gateRetry["retryUntil"].toInteger(), until + 2000);
        QCOMPARE(gateRetry.size(), 2);
        QCOMPARE(gateRetry["expectedMobile"], gateRebind["expectedMobile"]);
        QCOMPARE(decisions, 0);
        QTRY_VERIFY(item("pipeline-action-approve") && item("pipeline-action-approve")->isEnabled());
        QTRY_VERIFY(item("pipeline-expand") && item("pipeline-expand")->isVisible());
        click("pipeline-expand");
        QTRY_VERIFY(item("pipeline-map-audit"));
        snapshot("pipeline-long-map");
        click("pipeline-map-close");
        click("pipeline-action-reject");
        QTRY_VERIFY(item("pipeline-input") && item("pipeline-input")->isVisible());
        item("pipeline-input")->setProperty("text", QStringLiteral("Сохранить текст."));
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        QTRY_VERIFY(fixture.events);
        reads[state].replace("\"sequence\": 27", "\"sequence\": 28");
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
        QCOMPARE(item("pipeline-count-stopped")->property("value").toString(), "1");
        QVERIFY(item("pipeline-step-ship")->property("active").toBool());
        QTRY_COMPARE(item("pipeline-report")->property("source").toString(), "Публикация ещё не началась.");
        snapshot("pipeline-saved");

        click("pipeline-more");
        click("pipeline-action-down");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        reads[base + "graph"].replace("4303", "4304");
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_VERIFY(!item("pipeline-confirm")->isEnabled());
        snapshot("pipeline-down-expired");
        click("pipeline-cancel");
        QCOMPARE(removals, 0);
        click("pipeline-more");
        click("pipeline-action-down");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        click("pipeline-confirm");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 0);
        QTRY_VERIFY(!item("pipeline-detail"));
        QCOMPARE(item("pipeline-count-stopped")->property("value").toString(), "0");
        QCOMPARE(removals, 1);
        QCOMPARE(decisions, 1);
        snapshot("pipeline-removed");
    }

    /**
     * Проверяем реальный путь от меню скорости до HTTP и квитанции.
     * В опубликованном результате открываем сравнение двух репозиториев.
     * После завершения доступна история, а удаление ещё живого стенда
     * на время ожидания меняет контур именно его узла.
     */
    void pipelineDelivery() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        fixture.install();
        fixture.keepEvents = true;

        QHash<QByteArray, QByteArray> reads;
        reads["/api/tasks"] = R"({
            "tasks": [{
                "task": "145",
                "title": "Экспорт отчёта о расходах",
                "profile": "atlas",
                "attempt": "a_11111111111111111111111111111111",
                "result": "human-rewind",
                "stages": ["PLAN", "TESTS", "REVIEW", "GATE_ACCEPT", "SHIP"],
                "stageMap": {"PLAN":{"status":"done"}, "TESTS":{"status":"done"},
                    "REVIEW":{"status":"done"}, "GATE_ACCEPT":{"status":"done"}, "SHIP":{"status":"done"}}
            }]
        })";
        const QByteArray base = "/api/tasks/145/";
        const QByteArray state = base + "mobile-state";
        reads[state] = R"({
            "running": false,
            "identity": {
                "profile": "atlas",
                "attempt": "a_11111111111111111111111111111111",
                "sequence": 21,
                "headEventHash": "1111111111111111111111111111111111111111111111111111111111111111",
                "node": "ship",
                "state": "paused",
                "orchPid": 0,
                "terminal": null,
                "stop": null
            }
        })";
        reads[base + "graph"] = R"({
            "task": "145",
            "profile": "atlas",
            "route": "feature",
            "readOnly": false,
            "workspaceMode": "isolated",
            "fePort": "4303",
            "nodes": {
                "plan": ["agent", "План"],
                "tests": ["code", "Тесты на стенде"],
                "review": ["agent", "Ревью"],
                "gate_accept": ["human", "Приёмка"],
                "ship": ["agent", "Публикация"],
                "sandbox": ["code", "Песочница"]
            },
            "keys": {"ship": "SHIP"},
            "nodeOrigins": {"ship": {"scope":"route", "executable":true, "originId":"ship"}},
            "nodeMeta": {
                "plan": {"runner":{"actual":"claude","model":"Sonnet 4.6"}},
                "review": {"runner":{
                    "primary":"claude",
                    "actual":"codex",
                    "model":"GPT-5.3",
                    "speed":"ultrafast",
                    "models":{"claude":{"exact":"Sonnet 4.6","speed":"standard"}}
                }},
                "ship": {"runner":{"actual":"codex","primary":"codex","model":"Mini",
                    "attempts":[{"runner":"codex","model":"Mini","effort":"high","epoch":2}]}}
            },
            "progress": {"current": "ship"},
            "pos": {
                "plan": [0,0], "tests": [1,0], "review": [2,0],
                "gate_accept": [3,0], "ship": [4,0], "sandbox": [2,1]
            },
            "statuses": {
                "plan":"done", "tests":"done", "review":"done", "gate_accept":"done",
                "ship":"done", "sandbox":"done"
            },
            "edges": [
                ["plan","tests","","plain","h"],
                ["tests","review","","plain","h"],
                ["review","gate_accept","","plain","h"],
                ["gate_accept","ship","","plain","h"],
                ["sandbox","tests","стенд готов","plain","arc_down"]
            ]
        })";
        const auto report = QStringLiteral(
            "# Публикация **отчёта** подтверждена\n\n"
            "Сверили [изменения](https://example.org/review) и результаты проверок "
            "для ветки `feature/export`. Замечания ревью учтены.\n\n"
            "## Что проверили\n\n"
            "Все суммы в отчёте совпадают с данными в приложении. "
            "Формат чисел соответствует выбранному языку.\n\n"
            "- Выгрузка большого отчёта\n- Пустая выборка\n- Повторная загрузка файла\n\n"
            "## Решение\n\nОтчёт доступен в разделе **Расходы**.");
        reads[base + "doc/ship"] = QJsonDocument(QJsonObject{{"text", report}}).toJson();
        reads[base + "diff"] = R"({"repos":[
            {"name":"backend","files":[
                {"path":"app/Reports/ExpenseExport.php","add":2,"del":1,
                    "oldContent":"<?php\n\nreturn [\n    'sum' => $sum,\n];\n",
                    "newContent":"<?php\n\nreturn [\n    'sum' => format($sum),\n    'unit' => $unit,\n];\n"},
                {"path":"app/Reports/Format.php","oldPath":"app/Format.php","add":8,"del":3},
                {"path":"config/reports.php","add":1,"del":0},
                {"path":"tests/ExpenseExportTest.php","add":12,"del":0},
                {"path":"README.md","add":1,"del":0,"newContent":"# API\n"}
            ]},
            {"name":"frontend","files":[
                {"path":"src/reports/ExportButton.tsx","add":6,"del":3},
                {"path":"src/reports/formatAmount.ts","add":3,"del":1},
                {"path":"tests/export.spec.ts","add":9,"del":0},
                {"path":"README.md","add":2,"del":0,"newContent":"# Web\nExport\n"}
            ]}
        ]})";
        int editorReads = 0;
        auto settings = QJsonDocument::fromJson(R"({
            "schema":1, "revision":4, "catalogRevision":"current",
            "identity":{"task":"145","profile":"atlas","attempt":"a_11111111111111111111111111111111",
                "node":"ship","stage":"SHIP"},
            "actual":null, "receipt":null, "chain":["codex"],
            "selection":{"primary":null,"parametersFor":"codex","model":null,"effort":"high"},
            "inherited":{"primary":"codex","model":"Mini","effort":"medium","speed":"standard"},
            "effective":{"primary":"codex","model":"Mini","effort":"high","speed":"standard"},
            "sources":{"primary":"profile","model":"profile","effort":"node","speed":"profile"},
            "models":[{"id":"Mini","label":"GPT Mini","efforts":["medium","high"],
                "speedModes":["standard","fast","ultrafast"]}]
        })").object();

        int saves = 0;
        int removals = 0;
        int diffReads = 0;
        const auto save = [&](const QByteArray &request) {
            const auto body = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4)).object();
            QVERIFY(request.startsWith("POST "));
            QVERIFY(request.contains("Accept: application/json; grigdesk-stage-speed=1"));
            QCOMPARE(body["identity"], settings["identity"]);
            QCOMPARE(body["mode"].toString(), "next");
            QCOMPARE(body["expectedRevision"].toInt(), 4);
            QVERIFY(body["expectedRun"].isNull());
            QCOMPARE(body["catalogRevision"].toString(), "current");
            const auto selection = body["selection"].toObject();
            QCOMPARE(selection["speed"].toString(), "ultrafast");
            QCOMPARE(selection["effort"].toString(), "high");
            QVERIFY(selection["primary"].isNull());
            QVERIFY(selection["model"].isNull());
            auto effective = settings["effective"].toObject();
            effective["speed"] = selection["speed"];
            settings["effective"] = effective;
            settings["selection"] = selection;
            settings["revision"] = 5;
            settings["receipt"] = QJsonObject{
                {"requestId", body["requestId"]},
                {"state", "saved"}
            };
            ++saves;
        };
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) -> QByteArray {
            if (path == base + "diff") {
                ++diffReads;
            }
            if (path == base + "runner/options") {
                ++editorReads;
                if (!request.contains("Accept: application/json; grigdesk-stage-editor=1")) {
                    return {};
                }
                return QJsonDocument(QJsonObject{
                    {"settings", settings},
                    {"runners", QJsonArray{"codex", "claude"}}
                }).toJson();
            }
            if (path == base + "runner/settings") {
                save(request);
                return QJsonDocument(settings).toJson();
            }
            if (path == base + "sandbox/down") {
                ++removals;
                reads["/api/tasks"] = R"({"tasks":[]})";
                return R"({"ok":true,"archived":["pipeline"],"attempt":"completed"})";
            }
            return reads.value(path);
        };
        fixture.listen();

        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1680, 1050);
        QTRY_VERIFY(item("rail-pipeline") && item("rail-pipeline")->isEnabled());
        click("rail-pipeline");
        QTRY_VERIFY(item("pipeline-action-resume") && item("pipeline-action-resume")->isEnabled());
        QTRY_COMPARE(item("pipeline-report")->property("source").toString(), report);
        QTRY_VERIFY(!itemBounds("pipeline-step-review-boost").isEmpty());
        QCOMPARE(item("pipeline-step-review-provider")->property("provider").toString(), "codex");
        QCOMPARE(item("pipeline-step-review-caption")->property("text").toString(), "GPT-5.3");
        QVERIFY(!item("pipeline-step-plan-boost")->isVisible());
        const auto html = item("pipeline-report")->property("text").toString();
        QVERIFY(html.contains("line-height:124%"));
        QVERIFY(html.contains("font-size:20px"));
        QVERIFY(!html.contains("xx-large"));
        QVERIFY(html.contains("https://example.org/review"));
        QVERIFY(!html.contains("#0000ff"));

        click("pipeline-open-runner");
        QTRY_VERIFY(item("pipeline-runner-speed") && item("pipeline-runner-speed")->isEnabled());
        QCOMPARE(editorReads, 1);
        fixture.holdPath = base + "runner/settings";
        choose("pipeline-runner-speed", Qt::Key_End);
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(!item("pipeline-runner-speed")->isEnabled());
        // Редактор открывает следующую правку по квитанции до обновления
        // очереди. Закрываем попытку только после завершения фоновой сверки.
        fixture.holdPath = "/api/tasks";
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(saves, 1);
        QTRY_COMPARE(fixture.held.size(), 1);
        QTRY_VERIFY(item("pipeline-runner-speed")->isEnabled());
        QVERIFY(!item("pipeline-runner-refresh")->isEnabled());
        QCOMPARE(item("pipeline-runner-speed")->property("value").toString(), "=ultrafast");
        fixture.holdPath.clear();
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(item("pipeline-runner-refresh") && item("pipeline-runner-refresh")->isEnabled());
        snapshot("pipeline-speed");

        reads[state].replace("\"terminal\": null", "\"terminal\": \"completed\"");
        reads["/api/tasks"].replace("human-rewind", "completed");
        QTRY_VERIFY(fixture.events);
        fixture.events->write("event: state-change\ndata: {}\n\n");
        QTRY_VERIFY(item("pipeline-runner-model") && !item("pipeline-runner-model")->isVisible());
        click("pipeline-tab-result");
        QTRY_COMPARE(item("pipeline-report")->property("source").toString(), report);
        snapshot("pipeline-delivery");

        click("section-row-0");
        click("pipeline-tab-changes");
        QTRY_VERIFY(item("pipeline-file-0") && item("pipeline-file-0")->isVisible());
        auto *rows = item("pipeline-file-rows");
        auto *lines = item("pipeline-lines");
        QVERIFY(rows && lines);
        QCOMPARE(rows->property("count").toInt(), 9);
        QVERIFY(item("pipeline-file-list")->property("selected").toBool());
        snapshot("pipeline-files-list");
        click("pipeline-file-tree");
        QTRY_COMPARE(rows->property("count").toInt(), 18);
        QTRY_VERIFY(QSettings().value("client/pipelineTree").toBool());
        QVERIFY(!QSettings().value("client/gitTree").toBool());
        const auto first = "pipeline-file-backend/app/Reports/ExpenseExport.php";
        const auto folder = "pipeline-folder-backend/app/Reports";
        QTRY_VERIFY(item(first) && item(first)->property("selected").toBool());
        QCOMPARE(item("pipeline-folder-backend")->property("mark").toString(), "5");
        QCOMPARE(item(folder)->property("mark").toString(), "2");
        QCOMPARE(lines->property("count").toInt(), 7);
        snapshot("pipeline-files-tree", "pipeline-files");
        click(folder);
        QTRY_COMPARE(rows->property("count").toInt(), 16);
        QCOMPARE(lines->property("count").toInt(), 7);
        click("pipeline-file-backend/README.md");
        QTRY_COMPARE(lines->property("count").toInt(), 1);
        click("pipeline-file-frontend/README.md");
        QTRY_COMPARE(lines->property("count").toInt(), 2);
        click("pipeline-file-list");
        QTRY_VERIFY(item("pipeline-file-8") && item("pipeline-file-8")->property("selected").toBool());
        click("pipeline-file-tree");
        QTRY_COMPARE(rows->property("count").toInt(), 16);
        click(folder);
        click(first);
        window->resize(390, 844);
        QTRY_VERIFY(item("pipeline-files-back")->isVisible());
        click("pipeline-files-back");
        QTRY_VERIFY(!lines->isVisible());
        QTRY_VERIFY(item(first) && item(first)->isVisible());
        snapshot("pipeline-files-phone");
        click(first);
        QTRY_VERIFY(lines->isVisible());
        QCOMPARE(lines->property("count").toInt(), 7);
        QCOMPARE(diffReads, 1);
        window->resize(1680, 1050);

        // Пока человек читает середину сравнения, в обе версии файла
        // добавляются строки. Сверяем номер и видимую часть прежней строки.
        QTRY_VERIFY(item("pipeline-refresh") && item("pipeline-refresh")->isVisible());
        const QByteArray end = "];\\n";
        reads[base + "diff"].replace(end, QByteArray("    0,\\n").repeated(140) + end);
        click("pipeline-refresh");
        QTRY_COMPARE(lines->property("count").toInt(), 147);
        QQmlExpression scroll(qmlContext(lines), lines, "positionViewAtIndex(70, ListView.Beginning)");
        scroll.evaluate();
        QVERIFY2(!scroll.hasError(), qPrintable(scroll.error().toString()));
        QVERIFY(lines->setProperty("contentY", lines->property("contentY").toReal() + 7));
        QQmlExpression number(qmlContext(lines), lines, "indexAt(width / 2, contentY)");
        QQmlExpression offset(qmlContext(lines), lines, "contentY - itemAtIndex(70).y");
        QTRY_COMPARE(number.evaluate().toInt(), 70);
        QCOMPARE(offset.evaluate().toReal(), 7.);

        reads[base + "diff"].replace(end, QByteArray("    1,\\n").repeated(12) + end);
        click("pipeline-refresh");
        QTRY_COMPARE(lines->property("count").toInt(), 159);
        QTRY_COMPARE(number.evaluate().toInt(), 70);
        QCOMPARE(offset.evaluate().toReal(), 7.);

        click("pipeline-tab-result");
        click("pipeline-more");
        click("pipeline-action-down");
        QTRY_VERIFY(item("pipeline-confirm") && item("pipeline-confirm")->isEnabled());
        fixture.holdPath = base + "sandbox/down";
        click("pipeline-confirm");
        QTRY_COMPARE(fixture.held.size(), 1);
        auto *spinner = item("pipeline-closure-spinner");
        QVERIFY(spinner && spinner->isVisible());
        QVERIFY(!item("pipeline-more")->isEnabled());
        QVERIFY(!item("pipeline-stand")->isEnabled());
        QVERIFY(item("pipeline-step-sandbox")->property("working").toBool());
        QVERIFY(!item("pipeline-step-ship")->property("working").toBool());
        QCOMPARE(item("pipeline-more")->property("description").toString(), "Сносим стенд…");
        QVERIFY(item("pipeline-write-progress")->isVisible());
        const auto angle = spinner->rotation();
        QTRY_VERIFY(spinner->rotation() != angle);
        snapshot("pipeline-removing");
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 0);
        QTRY_VERIFY(!item("pipeline-detail"));
        QCOMPARE(removals, 1);
        QCOMPARE(saves, 1);
    }

    /**
     * Только повтор прочитанного снимка возвращается без строк. Другая доска,
     * ошибка и чтение без отметки сохраняют обычный контракт PageReader.
     */
    void boardSnapshot() {
        PageReader reader(0, this);
        QSignalSpy replies(&reader, &PageReader::received);
        QVariantMap query{{"module", "board"}, {"kind", "catalog"}};
        reader.fetch(query);
        QTRY_COMPARE(replies.size(), 1);
        const auto catalog = replies.takeFirst().first().toMap();
        QVERIFY(!catalog.contains("snapshotId"));
        const auto drivers = catalog.value("rows").toList();
        QVERIFY(drivers.size() >= 2);

        query["kind"] = "list";
        query["driver"] = drivers.first().toMap().value("id");
        query["generation"] = drivers.first().toMap().value("generation");
        query["previousSnapshot"] = QStringLiteral("");
        reader.fetch(query);
        QTRY_COMPARE(replies.size(), 1);
        const auto first = replies.takeFirst().first().toMap();
        QVERIFY(!first.value("rows").toList().isEmpty());
        QVERIFY(!first.value("snapshotId").toString().isEmpty());

        query["previousSnapshot"] = first.value("snapshotId");
        reader.fetch(query);
        QTRY_COMPARE(replies.size(), 1);
        QCOMPARE(replies.takeFirst().first().toMap(), QVariantMap({{"unchanged", true}}));

        query["driver"] = drivers.last().toMap().value("id");
        query["generation"] = drivers.last().toMap().value("generation");
        reader.fetch(query);
        QTRY_COMPARE(replies.size(), 1);
        const auto other = replies.takeFirst().first().toMap();
        QVERIFY(!other.value("rows").toList().isEmpty());
        QVERIFY(first.value("snapshotId") != other.value("snapshotId"));

        query["generation"] = -1;
        reader.fetch(query);
        QTRY_COMPARE(replies.size(), 1);
        const auto failure = replies.takeFirst().first().toMap();
        QVERIFY(failure.contains("error"));
        QVERIFY(!failure.contains("snapshotId"));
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

        const auto mine = itemBounds("board-role-mine");

        QVERIFY(!mine.isEmpty());
        click("board-role-review");
        QTRY_VERIFY(item("board-role-review")->property("selected").toBool());
        QTest::qWait(50);
        QCOMPARE(itemBounds("board-role-mine"), mine);
        click("board-more-roles");
        click("board-role-participant");
        QTRY_VERIFY(item("board-more-roles")->property("selected").toBool());
        QTest::qWait(50);
        QCOMPARE(itemBounds("board-role-mine"), mine);
        click("board-role-all");
        QTRY_COMPARE(count(), 12);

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
     * Сервер до появления сводки отдаёт таймер только в снимке доски.
     * Шапка должна работать до первого открытия доски и после выгрузки страницы.
     * Внутри доски проверяем совместный показ таймера и состояния конвейера.
     */
    void boardTimersWithoutSummary() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        fixture.install();
        fixture.notFound("/api/trackers/timers");
        fixture.respond("/api/trackers", R"({"drivers":[{"id":"atlas","name":"Atlas","generation":0,
            "capabilities":{"timer":true}}],"enabledIds":["atlas"],"activeIds":["atlas"]})");
        const auto started = QByteArray::number(QDateTime::currentSecsSinceEpoch() - 120);
        const auto owner = "atlas@" + QByteArray(64, 'a');
        QByteArray context = R"({"generation":0,"source":"OWNER","capabilities":{"timer":true}})";
        QByteArray task = R"({"id":"77","title":"Проверить сборку","group":"Мобильное приложение",
            "statusKind":"running","statusText":"В работе","timerRunning":true,"timerStartedAt":START})";
        QByteArray dashboard = R"({"trackerId":"atlas","generation":0,"source":"OWNER",
            "capabilities":{"timer":true},"tasks":[FIRST,
            {"id":"78","title":"Добавить поиск по артикулу","group":"Витрина",
             "statusKind":"my_review","statusText":"На проверке"},
            {"id":"79","title":"Обновить сроки доставки в корзине","group":"Витрина",
             "statusKind":"todo","statusText":"К выполнению"},
            {"id":"80","title":"Исправить выгрузку отчёта","group":"Аналитика",
             "statusKind":"running","statusText":"В работе"}]})";
        QByteArray attempts = R"({"sourcesVersion":1,"tasks":[
            {"task":77,"source":"OWNER","daemonAlive":true,
             "stages":["TESTS"],"stageMap":{"TESTS":{"status":"run"}}},
            {"task":78,"source":"OWNER","stages":["GATE_ACCEPT"],
             "stageMap":{"GATE_ACCEPT":{"status":"wait"}}},
            {"task":79,"daemonAlive":true},
            {"task":80,"source":"OWNER","stall":{"stage":"BUILD"}}]})";

        fixture.respond("/api/tasks", attempts.replace("OWNER", owner));
        fixture.respond("/api/tracker/atlas/context", context.replace("OWNER", owner));
        fixture.respond("/api/tracker/atlas/task/77", task.replace("START", started));
        fixture.respond("/api/tracker/atlas/dashboard",
            dashboard.replace("FIRST", task).replace("OWNER", owner));
        fixture.respond("/api/tracker/atlas/task-seen", "{}");
        fixture.respond("/api/tracker/atlas/task-favorites", "{}");
        fixture.respond("/api/tracker/atlas/task-shelf", "{}");
        fixture.listen();

        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1200, 760);
        QTRY_VERIFY(item("card-0"));
        auto *strip = item("taskTimers");
        auto *elapsed = item("timer-elapsed");
        auto *toggle = item("timer-toggle");
        QVERIFY(strip && elapsed && toggle && !item("boardPage"));
        QTRY_COMPARE(strip->property("reference").toString(), "#77");
        QTRY_VERIFY(elapsed->isVisible() && toggle->isEnabled());
        snapshot("timer-legacy-chat", "mainBar");

        click("rail-board");
        QTRY_VERIFY(item("section-row-0"));
        QTRY_VERIFY(toggle->isEnabled());
        QCOMPARE(strip->property("reference").toString(), "#77");
        QTRY_VERIFY(item("board-run-atlas-77") && item("board-run-atlas-77")->isVisible());
        QTRY_VERIFY(item("board-elapsed-atlas-77") && item("board-elapsed-atlas-77")->isVisible());
        QTRY_VERIFY(item("board-run-atlas-78") && item("board-run-atlas-80"));
        QCOMPARE(item("pipeline-count-running")->property("value").toString(), "2");
        QCOMPARE(item("pipeline-count-waiting")->property("value").toString(), "1");
        QCOMPARE(item("pipeline-count-stopped")->property("value").toString(), "1");
        QVERIFY(item("board-run-atlas-77")->property("text").toString().contains("Проверки"));
        QVERIFY(item("board-run-atlas-78")->property("text").toString().contains("Ждёт вас"));
        QVERIFY(!item("board-run-atlas-79"));
        QVERIFY(item("board-run-atlas-80")->property("text").toString().contains("Остановлен"));
        snapshot("timer-legacy-board", "mainBar");

        click("section-row-0");
        QTRY_VERIFY(item("board-timer") && item("board-timer")->isEnabled());
        QTRY_VERIFY(item("board-field-pipeline") && item("board-field-pipeline")->isVisible());
        QTRY_VERIFY(item("task-route-preview") && item("task-route-preview")->isVisible());
        QCOMPARE(item("task-route-preview")->property("text").toString(), "Открыть конвейер");
        QCOMPARE(item("board-field-pipeline")->property("text").toString(), "В работе · Проверки");
        snapshot("board-activity-detail");
        click("board-detail-close");
        window->resize(390, 740);
        QTRY_VERIFY(item("section-row-0") && item("section-row-0")->property("compact").toBool());
        QVERIFY(item("board-elapsed-atlas-77"));
        QVERIFY(!item("board-elapsed-atlas-77")->property("truncated").toBool());
        snapshot("board-activity-phone");

        window->resize(1200, 760);
        click("board-kanban");
        QTRY_VERIFY(item("board-card-atlas-77"));

        auto *card = item("board-card-atlas-77");

        QTRY_VERIFY(findItem(card, "board-elapsed-atlas-77"));
        QVERIFY(findItem(card, "board-elapsed-atlas-77")->isVisible());
        QVERIFY(findItem(card, "board-run-atlas-77") && findItem(card, "board-run-atlas-77")->isVisible());
        snapshot("board-activity-kanban");

        click("rail-projects");
        QTRY_VERIFY(item("projects-page") && !item("boardPage"));
        QTRY_VERIFY(elapsed->isVisible() && toggle->isEnabled());
        const auto previous = elapsed->property("text").toString();
        QTRY_VERIFY(elapsed->property("text").toString() != previous);
        QCOMPARE(strip->property("reference").toString(), "#77");
        snapshot("timer-legacy-projects", "mainBar");
        click("rail-chats");
        QTRY_VERIFY(item("card-0") && !item("projects-page"));
        QTRY_VERIFY(elapsed->isVisible() && toggle->isEnabled());
        QCOMPARE(strip->property("reference").toString(), "#77");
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
        QTRY_VERIFY(countersBesideTimer());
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
        QTRY_VERIFY(itemBounds("board-overview").contains(itemBounds("board-timer")));
        click("board-timer");
        QTRY_COMPARE(strip->property("count").toInt(), 2);
        QTRY_VERIFY(item("timer-count") && item("timer-count")->isVisible());
        QCOMPARE(item("timer-count")->property("text").toString(), "2");
        QVERIFY(item("timer-open")->property("description").toString().contains("2 таймера"));
        QVERIFY(!toggle->isVisible());
        QTRY_VERIFY(strip->width() < pausedWidth);
        QTRY_VERIFY(countersBesideTimer());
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
        click("sandbox-task");
        QTRY_VERIFY(item("boardPage") && item("section-search"));
        QTRY_COMPARE(item("section-search")->property("text").toString(), "#12");
        click("rail-sandboxes");
        QTRY_VERIFY(item("sandbox-pipeline") && item("sandbox-pipeline")->isVisible());
        click("sandbox-pipeline");
        click("pipeline-more");
        QTRY_VERIFY(item("pipeline-action-down") && item("pipeline-action-down")->isEnabled());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!itemBounds("pipeline-action-down").isValid());
        QTRY_COMPARE(item("pipeline-title")->property("text").toString(), "Мобильная версия");
        click("rail-sandboxes");
        QTRY_VERIFY(item("sandbox-log-output") && item("sandbox-log-output")->property("text")
            .toString().contains("#12"));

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
        window->resize(320, 340);
        QTRY_COMPARE(itemBounds("sandbox-history").center().y(), itemBounds("section-search").center().y());
        QVERIFY(itemBounds("section-list").height() >= itemBounds("section-search").height());
        item("section-search")->setProperty("text", "no_such_stand");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 0);
        QTRY_VERIFY(itemBounds("section-list").contains(itemBounds("sandbox-empty-action")));
        click("sandbox-empty-action");
        QTRY_VERIFY(item("sandbox-row-12"));
        click("sandbox-history");
        QTRY_VERIFY(item("sandbox-row-990002"));
        window->resize(390, 844);
        QTRY_VERIFY(itemBounds("sandbox-history").top() >= itemBounds("section-list").bottom());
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
        QTRY_COMPARE(item("editor-scope-path")->property("text").toString(), "/demo/atlas/api");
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
        QTRY_COMPARE(item("editor-scope-path")->property("text").toString(), "/demo/atlas/api");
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
        settingsTab(2);
        choose("pref-language", Qt::Key_Down);
        settingsTab(0);
        click("theme-1");
        click("applySettings");
        QTRY_COMPARE(window->property("language").toString(), "en");
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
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
        QTRY_VERIFY(itemBounds("sandbox-removal").top() < itemBounds("sandbox-log-output").top());
        snapshot("sandbox-manual");
        window->resize(320, 568);
        QTRY_VERIFY(QRectF(0, 0, 320, 568).contains(itemBounds("sandbox-new")));
        QTRY_VERIFY(QRectF(0, 0, 320, 568).contains(itemBounds("sandbox-removal")));
        click("sandbox-removal");
        QTRY_VERIFY(QRectF(0, 0, 320, 568).contains(itemBounds("sandbox-force")));
        snapshot("sandbox-manual-narrow");
        click("sandbox-force");
        QTRY_VERIFY(item("sandbox-confirm") && item("sandbox-confirm")->isEnabled());
        snapshot("sandbox-remove");
        click("sandbox-cancel");
        QVERIFY(!item("operation-sandboxes"));
        window->resize(1360, 900);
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
        window->resize(1440, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-ssh");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 5);
        QCOMPARE(item("ssh-servers-tab")->property("number").toInt(), 5);
        QCOMPARE(item("ssh-sessions-tab")->property("number").toInt(), 2);
        snapshot("ssh-list", "toolPanel");
        drag("dockDivider", -196);
        QTRY_COMPARE(itemBounds("toolPanel").width(), 500);
        snapshot("ssh-servers", "toolPanel");

        const auto servers = itemBounds("ssh-servers-tab");
        const auto sessions = itemBounds("ssh-sessions-tab");

        click("ssh-sessions-tab");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        QCOMPARE(itemBounds("ssh-servers-tab"), servers);
        QCOMPARE(itemBounds("ssh-sessions-tab"), sessions);
        snapshot("ssh-sessions", "toolPanel");
        click("ssh-servers-tab");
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
        QTRY_VERIFY(item("ssh-profile-stage"));
        const auto stage = item("ssh-profile-stage")->property("detail");
        QVERIFY(!stage.toString().isEmpty());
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
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 5);
        click("ssh-sessions-tab");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 3);
        snapshot("ssh-expanded");
        click("ssh-session-demo-1");
        QTRY_VERIFY(screen->findNext("deploy@api"));
        QVERIFY(!screen->findNext("/home/dev"));
        click("dock-expand");
        QTRY_VERIFY(!item("dock-list")->isVisible());
        snapshot("ssh-terminal");
        click("ssh-session-action");
        QTRY_VERIFY(item("ssh-cancel-decision")->isVisible());
        QTest::keyClick(window, Qt::Key_Return);
        QVERIFY(item("ssh-cancel-decision")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("ssh-cancel-decision") && !item("ssh-cancel-decision")->isVisible());
        QCOMPARE(screen->phase(), "online");
        click("ssh-back");
        search = item("dock-search");
        search->setProperty("text", "stage");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        // Нумерация входов в демо общая для процесса. В отфильтрованном каталоге
        // выбираем живую сессию по адресу открытого в начале сценария профиля.
        QTRY_VERIFY(findItemByProperty(window->contentItem(), "ssh-session-", "detail", stage));
        click(findItemByProperty(window->contentItem(), "ssh-session-", "detail", stage)->objectName());
        QTRY_COMPARE(screen->phase(), "online");
        click("ssh-session-action");
        snapshot("ssh-end");
        click("ssh-confirm");
        QTRY_VERIFY(item("dock-list")->isVisible());
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 0);
        QVERIFY(item("ssh-empty")->isVisible());
        click("ssh-servers-tab");
        QCOMPARE(search->property("text").toString(), "stage");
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
        QTRY_VERIFY(item("ssh-sessions-tab") && item("ssh-sessions-tab")->property("chosen").toBool());
        click("ssh-session-demo-2");
        auto *screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(item("ssh-preview")->isVisible());
        QCOMPARE(item("ssh-preview")->property("text").toString(), "hostname");
        snapshot("ssh-preview");
        QTest::keyPress(window, Qt::Key_Return);
        QKeyEvent repeat(QEvent::KeyRelease, Qt::Key_Return, Qt::NoModifier, {}, true);
        QCoreApplication::sendEvent(window, &repeat);
        QVERIFY(item("ssh-preview")->isVisible());
        QTest::keyRelease(window, Qt::Key_Return);
        QTRY_VERIFY(screen->hasActiveFocus());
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
     * Две команды из одного блока требуют явного выбора строки.
     * До подтверждения ничего не передаём, после него ждём Enter.
     */
    void sshCommandLines() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        click("card-1");
        QTRY_VERIFY(item("message-1"));
        item("message-1")->setProperty("text", "```bash\npwd\nhostname\n```");
        click("ssh-stage-1-0");
        // Вторая сессия хранит вывод hostname из sshExchange.
        click("ssh-session-demo-1");

        auto *screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        auto *ssh = window->property("ssh").value<QObject *>();
        QVERIFY(screen && ssh);
        QTRY_COMPARE(screen->phase(), "online");
        QCOMPARE(ssh->property("proposal").toString(), "pwd\nhostname");
        QVERIFY(!screen->canInsert("pwd\nhostname"));
        QVERIFY(!item("ssh-confirm")->isEnabled());
        QTest::keyClick(window, Qt::Key_Return);
        QVERIFY(item("ssh-confirm")->isVisible());
        snapshot("ssh-lines");
        QVERIFY(item("ssh-line-choice") && item("ssh-line-choice")->isVisible());
        click("ssh-line-choice");
        snapshot("ssh-lines-list");
        QTest::keyClick(window, Qt::Key_Home);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("ssh-preview")->property("text").toString(), "pwd");
        QVERIFY(!screen->findNext("pwd"));
        snapshot("ssh-line-preview");

        click("ssh-cancel-decision");
        click("ssh-stage-1-0");
        QTRY_VERIFY(item("ssh-line-choice")->isVisible());
        QVERIFY(!item("ssh-confirm")->isEnabled());
        click("ssh-line-choice");
        QTest::keyClick(window, Qt::Key_End);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("ssh-preview")->property("text").toString(), "hostname");
        QVERIFY(!screen->findNext("hostname"));
        QTest::keyClick(window, Qt::Key_Enter, Qt::KeypadModifier);
        QTRY_VERIFY(screen->findNext("hostname"));
        QVERIFY(!screen->findNext("pwd"));
        QVERIFY(!screen->findNext("api.atlas.test"));
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(screen->findNext("api.atlas.test"));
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
        click("ssh-sessions-tab");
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
        QVERIFY(item("ssh-servers-tab")->property("chosen").toBool());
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
        QTRY_COMPARE(list->property("count").toInt(), 5);
        window->resize(340, 620);
        snapshot("ssh-phone", "toolPanel");
        click("ssh-sessions-tab");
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
     * В узкой панели у каждого переключателя две строки. В обоих языках
     * статус и название должны оставаться видны целиком.
     */
    void sshAgentAccess_data() {
        QTest::addColumn<QString>("language");
        QTest::newRow("ru") << QStringLiteral("ru");
        QTest::newRow("en") << QStringLiteral("en");
    }

    /**
     * Доступ меняется только у выбранной сессии. Проверяем ответ через
     * мост Go, отметку в списке и неизменный размер экрана при переключении.
     */
    void sshAgentAccess() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QFETCH(QString, language);
        const QString suffix = language == "ru" ? "" : "-en";
        QQmlApplicationEngine engine;
        loadClient(engine, 0, language, false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-ssh");
        click("ssh-sessions-tab");
        QTRY_VERIFY(item("ssh-session-demo-1"));

        const auto initialSize = window->size();

        window->resize(340, 620);
        click("ssh-session-demo-1");

        auto *screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        auto *access = item("ssh-agent-access");
        auto *automatic = item("ssh-auto-approve");

        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QVERIFY(access && access->isVisible());
        QVERIFY(!access->property("checked").toBool());
        QVERIFY(automatic && automatic->isVisible() && !automatic->isEnabled());
        QVERIFY(!automatic->property("checked").toBool());

        const auto size = screen->size();

        QTRY_COMPARE(window->property("language").toString(), language);
        snapshot("ssh-access-off" + suffix, "toolPanel");
        click("ssh-agent-access");
        QTRY_VERIFY(access->property("checked").toBool());
        QTRY_VERIFY(item("ssh-reload")->isEnabled());
        QVERIFY(item("ssh-shared") && item("ssh-shared")->isVisible());
        QCOMPARE(item("ssh-shared")->property("name").toString(), "shield");
        QVERIFY(automatic->isEnabled() && !automatic->property("checked").toBool());
        QCOMPARE(screen->size(), size);
        QCOMPARE(screen->phase(), "online");
        snapshot("ssh-access-on" + suffix, "toolPanel");

        click("ssh-auto-approve");
        QTRY_VERIFY(automatic->property("checked").toBool());
        QTRY_VERIFY(item("ssh-reload")->isEnabled());
        QCOMPARE(item("ssh-shared")->property("name").toString(), "bolt");
        QCOMPARE(screen->size(), size);
        for (const auto *name : {"ssh-access-label", "ssh-approval-label", "ssh-status",
                                 "ssh-approval-status"}) {
            QVERIFY(item(name) && item(name)->isVisible());
            QTRY_VERIFY(!item(name)->property("truncated").toBool());
        }
        snapshot("ssh-access-auto" + suffix, "toolPanel");

        QTRY_VERIFY(screen->findNext("deploy@api"));
        QVERIFY(!access->isVisible());
        QVERIFY(!automatic->isVisible());
        QVERIFY(item("ssh-shared")->isVisible());
        QCOMPARE(item("ssh-shared")->property("name").toString(), "bolt");
        QCOMPARE(screen->size(), size);
        click("ssh-clear-selection");
        QTRY_VERIFY(access->isVisible());
        QCOMPARE(screen->size(), size);
        click("ssh-back");
        QTRY_VERIFY(item("ssh-session-demo-1") && item("ssh-session-demo-1")->property("shared").toBool());
        QTRY_VERIFY(item("ssh-session-demo-2") && !item("ssh-session-demo-2")->property("shared").toBool());
        snapshot("ssh-access-list" + suffix, "toolPanel");
        click("ssh-session-demo-2");
        QTRY_COMPARE(screen->phase(), "online");
        QVERIFY(!access->property("checked").toBool());
        QVERIFY(!automatic->isEnabled() && !automatic->property("checked").toBool());
        QVERIFY(!item("ssh-shared")->isVisible());
        click("ssh-back");
        click("ssh-session-demo-1");
        QTRY_VERIFY(access->property("checked").toBool());
        QTRY_VERIFY(automatic->property("checked").toBool());

        window->resize(initialSize);
        QTRY_VERIFY(item("dock-expand") && item("dock-expand")->isVisible());
        click("dock-expand");
        QTRY_VERIFY(item("dock-list")->isVisible());
        snapshot("ssh-access-wide" + suffix, "toolPanel");
        click("ssh-auto-approve");
        QTRY_VERIFY(!automatic->property("checked").toBool());
        QVERIFY(access->property("checked").toBool());
        QCOMPARE(item("ssh-shared")->property("name").toString(), "shield");
        click("ssh-auto-approve");
        QTRY_VERIFY(automatic->property("checked").toBool());
        click("ssh-agent-access");
        QTRY_VERIFY(!access->property("checked").toBool());
        QVERIFY(!automatic->isEnabled() && !automatic->property("checked").toBool());
        QTRY_VERIFY(item("ssh-reload")->isEnabled());
        QTRY_VERIFY(item("ssh-session-demo-1") && !item("ssh-session-demo-1")->property("shared").toBool());
        QCOMPARE(screen->phase(), "online");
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
        QTRY_VERIFY(item("dock-search"));
        item("dock-search")->setProperty("text", "api.atlas.test");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("ssh-profile-api");
        auto *screen = qobject_cast<TerminalView *>(item("ssh-screen"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(screen->findNext("deploy@api"));
        QVERIFY(!item("ssh-connect"));
        click("ssh-back");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 5);
        QVERIFY(item("dock-search")->property("text").toString().isEmpty());
        click("ssh-new-session-api");
        click("ssh-connect");
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(item("ssh-title")->property("text").toString().contains("#2"));
        const auto second = item("ssh-title")->property("text");
        click("ssh-back");
        click("ssh-profile-api");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        QTRY_VERIFY(item("ssh-all-servers")->isVisible());
        snapshot("ssh-multiple", "toolPanel");
        click("ssh-all-servers");
        click("ssh-profile-api");
        QTRY_VERIFY(findItemByProperty(window->contentItem(), "ssh-session-", "title", second));
        click(findItemByProperty(window->contentItem(), "ssh-session-", "title", second)->objectName());
        QTRY_COMPARE(screen->phase(), "online");
        QCOMPARE(item("ssh-title")->property("text"), second);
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
        QVERIFY(!item("ssh-agent-access")->isVisible());
        QVERIFY(!screen->insert("pwd"));
        QVERIFY(screen->findNext("exit"));
        screen->clearSelection();
        snapshot("ssh-ended");
        click("ssh-session-action");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 5);
        click("ssh-sessions-tab");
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
     * Терминал сохраняет ширину чата и открывается между обеими полосами.
     * Проверяем закрепление, размер после возврата и переход в низкое окно.
     */
    void bottomTerminal() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(!itemBounds("rail-browser").isEmpty());
        QTRY_VERIFY(itemBounds("rail-terminal").top() > itemBounds("rail-browser").bottom());

        const auto chat = itemBounds("conversation");
        const auto rail = itemBounds("rightRail");
        const auto inset = rail.bottom() - itemBounds("rail-terminal").bottom();
        QVERIFY(inset >= 0 && inset < itemBounds("rail-terminal").height());
        click("rail-terminal");
        QTRY_COMPARE(itemBounds("toolPanel").bottom(), rail.bottom());
        QCOMPARE(itemBounds("toolPanel").left(), itemBounds("leftRail").right());
        QCOMPARE(itemBounds("toolPanel").right(), rail.left());
        QCOMPARE(itemBounds("conversation").width(), chat.width());
        QVERIFY(itemBounds("conversation").bottom() < itemBounds("toolPanel").top());
        auto *screen = qobject_cast<TerminalView *>(item("machine-screen"));
        QVERIFY(screen);
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(screen->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_P);
        QTest::keyClick(window, Qt::Key_W);
        QTest::keyClick(window, Qt::Key_D);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(screen->findNext("/home/dev"));
        screen->clearSelection();
        snapshot("terminal-bottom");

        const auto height = itemBounds("toolPanel").height();
        const auto start = itemBounds("terminalDivider").center().toPoint();
        const auto end = start - QPoint(0, 40);
        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, start);
        QTest::mouseMove(window, end, 12);
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, end);
        QTRY_COMPARE(itemBounds("toolPanel").height(), height + 40);
        click("rail-terminal");
        QTRY_COMPARE(itemBounds("conversation"), chat);
        QTest::keyClick(window, Qt::Key_3, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_COMPARE(itemBounds("toolPanel").height(), height + 40);
        click("dock-expand");
        QTRY_VERIFY(itemBounds("conversation").isEmpty());
        click("dock-expand");
        QTRY_COMPARE(itemBounds("toolPanel").height(), height + 40);

        window->resize(900, 420);
        QTRY_COMPARE(itemBounds("rightRail").bottom(), 420);
        QTRY_COMPARE(itemBounds("rail-terminal").bottom(), 420 - inset);
        QTRY_VERIFY(itemBounds("conversation").isEmpty());
        window->resize(900, 900);
        QTRY_VERIFY(!itemBounds("conversation").isEmpty());
        QTRY_COMPARE(itemBounds("toolPanel").height(), height + 40);
        click("rail-shelf");
        QTRY_VERIFY(itemBounds("conversation").isEmpty());
        click("dock-close");
        click("rail-terminal");
        QCOMPARE(item("machine-screen"), screen);
        QTRY_VERIFY(screen->findNext("/home/dev"));
        screen->clearSelection();
        QGuiApplication::clipboard()->setText("whoami\nexit");
        click("machine-paste");
        QTRY_VERIFY(item("machine-insert") && !item("machine-insert")->isEnabled());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QGuiApplication::clipboard()->setText("hostname");
        click("machine-paste");
        click("machine-insert");
        QTRY_VERIFY(screen->findNext("hostname"));
        screen->clearSelection();
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(screen->findNext("grigdesk"));
        screen->clearSelection();
        click("machine-stop");
        click("machine-end-confirm");
        QTRY_COMPARE(screen->phase(), "idle");
        click("machine-connect");
        QTRY_COMPARE(screen->phase(), "online");
        QTRY_VERIFY(screen->findNext("GrigDesk"));
        QVERIFY(!screen->findNext("/home/dev"));
        click("dock-close");
    }

    /**
     * Сравниваем координаты после настоящих переходов. Ширина списка может
     * меняться, но начало поиска и кнопка закрытия остаются на своих местах.
     */
    void workspaceAlignment() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(!itemBounds("searchChats").isEmpty());

        const auto chats = itemBounds("searchChats");
        const auto create = itemBounds("newChat");

        QVERIFY(!create.isEmpty());
        QVERIFY(!item("refreshList"));
        QVERIFY(itemBounds("chatProjectTitle").isEmpty());
        QVERIFY(qAbs(chats.center().y() - itemBounds("rail-board").center().y()) <= 1);
        QVERIFY(qAbs(chats.center().y() - itemBounds("allProjects").center().y()) <= 1);
        QVERIFY(qAbs(chats.center().y() - create.center().y()) <= 1);
        const auto gap = item("searchChats")->parentItem()->property("spacing").toReal();
        QCOMPARE(create.left() - chats.right(), gap);
        QVERIFY(chats.bottom() <= itemBounds("active").top());

        QCOMPARE(itemBounds("projectRailLine").topRight(), itemBounds("chatSearchLine").topLeft());
        QTRY_COMPARE(itemBounds("railAvatar-atlas").center().y(), itemBounds("active").center().y());
        QTRY_COMPARE(itemBounds("chatTile-0").left(), chats.left());
        snapshot("search-header", "sidebar");

        click("rail-sandboxes");
        QTRY_COMPARE(itemBounds("section-search").height(), chats.height());
        QVERIFY(itemBounds("section-search").top() > chats.top());
        QTRY_VERIFY(!itemBounds("section-close").isEmpty());

        const auto search = itemBounds("section-search");
        const auto close = itemBounds("section-close");

        for (const auto &name : {"board", "pipeline", "routes", "projects"}) {
            const auto page = QString::fromLatin1(name);
            const auto field = page == "projects" ? "project-search"
                : page == "pipeline" ? "pipeline-search" : "section-search";

            click("rail-" + page);
            QTRY_COMPARE(item("sectionPanel")->property("page").toString(), page);
            QTRY_COMPARE(itemBounds(field).topLeft(), search.topLeft());
            QCOMPARE(itemBounds(field).height(), search.height());
        }

        click("rail-inbox");
        QTRY_COMPARE(item("sectionPanel")->property("page").toString(), "inbox");
        QTRY_COMPARE(itemBounds("section-search").left(), search.left());
        QCOMPARE(itemBounds("section-search").height(), search.height());
        QTRY_VERIFY(!itemBounds("inbox-review").isEmpty());
        QVERIFY(itemBounds("inbox-review").bottom() <= itemBounds("section-search").top());

        for (const auto &name : {"telegram", "showcase"}) {
            const auto page = QString::fromLatin1(name);
            const auto field = page == "telegram" ? "tg-search" : "film-search";

            click("rail-tools");
            click("entry-" + page);
            QTRY_COMPARE(itemBounds(field).topLeft(), search.topLeft());
            QCOMPARE(itemBounds(field).height(), search.height());
        }

        click("rail-chats");

        for (const auto &name : {"shelf", "db", "docker", "ssh", "performance-audit",
                                "s2-emulator", "browser"}) {
            click(QString("rail-") + name);
            QTRY_COMPARE(item("toolPanel")->property("page").toString(), name);
            QTRY_COMPARE(itemBounds("dock-close"), close);
        }

        click("dock-close");
        window->resize(390, 844);
        click("phone-sections");
        click("entry-board");
        QTRY_VERIFY(!itemBounds("board-role-mine").isEmpty());

        const auto phone = itemBounds("section-search");

        QVERIFY(!phone.isEmpty() && phone.bottom() <= itemBounds("board-role-mine").top());
        item("section-search")->setProperty("text", "no_such_task");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 0);

        for (const int width : {860, 320}) {
            window->resize(width, 340);
            QTRY_VERIFY(itemBounds("section-list").right() <= width);
            QTRY_VERIFY(itemBounds("section-list").bottom() <= window->height());
            QTRY_VERIFY(itemBounds("section-list").contains(itemBounds("board-empty-action")));
        }

        click("board-empty-action");
        QTRY_VERIFY(item("section-search")->property("text").toString().isEmpty());
        window->resize(390, 844);
        click("phone-sections");
        click("entry-pipeline");
        QTRY_COMPARE(item("sectionPanel")->property("page").toString(), "pipeline");
        QTRY_COMPARE(itemBounds("pipeline-search").left(), phone.left());
        QCOMPARE(itemBounds("pipeline-search").height(), phone.height());
        QTRY_VERIFY(!itemBounds("pipeline-status").isEmpty());
        QVERIFY(itemBounds("pipeline-status").top() >= itemBounds("pipeline-search").bottom());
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
        click("rail-projects");
        QTRY_VERIFY(item("project-copy-mobile"));
        snapshot("projects");
        click("project-chats-0");
        QTRY_COMPARE(item("sidebar")->property("project").toString(), "atlas");

        // При выборе проекта заголовок уже виден, пока ColumnLayout ещё меняет
        // его положение. Проверяем границы всех трёх строк в одном кадре.
        const auto projectRowsPlaced = [this] {
            const auto search = itemBounds("searchChats");
            const auto title = itemBounds("chatProjectTitle");
            const auto active = itemBounds("active");

            return !search.isEmpty() && !title.isEmpty() && !active.isEmpty()
                && search.bottom() <= title.top() && title.bottom() <= active.top();
        };
        QTRY_VERIFY(projectRowsPlaced());
        snapshot("search-project", "sidebar");
        QTRY_VERIFY(item("conversation")->isVisible());
        click("rail-tools");
        QTRY_VERIFY(item("entry-telegram"));
        snapshot("tools");
        click("entry-telegram");
        QTRY_COMPARE(section->property("page").toString(), "telegram");
        click("rail-chats");

        for (const auto &name : {"ssh", "db", "docker", "terminal", "performance-audit",
                                "s2-emulator", "shelf"}) {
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
        // В каталоге Docker отдельные строки проектов и контейнеров.
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 15);
        item("dock-search")->setProperty("text", "postgres");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 4);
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
     * Только локальный одноразовый стенд из database-server.test.mjs.
     * В обычном прогоне тест не подключается ни к одному серверу.
     */
    void databaseServer() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_DB_PORT");
        if (!port || !qEnvironmentVariableIsSet("GRIGDESK_QT_TEST_DB_KEY")) {
            QSKIP("Нужна локальная фикстура database-server.test.mjs");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        QCOMPARE(qgetenv("GRIGDESK_WINDOW_KEY_PATH"), qgetenv("GRIGDESK_QT_TEST_DB_KEY"));
        QQmlApplicationEngine engine;
        loadClient(engine, port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1520, 980);
        click("rail-db");
        click("dock-expand");
        databaseLogin(true);
        QVERIFY(!QTest::currentTestFailed());
        databaseBrowse();
        QVERIFY(!QTest::currentTestFailed());
        databaseAgent();
        QVERIFY(!QTest::currentTestFailed());
        click("db-disconnect");
        click("db-confirm");
        QTRY_VERIFY(item("dock-search"));
        item("dock-search")->setProperty("text", "editor");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        databaseLogin(false);
        QVERIFY(!QTest::currentTestFailed());
        databaseWrite();
        QVERIFY(!QTest::currentTestFailed());
        click("db-disconnect");
        click("db-confirm");
        QTRY_VERIFY(item("dock-search"));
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
        click("db-tab-ssh");
        QVERIFY(item("db-direct")->property("selected").toBool());
        click("db-ssh");
        QTRY_VERIFY(item("db-ssh")->property("selected").toBool());
        snapshot("db-setup", "databasePanel");
        click("db-tab-main");
        QTRY_VERIFY(item("db-host")->isVisible());
        QCOMPARE(item("db-port")->property("text").toString(), "6379");
        click("dock-back");
        click("db-entry-0");
        QTRY_VERIFY(item("db-submit") && item("db-submit")->isEnabled());
        QVERIFY(item("db-tunnel")->isVisible());
        QVERIFY(!item("db-host")->isVisible());
        QVERIFY(!item("db-user")->isVisible());
        click("db-test-tunnel");
        QTRY_VERIFY(item("db-test-result")->property("text").toString().contains("Туннель"));
        QTRY_VERIFY(item("db-test-result")->isVisible());
        click("db-test-connection");
        QTRY_VERIFY(item("db-test-result")->property("text").toString().contains("База"));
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
        QVERIFY(item("db-statement")->isVisible());
        QCOMPARE(item("db-statement")->property("text").toString(),
                 "SELECT * FROM `webhook_deliveries` LIMIT 100");
        snapshot("db-data", "databasePanel");
        click("dock-expand");
        QTRY_VERIFY(item("db-tables")->isVisible() && item("db-row-0")->isVisible());
        QVERIFY(itemBounds("db-tables").right() < itemBounds("db-statement").left());
        snapshot("db-wide", "databasePanel");
        click("db-row-0");
        QTRY_VERIFY(item("db-field-back")->isVisible());
        click("dock-expand");
        snapshot("db-record", "databasePanel");
        click("db-field-back");
        click("db-mode-structure");
        QTRY_VERIFY(item("db-row-0"));
        QTRY_COMPARE(item("db-statement")->property("text").toString(), "DESCRIBE `webhook_deliveries`");
        snapshot("db-structure", "databasePanel");
        click("db-statement");
        item("db-statement")->setProperty("text", "SELECT id, status FROM orders LIMIT 10");
        QVERIFY(item("db-row-0")->isVisible());
        QTest::keyClick(window, Qt::Key_Return, Qt::ControlModifier);
        QTRY_VERIFY(item("db-statement")->property("readOnly").toBool());
        QTest::keyClick(window, Qt::Key_Return, Qt::ControlModifier);
        QVERIFY(item("db-confirm-run")->isVisible());
        snapshot("db-confirm-query", "databasePanel");
        click("db-confirm-run");
        QTRY_VERIFY(item("db-row-0") && item("db-row-0")->isVisible());
        QTRY_COMPARE(item("db-column-1")->property("text").toString(), "status");
        snapshot("db-query", "databasePanel");
        click("dock-back");
        QTRY_VERIFY(item("db-table-0"));
        click("db-access");
        QTRY_VERIFY(item("db-grant") && item("db-grant")->isEnabled());
        QVERIFY(!item("db-permit-data")->property("checked").toBool());
        click("db-permit-data");
        QTRY_VERIFY(item("db-permit-data")->property("checked").toBool());
        snapshot("db-grant", "databasePanel");
        click("db-grant");
        QTRY_VERIFY(item("db-access-action") && item("db-access-action")->isVisible());
        QTRY_COMPARE(item("db-access-action")->property("text").toString(), "Отозвать");
        QTRY_VERIFY(item("db-agent-access")->property("checked").toBool());
        QTRY_VERIFY(item("db-read-access")->property("checked").toBool());
        click("db-read-access");
        QTRY_VERIFY(!item("db-read-access")->property("checked").toBool());
        QVERIFY(item("db-agent-access")->property("checked").toBool());
        click("db-read-access");
        QTRY_VERIFY(item("db-read-access")->property("checked").toBool());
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
     * Поиск по адресу видит сессии даже без адреса в их собственном снимке.
     * Проверяем возврат через профиль, отдельный вход и выбор из двух сессий.
     */
    void databaseSessions() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-db");
        QTRY_VERIFY(item("db-entry-1"));
        item("dock-search")->setProperty("text", "localhost");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("db-entry-0");
        click("db-submit");
        QTRY_VERIFY(item("db-table-0"));
        click("db-active");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        click("db-entry-1");
        QTRY_VERIFY(item("db-table-0"));
        QVERIFY(!item("db-submit"));
        click("db-active");
        click("db-new-session-events");
        click("db-submit");
        QTRY_VERIFY(item("db-table-0"));
        click("db-active");
        click("db-entry-2");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 2);
        QTRY_VERIFY(item("db-all-profiles")->isVisible());
        snapshot("db-multiple", "toolPanel");
        click("db-all-profiles");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 3);
        click("db-entry-2");
        click("db-entry-0");
        QTRY_VERIFY(item("db-table-0"));
        click("db-disconnect");
        click("db-confirm");
        QTRY_VERIFY(item("db-entry-1"));
        click("db-entry-1");
        QTRY_VERIFY(item("db-table-0"));
        click("db-disconnect");
        click("db-confirm");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
    }

    /**
     * Группы раскрываются на время поиска. Отделение и изменение ширины
     * не пересоздают редактор и не теряют текст, пока меняется таблица.
     */
    void databaseWindow() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1370, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-db");
        QTRY_VERIFY(item("db-group-atlas") && item("db-group-north"));
        click("db-group-north");
        QTRY_VERIFY(!item("db-edit-events")->isVisible());
        QVERIFY(item("db-edit-shop")->isVisible());
        item("dock-search")->setProperty("text", "localhost");
        QTRY_VERIFY(item("db-edit-events") && item("db-edit-events")->isVisible());
        QVERIFY(!item("db-group-north")->isEnabled());
        click("dock-search-clear");
        QTRY_VERIFY(item("db-group-north") && item("db-group-north")->property("collapsed").toBool());
        click("db-group-north");
        item("dock-search")->setProperty("text", "localhost");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("db-entry-0");
        click("db-submit");
        click("db-table-0");
        QTRY_VERIFY(item("db-row-0"));
        auto *main = window;
        auto *editor = item("db-statement");
        QVERIFY(editor && editor->isVisible());
        click("db-statement");
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(editor->property("text").toString().endsWith('\n'));
        QTest::keyClick(window, Qt::Key_Backspace);
        QTest::keyClick(window, Qt::Key_Backspace);
        const auto draft = editor->property("text");
        QVERIFY(draft.toString().endsWith("LIMIT 10"));
        click("dock-detach");
        QTRY_VERIFY(editor->window() != main);
        auto *secondary = editor->window();
        QVERIFY(secondary && QTest::qWaitForWindowExposed(secondary));
        activate(secondary);
        QTRY_VERIFY(item("db-tables")->isVisible());
        QVERIFY(itemBounds("db-tables").right() < itemBounds("db-statement").left());
        secondary->resize(1150, 820);
        QTRY_VERIFY(itemBounds("db-rows").width() > 600);
        snapshot("db-detached");
        secondary->resize(1150, 480);
        QTRY_VERIFY(item("db-toggle-where")->isVisible());
        QVERIFY(editor->isVisible() && item("db-mode-data")->isVisible());
        QVERIFY(item("db-tabs")->isVisible());
        click("db-toggle-where");
        QTRY_VERIFY(item("db-where")->isVisible() && !editor->isVisible());
        click("db-toggle-where");
        QTRY_VERIFY(editor->isVisible() && !item("db-where")->isVisible());
        secondary->resize(1150, 820);
        QTRY_VERIFY(item("db-where")->isVisible() && editor->isVisible());
        const auto divider = itemBounds("db-editor-divider").center().toPoint();
        const auto dragTo = divider + QPoint(0, 40);
        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, divider);
        QTest::mouseMove(window, dragTo);
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, dragTo);
        QTRY_VERIFY(itemBounds("db-editor-divider").center().y() > divider.y() + 30);
        click("db-column-1");
        QTRY_VERIFY(item("db-column-1")->property("selected").toBool());
        item("db-search-data")->setProperty("text", "absent");
        QTRY_VERIFY(item("db-empty-rows")->isVisible());
        click("db-table-1");
        QTRY_VERIFY(item("db-column-1") && item("db-column-1")->property("text").toString() == "status");
        QVERIFY(!item("db-column-1")->property("selected").toBool());
        QVERIFY(item("db-search-data")->property("text").toString().isEmpty());
        QTRY_VERIFY(item("db-row-0") && !item("db-empty-rows")->isVisible());
        QCOMPARE(editor->property("text"), draft);
        click("db-use-preview");
        QTRY_COMPARE(editor->property("text").toString(), "SELECT * FROM `orders` LIMIT 100");
        click("db-run");
        QTRY_VERIFY(item("db-row-0") && item("db-row-0")->isVisible());
        QVERIFY(!item("db-mode-data")->isVisible());
        secondary->resize(420, 660);
        QTRY_VERIFY(!item("db-tables")->isVisible());
        QVERIFY(editor->isVisible() && item("db-rows")->isVisible());
        click("dock-detach");
        activate(main);
        QTRY_COMPARE(item("db-statement"), editor);
        click("dock-back");
        click("db-console");
        QTRY_VERIFY(editor->hasActiveFocus());
        QCOMPARE(editor->property("text").toString(), "SELECT * FROM `orders` LIMIT 100");
        click("db-disconnect");
        click("db-confirm");
        QTRY_VERIFY(item("dock-list"));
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
        for (const auto *name : {"db-host", "db-user", "db-name", "db-port"}) {
            QVERIFY(!item(name)->isVisible());
        }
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
        QVERIFY(item("db-statement")->isVisible());
        snapshot("db-data-phone", "databasePanel");
        click("db-toggle-filter");
        QTRY_VERIFY(item("db-search-data")->hasActiveFocus());
        item("db-search-data")->setProperty("text", "absent");
        QTRY_VERIFY(item("db-empty-rows")->isVisible());
        QVERIFY(itemBounds("databasePanel").contains(itemBounds("db-empty-rows")));
        snapshot("db-filter-phone", "databasePanel");
        click("db-toggle-filter");
        QTRY_VERIFY(!item("db-search-data")->isVisible() && item("db-row-0"));
        window->resize(320, 340);
        snapshot("db-small", "databasePanel");
        QTest::keyClick(window, Qt::Key_Left, Qt::AltModifier);
        QTRY_VERIFY(item("db-tables")->isVisible());
        window->resize(1250, 900);
        click("db-disconnect");
        click("db-confirm");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 3);
        item("dock-search")->setProperty("text", "stock");
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("db-entry-0");
        QTRY_VERIFY(item("db-label"));
        QCOMPARE(item("db-label")->property("text").toString(), "stock");
        item("db-password")->setProperty("text", "sample");
        click("db-profile");
        QTRY_COMPARE(item("db-password")->property("text").toString(), "");
        QVERIFY(item("db-port")->isVisible() && !item("db-port")->property("readOnly").toBool());
        click("db-remove");
        click("db-confirm");
        QTRY_VERIFY(item("dock-list"));
        click("dock-search-clear");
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
        click("kit-rename");
        QTRY_VERIFY(item("kit-title")->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_A);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("kit-rename")->property("text").toString(), "a");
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
        click("kit-retry");
        QTRY_VERIFY(item("kit-progress")->isVisible());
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
        click("pref-preferred");
        click("modelGroup-provider:Codex");
        click("pickModel-Codex/Mini");
        QTRY_COMPARE(item("pref-preferred")->property("displayText").toString(), "GPT Mini");
        choose("pref-preferredSpeed", Qt::Key_End);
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
        QVERIFY(!item("undo-preferredSpeed"));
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

    // Ворота можно доверить арбитру без разбора остановок. Применение
    // исправления зависит от авторазбора и требует отдельного подтверждения.
    void settingsArbiter() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        click("section-automation");
        settingsTab(2);
        QTRY_VERIFY(item("pref-arbiterAutoGates") && item("pref-arbiterAutoGates")->isVisible());
        QVERIFY(!item("pref-arbiterAutoGates")->isEnabled());
        QVERIFY(!item("pref-arbiterAutoPublish")->isEnabled());
        QVERIFY(!item("pref-arbiterAuto")->isEnabled());
        QVERIFY(!item("pref-arbiterAutoApply")->isEnabled());
        QVERIFY(!item("pref-arbiterSpeed")->isVisible());
        click("pref-arbiterModel");
        QTRY_VERIFY(item("modelSearch") && item("modelSearch")->hasActiveFocus());
        item("modelSearch")->setProperty("text", "sonnet");
        QTRY_VERIFY(item("pickModel-Claude/Sonnet 4.6"));
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("modelSearch") && item("modelSearch")->property("text").toString().isEmpty());
        click("modelGroup-all");
        click("pickModel-Codex/GPT-5.3");
        QTRY_VERIFY(item("pref-arbiterSpeed")->isVisible());
        choose("pref-arbiterEffort", Qt::Key_End);
        choose("pref-arbiterSpeed", Qt::Key_End);
        QCOMPARE(item("pref-arbiterSpeed")->property("value").toString(), "fast");
        QTRY_VERIFY(item("pref-arbiterAutoGates")->isEnabled());
        QVERIFY(item("pref-arbiterAuto")->isEnabled());
        QVERIFY(!item("pref-arbiterAutoApply")->isEnabled());
        click("pref-arbiterAutoGates");
        click("settings-confirm");
        QTRY_VERIFY(item("pref-arbiterAutoPublish")->isEnabled());
        QVERIFY(!item("pref-arbiterAutoPublish")->property("checked").toBool());
        click("pref-arbiterAutoPublish");
        click("settings-cancel");
        QVERIFY(!item("pref-arbiterAutoPublish")->property("checked").toBool());
        click("pref-arbiterAutoPublish");
        click("settings-confirm");
        QVERIFY(!item("pref-arbiterAuto")->property("checked").toBool());
        click("pref-arbiterAuto");
        click("pref-arbiterAutoApply");
        click("settings-cancel");
        QVERIFY(!item("pref-arbiterAutoApply")->property("checked").toBool());
        click("pref-arbiterAutoApply");
        click("settings-confirm");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("settings");
        click("section-automation");
        settingsTab(2);
        QTRY_VERIFY(item("pref-arbiterAutoApply") && item("pref-arbiterAutoApply")->isVisible());
        QVERIFY(item("pref-arbiterAutoApply")->property("checked").toBool());
        QVERIFY(item("pref-arbiterAutoGates")->property("checked").toBool());
        QVERIFY(item("pref-arbiterAutoPublish")->property("checked").toBool());
        click("pref-arbiterAutoPublish");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("settings");
        click("section-automation");
        settingsTab(2);
        QTRY_VERIFY(item("pref-arbiterAutoPublish") && item("pref-arbiterAutoPublish")->isEnabled());
        QVERIFY(!item("pref-arbiterAutoPublish")->property("checked").toBool());
        QCOMPARE(item("pref-arbiterSpeed")->property("value").toString(), "fast");
        snapshot("preferences-arbiter", "settingsSurface");

        // Если модель исчезла, сохраняется точная пара. Ускорение всё ещё
        // можно сбросить, даже когда из доступных вариантов осталось умолчание.
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initial = catalog->property("models");
        QVERIFY(catalog->setProperty("models", QVariantList{}));
        QTRY_COMPARE(item("pref-arbiterModel")->property("displayText").toString(), "Codex/GPT-5.3");
        QTRY_VERIFY(item("pref-arbiterSpeed")->isVisible());
        QVERIFY(item("prefHint-arbiterSpeed")->property("text").toString().contains("недоступно"));
        choose("pref-arbiterSpeed", Qt::Key_Home);
        QTRY_VERIFY(!item("pref-arbiterSpeed")->isVisible());
        QVERIFY(catalog->setProperty("models", initial));
        QTRY_VERIFY(item("pref-arbiterSpeed")->isVisible());
        choose("pref-arbiterSpeed", Qt::Key_End);

        click("pref-arbiterModel");
        QTRY_VERIFY(item("modelGroup-all"));
        click("modelGroup-all");
        snapshot("preferences-arbiter-picker", "settingsSurface");
        click("modelGroup-provider:Qwen");
        click("pickModel-Qwen/Qwen Max");
        QTRY_VERIFY(!item("pref-arbiterSpeed")->isVisible());
        QCOMPARE(item("pref-arbiterEffort")->property("value").toString(), "");
        click("reviewSettings");
        QTRY_VERIFY(item("undo-arbiterModel") && item("undo-arbiterSpeed"));
        click("undo-arbiterModel");
        QTRY_VERIFY(!item("undo-arbiterSpeed") && !item("undo-arbiterEffort"));
        click("section-automation");
        settingsTab(2);
        QTRY_VERIFY(item("pref-arbiterSpeed") && item("pref-arbiterSpeed")->isVisible());
        QCOMPARE(item("pref-arbiterSpeed")->property("value").toString(), "fast");
        QCOMPARE(item("pref-arbiterEffort")->property("value").toString(), "high");
        click("pref-arbiterAuto");
        QVERIFY(item("pref-arbiterAutoApply")->isEnabled());
        click("pref-arbiterAutoApply");
        QVERIFY(!item("pref-arbiterAutoApply")->isEnabled());
        QVERIFY(item("pref-arbiterAutoGates")->property("checked").toBool());
        click("pref-arbiterAutoGates");
        QVERIFY(!item("pref-arbiterAutoPublish")->isEnabled());
        click("pref-arbiterModel");
        click("resetModel");
        QTRY_VERIFY(!item("pref-arbiterSpeed")->isVisible());
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    /**
     * Названия чатов используют отдельную модель и её возможности.
     * Переключатель сохраняет выбор, а смена модели снимает старые параметры.
     */
    void settingsChatTitles() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        click("section-automation");
        settingsTab(5);
        QTRY_VERIFY(item("pref-chatTitleEnabled") && item("pref-chatTitleEnabled")->isVisible());
        QVERIFY(item("pref-chatTitleEnabled")->property("checked").toBool());
        QVERIFY(item("pref-chatTitleModel") && item("pref-chatTitleSpeed") && item("pref-chatTitleEffort"));
        QCOMPARE(item("pref-chatTitleModel")->property("displayText").toString(), "Модель чата");
        QVERIFY(!item("pref-chatTitleSpeed")->isVisible());
        QVERIFY(!item("pref-chatTitleEffort")->isVisible());
        snapshot("preferences-chat-titles-default", "settingsSurface");
        click("pref-chatTitleModel");
        click("modelGroup-all");
        QCOMPARE(item("modelResults")->property("count").toInt(), 3);
        QVERIFY(!item("modelGroup-provider:Claude"));
        click("modelSearch");
        QTRY_VERIFY(item("modelSearch")->hasActiveFocus());
        item("modelSearch")->setProperty("text", "sonnet");
        QTRY_COMPARE(item("modelResults")->property("count").toInt(), 0);
        item("modelSearch")->setProperty("text", "gpt-5.3");
        QTRY_COMPARE(item("modelResults")->property("count").toInt(), 1);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(item("pref-chatTitleSpeed")->isVisible());
        choose("pref-chatTitleEffort", Qt::Key_End);
        choose("pref-chatTitleSpeed", Qt::Key_End);
        QCOMPARE(item("pref-chatTitleSpeed")->property("value").toString(), "fast");
        QCOMPARE(item("pref-chatTitleEffort")->property("value").toString(), "high");
        snapshot("preferences-chat-titles", "settingsSurface");
        click("pref-chatTitleEnabled");
        QVERIFY(!item("pref-chatTitleModel")->isEnabled());
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        click("settings");
        click("section-automation");
        settingsTab(5);
        QTRY_VERIFY(item("pref-chatTitleEnabled") && item("pref-chatTitleEnabled")->isVisible());
        QVERIFY(!item("pref-chatTitleEnabled")->property("checked").toBool());
        click("pref-chatTitleEnabled");
        QCOMPARE(item("pref-chatTitleSpeed")->property("value").toString(), "fast");
        click("pref-chatTitleModel");
        click("modelGroup-provider:Qwen");
        click("pickModel-Qwen/Qwen Max");
        QTRY_VERIFY(!item("pref-chatTitleSpeed")->isVisible());
        QCOMPARE(item("pref-chatTitleEffort")->property("value").toString(), "");
        click("reviewSettings");
        QTRY_VERIFY(item("undo-chatTitleModel") && item("undo-chatTitleSpeed"));
        click("undo-chatTitleModel");
        QTRY_VERIFY(!item("undo-chatTitleSpeed") && !item("undo-chatTitleEffort"));
        click("result-chatTitleEnabled");
        QTRY_VERIFY(item("pref-chatTitleSpeed") && item("pref-chatTitleSpeed")->isVisible());
        QCOMPARE(item("pref-chatTitleSpeed")->property("value").toString(), "fast");
        QCOMPARE(item("pref-chatTitleEffort")->property("value").toString(), "high");
        click("pref-chatTitleModel");
        click("resetModel");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    // Проверяем набор, действительно переданный из ресурсов на сторону QML.
    // Языковые файлы могут содержать ключ, которого ещё нет в списке моста.
    void checkPlacementCatalogs() {
        const auto catalogs = clientCatalogs().value("settings").toMap();

        for (const auto &code : {"ru", "en"}) {
            const auto group = catalogs.value(code).toMap().value("pluginSlots").toMap();
            const auto fields = group.value("provider").toMap().value("popover").toMap();
            const auto title = fields.value("after-bars").toString();

            QVERIFY(!title.isEmpty());
            QCOMPARE(title.startsWith("Provider popover"), QString(code) == "en");
        }
    }

    // Схема плагина ограничивает каталог ещё до поиска. Снимок перед
    // записью и ответ на PUT сохраняют составной идентификатор и оба параметра.
    void settingsPluginModel() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        SettingsFixture fixture;
        // Пока загружается иконка выключенного пакета, форма уже доступна.
        // После ответа рисунок должен заменить пазл в той же строке.
        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(128, 128).save(&png, "PNG"));
        const auto digest = QCryptographicHash::hash(png.data(), QCryptographicHash::Sha256).toHex();
        const auto iconPath = "/api/plugins/reports/icon/" + digest;
        fixture.server.respond(iconPath, png.data(), "image/png");
        fixture.server.holdPath = iconPath;
        const auto base = fixture.server.extra;
        QJsonObject saved;
        fixture.server.extra = [&](const QByteArray &path, const QByteArray &request) {
            if (path == "/api/providers") {
                return QByteArray(R"({"providers":[
                    {"id":"atlas","name":"Atlas","available":true,"capabilities":{"untrustedText":true},
                     "chatSpeed":{"modes":["standard","fast","ultrafast"]},
                     "models":[{"id":"a/b","name":"Atlas Pro","efforts":["low","max"],
                                "chatSpeedModes":["ultrafast"]}]},
                    {"id":"other","available":true,"models":[{"id":"hidden"}]}]})");
            }
            if (path == "/api/plugins") {
                return QByteArray(R"({"plugins":[{"id":"notes","name":"Заметки","enabled":true,
                    "settings":[{"key":"writer","label":"Модель заметок","type":"model",
                     "requiresCapability":"untrustedText","supportsSpeed":true}],
                    "values":{"writer":null}},
                    {"id":"reports","name":"Отчёты","enabled":false,"icon":"%1"}]})")
                    .replace("%1", iconPath);
            }
            if (path == "/api/plugins/notes/settings") {
                const auto body = QJsonDocument::fromJson(request.mid(request.indexOf("\r\n\r\n") + 4));
                const auto values = body.object().value("values").toObject();
                saved = values.value("writer").toObject();
                return QJsonDocument(QJsonObject{{"ok", true}, {"values", values}}).toJson();
            }
            return base(path, request);
        };
        fixture.server.install();
        fixture.server.listen();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        auto *root = engine.rootObjects().first();
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(item("card-0"));
        click("settings");
        click("section-plugins");
        const auto field = QStringLiteral("pref-notes/field/writer");
        QTRY_VERIFY(!fixture.server.held.isEmpty() && item(field) && item(field)->isVisible());
        QTRY_VERIFY(item("pluginGlyph-reports") && item("pluginGlyph-reports")->isVisible());
        fixture.server.holdPath.clear();
        QVERIFY(fixture.server.release(fixture.server.held.size()) > 0);
        QTRY_VERIFY(item("pluginIcon-reports") && item("pluginIcon-reports")->isVisible());
        QVERIFY(!item("pluginGlyph-reports")->isVisible());
        QVERIFY(item("pluginGlyph-notes") && item("pluginGlyph-notes")->isVisible());

        // Фильтр только скрывает строки, поэтому повторная загрузка не нужна.
        QPointer<QQuickItem> loadedIcon = item("pluginIcon-reports");
        item("settingsPluginSearch")->setProperty("text", "notes");
        QTRY_VERIFY(loadedIcon && !loadedIcon->isVisible());
        item("settingsPluginSearch")->setProperty("text", "");
        QTRY_VERIFY(loadedIcon && loadedIcon->isVisible());

        click(field);
        QTRY_VERIFY(item("pickModel-atlas/a/b"));
        QCOMPARE(item("modelResults")->property("count").toInt(), 1);
        click("pickModel-atlas/a/b");
        choose(field + "-effort", Qt::Key_End);
        choose(field + "-speed", Qt::Key_End);
        QCOMPARE(item(field + "-speed")->property("count").toInt(), 3);
        click(field);
        click("pickModel-atlas/a/b");
        QCOMPARE(item(field + "-speed")->property("value").toString(), "ultrafast");
        snapshot("preferences-plugin-model", "settingsSurface");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(saved.value("provider").toString(), "atlas");
        QCOMPARE(saved.value("model").toString(), "a/b");
        QCOMPARE(saved.value("effort").toString(), "max");
        QCOMPARE(saved.value("speed").toString(), "ultrafast");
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
     * Сквозной путь от кнопки до локального HTTP-стенда. Открытие окна
     * ничего не измеряет, отмена не удаляет, а подтверждение использует снимок.
     */
    void settingsStorage() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        StorageFixture fixture;
        fixture.previewBusy = true;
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
        click("section-storage");
        QTRY_VERIFY(item("storageServerJob") && item("storageServerJob")->isVisible());
        QVERIFY(!item("storageMeasure")->isEnabled());
        QVERIFY(!item("storagePreview")->isEnabled());
        fixture.previewBusy = false;
        QTRY_VERIFY(item("storageMeasure") && item("storageMeasure")->isEnabled());
        QVERIFY(!item("storageServerJob")->isVisible());
        QVERIFY(item("storagePreview")->isEnabled());
        QCOMPARE(fixture.measures, 0);
        QCOMPARE(fixture.previews, 0);
        QCOMPARE(item("storageAgeDays")->property("text").toString(), "14");
        QVERIFY(item("storageFree")->property("text").toString().contains("150"));
        fixture.emptyPartial = true;
        click("storagePreview");
        QTRY_COMPARE(fixture.releases, 1);
        QCOMPARE(fixture.preview["action"].toString(), "temporary");
        QTRY_VERIFY(item("storagePreview")->isEnabled());
        QVERIFY(!item("storageClean")->isVisible());
        QCOMPARE(fixture.cleanups, 0);
        const auto report = item("storageJobReport")->property("text").toString();
        QVERIFY(report.contains("Среди проверенных папок нет подходящих"));
        QVERIFY(report.contains("Ошибок чтения — 1"));
        snapshot("storage-empty-partial", "settingsSurface");
        fixture.emptyPartial = false;
        click("storageMeasure");
        QTRY_VERIFY(item("storageSize-results")->isVisible());
        QCOMPARE(item("storageSize-results")->property("text").toString(), QStringLiteral("32 ГиБ"));
        snapshot("storage-overview", "settingsSurface");

        window->resize(390, 844);
        QTRY_VERIFY(item("settingsSection")->isVisible());
        QTRY_VERIFY(item("storageDiskUsage")->width() < window->width());
        QVERIFY(item("storageDiskUsage")->clip());
        QTest::qWait(300);
        snapshot("storage-compact", "settingsSurface");
        window->resize(1440, 960);
        QTRY_VERIFY(item("section-storage")->isVisible());
        choose("storageCategory", Qt::Key_End);
        click("storageAgeDays");
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_0);
        QTRY_VERIFY(!item("storagePreview")->isEnabled());
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_3);
        QTest::keyClick(window, Qt::Key_0);
        QTRY_VERIFY(item("storagePreview")->isEnabled());
        click("storagePreview");
        QTRY_VERIFY(item("storageClean")->isVisible());
        QCOMPARE(fixture.category, "completed");
        QCOMPARE(fixture.preview["action"].toString(), "remove");
        QCOMPARE(fixture.preview["olderThanMs"].toInteger(), 30LL * 86400000);
        QVERIFY(!item("storageAgeDays")->isEnabled());
        QVERIFY(!item("storageCategory")->isEnabled());
        QCOMPARE(fixture.cleanups, 0);
        snapshot("storage-estimate", "settingsSurface");
        click("storageClean");
        QTRY_VERIFY(item("settings-cancel"));
        snapshot("storage-confirm-age", "settingsSurface");
        click("settings-cancel");
        click("storageCancel");
        QTRY_COMPARE(fixture.releases, 2);
        QCOMPARE(fixture.cleanups, 0);
        QTRY_VERIFY(item("storageCategory")->isEnabled());
        choose("storageCategory", Qt::Key_Home);
        click("storagePreview");
        QTRY_VERIFY(item("storageClean")->isVisible());
        click("storageClean");
        click("settings-cancel");
        QCOMPARE(fixture.cleanups, 0);
        click("storageClean");
        click("settings-confirm");
        QTRY_COMPARE(fixture.cleanups, 1);
        QCOMPARE(fixture.cleanup["action"].toString(), "temporary");
        QCOMPARE(fixture.cleanup["confirmation"].toString(), QString(64, 'b'));
        QCOMPARE(fixture.cleanup["ids"].toArray(), (QJsonArray{2, 4}));
        QVERIFY(fixture.cleanup["acceptLoss"].toBool());
        QTRY_VERIFY(item("storagePreview")->isVisible());
        QTRY_VERIFY(item("storageJobReport")->property("text").toString().contains("10"));

        settingsTab(1);
        QTRY_VERIFY(item("pref-interruptedEnabled") && item("pref-interruptedEnabled")->isVisible());
        QVERIFY(!item("pref-interruptedEnabled")->property("checked").toBool());
        QVERIFY(!item("pref-interruptedDays")->isEnabled());
        click("pref-interruptedEnabled");
        click("settings-cancel");
        QVERIFY(!item("pref-interruptedDays")->isEnabled());
        click("pref-interruptedEnabled");
        click("settings-confirm");
        QTRY_VERIFY(item("pref-interruptedDays")->isEnabled());
        snapshot("storage-auto", "settingsSurface");
        settingsTab(2);
        choose("storageProject", Qt::Key_End);
        QTRY_VERIFY(item("pref-runGiB/north"));
        scrollToSetting("pref-runGiB/north");
        click("pref-runGiB/north");
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_5);
        QTest::keyClick(window, Qt::Key_0);
        QTRY_VERIFY(!item("applySettings")->isEnabled());
        choose("storageProject", Qt::Key_Home);
        QTRY_VERIFY(item("pref-runGiB/atlas"));
        click("fixAccent");
        QTRY_VERIFY(item("pref-runGiB/north") && item("pref-runGiB/north")->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_5);
        QTRY_VERIFY(item("applySettings")->isEnabled());
        snapshot("storage-limits", "settingsSurface");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(fixture.edit["revision"].toInt(), 4);
        QVERIFY(fixture.edit["policy"].toObject()["interruptedEnabled"].toBool());
        const auto updates = fixture.edit["projects"].toArray();
        QCOMPARE(updates.size(), 1);
        QCOMPARE(updates[0].toObject()["id"].toString(), "north");
        QCOMPARE(updates[0].toObject()["runGiB"].toInt(), 5);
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
        checkMcp();
        QVERIFY(!QTest::currentTestFailed());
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
     * Во время сбоя каталога Qwen уже установлен. Открытие обзора первым видит
     * восстановленный доступ, а ручное обновление замечает отключение Tripo без SSE.
     */
    void providerRecovery() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        AgentInstallFixture fixture;
        fixture.kimiInstalled = false;
        fixture.qwenReady = false;
        fixture.tripoReady = true;
        fixture.server.install();
        fixture.server.listen();

        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 920);

        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto modelCount = [catalog]() {
            return catalog->property("models").value<QJSValue>().toVariant().toList().size();
        };
        QTRY_COMPARE(modelCount(), 6);
        QTRY_VERIFY(item("providerUpdate-qwen") && item("providerUpdate-tripo"));
        QVERIFY(!item("providerUpdate-claude") && !item("providerUpdate-kimi"));
        QVERIFY(!item("providerOverflow")->isVisible());

        fixture.qwenReady = true;
        click("settings");
        click("section-agents");
        QTRY_VERIFY(item("settingsAgent-qwen") && item("settingsAgent-qwen")->isVisible());
        QTRY_COMPARE(modelCount(), 8);
        click("settingsAgent-qwen");
        snapshot("provider-recovery");
        fixture.tripoReady = false;
        click("settingsAgentRefresh");
        QTRY_COMPARE(fixture.discoveries, 1);
        QTRY_VERIFY(!item("providerUpdate-tripo"));
        QVERIFY(item("providerUpdate-qwen"));
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        fixture.tripoReady = true;
        QTRY_VERIFY(fixture.server.events);
        fixture.server.events->write("event: providers-update\ndata: {}\n\n");
        QTRY_VERIFY(item("providerUpdate-tripo"));
        QCOMPARE(modelCount(), 8);
        snapshot("provider-strip", "mainBar");
        click("providerLimits");
        QTRY_VERIFY(item("usage-qwen") && !item("usage-qwen")->property("missing").toBool());
        QTRY_VERIFY(item("usage-tripo") && !item("usage-tripo")->property("missing").toBool());
        QVERIFY(!item("usage-kimi") && !item("usage-claude"));
        snapshot("provider-quotas", "usagePanel");
        QCOMPARE(fixture.quota, 0);
        QCOMPARE(fixture.checks, 0);
        QCOMPARE(fixture.discoveries, 1);
    }

    /**
     * Вход из панели лимитов не запускается без нажатия. Отмена сохраняет
     * прежний доступ, после подтверждения запрашиваем только выбранную квоту.
     */
    void quotaLogin() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        AgentInstallFixture fixture;
        fixture.loginNeeded = true;
        fixture.server.install();
        fixture.server.listen();

        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 920);

        QTRY_VERIFY(item("providerUpdate-qwen"));
        click("providerLimits");
        QTRY_VERIFY(item("usageAccess-qwen") && item("usageAccess-qwen")->isVisible());
        QTRY_COMPARE(item("usage-qwen")->property("status").toString(), QStringLiteral("Требуется вход"));
        snapshot("quota-login", "usagePanel");
        click("usageAccess-qwen");
        QTRY_VERIFY(item("settingsQuotaLogin") && item("settingsQuotaLogin")->isEnabled());
        QCOMPARE(fixture.attempts, 0);
        click("settingsQuotaLogin");
        QTRY_VERIFY(item("quotaLoginOpen") && item("quotaLoginOpen")->isVisible());
        snapshot("quota-sign-in", "settingsSurface");
        click("settingsDialogCancel");
        QTRY_COMPARE(fixture.cancelled, 1);
        QCOMPARE(fixture.quota, 0);
        QVERIFY(fixture.loginNeeded);

        click("settingsQuotaLogin");
        QTRY_VERIFY(item("settingsDialogProceed") && item("settingsDialogProceed")->isVisible());
        snapshot("quota-confirm", "settingsSurface");
        QVERIFY(fixture.loginNeeded);
        click("settingsDialogProceed");
        QTRY_VERIFY(!fixture.loginNeeded);
        QTRY_COMPARE(fixture.quota, 1);
        QCOMPARE(fixture.measured, QStringLiteral("qwen"));

        // «Обзор» и «Лимиты» выгружают панель. При возврате на «Доступ»
        // кнопка должна снова вмещать значок и имя без изменения ширины окна.
        for (const int tab : {2, 3, 4, 5, 6, 0, 1}) {
            settingsTab(tab);
        }
        QTRY_VERIFY(item("settingsQuotaLogin") && item("settingsQuotaLogin")->isVisible());
        snapshot("quota-access-return", "settingsSurface");
        for (const auto *id : {"claude", "codex", "kimi", "deepseek", "glm", "qwen", "tripo"}) {
            auto *button = item(QString("settingsAgent-%1").arg(id));

            QVERIFY2(button && button->isVisible(), id);
            const auto content = button->property("implicitContentWidth").toReal();

            QVERIFY(content > 0);
            QTRY_COMPARE(button->property("availableWidth").toReal(), content);
        }

        click("closeSettings");
        click("providerLimits");
        QTRY_VERIFY(item("usage-qwen") && !item("usage-qwen")->property("missing").toBool());
        QVERIFY(!item("usageAccess-qwen")->isVisible());
    }

    /**
     * Строка лимитов запрашивает план только своего исполнителя, даже если
     * устарело несколько программ. Отмена не запускает команду, замер квот независим.
     */
    void agentUpdates() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        QTest::failOnWarning(QRegularExpression(".*"));
        AgentInstallFixture fixture;
        fixture.server.install();
        fixture.server.listen();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 920);
        QTRY_VERIFY(item("providerUpdate-codex") && item("providerUpdate-codex")->isVisible());
        QVERIFY(!item("providerUpgrade"));
        snapshot("agent-update-bar", "mainBar");

        click("providerLimits");
        QTRY_VERIFY(item("usageUpgrade-codex") && item("usageUpgrade-codex")->isVisible());
        QTRY_VERIFY(!item("usage-codex")->property("missing").toBool());
        QVERIFY(item("usageUpgrade-kimi") && !item("usageUpgrade-kimi")->isVisible());
        QVERIFY(!item("usage-tripo"));
        QVERIFY(!item("usageUpgrade-glm")->isVisible());
        QVERIFY(!item("usageUpdate-codex")->isVisible());
        const auto title = itemBounds("usageName-codex");
        const auto arrow = itemBounds("usageUpgrade-codex");
        QCOMPARE(arrow.left(), title.right());
        QVERIFY(qAbs(arrow.center().y() - title.center().y()) <= 0.5);
        QVERIFY(!arrow.intersects(itemBounds("usageRefresh-codex")));
        snapshot("agent-update-limits", "usagePanel");
        click("usageUpgrade-codex");
        QTRY_VERIFY(item("agentInstallConfirm") && item("agentInstallConfirm")->isVisible());
        QCOMPARE(fixture.prepared, 1);
        QCOMPARE(fixture.started, 0);
        QVERIFY(itemBounds("preferences").isEmpty());
        QVERIFY(item("agentInstallCommand")->property("text").toString().contains("1.12.0"));
        snapshot("agent-update-confirm", "agentInstallDialog");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        // Событие меняет доступность прямо в открытом списке. Подготовка
        // выбранной строки не должна предлагать выбор или подставлять первую.
        click("providerLimits");
        QTRY_VERIFY(item("usageUpgrade-deepseek") && !item("usageUpgrade-deepseek")->isVisible());
        const auto bounds = itemBounds("usagePanel");
        QTRY_VERIFY(fixture.server.events);
        fixture.moreUpdates = true;
        fixture.server.events->write("event: providers-update\ndata: {}\n\n");
        QTRY_VERIFY(item("usageUpgrade-kimi") && item("usageUpgrade-kimi")->isVisible());
        QVERIFY(item("usageUpdate-glm")->isVisible());
        QVERIFY(!item("usageUpgrade-glm")->isVisible());
        QCOMPARE(itemBounds("usagePanel"), bounds);
        QCOMPARE(itemBounds("usageUpgrade-codex"), arrow);
        QVERIFY(!item("usageUpgrade-deepseek")->isVisible());
        QVERIFY(!item("providerUpgrade"));
        QCOMPARE(fixture.prepared, 1);
        snapshot("agent-update-multiple", "usagePanel");
        click("usageUpgrade-kimi");
        QTRY_VERIFY(item("agentInstallConfirm") && item("agentInstallConfirm")->isVisible());
        QCOMPARE(fixture.prepared, 2);
        QCOMPARE(item("agentInstallCommand")->property("text").toString(), "example update kimi");
        QVERIFY(item("agentInstallTitle")->property("text").toString().contains("Kimi Code"));
        snapshot("agent-update-second", "agentInstallDialog");
        click("agentInstallDismiss");

        window->resize(320, 740);
        QTRY_COMPARE(item("mainBar")->width(), 320);
        click("providerLimits");
        QTRY_VERIFY(item("usageUpgrade-codex") && item("usageUpgrade-codex")->isVisible());
        QVERIFY(item("usageUpgrade-kimi")->isVisible());
        QVERIFY(!itemBounds("usageUpgrade-codex").intersects(itemBounds("usageRefresh-codex")));
        snapshot("agent-update-narrow", "usagePanel");
        click("usageUpgrade-codex");
        QTRY_COMPARE(fixture.prepared, 3);
        QTRY_VERIFY(item("agentInstallConfirm")->isVisible());
        QVERIFY(item("agentInstallTitle")->property("text").toString().contains("GPT (Codex)"));
        click("agentInstallDismiss");
        QCOMPARE(fixture.started, 0);
        QCOMPARE(fixture.quota, 0);
        window->resize(1360, 920);
        QTRY_COMPARE(item("mainBar")->width(), 1360);
        fixture.moreUpdates = false;
        fixture.server.events->write("event: providers-update\ndata: {}\n\n");
        QTRY_VERIFY(item("providerUpdate-deepseek") && !item("providerUpdate-deepseek")->isVisible());

        // Немедленное действие не должно затрагивать черновик оформления.
        // Проверяем также подготовку старого протокола с предупреждением.
        click("settings");
        click("theme-1");
        click("section-agents");
        QTRY_VERIFY(item("settingsAgentAction-claude") && item("settingsAgentAction-claude")->isEnabled());
        snapshot("agent-overview-light", "settingsSurface");
        click("settingsAgentAction-claude");
        QTRY_VERIFY(item("agentInstallConfirm")->isVisible());
        QCOMPARE(item("agentInstallCommand")->property("text").toString(), "example install claude");
        snapshot("agent-install-legacy", "agentInstallDialog");
        click("agentInstallDismiss");
        QTRY_VERIFY(item("cancelSettings")->isVisible());
        click("cancelSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        click("settings");
        click("section-agents");
        QTRY_VERIFY(item("settingsAgent-tripo") && item("settingsAgent-tripo")->isVisible());
        QVERIFY(!item("settingsAgentChoice"));
        QVERIFY(item("settingsAgentAction-claude")->isVisible());
        QCOMPARE(item("settingsAgentAction-claude")->property("text").toString(), "Установить");
        QVERIFY(!item("settingsAgentAction-glm")->isVisible());
        QVERIFY(!item("settingsAgentAction-kimi")->isVisible());
        fixture.qwenReady = false;
        fixture.moreUpdates = true;
        fixture.server.events->write("event: providers-update\ndata: {}\n\n");
        QTRY_VERIFY(item("settingsAgentAction-kimi")->isVisible());
        QCOMPARE(item("settingsAgentAction-kimi")->property("text").toString(), "Обновить");
        // Три исполнителя используют один Harness. Переход на управляемую
        // копию виден даже до входа в аккаунт и требует отдельного подтверждения.
        QCOMPARE(item("settingsAgentOverview")->property("updates").toInt(), 3);
        QCOMPARE(item("settingsAgentVersion-glm")->property("text").toString(), "0.2.5 → 0.2.8");
        QCOMPARE(item("settingsAgentVersion-qwen")->property("text").toString(), "0.2.5 → 0.2.8");
        QCOMPARE(item("settingsAgent-qwen")->property("status").toString(), "Нужен вход");
        for (const auto *id : {"deepseek", "glm", "qwen"}) {
            auto *action = item(QString("settingsAgentAction-%1").arg(id));
            QVERIFY(action && action->isVisible());
            QCOMPARE(action->property("text").toString(), "Обновить");
        }
        snapshot("agent-external-update", "settingsAgentOverview");
        click("settingsAgentAction-glm");
        QTRY_COMPARE(fixture.switchPlans, 1);
        QTRY_VERIFY(item("agentInstallConfirm")->isVisible());
        QCOMPARE(item("agentInstallConfirm")->property("text").toString(), "Обновить");
        QCOMPARE(item("agentInstallAffected")->property("text").toString(), "DeepSeek, GLM (Z.ai), Qwen");
        snapshot("agent-external-plan", "agentInstallDialog");
        click("agentInstallDismiss");
        QCOMPARE(fixture.started, 0);
        click("settingsAgentVersion-glm");
        QTRY_VERIFY(item("agentOperation-install") && item("agentOperation-install")->isEnabled());
        QCOMPARE(item("agentOperation-install")->property("text").toString(), "Обновить");
        QVERIFY(item("agentSharedUpdate")->property("text").toString().contains("DeepSeek, GLM (Z.ai), Qwen"));
        QTRY_VERIFY(item("agentOperationStatus")->isVisible());
        QCOMPARE(item("agentOperationStatus")->property("title").toString(), "Последняя операция");
        QVERIFY(item("agentOperationStatus")->property("text").toString().contains("0.2.2"));
        snapshot("agent-external-history", "agentInstallationPanel");
        click("agentOperation-install");
        QTRY_COMPARE(fixture.switchPlans, 2);
        QTRY_VERIFY(item("agentInstallConfirm")->isVisible());
        click("agentInstallDismiss");
        QCOMPARE(fixture.started, 0);
        settingsTab(0);
        fixture.qwenReady = true;
        fixture.moreUpdates = false;
        fixture.server.events->write("event: providers-update\ndata: {}\n\n");
        QTRY_VERIFY(!item("settingsAgentAction-kimi")->isVisible());
        QCOMPARE(item("settingsAgentVersion-glm")->property("text").toString(), "0.2.5");
        QCOMPARE(fixture.checks, 0);
        QCOMPARE(fixture.discoveries, 0);
        click("settingsAgentName-glm");
        QTRY_VERIFY(item("settingsAgent-glm")->property("selected").toBool());
        click("settingsAgentVersion-glm");
        QTRY_VERIFY(item("agentOperation-install") && item("agentOperation-install")->isEnabled());
        QCOMPARE(item("agentOperation-install")->property("text").toString(), "Установить");
        settingsTab(0);
        click("settingsAgentVersion-codex");
        QTRY_VERIFY(item("agentOperation-update") && item("agentOperation-update")->isEnabled());
        QVERIFY(item("agentOperation-uninstall")->isVisible());
        QVERIFY(item("settingsAgent-codex")->property("selected").toBool());
        snapshot("agent-installation", "settingsSurface");
        settingsTab(0);
        click("settingsAgentCheck");
        QTRY_COMPARE(fixture.checks, 1);
        QTRY_VERIFY(item("settingsAgentCheck")->isEnabled());
        QCOMPARE(fixture.prepared, 3);
        QCOMPARE(fixture.discoveries, 0);
        click("settingsAgentRefresh");
        QTRY_COMPARE(fixture.discoveries, 1);
        QTRY_VERIFY(item("settingsAgentRefresh")->isEnabled());
        click("settingsAgentModels-codex");
        QTRY_VERIFY(item("pref-showAllModels") && item("pref-showAllModels")->isEnabled());
        QVERIFY(item("settingsAgent-codex")->property("selected").toBool());
        click("settingsAgent-qwen");
        QTRY_VERIFY(item("settingsAgent-qwen")->property("selected").toBool());
        snapshot("agent-picker", "settingsSurface");
        click("settingsAgent-codex");
        settingsTab(0);
        QTRY_VERIFY(item("settingsAgentAction-codex") && item("settingsAgentAction-codex")->isEnabled());
        snapshot("agent-overview", "settingsSurface");

        for (const int width : {920, 390, 320}) {
            window->resize(width, 820);
            QTRY_COMPARE(window->width(), width);
            QTest::qWait(70);
            const auto update = itemBounds("settingsAgentAction-codex");
            QVERIFY(!item("settingsTabs")->isVisible());
            QVERIFY(itemBounds("settingsScroll").contains(update));
            QVERIFY(!update.intersects(itemBounds("settingsAgentName-codex")));
            QVERIFY(!update.intersects(itemBounds("settingsAgentAccess-codex")));
            QVERIFY(!update.intersects(itemBounds("settingsAgentModels-codex")));
            snapshot(QString("agent-overview-%1").arg(width), "settingsSurface");
        }
        settingsTab(2);
        QTRY_VERIFY(item("settingsAgentPicker") && item("settingsAgentPicker")->isVisible());
        snapshot("agent-picker-320", "settingsSurface");
        settingsTab(0);
        click("settingsAgentAction-codex");
        QTRY_VERIFY(item("agentInstallConfirm")->isVisible());
        QCOMPARE(fixture.prepared, 4);
        QCOMPARE(fixture.started, 0);
        snapshot("agent-confirm-phone", "agentInstallDialog");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(itemBounds("agentInstallDialog").isEmpty());
        QVERIFY(!itemBounds("preferences").isEmpty());

        // В низком окне последний исполнитель находится под нижней границей.
        // Поиск должен вывести его строку в область просмотра и передать ей фокус.
        window->resize(880, 640);
        QTRY_COMPARE(window->width(), 880);
        QTRY_VERIFY(item("settingsSearch") && item("settingsSearch")->isVisible());
        item("settingsSearch")->setProperty("text", "Tripo");
        QTRY_VERIFY(item("result-agents-0") && item("result-agents-0")->isVisible());
        click("result-agents-0");
        QTRY_VERIFY(item("settingsAgent-tripo") && item("settingsAgent-tripo")->hasActiveFocus());
        QTRY_VERIFY(itemBounds("settingsScroll").contains(itemBounds("settingsAgent-tripo")));
        QVERIFY(item("settingsAgent-tripo")->property("selected").toBool());
        snapshot("agent-search-overview", "settingsSurface");

        window->resize(1360, 920);
        QTRY_COMPARE(window->width(), 1360);
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("providerLimits");
        click("usageUpgrade-codex");
        QTRY_VERIFY(item("agentInstallConfirm")->isVisible());
        click("agentInstallConfirm");
        QTRY_COMPARE(fixture.started, 1);
        QVERIFY(!item("agentInstallConfirm")->isVisible());
        QTRY_VERIFY(item("agentInstallStage")->isVisible());
        QVERIFY(itemBounds("operation-loader").isEmpty());
        snapshot("agent-update-running", "agentInstallDialog");
        click("agentInstallDismiss");
        QTRY_VERIFY(item("operation-loader") && item("operation-loader")->isVisible());
        QVERIFY(!item("operation-download"));
        snapshot("agent-update-minimized", "mainBar");
        click("operation-loader");
        QTRY_VERIFY(item("agentInstallResult") && item("agentInstallResult")->isVisible());
        QCOMPARE(item("agentInstallResult")->property("text").toString(), "1.12.0");
        snapshot("agent-update-result", "agentInstallDialog");
        click("agentInstallDismiss");
        QTRY_VERIFY(!item("providerUpdate-codex")->isVisible());
        click("providerLimits");
        QTRY_VERIFY(item("usageUpgrade-codex") && !item("usageUpgrade-codex")->isVisible());
        QVERIFY(!item("usageUpdate-codex")->isVisible());
        click("usageClose");

        // После обновления сервер по-прежнему разрешает обслуживать копию.
        // На вкладке установки остаются переустановка и удаление.
        click("settings");
        click("section-agents");
        click("settingsAgentVersion-codex");
        QTRY_VERIFY(item("agentOperation-reinstall") && item("agentOperation-reinstall")->isEnabled());
        QVERIFY(item("agentOperation-uninstall")->isVisible());
        QVERIFY(!item("agentOperation-update"));
        snapshot("agent-installation-current", "agentInstallationPanel");
        QCOMPARE(fixture.started, 1);
        QCOMPARE(fixture.quota, 0);
    }

    /**
     * Клиент получает два статуса по HTTP. Установка и удаление пакета
     * диктовки не должны менять готовность модели встречи.
     */
    void speechOnline() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        SpeechFixture fixture;
        fixture.server.install();
        fixture.server.listen();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 1000);
        QTRY_VERIFY(item("card-0"));
        click("settings");
        click("section-speech");
        QTRY_VERIFY(item("speechModelsLink") && item("speechModelsLink")->isVisible());
        snapshot("speech-on-machine", "settingsSurface");
        click("speechModelsLink");
        QTRY_VERIFY(fixture.whisperReads && fixture.tinyReads);
        QTRY_VERIFY(item("speechInstalltinyasr") && item("speechInstalltinyasr")->isEnabled());
        scrollToSetting("speechInstalltinyasr");
        click("speechInstalltinyasr");
        QTRY_VERIFY(item("settings-confirm") && item("settings-confirm")->isVisible());
        QVERIFY(fixture.actions.isEmpty());
        snapshot("speech-confirmation", "settingsSurface");
        click("settings-confirm");
        QTRY_COMPARE(fixture.actions.size(), 1);
        const auto install = fixture.actions.first();
        QCOMPARE(install["driver"].toString(), "tinyasr");
        QCOMPARE(install["modelId"].toString(), "en-ru-uk");
        QVERIFY(!install.contains("cuda"));
        QTRY_VERIFY(item("speechStatustinyasr") && item("speechStatuswhisper"));
        QTRY_VERIFY(item("speechStatustinyasr")->property("value").toString().contains("en-ru-uk"));
        QTRY_VERIFY(item("speechStatuswhisper")->property("value").toString().contains("medium"));
        QTRY_VERIFY(item("speechRemovetinyasr") && item("speechRemovetinyasr")->isEnabled());
        scrollToSetting("speechRemovetinyasr");
        snapshot("speech-installed", "settingsSurface");
        click("speechRemovetinyasr");
        QTRY_VERIFY(item("settings-confirm") && item("settings-confirm")->isVisible());
        click("settings-confirm");
        QTRY_COMPARE(fixture.actions.size(), 2);
        QCOMPARE(fixture.actions.last()["driver"].toString(), "tinyasr");
        QVERIFY(!fixture.actions.last().contains("modelId"));
        QTRY_VERIFY(!item("speechRemovetinyasr")->isVisible());
        QTRY_VERIFY(item("speechInstalltinyasr")->isEnabled());
        QVERIFY(item("speechStatuswhisper")->property("value").toString().contains("medium"));
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    /**
     * Разные движки должны сохраниться после повторного открытия. На узком
     * экране проверяем тот же выбор после перехода к пакетам и обратно.
     */
    void speechDrivers() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        click("section-speech");
        QTRY_VERIFY(item("pref-engine") && item("pref-engine")->isVisible());
        choose("pref-engine", Qt::Key_End);
        QTRY_COMPARE(item("pref-engine")->property("value").toString(), "tinyasr");
        QTRY_VERIFY(!item("pref-model") || !item("pref-model")->isVisible());
        snapshot("speech-dictation", "settingsSurface");

        settingsTab(1);
        QTRY_VERIFY(item("pref-videoEngine") && item("pref-videoEngine")->isVisible());
        QCOMPARE(item("pref-videoEngine")->property("value").toString(), "whisper");
        choose("pref-videoLanguage", Qt::Key_Down);
        QTRY_COMPARE(item("pref-videoLanguage")->property("value").toString(), "ru");
        snapshot("speech-meeting", "settingsSurface");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        click("settings");
        click("section-speech");
        QTRY_VERIFY(item("pref-engine") && item("pref-engine")->isVisible());
        QCOMPARE(item("pref-engine")->property("value").toString(), "tinyasr");
        click("speechModelsLink");
        QTRY_VERIFY(item("speechStatustinyasr") && item("speechStatustinyasr")->isVisible());
        QVERIFY(item("speechStatuswhisper")->isVisible());
        snapshot("speech-models", "settingsSurface");

        window->resize(390, 844);
        QTRY_VERIFY(item("settingsTabs")->isVisible() || item("settingsTab-1")->isVisible());
        settingsTab(1);
        QTRY_VERIFY(item("pref-videoLanguage") && item("pref-videoLanguage")->isVisible());
        QCOMPARE(item("pref-videoEngine")->property("value").toString(), "whisper");
        QCOMPARE(item("pref-videoLanguage")->property("value").toString(), "ru");
        snapshot("speech-phone");
        settingsTab(0);
        QTRY_VERIFY(item("pref-engine") && item("pref-engine")->isVisible());
        QCOMPARE(item("pref-engine")->property("value").toString(), "tinyasr");
        snapshot("speech-phone-dictation");
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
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
        QTRY_VERIFY(item("settingsScroll") && item("settingsScroll")->height() > 0);

        const auto viewport = itemBounds("settingsScroll");
        const QList<QPair<QString, int>> sections = {
            {"appearance", 3}, {"sidebars", 2}, {"messages", 3}, {"editor", 2},
            {"alerts", 2}, {"shortcuts", 2},
            {"automation", 6}, {"integrations", 5}, {"tools", 3}, {"speech", 3}, {"plugins", 2},
            {"storage", 3}, {"system", 5}, {"connection", 3}, {"agents", 7}, {"about", 3}
        };
        for (const auto &[name, count] : sections) {
            click("section-" + name);
            QTRY_COMPARE(item("settingsHeader")->property("tabCount").toInt(), count);
            if (name == "sidebars") {
                QCOMPARE(item("customize-left")->property("text").toString(), "Left menu");
            }

            QList<QRectF> navigation;

            for (int i = 0; i < count; ++i) {
                if (i) {
                    settingsTab(i);
                }

                QTest::qWait(70);

                if (!i) {
                    navigation = settingsNavigation();
                    QVERIFY2(!navigation.isEmpty(), qPrintable(name));
                }

                QCOMPARE(settingsNavigation(), navigation);
                QCOMPARE(itemBounds("settingsScroll"), viewport);
                snapshot(QString("preferences-%1-%2").arg(name).arg(i), "settingsSurface");
            }
        }
        click("closeSettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    /**
     * На первой вкладке есть пояснения, на второй ещё одна строка, на
     * третьей только два переключателя. Сравниваем живую форму после кликов.
     */
    void settingsAlignment() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(window->property("ready").toBool());
        click("settings");
        click("tint-1");
        click("section-messages");
        QTRY_COMPARE(itemBounds("pref-preferred").right(), itemBounds("applySettings").right());

        const auto preview = itemBounds("settingsPreview");
        const auto top = itemBounds("pref-preferred");
        const auto next = itemBounds("pref-preferredMode");

        QVERIFY(!preview.isEmpty() && !top.isEmpty() && !next.isEmpty());
        snapshot("settings-new-chat", "settingsSurface");

        settingsTab(1);
        QTRY_COMPARE(itemBounds("pref-measure"), top);
        QCOMPARE(itemBounds("pref-size"), next);
        QCOMPARE(itemBounds("settingsPreview"), preview);
        snapshot("settings-messages", "settingsSurface");

        settingsTab(2);
        QTRY_COMPARE(itemBounds("pref-preview").right(), top.right());

        const auto toggle = itemBounds("pref-preview");

        QCOMPARE(toggle.center().y(), top.center().y());
        QCOMPARE(itemBounds("settingsPreview"), preview);
        snapshot("settings-chat-list", "settingsSurface");
        click("pref-preview");
        QTRY_VERIFY(item("pref-modelsInList") && !item("pref-modelsInList")->isEnabled());
        QTest::qWait(70);
        QCOMPARE(itemBounds("pref-preview"), toggle);
        click("pref-preview");

        window->resize(320, 440);
        QTRY_VERIFY(item("settingsTabs")->isVisible());
        QTRY_VERIFY(item("settingsPreviewToggle")
                    && !item("settingsPreviewToggle")->property("checked").toBool());

        const auto compact = itemBounds("settingsPreview");

        QVERIFY(itemBounds("settingsScroll").contains(itemBounds("pref-preview")));
        settingsTab(0);
        QTRY_VERIFY(!itemBounds("pref-preferred").isEmpty());
        QCOMPARE(itemBounds("settingsPreview"), compact);

        const auto mobile = itemBounds("pref-preferred");

        click("pref-preferred");
        QTRY_VERIFY(item("settingsModelPicker"));
        QTRY_VERIFY(window->contentItem()->boundingRect().contains(itemBounds("settingsModelPicker")));
        click("modelGroup-provider:Codex");
        snapshot("preferences-model-phone");
        click("closeModels");
        QTRY_VERIFY(!item("settingsModelPicker"));
        QCOMPARE(item("pref-preferred")->property("value").toString(), "");

        settingsTab(1);
        QTRY_COMPARE(itemBounds("pref-measure"), mobile);
        click("settingsPreviewToggle");
        QTRY_VERIFY(itemBounds("settingsPreview").height() > compact.height());

        const auto open = itemBounds("settingsPreview");

        settingsTab(2);
        QTRY_VERIFY(item("pref-preview"));
        QTRY_COMPARE(itemBounds("settingsPreview"), open);
        snapshot("settings-chat-small", "settingsSurface");

        window->resize(900, 700);
        QTRY_VERIFY(item("section-agents")->isVisible());
        click("section-agents");
        QTRY_COMPARE(itemBounds("settingsAgentOverview").right(), itemBounds("applySettings").right());
        QVERIFY(!item("settingsAgentChoice"));
        settingsTab(1);

        const auto position = itemBounds("settingsAgentPicker");
        QVERIFY(!position.isEmpty());
        const auto navigation = settingsNavigation();

        settingsTab(2);
        QTRY_VERIFY(item("pref-showAllModels") && item("pref-showAllModels")->isVisible());
        QTRY_COMPARE(itemBounds("settingsAgentPicker"), position);
        QCOMPARE(settingsNavigation(), navigation);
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
        // Область прокрутки занимает всю ширину переписки, а колонка реплик
        // остаётся 780 px по центру и совпадает с полем ввода.
        QTRY_COMPARE(item("thread")->width(), item("conversation")->width());
        QTRY_COMPARE(item("conversation")->property("measure").toInt(), 780);
        QCOMPARE(item("composer")->width(), 780);
        QCOMPARE(item("message-0")->width(), item("composer")->width());
        QCOMPARE(itemBounds("message-0").center().x(), itemBounds("composer").center().x());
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

        // Между доской и песочницами стоят чаты. Один шаг меняет ровно двух
        // соседей, а второй переносит доску за песочницы в том же предпросмотре.
        const auto row = [this](const char *name) {
            return itemBounds(name).center().y();
        };
        QTRY_VERIFY(row("rail-board") < row("rail-chats"));
        QTRY_VERIFY(row("rail-chats") < row("rail-sandboxes"));
        click("down-board");
        QTRY_VERIFY(row("rail-chats") < row("rail-board"));
        QTRY_VERIFY(row("rail-board") < row("rail-sandboxes"));
        click("down-board");
        QTRY_VERIFY(row("rail-sandboxes") < row("rail-board"));
        QTRY_VERIFY(item("rail-projects")->mapToScene({}).y() < item("rail-pipeline")->mapToScene({}).y());
        QTRY_VERIFY(item("rail-pipeline")->mapToScene({}).y() < item("rail-routes")->mapToScene({}).y());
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
        QTRY_VERIFY(row("rail-board") < row("rail-chats"));
        QTRY_VERIFY(row("rail-chats") < row("rail-sandboxes"));
        QTRY_COMPARE(item("conversation")->property("measure").toInt(), 780);
        QCOMPARE(item("composer")->width(), 780);
        QCOMPARE(item("thread")->width(), item("conversation")->width());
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

        const auto initialChat = window->property("chatId").toString();
        const auto draft = QStringLiteral("А если при отправке пропадёт сеть?");

        QVERIFY(!initialChat.isEmpty());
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
        QCOMPARE(window->property("chatId").toString(), initialChat);
        QTest::keyClick(window, Qt::Key_Back);
        QTRY_VERIFY(item("sidebar")->isVisible());
    }

    /**
     * Текстовая область лежит внутри ScrollView: прокрутка и вьюпорт принадлежат
     * контейнеру, а не самому полю, поэтому ищем его по типу предка.
     */
    QQuickItem *scrollOf(QQuickItem *field) {
        auto *node = field ? field->parentItem() : nullptr;

        while (node && !node->inherits("QQuickScrollView")) {
            node = node->parentItem();
        }
        return node;
    }

    /**
     * Прокрутку внутри ScrollView ведёт его Flickable. Находим его по свойству
     * contentY среди прямых детей контейнера, не полагаясь на внутренние имена.
     */
    QQuickItem *viewportOf(QQuickItem *area) {
        if (!area) {
            return nullptr;
        }

        for (auto *child : area->childItems()) {
            if (child->property("contentY").isValid()) {
                return child;
            }
        }
        return nullptr;
    }

    /**
     * Высота поля следует содержимому через раскладку, которая применяется
     * при следующем polish. Геометрия готова, когда высота совпала с собственной
     * предпочтительной, а текстовая область получила ровно запрошенные строки.
     */
    bool composerSettled() {
        auto *composer = item("composer");
        auto *area = scrollOf(item("input"));

        if (!composer || !area || !qFuzzyCompare(composer->height(), composer->implicitHeight())) {
            return false;
        }

        return composer->property("expanded").toBool()
            || qFuzzyCompare(area->height(), composer->property("textHeight").toReal());
    }

    /**
     * Три запуска с одним профилем проверяют оба положения кнопки.
     * В узком окне кнопка скрыта, поэтому высота временно становится автоматической.
     */
    void composerReopen() {
        QTest::failOnWarning(QRegularExpression(".*"));
        for (int step = 0; step < 3; ++step) {
            QQmlApplicationEngine engine;
            loadClient(engine, 0, "ru", true, true);
            window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
            QVERIFY(window && QTest::qWaitForWindowExposed(window));
            window->resize(1440, 900);
            QTRY_VERIFY(window->property("ready").toBool());
            QTRY_VERIFY(item("expandInput") && item("expandInput")->isVisible());

            auto *composer = item("composer");
            QCOMPARE(composer->property("expanded").toBool(), step == 1);
            if (step == 1) {
                window->resize(390, 844);
                QTRY_VERIFY(composer->property("small").toBool());
                QVERIFY(!composer->property("expanded").toBool());
                window->resize(1440, 900);
                QTRY_VERIFY(item("expandInput")->isVisible());
                QVERIFY(composer->property("expanded").toBool());
            }

            if (step < 2) {
                click("expandInput");
                QTRY_COMPARE(composer->property("expanded").toBool(), step == 0);
            }
            QVERIFY(window->close());
        }
    }

    /**
     * Поле ввода растёт по числу строк от одной до трёх, дальше текст прокручивается.
     * Проверяем геометрию на пяти размерах окна и при масштабе 150 % с крупным шрифтом,
     * прокрутку за курсором, разворачивание, смену разговора, вложения и неподвижность
     * панели кнопок и читаемой ленты.
     */
    void composerAutoHeight() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("expandInput") && item("expandInput")->isVisible());

        const auto settle = [this] {
            const bool ok = QTest::qWaitFor([this] {
                return composerSettled();
            }, 3000);
            if (!ok) {
                auto *c = item("composer");
                auto *a = scrollOf(item("input"));
                qInfo("не разложено: поле %f implicit %f область %f текст %f expanded %d",
                    c ? c->height() : -1.0, c ? c->property("implicitHeight").toReal() : -1.0,
                    a ? a->height() : -1.0,
                    c ? c->property("textHeight").toReal() : -1.0,
                    c ? int(c->property("expanded").toBool()) : -1);
            }
            return ok;
        };
        const auto height = [this] {
            return item("composer")->height();
        };
        const auto lines = [this] {
            return item("input")->property("lineCount").toInt();
        };
        // Число строк ждём явно: так отсечяем устаревшую геометрию до раскладки.
        const auto type = [this, &lines, &settle](const QString &value, int expected) {
            item("input")->setProperty("text", value);
            QTRY_COMPARE(lines(), expected);
            QVERIFY(settle());
        };
        const auto sendBottom = [this] {
            return itemBounds("send").bottom();
        };

        QString ten;
        QString hundred;

        for (int i = 1; i <= 100; ++i) {
            const auto row = QStringLiteral("Строка %1").arg(i);
            if (i <= 10) {
                ten += row + (i < 10 ? "\n" : "");
            }
            hundred += row + (i < 100 ? "\n" : "");
        }

        // 1–5. Пустое поле равно одной строке, две и три растут, четыре и сто — нет.
        type("", 1);
        const qreal empty = height();
        const qreal bottom = sendBottom();
        snapshot("composer-empty");
        type("Одна строка текста", 1);
        const qreal one = height();
        QCOMPARE(one, empty);
        QVERIFY(item("input")->height() <= scrollOf(item("input"))->height() + 0.5);
        snapshot("composer-one");
        type("Первая строка\nВторая строка", 2);
        const qreal two = height();
        QVERIFY(two > one);
        snapshot("composer-two");
        type("Первая строка\nВторая строка\nТретья строка", 3);
        const qreal three = height();
        QVERIFY(three > two);
        QVERIFY(qAbs((three - two) - (two - one)) < 1);
        QVERIFY(item("input")->height() <= scrollOf(item("input"))->height() + 0.5);
        snapshot("composer-three");
        type("Первая строка\nВторая строка\nТретья строка\nЧетвёртая строка", 4);
        QCOMPARE(height(), three);
        type(hundred, 100);
        QCOMPARE(height(), three);
        QCOMPARE(sendBottom(), bottom);
        type(ten, 10);
        QCOMPARE(height(), three);
        const qreal tenHeight = height();
        qInfo("1440x900: одна %lld, две %lld, три %lld, десять %lld",
            qRound64(one), qRound64(two), qRound64(three), qRound64(tenHeight));
        snapshot("composer-ten");

        // 6. При переполнении текст прокручивается за курсором, после очистки — к началу.
        auto *area = scrollOf(item("input"));
        auto *view = viewportOf(area);
        QVERIFY(area && view);
        QVERIFY(item("input")->height() > area->height());
        type(hundred, 100);
        QCOMPARE(view->property("contentY").toReal(), 0.);
        item("input")->setProperty("cursorPosition", item("input")->property("length"));
        QTRY_VERIFY(view->property("contentY").toReal() > 0);
        // Колесо и стрелки прокручивают текст внутри поля.
        type("", 1);
        type(hundred, 100);
        QCOMPARE(view->property("contentY").toReal(), 0.);
        const auto fieldPoint = area->mapToScene(QPointF(area->width() / 2,
            area->height() / 2)).toPoint();
        QTest::wheelEvent(window, QPointF(fieldPoint), QPoint(0, -120), QPoint(), Qt::NoModifier);
        QTRY_VERIFY(view->property("contentY").toReal() > 0);
        type("", 1);
        type(hundred, 100);
        activate(window);
        item("input")->forceActiveFocus();
        QTRY_VERIFY(item("input")->hasActiveFocus());
        item("input")->setProperty("cursorPosition", item("input")->property("length"));
        QTRY_VERIFY(view->property("contentY").toReal() > 0);
        const qreal endY = view->property("contentY").toReal();
        for (int i = 0; i < 6; ++i) {
            QTest::keyClick(window, Qt::Key_Up);
        }
        QTRY_VERIFY(view->property("contentY").toReal() < endY);
        const qreal upY = view->property("contentY").toReal();
        for (int i = 0; i < 6; ++i) {
            QTest::keyClick(window, Qt::Key_Down);
        }
        QTRY_VERIFY(view->property("contentY").toReal() > upY);
        // 7. Удаление текста сразу возвращает исходную высоту.
        type("", 1);
        QCOMPARE(height(), empty);
        QTRY_COMPARE(view->property("contentY").toReal(), 0.);
        snapshot("composer-cleared");

        // 8–9. Длинная строка без ручных переносов переносится по ширине окна.
        QStringList words;
        for (int i = 0; i < 25; ++i) {
            words << "слово";
        }
        const auto plain = words.join(' ');
        type(plain, 2);
        QCOMPARE(height(), two);
        // В узком окне поле компактнее (меньше отступы), поэтому три строки
        // сравниваем с высотой, измеренной в этом же режиме.
        window->resize(900, 650);
        QTRY_VERIFY(lines() >= 3);
        QVERIFY(settle());
        const qreal narrowFull = height();
        type("Первая строка\nВторая строка\nТретья строка", 3);
        QCOMPARE(height(), narrowFull);
        window->resize(1440, 900);
        type(plain, 2);
        QCOMPARE(height(), two);

        // 10. Развёрнутое поле отдаёт тексту лишнюю высоту, сворачивание возвращает строки.
        click("expandInput");
        QTRY_VERIFY(item("composer")->property("expanded").toBool());
        QVERIFY(settle());
        QVERIFY(height() > three);
        QVERIFY(area->height() > item("composer")->property("textHeight").toReal());
        QCOMPARE(sendBottom(), bottom);
        snapshot("composer-expanded");
        click("expandInput");
        QTRY_VERIFY(!item("composer")->property("expanded").toBool());
        QVERIFY(settle());
        QCOMPARE(height(), two);

        // 11. Черновик другого разговора восстанавливает свою высоту.
        type("Первая строка\nВторая строка\nТретья строка", 3);
        const auto firstChat = window->property("chatId");
        click("card-1");
        QTRY_VERIFY(window->property("chatId") != firstChat);
        QTRY_COMPARE(lines(), 1);
        QVERIFY(settle());
        QCOMPARE(height(), empty);
        click("card-0");
        QTRY_COMPARE(window->property("chatId"), firstChat);
        QTRY_COMPARE(lines(), 3);
        QVERIFY(settle());
        QCOMPARE(height(), three);

        // 12. Вложение добавляет свою строку, не отнимая три строки текста.
        QTemporaryDir folder;
        QVERIFY(folder.isValid());
        const auto document = folder.filePath("notes.txt");
        const auto attached = [this] {
            return item("composer")->property("draft").toMap().value("files").toList().size();
        };
        QFile note(document);
        QVERIFY(note.open(QIODevice::WriteOnly));
        note.write("draft");
        note.close();
        auto *desk = item("composer")->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *drafts = desk->property("drafts").value<QObject *>();
        QVERIFY(drafts);
        const auto chatId = desk->property("chatId").toString();
        QVERIFY(QMetaObject::invokeMethod(drafts, "attach", Q_ARG(QVariant, chatId),
            Q_ARG(QVariant, QVariantList{QUrl::fromLocalFile(document).toString()})));
        QTRY_COMPARE(attached(), 1);
        QTRY_VERIFY(height() > three);
        QVERIFY(settle());
        QCOMPARE(area->height(), item("composer")->property("textHeight").toReal());
        QCOMPARE(lines(), 3);
        snapshot("composer-attachment");
        QVERIFY(QMetaObject::invokeMethod(drafts, "detach", Q_ARG(QVariant, chatId), Q_ARG(QVariant, 0)));
        QTRY_COMPARE(attached(), 0);
        QTRY_COMPARE(height(), three);
        QVERIFY(settle());
        QCOMPARE(height(), three);

        // 14. Читаемая лента не прыгает в конец, пока поле меняет высоту; в конце — держит конец.
        auto *thread = item("thread");
        QVERIFY(thread && thread->property("count").toInt() > 0);
        type("", 1);
        thread->setProperty("follow", false);
        thread->setProperty("contentY", thread->property("originY"));
        QTest::qWait(60);
        const qreal reading = thread->property("contentY").toReal();
        type(ten, 10);
        QCOMPARE(height(), three);
        QCOMPARE(thread->property("contentY").toReal(), reading);
        thread->setProperty("follow", true);
        type("", 1);
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        type(ten, 10);
        QTRY_VERIFY(thread->property("atYEnd").toBool());

        // 13. На каждом размере окна лестница высот та же, панель кнопок внутри окна.
        const QList<QSize> sizes = {QSize(1440, 900), QSize(900, 650), QSize(630, 600),
            QSize(390, 844), QSize(320, 568)};
        for (const auto &size : sizes) {
            window->resize(size);
            QTRY_COMPARE(window->width(), size.width());
            type("", 1);
            const qreal base = height();
            QVERIFY(sendBottom() <= size.height());
            type("Первая строка\nВторая строка", 2);
            QVERIFY(height() > base);
            type("Первая строка\nВторая строка\nТретья строка", 3);
            const qreal full = height();
            QVERIFY(full > base);
            type("Первая строка\nВторая строка\nТретья строка\nЧетвёртая строка", 4);
            QCOMPARE(height(), full);
            type(hundred, 100);
            QCOMPARE(height(), full);
            QVERIFY(sendBottom() <= size.height());
            if (size.width() == 390) {
                type("Первая строка\nВторая строка\nТретья строка", 3);
                snapshot("composer-phone");
            }
            qInfo("%dx%d: одна %lld, три %lld", size.width(), size.height(),
                qRound64(base), qRound64(full));
        }

        // Масштаб 150 % и крупный шрифт переписки: строки выше, правило то же.
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences",
            QStringLiteral(R"({"theme":1,"scale":150,"density":2,"size":18})"));
        prefs.sync();
        QQmlApplicationEngine scaled;
        loadClient(scaled, 0, "en", true, true);
        window = qobject_cast<QQuickWindow *>(scaled.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1560, 1020);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_COMPARE(item("input")->property("font").value<QFont>().pixelSize(), 18);
        type("", 1);
        const qreal scaledOne = height();
        type("Первая строка\nВторая строка", 2);
        const qreal scaledTwo = height();
        QVERIFY(scaledTwo > scaledOne);
        QVERIFY((scaledTwo - scaledOne) > (two - one));
        type("Первая строка\nВторая строка\nТретья строка", 3);
        const qreal scaledThree = height();
        QVERIFY(scaledThree > scaledTwo);
        type("Первая строка\nВторая строка\nТретья строка\nЧетвёртая строка", 4);
        QCOMPARE(height(), scaledThree);
        qInfo("150%%, шрифт 18: одна %lld, три %lld", qRound64(scaledOne), qRound64(scaledThree));
        snapshot("composer-scaled");
    }

    /**
     * Координаты всплывающей панели учитывают масштаб интерфейса и смену окна.
     * Клик по соседней кнопке открывает её сразу, не требуя закрыть первую панель.
     */
    void scaledChatControls() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"theme":1,"scale":150,"density":2})"));
        prefs.sync();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1560, 1020);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("tuning")->isVisible());
        const auto inside = [this] {
            auto *panel = item("chatControls");
            if (!panel || !panel->isVisible()) {
                return false;
            }
            const auto rect = panel->mapRectToScene(panel->boundingRect());
            return window->contentItem()->boundingRect().contains(rect);
        };
        click("options");
        QTRY_VERIFY(inside());
        snapshot("models-light", "chatControls");
        click("tuning");
        QTRY_VERIFY(inside());
        QTRY_VERIFY(item("speed-fast")->isVisible());
        snapshot("response-light", "chatControls");
        click("permissions");
        QTRY_VERIFY(inside());
        QTRY_VERIFY(item("chatMode-read")->isVisible());
        snapshot("access-light", "chatControls");
        window->resize(480, 852);
        QTRY_COMPARE(window->width(), 480);
        QTRY_VERIFY(inside());
        snapshot("access-light-phone");
        click("cancelAccess");
        click("options");
        QTRY_VERIFY(inside());
        click("modelSearch");
        item("modelSearch")->setProperty("text", "no-such-model");
        QTRY_COMPARE(item("modelResults")->property("count").toInt(), 0);
        click("modelRetry");
        QTRY_COMPARE(item("modelSearch")->property("text").toString(), "");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    /**
     * Пока каталог исполнителей пуст, можно вводить текст и отменять отправку.
     * На узком экране доступен возврат, при готовности модели текст остаётся в поле.
     */
    void modelStartup() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk);
        QVERIFY(QMetaObject::invokeMethod(desk, "backToList"));
        QTRY_VERIFY(item("emptyNewChat")->isVisible());
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initial = catalog->property("models");
        QVERIFY(catalog->setProperty("models", QVariantList{}));
        QVERIFY(catalog->setProperty("fetching", true));

        click("emptyNewChat");
        QVERIFY(!item("emptyNewChat")->isVisible());
        QVERIFY(item("input")->isVisible() && item("newChat")->isEnabled());
        QTRY_VERIFY(item("input")->hasActiveFocus());
        QVERIFY(item("input")->setProperty("text", "Проверь, почему упали тесты."));
        click("send");
        QVERIFY(item("composer")->property("queued").toBool());
        click("send");
        QVERIFY(!item("composer")->property("queued").toBool());
        QVERIFY(window->property("chatId").toString().isEmpty());
        QVERIFY(window->property("failure").toString().isEmpty());
        snapshot("models-loading");
        window->resize(390, 750);
        QTRY_VERIFY(!item("sidebar")->isVisible());
        QVERIFY(item("input")->isVisible());
        click("send");
        QVERIFY(item("composer")->property("queued").toBool());
        QVERIFY(item("input")->setProperty("text", "Уточнённая задача"));
        QVERIFY(!item("composer")->property("queued").toBool());
        click("backDraft");
        QTRY_VERIFY(item("sidebar")->isVisible());
        click("newChat");
        QTRY_COMPARE(item("input")->property("text").toString(), "Уточнённая задача");
        snapshot("models-loading-phone");

        QVERIFY(catalog->setProperty("models", initial));
        QVERIFY(catalog->setProperty("fetching", false));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(window->property("selected").toMap().value("model").toString().contains("GPT-5.3"));
        QCOMPARE(item("input")->property("text").toString(), "Уточнённая задача");
        QCOMPARE(item("thread")->property("count").toInt(), 0);
        snapshot("models-loaded");
    }

    /**
     * Пока нет каталога, Enter запоминает одно нажатие. Первое подтверждение
     * открывает пустой чат, и только тогда сообщение попадает в его историю.
     */
    void modelStartupSubmit() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initial = catalog->property("models");
        QVERIFY(catalog->setProperty("models", QVariantList{}));
        QVERIFY(catalog->setProperty("fetching", true));
        click("newChat");
        QTRY_VERIFY(item("input")->hasActiveFocus());
        QVERIFY(item("input")->setProperty("text", "Одна реплика"));
        QTest::keyClick(window, Qt::Key_Return);
        QVERIFY(item("composer")->property("queued").toBool());
        QTest::keyClick(window, Qt::Key_Return);
        QTest::keyClick(window, Qt::Key_N, Qt::ControlModifier);
        QVERIFY(item("composer")->property("queued").toBool());
        QCOMPARE(item("thread")->property("count").toInt(), 0);
        QVERIFY(catalog->setProperty("models", initial));
        QVERIFY(catalog->setProperty("fetching", false));
        QTRY_COMPARE(item("thread")->property("count").toInt(), 1);
        QTRY_VERIFY(item("input")->property("text").toString().isEmpty());
        QCOMPARE(item("message-0")->property("text").toString(), "Одна реплика");
        QVERIFY(window->property("failure").toString().isEmpty());
    }

    /**
     * Большой каталог задаётся только для окна теста. Проверяем сохранённые пары,
     * одинаковые имена, длинные списки и переход к одному исполнителю.
     */
    void modelCatalog() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("chatModels/index", QStringLiteral(R"({"0":{
            "favorites":["Codex/GPT-5.3","Claude/Opus","DeepSeek/Pro"],
            "recent":["Kimi/K3","Claude/Sonnet","Qwen/Max"]}})"));
        prefs.sync();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("tuning")->isVisible());
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initial = catalog->property("models").value<QJSValue>().toVariant().toList();
        QVERIFY(!initial.isEmpty());
        auto base = initial.first().toMap();
        base["efforts"] = QStringList{"low", "medium", "high", "xhigh", "max", "persistent"};
        base["chatSpeedModes"] = QStringList{"standard", "fast", "ultrafast"};
        QVariantList models;
        const auto add = [&](const char *provider, const char *id, const char *name) {
            auto entry = base;
            entry["provider"] = provider;
            entry["id"] = id;
            entry["name"] = name;
            models.append(entry);
        };
        add("Codex", "GPT-5.3", "GPT-5.3");
        add("Codex", "Mini", "GPT Mini");
        add("Codex", "Core", "GPT Core");
        const auto one = models;
        add("Claude", "Opus", "Opus");
        add("Claude", "Sonnet", "Sonnet");
        add("DeepSeek", "Pro", "DeepSeek Pro");
        add("DeepSeek", "Flash", "Flash");
        add("Kimi", "K3", "Kimi K3");
        add("Kimi", "Mini", "Kimi Mini");
        add("GLM", "Flash", "Flash");
        add("GLM", "Plus", "GLM Plus");
        add("Qwen", "Max", "Qwen Max");
        add("Qwen", "Plus", "Qwen Plus");
        QVERIFY(catalog->setProperty("models", models));
        item("input")->setProperty("text", "Проверь, почему упали тесты.");
        click("options");
        QTRY_COMPARE(item("modelResults")->property("count").toInt(), 6);
        snapshot("models-quick", "chatControls");
        window->resize(390, 750);
        snapshot("models-quick-phone");
        QVERIFY(item("chatControls")->mapToScene(QPointF()).y() + item("chatControls")->height()
            < item("composer")->mapToScene(QPointF()).y());
        window->resize(1360, 860);
        item("modelSearch")->setProperty("text", "Flash");
        QTRY_COMPARE(item("modelResults")->property("count").toInt(), 2);
        click("starModel-GLM/Flash");
        snapshot("models-duplicate", "chatControls");
        click("closeModels");
        click("options");
        QTRY_VERIFY(item("pickModel-GLM/Flash"));
        QVERIFY(!item("pickModel-DeepSeek/Flash"));
        click("options");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        click("tuning");
        click("moreEfforts");
        QTRY_VERIFY(item("effort-persistent")->isVisible());
        snapshot("response-levels", "chatControls");
        click("closeResponse");
        QVERIFY(catalog->setProperty("models", one));
        click("options");
        QTRY_COMPARE(item("modelResults")->property("count").toInt(), 3);
        snapshot("models-single", "chatControls");
        click("pickModel-Codex/Mini");
        QVERIFY(!item("modelMemory")->isVisible());
        QVERIFY(!item("confirmAccess")->isEnabled());
        click("cancelAccess");
        QCOMPARE(window->property("selected").toMap().value("model").toString(), "GPT-5.3");
    }

    /**
     * Все настройки открываем из поля ввода. Проверяем настоящую запись и отмену
     * в демо, перенос параметров, выбор прав с возвратом и клавиатуру на узком экране.
     */
    void chatControls() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("tuning") && item("tuning")->isVisible());
        auto *input = item("input");
        QVERIFY(input);
        input->setProperty("text", "Проверь, почему упали тесты.");
        const auto selected = [this](const char *name) {
            return window->property("selected").toMap().value(name).toString();
        };
        const auto opened = [this] {
            return window->property("dialogOpen").toBool();
        };

        click("tuning");
        QTRY_VERIFY(opened());
        snapshot("response", "chatControls");
        click("effort-medium");
        click("speed-fast");
        QTRY_COMPARE(selected("effort"), "medium");
        QTRY_COMPARE(selected("speed"), "fast");
        QVERIFY(opened());
        snapshot("response-saved", "chatControls");
        click("undoResponse");
        QTRY_COMPARE(selected("speed"), "standard");
        QCOMPARE(selected("effort"), "medium");
        click("undoResponse");
        QTRY_COMPARE(selected("effort"), "high");
        click("closeResponse");

        click("permissions");
        QTRY_VERIFY(item("confirmAccess") && !item("confirmAccess")->isEnabled());
        click("chatMode-auto");
        QCOMPARE(selected("mode"), "read");
        snapshot("access", "chatControls");
        click("confirmAccess");
        QTRY_COMPARE(selected("mode"), "auto");
        QTRY_VERIFY(!opened());
        click("permissions");
        click("chatMode-read");
        click("confirmAccess");
        QTRY_COMPARE(selected("mode"), "read");

        click("options");
        QTRY_VERIFY(item("modelSearch"));
        snapshot("models", "chatControls");
        click("starModel-Codex/GPT-5.3");
        click("modelGroup-provider:Qwen");
        item("modelSearch")->setProperty("text", "sonnet");
        QTRY_COMPARE(item("modelResults")->property("count").toInt(), 1);
        snapshot("models-search", "chatControls");
        click("pickModel-Claude/Sonnet 4.6");
        QTRY_VERIFY(item("modelMemory")->isVisible());
        QVERIFY(!item("confirmAccess")->isEnabled());
        click("chatMode-auto");
        snapshot("models-confirm", "chatControls");
        click("backToModels");
        QCOMPARE(item("modelSearch")->property("text").toString(), "sonnet");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_COMPARE(item("modelSearch")->property("text").toString(), "");
        click("closeModels");
        QCOMPARE(selected("model"), "GPT-5.3");
        QCOMPARE(selected("mode"), "read");

        window->resize(320, 568);
        click("options");
        QTRY_VERIFY(item("starModel-Codex/GPT-5.3"));
        click("modelGroup-all");
        snapshot("models-phone");
        click("modelSearch");
        item("modelSearch")->setProperty("text", "claude");
        QTest::keyClick(window, Qt::Key_Down);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(item("modelMemory")->isVisible());
        snapshot("models-confirm-phone");
        click("cancelAccess");
        click("tuning");
        snapshot("response-phone");
        click("closeResponse");
        click("permissions");
        snapshot("access-phone");
        click("cancelAccess");
        QCOMPARE(input->property("text").toString(), "Проверь, почему упали тесты.");
        QCOMPARE(selected("model"), "GPT-5.3");

        window->resize(1360, 860);
        QTest::qWait(80);

        click("tuning");
        click("speed-fast");
        QTRY_COMPARE(selected("speed"), "fast");
        click("closeResponse");

        // У обеих целевых моделей остаётся только «Авто». Смена исполнителя
        // по-прежнему требует согласия на сброс памяти, смена модели внутри Codex — нет.
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        auto models = catalog->property("models").value<QJSValue>().toVariant().toList();
        for (auto &entry : models) {
            auto model = entry.toMap();
            if (model.value("id") == "Mini" || model.value("id") == "Sonnet 4.6") {
                model["modes"] = QVariantList{
                    QVariantMap{{"id", "auto"}, {"label", "auto"}},
                    QVariantMap{{"id", "full"}, {"requiresExplicitSelection", true}}
                };
                entry = model;
            }
        }
        QVERIFY(catalog->setProperty("models", models));

        click("options");
        click("modelGroup-provider:Claude");
        click("pickModel-Claude/Sonnet 4.6");
        QTRY_VERIFY(item("modelReplyReset")->isVisible());
        QVERIFY(item("modelMemory")->isVisible());
        QVERIFY(item("confirmAccess")->isEnabled());
        QCOMPARE(item("modelReplyReset")->property("text").toString(),
                 QStringLiteral("Скорость изменится на «Обычная»."));
        click("backToModels");
        click("modelGroup-provider:Codex");
        click("pickModel-Codex/Mini");
        QTRY_COMPARE(selected("model"), "Mini");
        QCOMPARE(selected("mode"), "auto");
        QCOMPARE(selected("effort"), "high");
        QCOMPARE(selected("speed"), "fast");
        QTRY_VERIFY(!opened());

        click("options");
        click("modelGroup-provider:Claude");
        click("pickModel-Claude/Sonnet 4.6");
        click("confirmAccess");
        QTRY_COMPARE(selected("model"), "Sonnet 4.6");
        QCOMPARE(selected("mode"), "auto");
        QCOMPARE(selected("effort"), "high");
        QCOMPARE(selected("speed"), "standard");
        QTRY_VERIFY(!opened());

        // Возвращаем общему демочату исходную модель перед следующим сценарием.
        click("options");
        click("modelGroup-provider:Codex");
        click("pickModel-Codex/GPT-5.3");
        click("chatMode-read");
        click("confirmAccess");
        QTRY_COMPARE(selected("model"), "GPT-5.3");
        QTRY_VERIFY(!opened());
    }

    /**
     * Оба входа в переименование оставляют ленту доступной. Проверяем
     * выделение текста, отмену, смену чата и подтверждение в узкой шапке.
     */
    void inlineChatTitle() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());

        auto *field = item("chatTitle");
        auto *label = item("rename");
        QVERIFY(field && label && label->isVisible() && !field->isVisible());
        const auto chat = window->property("chatId");
        const auto original = window->property("selected").toMap().value("title").toString();
        QVERIFY(!original.isEmpty());
        const auto initialLeft = itemBounds("rename").left();

        click("focusMode");
        QTRY_VERIFY(itemBounds("rename").left() < initialLeft);
        const auto position = itemBounds("rename").center();
        click("rename");
        QTRY_VERIFY(field->isVisible() && field->hasActiveFocus());
        QTRY_VERIFY(itemBounds("chatTitle").contains(position));
        QVERIFY(!window->property("dialogOpen").toBool());
        QVERIFY(!label->isVisible());
        QCOMPARE(field->property("selectedText").toString(), original);
        QTest::keyClick(window, Qt::Key_A);
        QCOMPARE(field->property("text").toString(), "a");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(label->isVisible() && !field->isVisible());
        QCOMPARE(label->property("text").toString(), original);
        QVERIFY(window->property("focusMode").toBool());
        click("focusMode");
        QTRY_VERIFY(item("sidebar")->isVisible());

        click("rename");
        field->setProperty("text", QStringLiteral("План выпуска"));
        snapshot("rename-desktop");
        click("card-1");
        QTRY_VERIFY(window->property("chatId") != chat && window->property("ready").toBool());
        QVERIFY(!field->isVisible());
        click("card-0");
        QTRY_COMPARE(window->property("chatId"), chat);
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(label->property("text").toString(), original);

        window->resize(320, 568);
        QTRY_VERIFY(item("back")->isVisible());
        click("actions");
        click("menu-rename");
        QTRY_VERIFY(field->isVisible() && field->hasActiveFocus());
        QCOMPARE(field->property("selectedText").toString(), original);
        QTRY_VERIFY(itemBounds("chatTitle").width() > window->width() / 2);
        QVERIFY(itemBounds("back").right() <= itemBounds("chatTitle").left());
        QVERIFY(itemBounds("chatTitle").right() <= itemBounds("chatTitle-apply").left());
        QVERIFY(itemBounds("chatTitle-apply").right() <= window->width());
        field->setProperty("text", QStringLiteral("  План выпуска  "));
        snapshot("rename-phone");
        click("chatTitle-apply");
        QTRY_COMPARE(label->property("text").toString(), QStringLiteral("План выпуска"));
        QVERIFY(label->isVisible() && !field->isVisible());
        QVERIFY(item("find")->isVisible() && item("actions")->isVisible());

        click("rename");
        QTest::keyClick(window, Qt::Key_Backspace);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(label->property("text").toString(), QStringLiteral("Новый чат"));
        click("rename");
        QVERIFY(field->property("text").toString().isEmpty());
        field->setProperty("text", original);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(label->property("text").toString(), original);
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
        // Непрочитанные строки — жирный заголовок, как в chatRows. Число берём из
        // текущего демо-состояния: автопрочтение открытого чата в предыдущих
        // сценариях снимает отметки, а хранилище демо живёт до конца процесса.
        // Базовый вес заголовка задаёт тема, поэтому сравниваем строки между собой:
        // непрочитанный заголовок тяжелее самого лёгкого в текущем списке.
        const auto titleWeights = [&]() {
            QList<int> weights;
            for (int i = 0; i < list->property("count").toInt(); ++i) {
                auto *title = item("chatTitle-" + QString::number(i));
                if (title) {
                    weights << title->property("font").value<QFont>().weight();
                }
            }
            return weights;
        };
        const auto lightestTitle = [&]() {
            const QList<int> weights = titleWeights();
            return *std::min_element(weights.cbegin(), weights.cend());
        };
        const auto heaviestTitle = [&]() {
            const QList<int> weights = titleWeights();
            return *std::max_element(weights.cbegin(), weights.cend());
        };
        const int lightest = lightestTitle();
        const int heavy = heaviestTitle();
        const auto unreadTitles = [&]() {
            const QList<int> weights = titleWeights();
            return int(std::count_if(weights.cbegin(), weights.cend(), [&](int weight) {
                return weight == heavy;
            }));
        };
        const int unread = unreadTitles();
        QVERIFY2(unread > 0 && unread < 8 && lightest != heavy,
            qPrintable(QStringLiteral("непрочитанных: %1").arg(unread)));
        click("notifications");
        QTRY_VERIFY(!itemBounds("notificationsStatus").isEmpty());
        click("notificationsClose");
        click("filter");
        choose("chatStatusFilter", Qt::Key_Down);
        QTRY_COMPARE(list->property("count").toInt(), unread);
        // Старые делегаты исчезают не сразу после сменки модели: ждём новые.
        QTRY_COMPARE(unreadTitles(), unread);
        choose("chatStatusFilter", Qt::Key_Up);
        click("filter");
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
        QCOMPARE(window->title(), QStringLiteral("GrigDesk"));
        QCOMPARE(item("clientVersion")->property("text").toString(),
                 QStringLiteral("GrigDesk  ") + QCoreApplication::applicationVersion());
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
        click("modelGroup-provider:Claude");
        click("pickModel-Claude/Sonnet 4.6");
        click("chatMode-read");
        click("confirmAccess");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(thread->property("count").toInt(), 5);
        QTRY_COMPARE(window->property("selected").toMap().value("model").toString(), "Sonnet 4.6");
        QTRY_VERIFY(item("chatProvider-0") && item("chatProvider-0")->property("provider") == "Claude");
        QTRY_VERIFY(!itemBounds("context").isEmpty());
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, itemBounds("context").center().toPoint());
        QTRY_VERIFY(!itemBounds("contextDetails").isEmpty());
        snapshot("context", "contextDetails");
        click("contextClose");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        item("input")->setProperty("text", "Проверка черновика");
        // Порядок демо-списка зависит от чатов, созданных более ранними
        // сценариями (новый чат без формы): строку «Индекс для каталога» ищем по заголовку.
        int indexed = -1;
        for (int i = 0; i < list->property("count").toInt(); ++i) {
            auto *title = item("chatTitle-" + QString::number(i));
            if (title && title->property("text").toString() == "Индекс для каталога") {
                indexed = i;
            }
        }
        QVERIFY2(indexed >= 0, "демо-чат «Индекс для каталога» не найден в списке");
        click("card-" + QString::number(indexed));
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
        QTRY_VERIFY(item("more")->isVisible());
        QTRY_COMPARE(list->property("count").toInt(), 8);
        QVERIFY(QMetaObject::invokeMethod(list, "forceLayout"));
        QVERIFY(QMetaObject::invokeMethod(list, "positionViewAtEnd"));
        // Вторая страница демо-каталога добавляет остаток списка: его размер зависит
        // от чатов, созданных более ранними сценариями, поэтому ждём роста, а не числа.
        const int firstPage = list->property("count").toInt();
        click("more");
        QTRY_VERIFY(list->property("count").toInt() > firstPage);
        QVERIFY(QMetaObject::invokeMethod(list, "positionViewAtBeginning"));
        thread->setProperty("contentY", thread->property("originY"));
        QTest::qWait(50);
        // Ранние строки читаются колесом вверх у начала ленты, без кнопки.
        QVERIFY(!item("older"));
        const auto center = itemBounds("thread").center();
        for (int step = 0; step < 6; ++step) {
            QTest::wheelEvent(window, center, QPoint(0, 120), QPoint(), Qt::NoModifier);
            QTest::qWait(20);
        }
        QTRY_COMPARE(thread->property("count").toInt(), 8);

        window->resize(390, 844);
        QTRY_VERIFY(!item("sidebar")->isVisible());
        QVERIFY(item("conversation")->isVisible());
        click("back");
        QTRY_VERIFY(item("sidebar")->isVisible());
        QCOMPARE(thread->property("count").toInt(), 0);
        snapshot("phone-list");
        auto *phoneSearch = item("searchChats");
        QVERIFY(phoneSearch);
        const auto initialText = phoneSearch->property("text").toString();
        phoneSearch->setProperty("text", QString(120, QChar('X')));
        auto *state = item("chatListState");
        QVERIFY(state);
        QTRY_VERIFY(!state->property("busy").toBool());
        QVERIFY(itemBounds("searchChats").right() <= itemBounds("newChat").left());
        snapshot("search-390-ru", "sidebar");
        phoneSearch->setProperty("text", initialText);
        QTRY_COMPARE(list->property("count").toInt(), 8);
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
        QTRY_VERIFY(!state->property("busy").toBool());
        QCOMPARE(list->property("count").toInt(), 0);
        filter->setProperty("text", "план");
        filter->setProperty("text", "планшете");
        QTRY_COMPARE(list->property("count").toInt(), 1);
        QTRY_VERIFY(item("chatTitle-0"));
        QTRY_VERIFY(item("chatTitle-0")->property("marked").toString().contains("<b>планшете</b>"));
        snapshot("search-list", "sidebar");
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
        QTRY_VERIFY(!itemBounds("searchChats").isEmpty());
        const auto savedQuery = filter->property("text").toString();
        filter->setProperty("text", QString(120, QChar('W')));
        QTRY_VERIFY(!state->property("busy").toBool());
        QVERIFY(itemBounds("searchChats").right() <= itemBounds("newChat").left());
        snapshot("search-320-en", "sidebar");
        filter->setProperty("text", savedQuery);
        QTRY_COMPARE(list->property("count").toInt(), 1);

        window->resize(1360, 860);
        QTest::qWait(80);
        const auto opened = window->property("chatId");
        click("newChat");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(window->property("chatId") != opened);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_COMPARE(list->property("count").toInt(), 8);
        QTRY_COMPARE(thread->property("count").toInt(), 0);
        auto *input = item("input");
        input->setProperty("text", "Hello");
        click("send");
        QTRY_COMPARE(thread->property("count").toInt(), 1);
        QCOMPARE(input->property("text").toString(), "");
        click("rename");
        QTRY_VERIFY(item("chatTitle")->hasActiveFocus());
        item("chatTitle")->setProperty("text", "Renamed");
        QTest::keyClick(window, Qt::Key_Return);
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
        click("machine-commands");
        QTRY_VERIFY(item("dock-list"));
        QTRY_COMPARE(item("dock-list")->property("count").toInt(), 1);
        click("machine-commands");
        QTRY_VERIFY(item("machine-screen")->isVisible());
        click("rail-browser");
        QTRY_VERIFY(item("browserPanel") && item("browserLinks"));
        QTRY_COMPARE(item("browserLinks")->property("count").toInt(), 1);
        QVERIFY(item("toolPanel")->isVisible());
        QVERIFY(item("conversation")->isVisible());
        QVERIFY(!item("browserPrepare")->isVisible());
        snapshot("browser-dock");
        click("dock-close");
        QTRY_COMPARE(thread->property("count").toInt(), 3);
    }

    /**
     * Новый чат создаётся одним нажатием, без формы. Выбранный слева проект
     * задаёт папку, без него повторяется проект последнего созданного чата.
     * Фильтр списка сбрасывается, созданный чат открывается пустым. Из конвейера
     * чат создаётся с задачей запуска. Без единой доступной модели чат не создаётся,
     * показывается причина.
     */
    void newChatProject() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        const auto project = [this] {
            return window->property("selected").toMap().value("workdir").toMap()
                .value("projectId").toString();
        };
        const auto create = [this] {
            const auto before = window->property("chatId");
            click("newChat");
            QTRY_VERIFY(!window->property("dialogOpen").toBool());
            QTRY_VERIFY(window->property("chatId") != before);
            QTRY_VERIFY(window->property("ready").toBool());
            QTRY_COMPARE(item("thread")->property("count").toInt(), 0);
        };

        click("railAvatar-atlas");
        QTRY_VERIFY(item("railAvatar-atlas")->property("selected").toBool());
        snapshot("new-chat-project");
        create();
        QCOMPARE(project(), "atlas");
        QTRY_VERIFY(!item("railAvatar-atlas")->property("selected").toBool());
        snapshot("new-chat-created");

        // В общем списке закреплённая карточка остаётся на месте, а предыдущий
        // чат сдвигается на одну строку. Оба делегата должны пережить вставку.
        const auto chosenIndex = [this] {
            for (int i = 0; auto *card = item("card-" + QString::number(i)); ++i) {
                if (card->parentItem()->property("chosen").toBool()) {
                    return i;
                }
            }
            return -1;
        };
        QTRY_VERIFY(chosenIndex() > 0);
        const auto index = chosenIndex();
        const QPointer<QQuickItem> pinned = item("card-0");
        const QPointer<QQuickItem> previous = item("card-" + QString::number(index));

        create();
        QCOMPARE(project(), "atlas");
        QTRY_COMPARE(chosenIndex(), index);
        QVERIFY(pinned && item("card-0") == pinned);
        QVERIFY(previous && item("card-" + QString::number(index + 1)) == previous);

        click("railAvatar-north");
        QTRY_VERIFY(item("railAvatar-north")->property("selected").toBool());
        create();
        QCOMPARE(project(), "north");

        create();
        QCOMPARE(project(), "north");

        click("rail-pipeline");
        QTRY_VERIFY(item("section-list")->property("count").toInt() > 0);
        click("section-row-0");
        QTRY_VERIFY(item("pipeline-detail") && item("pipeline-detail")->isVisible());
        const auto before = window->property("chatId");
        click("pipeline-chat");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(window->property("chatId") != before);
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(window->property("selected").toMap().value("taskId").toString(), "12");

        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initial = catalog->property("models");
        QVERIFY(catalog->setProperty("models", QVariantList{}));
        const auto kept = window->property("chatId");
        click("newChat");
        QTRY_VERIFY(!window->property("failure").toString().isEmpty());
        QTest::qWait(100);
        QCOMPARE(window->property("chatId"), kept);
        QVERIFY(catalog->setProperty("models", initial));
    }

    /**
     * Модель нового чата подбирается без формы: предпочитаемая из профиля,
     * иначе первая доступная. Если у модели нет режима «Только чтение», берётся
     * первый её режим: сервер принимает ход только с допустимой парой.
     */
    void newChatModel() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"preferred":"Claude/Sonnet 4.6"})"));
        prefs.sync();
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(window->property("ready").toBool());
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initial = catalog->property("models").value<QJSValue>().toVariant().toList();
        QVERIFY(!initial.isEmpty());
        auto base = initial.first().toMap();
        base["efforts"] = QStringList{};
        base["chatSpeedModes"] = QStringList{"standard"};
        const auto add = [&](QVariantList &models, const char *provider, const char *id,
                             const QVariantList &modes) {
            auto entry = base;
            entry["provider"] = provider;
            entry["id"] = id;
            entry["name"] = id;
            entry["modes"] = modes;
            models.append(entry);
        };
        const QVariantMap read{{"id", "read"}};
        const QVariantMap autoMode{{"id", "auto"}};
        QVariantList both;
        // Демо сверяет пару с собственным каталогом, поэтому берём его модели.
        add(both, "Codex", "GPT-5.3", {autoMode});
        add(both, "Claude", "Sonnet 4.6", {read, autoMode});
        QVariantList onlyAuto;
        add(onlyAuto, "Codex", "GPT-5.3", {autoMode});
        const auto model = [this](const char *field) {
            return window->property("selected").toMap().value(field).toString();
        };
        const auto create = [this] {
            const auto before = window->property("chatId");
            click("newChat");
            QTRY_VERIFY(!window->property("dialogOpen").toBool());
            QTRY_VERIFY(window->property("chatId") != before);
            QTRY_VERIFY(window->property("ready").toBool());
            QVERIFY(window->property("failure").toString().isEmpty());
        };

        QVERIFY(catalog->setProperty("models", both));
        create();
        QCOMPARE(model("model"), "Sonnet 4.6");
        QCOMPARE(model("mode"), "read");

        QVERIFY(catalog->setProperty("models", onlyAuto));
        create();
        QCOMPARE(model("model"), "GPT-5.3");
        QCOMPARE(model("mode"), "auto");

        QVERIFY(catalog->setProperty("models", initial));
        prefs.remove("client/preferences");
        prefs.sync();
    }

    /**
     * Выбор рабочей области из шапки: два клика для простой смены, одно
     * подтверждение для задачи и ворктри, ноль записей при просмотре и отмене.
     * Проверяем ширину, компактную строку, длинные подписи и доступность.
     */
    void workspacePicker() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 900);
        QTRY_VERIFY(window->property("ready").toBool());
        click("card-0");
        QTRY_VERIFY(window->property("ready").toBool());
        const auto workdir = [this] {
            return window->property("selected").toMap().value("workdir").toMap();
        };
        const auto revision = [this] {
            return window->property("selected").toMap().value("revision").toLongLong();
        };
        const auto picker = [this] { return item("workspace-content"); };
        const auto pickerVisible = [this, &picker] {
            return picker() && picker()->isVisible();
        };
        QTRY_VERIFY(item("chat-project") && item("chat-project")->isVisible());
        QVERIFY(item("chat-worktree") && item("chat-worktree")->isVisible());
        QVERIFY(item("chat-task") && item("chat-task")->isVisible());
        QTRY_COMPARE(item("chat-project")->property("text").toString(), "Atlas");

        // Два клика от шапки: проект и другой проект сразу меняют разговор.
        click("chat-project");
        QTRY_VERIFY(pickerVisible());
        QCOMPARE(picker()->property("pickerMode").toString(), "project");
        QTRY_VERIFY(item("workspace-project-atlas")
            && item("workspace-project-atlas")->property("rowCurrent").toBool());
        QVERIFY(item("workspace-noProject") && item("workspace-noProject")->isVisible());
        QVERIFY(item("workspace-noProject")->property("rowSubtitle").toString().contains("Домашняя папка"));
        snapshot("workspace-project");
        click("workspace-project-north");
        QTRY_VERIFY(!pickerVisible());
        QTRY_COMPARE(workdir().value("projectId").toString(), "north");
        QVERIFY(workdir().value("worktreePath").toString().isEmpty());

        // Привязка задачи: список, выбор строки, одно подтверждение и запись.
        const auto beforeTask = revision();
        click("chat-task");
        QTRY_VERIFY(pickerVisible());
        QCOMPARE(picker()->property("pickerMode").toString(), "task");
        QTRY_VERIFY(item("workspace-task-12"));
        QVERIFY(!item("workspace-unlink") || !item("workspace-unlink")->isVisible());
        snapshot("workspace-task");
        click("workspace-task-12");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QVERIFY(item("workspace-confirm")->property("text").toString().contains("Привязать #12"));
        QVERIFY(picker()->property("pickerNoteText").toString().contains("приоритет"));
        snapshot("workspace-task-confirm");
        click("workspace-confirm");
        QTRY_VERIFY(!pickerVisible());
        QTRY_COMPARE(window->property("selected").toMap().value("taskId").toString(), "12");
        QVERIFY(revision() > beforeTask);
        QTRY_COMPARE(item("chat-task")->property("text").toString(), "#12");
        QVERIFY(item("chat-worktree")->property("text").toString().contains("После отвязки"));

        // При активной задаче сохранённый проект меняется только явным
        // действием «после отвязки», а задача остаётся привязанной.
        click("chat-project");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-task-priority") && item("workspace-task-priority")->isVisible());
        QTRY_VERIFY(item("workspace-project-atlas"));
        click("workspace-project-atlas");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QCOMPARE(item("workspace-confirm")->property("text").toString(), "Сохранить после отвязки");
        QVERIFY(picker()->property("pickerNoteText").toString().contains("приоритет"));
        click("workspace-confirm");
        QTRY_VERIFY(!pickerVisible());
        QTRY_COMPARE(workdir().value("projectId").toString(), "atlas");
        QCOMPARE(window->property("selected").toMap().value("taskId").toString(), "12");

        // Создание ворктри при активной задаче недоступно.
        click("chat-worktree");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-create"));
        QVERIFY(!item("workspace-create")->isEnabled());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!pickerVisible());

        // Снятие задачи возвращает сохранённую папку и не трогает её данные.
        click("chat-task");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-unlink") && item("workspace-unlink")->isVisible());
        click("workspace-unlink");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QCOMPARE(item("workspace-confirm")->property("text").toString(), "Отвязать");
        QVERIFY(picker()->property("pickerNoteText").toString().contains("После отвязки"));
        QVERIFY(picker()->property("pickerNoteText").toString().contains("Atlas"));
        click("workspace-confirm");
        QTRY_VERIFY(!pickerVisible());
        QTRY_VERIFY(window->property("selected").toMap().value("taskId").toString().isEmpty());
        QCOMPARE(workdir().value("projectId").toString(), "atlas");
        QVERIFY(!item("chat-worktree")->property("text").toString().contains("После отвязки"));

        // Просмотр папок другого проекта не отправляет команду, а возврат к
        // проектам сохраняет набранный поиск.
        click("chat-project");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-search") && item("workspace-search")->isVisible());
        item("workspace-search")->setProperty("text", "North");
        QTRY_VERIFY(item("workspace-project-north"));
        QTRY_VERIFY(!item("workspace-project-atlas"));
        const auto beforeView = revision();
        snapshot("workspace-project-filter");
        click("workspace-project-folder-north");
        QTRY_COMPARE(picker()->property("pickerMode").toString(), "folder");
        QTRY_VERIFY(item("workspace-project-title")
            && item("workspace-project-title")->property("text").toString() == "North");
        QTRY_VERIFY(item("workspace-repo-catalog"));
        QVERIFY(item("workspace-back-projects")->isVisible());
        QCOMPARE(revision(), beforeView);
        snapshot("workspace-folder-other");
        click("workspace-back-projects");
        QTRY_COMPARE(picker()->property("pickerMode").toString(), "project");
        QCOMPARE(item("workspace-search")->property("text").toString(), "North");
        QCOMPARE(revision(), beforeView);
        item("workspace-search")->setProperty("text", "");
        QTRY_VERIFY(item("workspace-project-atlas"));
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!pickerVisible());

        // Простая смена проекта и возврат применяются сразу двумя кликами шапки.
        click("chat-project");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-project-north"));
        click("workspace-project-north");
        QTRY_VERIFY(!pickerVisible());
        QTRY_COMPARE(workdir().value("projectId").toString(), "north");
        click("chat-project");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-project-atlas"));
        click("workspace-project-atlas");
        QTRY_VERIFY(!pickerVisible());
        QTRY_COMPARE(workdir().value("projectId").toString(), "atlas");

        // Создаём ворктри через штатный диалог и подтверждаем переход один раз.
        click("chat-worktree");
        QTRY_VERIFY(pickerVisible());
        QCOMPARE(picker()->property("pickerMode").toString(), "folder");
        QTRY_VERIFY(item("workspace-repo-mobile") && item("workspace-create"));
        QTRY_VERIFY(item("workspace-create-target") && item("workspace-create-target")->isVisible());

        auto *target = item("workspace-create-target");
        const auto beforeTarget = revision();

        QCOMPARE(target->property("count").toInt(), 2);
        QCOMPARE(target->property("value").toString(), "mobile");
        click("workspace-create-target");
        QTest::keyClick(window, Qt::Key_Down);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(target->property("value").toString(), "api");
        QCOMPARE(revision(), beforeTarget);
        click("workspace-create-target");
        QTest::keyClick(window, Qt::Key_Up);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(target->property("value").toString(), "mobile");
        QCOMPARE(revision(), beforeTarget);

        click("workspace-create");
        QTRY_VERIFY(item("worktree-name") && item("worktree-name")->isVisible());
        item("worktree-name")->setProperty("text", "test/chat-tree");
        click("worktree-submit");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QVERIFY(item("workspace-confirm-title")->property("text").toString().contains("test/chat-tree"));
        QCOMPARE(item("workspace-confirm")->property("text").toString(), "Перейти");
        QVERIFY(pickerVisible());
        snapshot("workspace-created");
        click("workspace-confirm");
        QTRY_VERIFY(!pickerVisible());
        QTRY_VERIFY(!workdir().value("worktreePath").toString().isEmpty());
        QCOMPARE(workdir().value("projectId").toString(), "atlas");
        QTRY_VERIFY(item("chat-worktree")->property("text").toString().contains("test/chat-tree"));

        // Выход из ворктри в репозиторий: подтверждение предупреждает о возврате
        // всех репозиториев проекта и применяется только третьим кликом.
        const auto beforeExit = revision();
        click("chat-worktree");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-repo-mobile"));
        click("workspace-repo-mobile");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QVERIFY(item("workspace-confirm-title")->property("text").toString().contains("mobile"));
        click("workspace-cancel");
        QTRY_VERIFY(item("workspace-return") && item("workspace-return")->isVisible());
        QTRY_VERIFY(item("workspace-return")->property("text").toString().contains("feature/discount"));
        snapshot("workspace-return", "workspacePicker");
        click("workspace-return");
        QTRY_VERIFY(item("workspace-confirm")->isVisible());
        QCOMPARE(item("workspace-confirm")->property("text").toString(), "Вернуться");
        QVERIFY(item("workspace-confirm-title")->property("text").toString().contains("feature/discount"));
        QCOMPARE(revision(), beforeExit);
        QVERIFY(picker()->property("pickerNoteText").toString().contains("репозитории проекта"));
        snapshot("workspace-return-confirm", "workspacePicker");
        click("workspace-confirm");
        QTRY_VERIFY(!pickerVisible());
        QTRY_VERIFY(workdir().value("worktreePath").toString().isEmpty());
        QVERIFY(workdir().value("repoKey").toString().isEmpty());
        QVERIFY(revision() > beforeExit);
        QVERIFY(item("chat-task") && item("chat-task")->isVisible());

        // Повторный вход в ворктри: ветка в списке отмечается один раз, а выбор
        // текущей строки лишь закрывает окно без записи.
        click("chat-worktree");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-tree-mobile-/demo/atlas/mobile-test-chat-tree"));
        const auto treeRow = item("workspace-tree-mobile-/demo/atlas/mobile-test-chat-tree");
        QVERIFY(!treeRow->property("rowCurrent").toBool());
        click("workspace-tree-mobile-/demo/atlas/mobile-test-chat-tree");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QCOMPARE(item("workspace-confirm-path")->property("text").toString(),
            "/demo/atlas/mobile-test-chat-tree");
        snapshot("workspace-tree-confirm", "workspacePicker");
        click("workspace-cancel");
        QTRY_VERIFY(!item("workspace-confirm")->isVisible());
        QVERIFY(pickerVisible());
        QVERIFY(workdir().value("worktreePath").toString().isEmpty());
        click("workspace-tree-mobile-/demo/atlas/mobile-test-chat-tree");
        QTRY_VERIFY(item("workspace-confirm")->isVisible());
        click("workspace-confirm");
        QTRY_VERIFY(!pickerVisible());
        QTRY_COMPARE(workdir().value("worktreePath").toString(),
            "/demo/atlas/mobile-test-chat-tree");
        const auto currentRevision = revision();
        click("chat-worktree");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-tree-mobile-/demo/atlas/mobile-test-chat-tree"));
        QVERIFY(item("workspace-tree-mobile-/demo/atlas/mobile-test-chat-tree")
            ->property("rowCurrent").toBool());
        click("workspace-tree-mobile-/demo/atlas/mobile-test-chat-tree");
        QTRY_VERIFY(!pickerVisible());
        QCOMPARE(revision(), currentRevision);

        // Отмена по Escape и клику вне меню не меняет выбранную копию.
        click("chat-worktree");
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY(item("workspace-repo-api"));
        click("workspace-repo-api");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!pickerVisible());
        QCOMPARE(revision(), currentRevision);
        QCOMPARE(workdir().value("worktreePath").toString(), "/demo/atlas/mobile-test-chat-tree");
        click("chat-worktree");
        QTRY_VERIFY(pickerVisible());
        click("workspace-repo-api");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        // Под полем сообщения нет кнопок. Правый нижний угол открывает терминал
        // и при следующем сужении окна заменяет собой ленту разговора.
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier,
            QPoint(window->width() / 2, window->height() - 12));
        QTRY_VERIFY(!pickerVisible());
        QCOMPARE(revision(), currentRevision);

        // Узкие и низкие окна: шапка сохраняет точку входа, всплывающее окно
        // остаётся в доступной области, а список прокручивается отдельно.
        window->resize(900, 700);
        QTRY_COMPARE(window->width(), 900);
        QTest::qWait(80);
        QTRY_VERIFY(item("chat-root-compact") && item("chat-root-compact")->isVisible());
        QVERIFY(!item("chat-project")->isVisible());
        click("chat-root-compact");
        QTRY_VERIFY(pickerVisible());
        QCOMPARE(picker()->property("pickerMode").toString(), "folder");
        QTRY_VERIFY(itemBounds("workspace-list").right() < itemBounds("workspace-trees").left());
        snapshot("workspace-900x700", "workspacePicker");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!pickerVisible());

        window->resize(390, 844);
        QTRY_COMPARE(window->width(), 390);
        QTRY_VERIFY(item("chat-root-compact") && item("chat-root-compact")->isVisible());
        click("chat-root-compact");
        QTRY_VERIFY(pickerVisible());
        QCOMPARE(picker()->property("pickerMode").toString(), "folder");
        QTRY_VERIFY(itemBounds("workspace-list").bottom() < itemBounds("workspace-trees").top());
        snapshot("workspace-390x844", "workspacePicker");
        window->resize(320, 640);
        QTRY_COMPARE(window->width(), 320);
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY_WITH_TIMEOUT(picker()->mapRectToScene(
            QRectF(QPointF(), picker()->size())).left() >= 0, 2000);
        QTRY_VERIFY_WITH_TIMEOUT(picker()->mapRectToScene(
            QRectF(QPointF(), picker()->size())).right() <= window->width(), 2000);
        QTRY_VERIFY_WITH_TIMEOUT(picker()->mapRectToScene(
            QRectF(QPointF(), picker()->size())).top() >= 0, 2000);
        QTRY_VERIFY_WITH_TIMEOUT(picker()->mapRectToScene(
            QRectF(QPointF(), picker()->size())).bottom() <= window->height(), 2000);
        snapshot("workspace-320x640");
        window->resize(900, 340);
        QTRY_COMPARE(window->height(), 340);
        QTRY_VERIFY(pickerVisible());
        QTRY_VERIFY_WITH_TIMEOUT(picker()->mapRectToScene(
            QRectF(QPointF(), picker()->size())).top() >= 0, 2000);
        QTRY_VERIFY_WITH_TIMEOUT(picker()->mapRectToScene(
            QRectF(QPointF(), picker()->size())).bottom() <= window->height(), 2000);
        snapshot("workspace-900x340");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!pickerVisible());

        // Длинное имя проекта не дублирует ключ в соседней кнопке и обрезается.
        window->resize(1440, 900);
        QTRY_COMPARE(window->width(), 1440);
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        const auto initial = catalog->property("projects");
        auto projects = initial.value<QJSValue>().toVariant().toList();
        auto longProject = projects.first().toMap();
        longProject["title"] = "Очень длинное название проекта для проверки шапки и списка";
        projects[0] = longProject;
        QVERIFY(catalog->setProperty("projects", projects));
        QTRY_COMPARE(item("chat-project")->property("text").toString(),
            "Очень длинное название проекта для проверки шапки и списка");
        click("chat-project");
        QTRY_VERIFY(pickerVisible());
        snapshot("workspace-long-name");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!pickerVisible());
        QVERIFY(catalog->setProperty("projects", initial));

        // Копия другого проекта выбирается одним переходом: просмотр папок
        // North не пишет, создание и переход по копии дают одну запись.
        click("chat-project");
        QTRY_VERIFY(pickerVisible());
        click("workspace-project-folder-north");
        QTRY_COMPARE(picker()->property("pickerMode").toString(), "folder");
        QCOMPARE(picker()->property("pickerViewProject").toString(), "north");
        QTRY_VERIFY(item("workspace-create") && item("workspace-create")->isEnabled());
        click("workspace-create");
        QTRY_VERIFY(item("worktree-name") && item("worktree-name")->isVisible());
        item("worktree-name")->setProperty("text", "other/tree");
        click("worktree-submit");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QVERIFY(item("workspace-confirm-title")->property("text").toString().contains("other/tree"));
        const auto beforeCross = revision();
        click("workspace-confirm");
        QTRY_VERIFY(!pickerVisible());
        QTRY_COMPARE(workdir().value("projectId").toString(), "north");
        QTRY_VERIFY(workdir().value("worktreePath").toString().endsWith("/catalog-other-tree"));
        QCOMPARE(revision(), beforeCross + 1);

        // Английская светлая тема и масштаб 150 %: подписи и доступность
        // подтверждения остаются целыми, окно не выходит за границы экрана.
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences",
            QStringLiteral(R"({"theme":1,"scale":150,"language":"en"})"));
        prefs.sync();
        QQmlApplicationEngine scaled;
        loadClient(scaled, 0, "en", true, true);
        window = qobject_cast<QQuickWindow *>(scaled.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1920, 1200);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
        QTRY_VERIFY(window->property("ready").toBool());
        click("card-0");
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("chat-task"));
        click("chat-task");
        QTRY_VERIFY(item("workspace-content") && item("workspace-content")->isVisible());
        QTRY_VERIFY(item("workspace-task-12"));
        click("workspace-task-12");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QVERIFY(item("workspace-confirm")->property("text").toString().contains("Link #12"));
        const auto framed = item("workspace-content")->mapRectToScene(
            QRectF(QPointF(), item("workspace-content")->size()));
        QVERIFY(framed.left() >= 0 && framed.right() <= window->width());
        QVERIFY(framed.top() >= 0 && framed.bottom() <= window->height());
        snapshot("workspace-en-light-150");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("workspace-content") || !item("workspace-content")->isVisible());
        prefs.remove("client/preferences");
        prefs.sync();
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
        QTRY_VERIFY(item("task-route-preview") && item("task-route-preview")->isVisible());

        // В коротком окне конец чек-листа может быть за пределами обзора.
        // Прокручиваем до последнего пункта и проверяем клик в видимой области.
        auto *overview = item("board-overview");

        QVERIFY(overview);
        const auto end = [&] {
            return std::max(0., overview->property("contentHeight").toDouble() - overview->height());
        };
        QTRY_VERIFY(overview->height() > 0);
        overview->setProperty("contentY", end());
        QTRY_VERIFY(itemBounds("board-overview").contains(itemBounds("board-check-3").center()));
        click("board-check-3");
        QTRY_VERIFY(item("board-check-3") && item("board-check-3")->property("checked").toBool());
        QTRY_COMPARE(item("board-check-progress")->property("text").toString(), "3 из 3");
        overview->setProperty("contentY", 0);
        QTRY_VERIFY(item("board-timer")->isEnabled());
        click("board-timer");
        QTRY_COMPARE(item("board-timer")->property("text").toString(), "Запустить таймер");
        QTRY_COMPARE(item("board-time-label")->property("text").toString(), "Учтено");
        QTRY_VERIFY(item("board-timer")->isEnabled());
        click("board-timer");
        QTRY_COMPARE(item("board-timer")->property("text").toString(), "Пауза");
        QTRY_COMPARE(item("board-time-label")->property("text").toString(), "Сессия");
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
        QVERIFY(!item("board-tab-analysis"));
        QVERIFY(!item("board-analyze"));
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
