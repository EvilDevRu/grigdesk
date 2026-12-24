#include "relayFixture.h"
#include "windowTest.h"
#include <QClipboard>
#include <QTemporaryFile>

class RelayTest final : public WindowTest {
    Q_OBJECT

    // Запускаем обычное окно с тестовым HTTP. Поведение кнопок, очистку
    // формы и переключение между QR и установкой проверяем через геометрию.
    void openMenu(QQmlApplicationEngine &engine, RelayFixture &fixture, const QString &language = "ru") {
        QTest::failOnWarning(QRegularExpression(".*"));
        fixture.server.install();
        fixture.server.listen();
        loadClient(engine, 0, language, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        auto *root = engine.rootObjects().first();
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 900);
        QTRY_VERIFY(item("card-0"));
        click("connectionStatus");
        QTRY_VERIFY(item("remoteAccess") && item("remoteAccess")->isVisible());
        QCOMPARE(fixture.issued, 0);
    }

    // Введённые реквизиты остаются в поле до проверки SSH. Нажатие
    // «Проверить VPS» само по себе не запускает установку.
    void fill(RelayFixture &fixture) {
        click("remoteAccess");
        QTRY_VERIFY(item("relayHost") && item("relayHost")->isVisible());
        QVERIFY(item("relayNetworkNote")->isVisible());
        QVERIFY(!item("relaySSHPort")->isVisible());
        QVERIFY(!item("relayProceed")->isEnabled());
        item("relayHost")->setProperty("text", "root@relay.example.org");
        item("relayPassword")->setProperty("text", "fixture");
        QTRY_VERIFY(item("relayProceed")->isEnabled());
        QCOMPARE(fixture.submitted, 0);
        const auto suffix = fixture.changed ? "-en" : fixture.waitingDNS ? "-narrow" : "";
        snapshot(QString("relay-form") + suffix, "connectionSurface");
        click("relayAdvanced");
        QTRY_VERIFY(item("relaySSHPort")->isVisible());
        QCOMPARE(item("relaySSHPort")->property("text").toString(), "22");
        QCOMPARE(item("relayPort")->property("text").toString(), "443");
        snapshot(QString("relay-advanced") + suffix, "connectionSurface");
        click("relayAdvanced");
        click("relayProceed");
    }

    void phase(const QString &name) {
        QTRY_VERIFY(item("relayPane") && item("relayPane")->isVisible());
        QTRY_COMPARE(item("relayPane")->property("phase").toString(), name);
    }

private slots:
    void init() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
    }

    // У машины без настроенных входов «Телефон» сразу открывает форму.
    // Переход назад не создаёт задание SSH и не меняет ничего на сервере.
    void noRoute() {
        RelayFixture fixture;
        fixture.server.respond("/api/devices/phone-pairing", R"({"error":"access_unavailable"})",
                               "application/json", "409 Conflict");
        QQmlApplicationEngine engine;
        openMenu(engine, fixture);
        QVERIFY(!QTest::currentTestFailed());
        click("invitePhone");
        phase("setup");
        QTRY_VERIFY(item("relayHost")->isVisible());
        QVERIFY(!item("inviteResult")->isVisible());
        item("relayPassword")->setProperty("text", "fixture");
        click("inviteBack");
        QTRY_VERIFY(item("remoteAccess")->isVisible());
        QVERIFY(item("relayPassword")->property("text").toString().isEmpty());
        QCOMPARE(fixture.issued, 0);
        QCOMPARE(fixture.submitted, 0);
        QCOMPARE(fixture.started, 0);
        click("connectionClose");
    }

    // Установку не повторяем при временной потере VPN. После восстановления
    // компьютер может запросить строку через уже существующий канал.
    void existingRelay() {
        RelayFixture fixture;
        fixture.online = true;
        fixture.waitingVPN = true;
        QQmlApplicationEngine engine;
        openMenu(engine, fixture);
        QVERIFY(!QTest::currentTestFailed());
        QTRY_VERIFY(item("remoteAccess")->property("method").toString().contains("VPN"));
        click("remoteAccess");
        QTRY_VERIFY(item("relayState-0") && item("relayState-0")->isVisible());
        QVERIFY(item("relayState-0")->property("text").toString().contains("VPN"));
        QVERIFY(!item("relayInvite-0")->isVisible());
        snapshot("relay-vpn", "connectionSurface");
        fixture.waitingVPN = false;
        click("relayRefresh");
        QTRY_VERIFY(item("relayInvite-0") && item("relayInvite-0")->isVisible());
        click("inviteBack");
        QTRY_VERIFY(item("relayDisconnect")->isVisible());
        click("inviteComputer");
        QTRY_VERIFY(item("inviteRelaySetup")->isVisible());
        QCOMPARE(item("inviteRelaySetup")->property("text").toString(),
                 QStringLiteral("Показать QR и строку"));
        QCOMPARE(fixture.issued, 0);
        click("inviteRelaySetup");
        QTRY_VERIFY(item("inviteQr")->isVisible());
        QCOMPARE(fixture.issued, 1);
        QCOMPARE(fixture.submitted, 0);
        QCOMPARE(fixture.started, 0);
        click("connectionClose");
    }

    // Начинаем с незнакомого VPS, подтверждаем отпечаток и точный план.
    // Готовый канал выдаёт один код, подключение подтверждает отдельный hello.
    void quickSetup() {
        RelayFixture fixture;
        QQmlApplicationEngine engine;
        openMenu(engine, fixture);
        QVERIFY(!QTest::currentTestFailed());
        snapshot("relay-menu", "connectionSurface");
        fill(fixture);
        QVERIFY(!QTest::currentTestFailed());
        phase("awaiting_host_key");
        QCOMPARE(fixture.submitted, 0);
        QCOMPARE(fixture.started, 0);
        QTRY_VERIFY(item("relayFingerprint")->isVisible());
        snapshot("relay-host-key", "connectionSurface");
        click("relayTrust");
        phase("preflight");
        QTRY_VERIFY(item("relayProgressBar")->isVisible());
        QCOMPARE(item("relayProgressPercent")->property("text").toString(), QStringLiteral("20%"));
        snapshot("relay-downloading", "connectionSurface");
        phase("awaiting_confirmation");
        QCOMPARE(fixture.trusted, 1);
        QCOMPARE(fixture.submitted, 1);
        QCOMPARE(fixture.started, 0);
        QVERIFY(item("relayPassword")->property("text").toString().isEmpty());
        snapshot("relay-review", "connectionSurface");
        click("relayInstall");
        QTRY_COMPARE(fixture.started, 1);
        QCOMPARE(fixture.issued, 0);
        QTRY_VERIFY(item("relayProgress")->isVisible());
        QTRY_VERIFY(item("relayProgressBar")->isVisible());
        QCOMPARE(item("relayProgressBar")->property("value").toDouble(), 0.5);
        QCOMPARE(item("relayProgressPercent")->property("text").toString(), QStringLiteral("50%"));
        snapshot("relay-installing", "connectionSurface");
        click("connectionClose");
        QTRY_VERIFY(!item("connectionSurface") || !item("connectionSurface")->isVisible());
        click("connectionStatus");
        QTRY_VERIFY(item("remoteAccess")->property("method").toString().contains("relay.example.org"));
        QVERIFY(!item("relayDisconnect")->isVisible());
        click("remoteAccess");
        QTRY_VERIFY(item("relayJob-0") && item("relayJob-0")->isVisible());
        QVERIFY(!item("relayDisconnect-0") || !item("relayDisconnect-0")->isVisible());
        snapshot("relay-resume", "connectionSurface");
        click("relayJob-0");
        phase("verifying");
        QTRY_VERIFY(item("relayProgressBar")->property("indeterminate").toBool());
        QVERIFY(!item("relayProgressPercent")->isVisible());
        snapshot("relay-verifying", "connectionSurface");
        QTRY_VERIFY(item("inviteQr")->isVisible());
        QCOMPARE(fixture.started, 1);
        QCOMPARE(fixture.issued, 1);
        QVERIFY(item("inviteRelay")->isVisible());
        snapshot("relay-qr", "connectionSurface");
        click("inviteCopy");
        auto *clipboard = QGuiApplication::clipboard();
        QVERIFY(clipboard->text().startsWith("GRIGDESK:PHONE:2:"));
        clipboard->clear();
        fixture.connected = true;
        QTRY_VERIFY(item("inviteDone")->isVisible());
        QCOMPARE(item("inviteResult")->property("text").toString(), QStringLiteral("Устройство подключено"));
        QVERIFY(item("inviteQr")->property("source").toUrl().isEmpty());
        snapshot("relay-connected", "connectionSurface");
        click("inviteDone");
        QTRY_VERIFY(!item("connectionSurface") || !item("connectionSurface")->isVisible());
        click("connectionStatus");
        QTRY_VERIFY(item("relayDisconnect") && item("relayDisconnect")->isVisible());
        snapshot("relay-active", "connectionSurface");
        click("relayDisconnect");
        QTRY_VERIFY(item("relayKeep")->isVisible());
        click("relayKeep");
        QTRY_VERIFY(item("relayDisconnect")->isVisible());
        QCOMPARE(fixture.disconnected, 0);
        click("relayDisconnect");
        snapshot("relay-disconnect", "connectionSurface");
        click("relayConfirmDisconnect");
        QTRY_COMPARE(fixture.disconnected, 1);
        QTRY_VERIFY(item("relayDisconnected")->isVisible());
        QVERIFY(!item("relayDisconnect")->isVisible());
        QCOMPARE(fixture.issued, 1);
    }

    // Изменившийся ключ запрещает перенос старого пароля даже после
    // подтверждённой замены. Новый вход использует файл, выбранный человеком.
    void changedHostKey() {
        RelayFixture fixture;
        fixture.changed = true;
        QQmlApplicationEngine engine;
        openMenu(engine, fixture, "en");
        QVERIFY(!QTest::currentTestFailed());
        fill(fixture);
        phase("awaiting_host_key");
        QVERIFY(item("relayPassword")->property("text").toString().isEmpty());
        click("relayTrust");
        click("confirm-cancel");
        QCOMPARE(fixture.trusted, 0);
        click("relayTrust");
        click("confirm-accept");
        QTRY_COMPARE(fixture.trusted, 1);
        phase("awaiting_credentials");
        QCOMPARE(fixture.submitted, 0);
        click("relayByKey");
        QVERIFY(item("relaySelectKey")->isVisible());
        QVERIFY(!item("relayProceed")->isEnabled());
        QTemporaryFile key;
        QVERIFY(key.open());
        QCOMPARE(key.write("fixture-key"), 11);
        key.close();
        auto *form = item("relayForm");
        QVERIFY(form->setProperty("keyFile", QUrl::fromLocalFile(key.fileName())));
        item("relayPassword")->setProperty("text", "fixture-pass");
        snapshot("relay-key-file", "connectionSurface");
        click("relayProceed");
        phase("awaiting_confirmation");
        QCOMPARE(fixture.submitted, 1);
        QVERIFY(form->property("keyFile").toUrl().isEmpty());
        QVERIFY(item("relayPassword")->property("text").toString().isEmpty());
        click("relayCancel");
        QTRY_COMPARE(fixture.cancelled, 1);
        QTRY_VERIFY(item("remoteAccess")->isVisible());
        QCOMPARE(fixture.started, 0);
    }

    // Скрытие окна не отменяет проверку. Возвращаемся к снимку задания
    // и продолжаем с плана, не используя пароль повторно.
    void resumeJob() {
        RelayFixture fixture;
        fixture.known = true;
        fixture.waitingDNS = true;
        QQmlApplicationEngine engine;
        openMenu(engine, fixture);
        QVERIFY(!QTest::currentTestFailed());
        window->resize(390, 844);
        fill(fixture);
        phase("preflight");
        click("connectionClose");
        QTRY_VERIFY(!item("connectionSurface") || !item("connectionSurface")->isVisible());
        click("connectionStatus");
        click("remoteAccess");
        QTRY_VERIFY(item("relayJob-0") && item("relayJob-0")->isVisible());
        click("relayJob-0");
        phase("awaiting_confirmation");
        click("relayInstall");
        phase("awaiting_dns");
        fixture.hideLink = true;
        click("relayCheck");
        QTRY_VERIFY(item("relayReload")->isVisible());
        QCOMPARE(fixture.issued, 0);
        fixture.hideLink = false;
        click("relayReload");
        QTRY_VERIFY(item("inviteQr")->isVisible());
        QCOMPARE(fixture.checks, 1);
        QCOMPARE(fixture.trusted, 0);
        QCOMPARE(fixture.submitted, 1);
        QCOMPARE(fixture.started, 1);
        QCOMPARE(fixture.issued, 1);
        click("connectionClose");
    }

    // Занятый порт не освобождаем. Предлагаем другую точку входа,
    // сохраняя адрес и не перенося пароль в новую попытку.
    void busyPort() {
        RelayFixture fixture;
        fixture.portBusy = true;
        fixture.known = true;
        QQmlApplicationEngine engine;
        openMenu(engine, fixture);
        QVERIFY(!QTest::currentTestFailed());
        fill(fixture);
        phase("failed");
        QCOMPARE(fixture.started, 0);
        snapshot("relay-busy", "connectionSurface");
        click("relayEdit");
        phase("setup");
        QCOMPARE(item("relayHost")->property("text").toString(), "root@relay.example.org");
        QVERIFY(item("relayPort")->isVisible());
        QCOMPARE(item("relayPort")->property("text").toString(), "8443");
        QVERIFY(item("relayPassword")->property("text").toString().isEmpty());
        click("connectionClose");
    }

    // На чистом клиенте строка читается только по действию человека.
    // Длинный конверт v2 проходит тот же мост, что прямая привязка.
    void pasteInvitation() {
        QTest::failOnWarning(QRegularExpression(".*"));
        RelayFixture fixture;
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        window = root->property("landing").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(item("pastePairing") && item("pastePairing")->isVisible());
        auto *clipboard = QGuiApplication::clipboard();
        const auto expires = QDateTime::currentMSecsSinceEpoch() + 600000;
        clipboard->setText(fixture.pairingText(expires));
        click("pastePairing");
        QTRY_VERIFY(item("confirmPairing")->isVisible());
        QCOMPARE(item("pairAddress")->property("text").toString(), QStringLiteral("Домашняя машина"));
        QVERIFY(item("pairRelay")->property("text").toString().contains("relay.example.org:443"));
        snapshot("relay-paste");
        click("cancelPairing");
        QTRY_VERIFY(item("pastePairing")->isVisible());
        QJsonArray direct;
        for (int i = 0; i < 8; ++i) {
            direct.append(QJsonObject{
                {"host", QString("my-long-host-name-%1.example.org").arg(i)}, {"port", 8145}
            });
        }
        const auto text = fixture.pairingText(expires, direct);
        QVERIFY(text.size() > 1024);
        clipboard->setText(text);
        click("pastePairing");
        QTRY_VERIFY(item("confirmPairing")->isVisible());
        QVERIFY(item("pairRelay")->isVisible());
        QVERIFY(item("pairDirect")->isVisible());
        const auto lines = item("pairDirect")->property("text").toString().split('\n');
        QCOMPARE(lines.size(), 8);
        QVERIFY(lines.last().contains("my-long-host-name-7"));
        auto *cancel = item("cancelPairing");
        auto *body = item("startupBody");
        QVERIFY(body);
        QTRY_VERIFY(body->property("contentHeight").toDouble() > body->height());
        snapshot("relay-long");
        swipe(QPoint(260, 295), QPoint(0, -231));
        QTRY_VERIFY(!body->property("moving").toBool());
        QTRY_VERIFY(cancel->mapToScene(cancel->boundingRect().bottomRight()).y() < window->height());
        snapshot("relay-long-scrolled");
        click("cancelPairing");
        QTRY_VERIFY(item("pastePairing")->isVisible());
        clipboard->setText(fixture.pairingText(QDateTime::currentMSecsSinceEpoch() - 1000));
        click("pastePairing");
        QTRY_VERIFY(item("pairProblem")->isVisible());
        QVERIFY(!item("confirmPairing")->isVisible());
        clipboard->clear();
    }
};

QTEST_MAIN(RelayTest)
#include "relayTest.moc"
