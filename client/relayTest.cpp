#include "relayFixture.h"
#include "windowTest.h"
#include <QClipboard>
#include <QTemporaryFile>

class ScannerFixture final : public QObject {
    Q_OBJECT

public:
    QString prompt;

    Q_INVOKABLE void scanPairing(const QString &hint) {
        prompt = hint;
    }

signals:
    void received(const QVariantMap &page);
};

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
        QVERIFY(!item("relayNetworkNote")->property("text").toString().contains("VPN"));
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

    // Проверяем промежуточный кадр до того, как тестовый HTTP-сервер
    // вернёт отказ и клиент снова прочитает сохранённое задание.
    void checkConnecting() {
        QTRY_VERIFY(item("relayProgressBar")->isVisible());
        QVERIFY(item("relayProgressBar")->property("indeterminate").toBool());
        QVERIFY(item("relayProgress")->property("text").toString().contains("Подключаемся"));
        QVERIFY(item("relayDestination")->property("text").toString().contains("relay.example.org:22"));
        QVERIFY(!item("relayProgressPercent")->isVisible());
        snapshot("relay-connecting", "connectionSurface");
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

    // Сервер может вернуть waiting_vpn в статусе канала.
    // После восстановления запрашиваем строку без повторной установки.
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
        QVERIFY(!item("relayRemove-0")->isVisible());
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

    // Пока проверка SSH не ответила, показываем адрес и движение без процентов.
    // Сбой можно убрать с подтверждением, без отправки пароля и отключения маршрута.
    void failedProbe() {
        RelayFixture fixture;
        fixture.timeout = true;
        const auto probe = "/api/mobile/deployments/" + fixture.id.toLatin1() + "/probe";
        fixture.server.respond(probe, {}, "application/json", "409 Conflict");
        const auto handle = fixture.server.extra;
        fixture.server.extra = [this, handle, probe](const QByteArray &path, const QByteArray &request) {
            if (path == probe) {
                checkConnecting();
            }
            return handle(path, request);
        };
        QQmlApplicationEngine engine;
        openMenu(engine, fixture);
        QVERIFY(!QTest::currentTestFailed());
        window->resize(390, 844);
        fill(fixture);
        phase("failed");
        QVERIFY(item("relayFailureReason")->property("text").toString().contains("Время ожидания"));
        QVERIFY(item("relayRemoveAttempt")->isVisible());
        snapshot("relay-timeout", "connectionSurface");
        click("inviteBack");
        click("remoteAccess");
        QTRY_VERIFY(item("relayRemove-0") && item("relayRemove-0")->isVisible());
        snapshot("relay-remove", "connectionSurface");
        click("relayRemove-0");
        click("confirm-cancel");
        QCOMPARE(fixture.cancelled, 0);
        click("relayRemove-0");
        click("confirm-accept");
        QTRY_COMPARE(fixture.cancelled, 1);
        phase("setup");
        QCOMPARE(fixture.submitted, 0);
        QCOMPARE(fixture.disconnected, 0);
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

    // Сервер различает ожидание VPN и ошибку чтения маршрута.
    // Отдельно проверяем возобновление без требования включить VPN.
    void routeCheck_data() {
        QTest::addColumn<QString>("code");
        QTest::addColumn<QString>("hintText");
        QTest::newRow("vpn") << QString("waiting_vpn") << QString("Восстановите VPN");
        QTest::newRow("format") << QString("vpn_route_format") << QString("прочитать ответ команды ip");
        QTest::newRow("resume") << QString("relay_recheck_required") << QString("Проверить связь");
    }

    // В обоих случаях достаточно повторно проверить связь с VPS.
    // После успеха не запрашиваем пароль и не повторяем установку.
    void routeCheck() {
        QFETCH(QString, code);
        QFETCH(QString, hintText);
        RelayFixture fixture;
        fixture.known = true;
        fixture.waitingVPN = true;
        fixture.routeError = code;
        QQmlApplicationEngine engine;
        openMenu(engine, fixture);
        QVERIFY(!QTest::currentTestFailed());
        fill(fixture);
        phase("awaiting_confirmation");
        click("relayInstall");
        phase("waiting_vpn");
        const auto hint = item("relayNetworkHint");
        QVERIFY(hint && hint->isVisible());
        QVERIFY(hint->property("text").toString().contains(hintText));
        if (code == "relay_recheck_required") {
            QVERIFY(!hint->property("text").toString().contains("VPN"));
        }
        fixture.waitingVPN = false;
        click("relayCheck");
        QTRY_VERIFY(item("inviteQr")->isVisible());
        QCOMPARE(fixture.checks, 1);
        QCOMPARE(fixture.submitted, 1);
        QCOMPARE(fixture.started, 1);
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

    /**
     * Сканер зависит от возможностей моста, а не от ширины экрана. Отмена
     * и отказ в разрешении оставляют вставку, успешное чтение требует подтверждения.
     */
    void scanInvitation() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"theme":1,"customAccent":"#00685d"})"));
        prefs.sync();

        ScannerFixture scanner;
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        window = root->property("landing").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(item("pastePairing") && item("pastePairing")->isVisible());
        QVERIFY(item("scanPairing") && !item("scanPairing")->isVisible());
        QVERIFY(window->setProperty("mobile", true));
        QTRY_VERIFY(item("startupForm"));
        QVERIFY(!item("windowControls") && !item("splash"));
        QVERIFY(item("wordmark"));
        QCOMPARE(item("wordmark")->property("source").toUrl(),
                 QUrl("qrc:/splash/grigdesk-wordmark-graphite.svg"));

        auto *scan = item("scanPairing");
        QVERIFY(scan && !scan->isVisible());
        const auto *background = scan->property("background").value<QObject *>();
        QVERIFY(background);
        QTRY_COMPARE(background->property("color").value<QColor>(), QColor("#00685d"));
        auto *machines = root->property("machines").value<QObject *>();
        QVERIFY(machines);
        machines->setProperty("reader", QVariant::fromValue<QObject *>(&scanner));
        const auto clipboard = QStringLiteral("unchanged");
        QGuiApplication::clipboard()->setText(clipboard);
        for (const auto size : {QSize(390, 844), QSize(844, 390), QSize(768, 1024), QSize(1024, 768)}) {
            window->resize(size);
            QTRY_VERIFY(scan->isVisible() && scan->isEnabled());
            QTest::qWait(50);
            const auto form = itemBounds("startupForm");
            const auto devices = itemBounds("pairDevices");
            QVERIFY(!form.isEmpty() && !devices.isEmpty());
            if (size.width() > size.height()) {
                QVERIFY(devices.right() <= form.left());
            } else {
                QVERIFY(devices.bottom() <= form.top());
            }
            const auto corner = scan->mapToScene(QPointF(scan->width(), scan->height()));
            QVERIFY(corner.x() <= window->width() && corner.y() <= window->height());
            auto *paste = item("pastePairing");
            QCOMPARE(scan->width(), paste->width());
            QVERIFY(paste->mapToScene(QPointF()).y() > corner.y());
            QVERIFY(paste->mapToScene(paste->boundingRect().bottomRight()).y() <= window->height());
            if (size.width() > size.height()) {
                snapshot(size.height() < 500 ? "scan-landscape" : "scan-tablet");
            } else {
                snapshot(size.width() < 500 ? "scan-phone" : "scan-tablet-portrait");
            }
            click("scanPairing");
            QVERIFY(!scanner.prompt.isEmpty());
            QVERIFY(!item("pastePairing")->isEnabled());
            emit scanner.received({});
            QTRY_VERIFY(scan->isEnabled());
            QVERIFY(!item("pairProblem")->isVisible());
        }
        click("scanPairing");
        emit scanner.received({{"error", "pairCameraDenied"}});
        QTRY_VERIFY(item("pairProblem")->isVisible() && item("pastePairing")->isEnabled());
        window->resize(360, 740);
        QTest::qWait(50);
        click("scanPairing");
        emit scanner.received({
            {"preview", "192.0.2.1:8145"}, {"computer", "Домашняя машина"},
            {"direct", QStringList{"192.0.2.1:8145"}}, {"relay", "relay.example.org:443"}
        });
        QTRY_VERIFY(item("confirmPairing")->isVisible());
        QTRY_VERIFY(item("pairDirect")->isVisible() && item("pairRelay")->isVisible());
        QTest::qWait(50);
        auto *cancel = item("cancelPairing");
        QVERIFY(cancel->mapToScene(cancel->boundingRect().bottomRight()).y() <= window->height());
        snapshot("scan-confirm");
        QVERIFY(!scan->isVisible());
        QVERIFY(!root->property("workspace").value<QObject *>());
        QCOMPARE(QGuiApplication::clipboard()->text(), clipboard);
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
