#include "windowTest.h"
#include "connection_fixture.h"
#include "testPlayer.h"

#include <QBuffer>
#include <QQmlExpression>
#include <QSignalSpy>

class ShowcaseTest final : public WindowTest {
    Q_OBJECT

    /**
     * Проверяем реальную сборку QML со встроенным каталогом и Go-обработчиками.
     * Порт примера исключает обращения к доске и платным сервисам.
     */
    void start(QQmlApplicationEngine &engine, const QString &language = "ru") {
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, 0, language, false, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(window->property("ready").toBool());
    }

    /**
     * Подтверждение формы проверяется до имитации записи. Кнопка
     * у незавершённой задачи не должна открывать эту форму.
     */
    void fromTask() {
        click("rail-board");
        QTRY_VERIFY(item("section-list") && item("section-list")->property("count").toInt() > 0);
        click("section-row-0");
        QTRY_VERIFY(item("board-present"));
        QVERIFY(!item("board-present")->isVisible());
        click("board-detail-close");
        item("section-search")->setProperty("text", "#1790");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("section-row-0");
        QTRY_VERIFY(item("board-present") && item("board-present")->isEnabled());
        snapshot("film-task");
        click("board-present");
        QTRY_VERIFY(item("film-number"));
        // Это дополнительная доска. Сервер не должен прочитать одноимённую карточку основной.
        QVERIFY(item("film-number")->property("text").toString().isEmpty());
        QTRY_VERIFY(item("film-target")->isEnabled());
        QVERIFY(item("film-target")->property("value").toString().isEmpty());
        choose("film-target", Qt::Key_End);
        QTRY_COMPARE(item("film-target")->property("value").toString(), "sandbox:1842");
        QVERIFY(!item("film-prepare")->isEnabled());
        choose("film-target", Qt::Key_Home);
        QVERIFY(item("film-target")->property("value").toString().isEmpty());
        QVERIFY(item("film-draft")->isEnabled());
        choose("film-target", Qt::Key_Down);
        QCOMPARE(item("film-audience")->property("value").toString(), "users");
        QTRY_COMPARE(item("film-target")->property("value").toString(), "sandbox:1790");
        QVERIFY(item("film-goal")->property("text").toString().contains("клиентов"));
        item("film-title")->setProperty("text", "Как проверить скидку на доставку");
        item("film-goal")->setProperty("text", "Покажите покупателю, где увидеть скидку на доставку.");
        item("film-stop")->setProperty("text", "На итоговой сумме, до подтверждения заказа.");
        choose("film-voice", Qt::Key_Down);
        snapshot("film-setup");
        click("film-prepare");
        QTRY_VERIFY(item("film-scenes"));
        QTRY_COMPARE(item("film-scenes")->property("count").toInt(), 3);
        QVERIFY(!item("film-delivery")->isVisible());
        QVERIFY(item("film-build")->isEnabled());
    }

    /**
     * Схема Fastify работает на отдельном порту. Сначала собираем
     * проект с клипом и проверяем файл, который получил бы плеер.
     */
    void fromService(int port) {
        TestPlayer player;
        QQmlApplicationEngine engine;
        loadClient(engine, port, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        QTRY_VERIFY(item("rail-tools") && item("rail-tools")->isVisible());
        click("rail-tools");
        click("entry-showcase");
        QTRY_VERIFY(item("film-row-0"));
        click("film-row-0");
        QTRY_VERIFY(item("film-build") && item("film-build")->isEnabled());
        QCOMPARE(item("film-build")->property("text").toString(), "Собрать ролик");
        click("film-build");
        QTRY_VERIFY_WITH_TIMEOUT(item("film-save-mp4") && item("film-save-mp4")->isVisible(), 35000);
        QTRY_VERIFY(item("film-play")->isEnabled());
        QVERIFY(item("film-save-srt")->isVisible());
        QCOMPARE(item("film-progress")->property("text").toString(), "Сборка завершена");
        snapshot("film-server");
        click("film-play");
        QTRY_VERIFY(player.url.isLocalFile());
        QFile local(player.url.toLocalFile());
        QVERIFY(local.open(QIODevice::ReadOnly));
        QVERIFY(local.read(32).contains("ftyp"));
        local.close();
        click("section-back");
        createScript();
    }

    /**
     * Отдельный черновик получает стенд и тестовый голос уже после создания.
     * Результат правки и отсутствие неявной сборки проверяет владелец сервиса.
     */
    void createScript() {
        click("film-create");
        QTRY_VERIFY(item("film-title") && item("film-title")->isVisible());
        item("film-title")->setProperty("text", "Проверка суммы");
        item("film-number")->setProperty("text", "42");
        item("film-goal")->setProperty("text", "Покажите покупателю сумму");
        QTRY_VERIFY(item("film-draft")->isEnabled());
        click("film-draft");

        QTRY_VERIFY(item("film-settings") && item("film-settings")->isEnabled());
        click("film-settings");
        QTRY_VERIFY(item("film-target")->isEnabled() && item("film-voice")->isEnabled());
        choose("film-target", Qt::Key_End);
        choose("film-voice", Qt::Key_Down);
        QVERIFY(!item("film-voice")->property("value").toString().isEmpty());
        QVERIFY(item("film-pace")->isEnabled());
        choose("film-pace", Qt::Key_End);
        item("film-title")->setProperty("text", "Как увидеть сумму");
        snapshot("film-server-setup");
        window->resize(360, 720);
        QTRY_VERIFY(item("film-privacy") && item("film-privacy")->isVisible());
        const auto warning = item("film-privacy");
        QTRY_VERIFY(warning->width() < window->width());
        const auto rect = warning->mapRectToScene(warning->boundingRect());
        QVERIFY(rect.top() > 0);
        QVERIFY(rect.bottom() <= item("film-prepare")->mapToScene(QPointF()).y());
        QVERIFY(!warning->property("truncated").toBool());
        snapshot("film-server-phone");
        click("film-prepare");
        QTRY_VERIFY_WITH_TIMEOUT(item("film-scenes") && item("film-edit")->isVisible(), 15000);
        window->resize(1440, 960);
        click("film-edit");
        QTRY_VERIFY(item("film-speech"));
        item("film-speech")->setProperty("text", "Проверьте итог.");
        click("film-copy-narration");
        click("film-save-scene");
        QTRY_COMPARE(item("film-progress")->property("text").toString(), "Изменения сохранены");
        QVERIFY(!item("film-delivery")->isVisible());
        snapshot("film-server-script");
    }

    /**
     * На обеих страницах проверяем загруженный файл до очистки кеша
     * проигрывателя, чтобы ссылка на пустую временную копию не прошла тест.
     */
    void checkWave(const QUrl &url) {
        QFile local(url.toLocalFile());
        QVERIFY(local.open(QIODevice::ReadOnly));
        QVERIFY(local.size() > 44);
        QCOMPARE(local.read(4), "RIFF");
        QVERIFY(local.seek(8));
        QCOMPARE(local.read(4), "WAVE");
    }

    /**
     * Переход на соседнюю волну обязан подменить файл и выбрать новый
     * дубль. В библиотеку попадёт только второй, более короткий вариант.
     */
    void compareTakes(TestPlayer &player) {
        click("sound-play-1");
        QTRY_VERIFY(player.url.isLocalFile());
        checkWave(player.url);
        const auto first = QFile(player.url.toLocalFile()).size();
        player.url = QUrl();
        click("sound-play-0");
        QTRY_VERIFY(player.url.isLocalFile());
        checkWave(player.url);
        QVERIFY(QFile(player.url.toLocalFile()).size() < first);
        player.url = QUrl();
        click("sound-save");
        QTRY_VERIFY(item("sound-save")->property("selected").toBool());
        click("sound-tab-library");
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 1);
        QVERIFY(item("sound-text")->isVisible());
        QCOMPARE(item("sound-pace")->property("value").toString(), "fast");
        item("sound-filter")->setProperty("text", "Long");
        choose("sound-library-kind", Qt::Key_End);
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 0);
        click("sound-reset-filter");
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 1);
        QVERIFY(item("sound-filter")->property("text").toString().isEmpty());
        QVERIFY(item("sound-library-kind")->property("value").toString().isEmpty());
        item("sound-filter")->setProperty("text", "Посторонняя запись");
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 0);
        item("sound-filter")->setProperty("text", "an HUAN");
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 1);
        click("sound-filter-clear");
        click("sound-delete");
        click("confirm-cancel");
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 1);
    }

    /**
     * В длинном списке есть обычный русский голос, английский с пробным
     * русским и системный без русского. Поиск не должен менять выбор сам.
     */
    void checkTrialVoices() {
        auto *voice = item("sound-voice");
        auto *search = item("sound-voice-filter");
        auto *hint = item("sound-service-status");
        QTRY_VERIFY(search && search->isVisible());
        QTRY_COMPARE(voice->property("currentText").toString(), "Long An Huan");
        QTRY_VERIFY(voice->property("count").toInt() > 12);
        QTRY_VERIFY(hint->property("text").toString().contains("RU*"));
        search->setProperty("text", "longanlingxin");
        QTRY_COMPARE(voice->property("count").toInt(), 0);
        QVERIFY(!item("sound-create")->isEnabled());
        search->setProperty("text", "longcanzhuyue");
        QTRY_COMPARE(voice->property("count").toInt(), 1);
        choose("sound-voice", Qt::Key_Home);
        QTRY_VERIFY(voice->property("currentText").toString().contains("longcanzhuyue"));

        search->setProperty("text", "LOONGOLIVIA");
        QTRY_COMPARE(voice->property("count").toInt(), 1);
        QVERIFY(!item("sound-create")->isEnabled());
        choose("sound-voice", Qt::Key_Home);
        QTRY_COMPARE(voice->property("value").toString(), "qwen-audio-3.0-tts-plus-loongolivialin");
        QTRY_COMPARE(voice->property("currentText").toString(), "Olivia Lin · RU*");
        QTRY_VERIFY(search->property("text").toString().isEmpty());
        QTRY_VERIFY(item("sound-create")->isEnabled());
        snapshot("sound-voice-selected", "sound-page");

        choose("sound-language", Qt::Key_Down);
        QTRY_COMPARE(item("sound-language")->property("value").toString(), "en");
        QTRY_VERIFY(!hint->isVisible());
        choose("sound-voice", Qt::Key_End);
        QTRY_VERIFY(!voice->property("currentText").toString().contains("RU*"));
        choose("sound-language", Qt::Key_Home);
        QTRY_COMPARE(voice->property("currentText").toString(), "Long An Huan");
    }

    /**
     * После перехода к одной панели кнопка открытия результатов остаётся
     * на экране. Проверяем выбор темпа и перенос прокрутки при малой высоте.
     */
    void checkNarrowEditor(const QString &phrase) {
        QQmlExpression touch(qmlContext(item("sound-page")), item("sound-page"), "Skin.touch = true");
        touch.evaluate();
        QVERIFY2(!touch.hasError(), qPrintable(touch.error().toString()));

        for (const int width : {900, 768, 390, 320}) {
            window->resize(width, 844);
            QTRY_COMPARE(window->contentItem()->width(), width);
            QTRY_VERIFY(item("sound-switch-view")->isVisible());
            QTRY_VERIFY(!item("sound-results")->isVisible());
            QTRY_VERIFY(!item("sound-viewport")->property("interactive").toBool());
            QTRY_VERIFY(itemBounds("sound-page").contains(itemBounds("sound-create")));
            QTRY_VERIFY(itemBounds("sound-stress-hint").bottom() < itemBounds("sound-instruction").top());
            snapshot(QString("sound-editor-%1").arg(width), "sound-page");
            if (width <= 390) {
                QTRY_VERIFY(item("sound-options-summary")->isVisible());
                QTRY_VERIFY(itemBounds("sound-form").contains(itemBounds("sound-options-summary")));
                click("sound-options-toggle");
                QTRY_VERIFY(item("sound-pace")->isVisible());
                QTRY_VERIFY(itemBounds("sound-form").contains(itemBounds("sound-pace")));
                QTRY_VERIFY(itemBounds("sound-form").contains(itemBounds("sound-service-status")));
                snapshot(QString("sound-options-%1").arg(width), "sound-page");
                if (width == 390) {
                    choose("sound-pace", Qt::Key_End);
                }
                QTRY_COMPARE(item("sound-pace")->property("value").toString(), "fastest");
                click("sound-options-toggle");
                QTRY_VERIFY(!item("sound-pace")->isVisible());
            }
            click("sound-switch-view");
            QTRY_VERIFY(item("sound-results")->isVisible());
            QVERIFY(!item("sound-create")->isVisible());
            click("sound-switch-view");
            QTRY_VERIFY(item("sound-create")->isVisible());
            QCOMPARE(item("sound-text")->property("text").toString(), phrase);
        }

        choose("sound-tab-choice", Qt::Key_End);
        QTRY_VERIFY(item("sound-filter")->isVisible());
        click("section-back");
        QTRY_VERIFY(item("sound-composer")->isVisible());
        QCOMPARE(item("sound-text")->property("text").toString(), phrase);
        QCOMPARE(item("sound-pace")->property("value").toString(), "fastest");

        window->resize(320, 340);
        auto *viewport = item("sound-viewport");
        QTRY_VERIFY(viewport->property("interactive").toBool());
        QTRY_VERIFY(!item("sound-form")->property("interactive").toBool());
        const auto start = itemBounds("sound-composer").topLeft().toPoint() + QPoint(30, 10);
        swipe(start, QPoint(0, -120));
        QTRY_VERIFY(viewport->property("contentY").toReal() > 0);
        QTRY_VERIFY(!viewport->property("moving").toBool());
        viewport->setProperty("contentY", viewport->property("contentHeight").toReal() - viewport->height());
        QTRY_VERIFY(itemBounds("sound-viewport").contains(itemBounds("sound-create")));
        snapshot("sound-short", "sound-page");
        window->resize(390, 844);
        QTRY_VERIFY(itemBounds("sound-viewport").contains(itemBounds("sound-tab-choice")));
        QTRY_VERIFY(itemBounds("sound-viewport").contains(itemBounds("sound-create")));
    }

    /**
     * При смене фильтра сразу после прокрутки Qt ещё может создавать плеер
     * за краем списка. Проверяем переход от полной библиотеки к пустой и обратно.
     */
    void checkFullLibrary(ConnectionFixture &fixture) {
        QJsonArray peaks;
        for (int i = 0; i < 160; ++i) {
            peaks.append(i % 100);
        }

        QJsonArray takes;
        for (int i = 1; i <= 128; ++i) {
            takes.append(QJsonObject{
                {"id", QString::number(i).rightJustified(32, '0')},
                {"kind", i % 2 ? "speech" : "music"},
                {"title", QString("Запись %1").arg(i)},
                {"engine", "chat"},
                {"createdAt", "2026-01-01T00:00:00Z"},
                {"saved", true},
                {"durationMs", 1000},
                {"size", 32044},
                {"peaks", peaks}
            });
        }
        fixture.respond("/api/sound", QJsonDocument(QJsonObject{{"takes", takes}}).toJson());

        window->resize(1440, 960);
        QTRY_VERIFY(item("sound-tab-library") && item("sound-tab-library")->isVisible());
        click("sound-tab-library");
        click("section-refresh");
        auto *list = item("sound-list");
        QTRY_COMPARE(list->property("count").toInt(), 128);
        QCOMPARE(item("sound-tab-library")->property("number").toInt(), 128);
        swipe(itemBounds("sound-list").center().toPoint(), QPoint(0, -230));
        QTRY_VERIFY(list->property("contentY").toReal() > 0);
        QTRY_VERIFY(!list->property("moving").toBool());
        choose("sound-library-kind", Qt::Key_End);
        QTRY_COMPARE(list->property("count").toInt(), 64);
        QCOMPARE(item("sound-tab-library")->property("number").toInt(), 128);
        QTRY_VERIFY(list->property("atYBeginning").toBool());
        item("sound-filter")->setProperty("text", "Нет совпадений");
        QTRY_COMPARE(list->property("count").toInt(), 0);
        click("sound-reset-filter");
        QTRY_COMPARE(list->property("count").toInt(), 128);
        QTRY_VERIFY(list->property("atYBeginning").toBool());
        window->resize(900, 960);
        QTRY_VERIFY(item("sound-switch-view")->isVisible());
        QTRY_VERIFY(item("sound-tab-library") && item("sound-tab-library")->isVisible());
        QCOMPARE(item("sound-tab-library")->property("number").toInt(), 128);
    }

private slots:
    /**
     * Большое окно показывает черновик рядом с библиотекой. На телефоне
     * показываем одну панель, сохраняя текст и параметры при всех переходах.
     */
    void soundLayout() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.respond("/api/plugins", R"({"plugins":[{"id":"sound","enabled":true,
            "system":true,"nav":{"path":"/sound","group":"tools","order":45}}]})");
        fixture.respond("/api/sound", R"({"takes":[]})");
        auto voices = QJsonDocument::fromJson(R"([
            {"id":"longanhuan_v3.6","name":"Long An Huan","languages":["ru","en"]},
            {"id":"longanlingxin","name":"Long An Ling Xin","languages":["en","zh"]},
            {"id":"qwen-audio-3.0-tts-plus-loongolivialin","name":"Olivia Lin",
             "languages":["en"],"trialLanguages":["ru"]},
            {"id":"qwen-audio-3.0-tts-plus-longcanzhuyue","name":"龙璨竹月",
             "languages":["zh"],"trialLanguages":["ru"]}
        ])").array();
        for (int i = 1; i <= 10; ++i) {
            voices.append(QJsonObject{
                {"id", QString("voice-%1").arg(i)},
                {"name", QString("Голос %1").arg(i)},
                {"languages", QJsonArray{"zh"}},
                {"trialLanguages", QJsonArray{"ru"}}
            });
        }
        fixture.respond("/api/sound/voices", R"({"preferred":"qwen-token","profiles":[
            {"id":"qwen-token","ready":true,"maxChars":2000,"languages":["ru","en"],
             "stress":true,"experimental":true,"pace":true,"instruction":true,
             "voices":)" + QJsonDocument(voices).toJson(QJsonDocument::Compact) + "}]}");

        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"density":0,"tint":1,"rounding":1})"));
        prefs.sync();
        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1920, 1080);
        click("rail-tools");
        click("entry-sound");
        QTRY_VERIFY(item("sound-voice") && item("sound-voice")->isVisible());
        QTRY_VERIFY(item("sound-empty")->isVisible());
        const QString phrase = "Тестирование звукового движка";
        item("sound-text")->setProperty("text", phrase);
        QTRY_VERIFY(item("sound-create")->isEnabled());
        QVERIFY(itemBounds("sound-composer").right() < itemBounds("sound-results").left());
        snapshot("sound-wide", "sound-page");
        checkTrialVoices();
        QVERIFY(!QTest::currentTestFailed());

        click("sound-tab-library");
        QTRY_VERIFY(item("sound-filter")->isVisible());
        QVERIFY(item("sound-text")->isVisible());
        click("sound-tab-takes");
        QTRY_VERIFY(!item("sound-filter")->isVisible());

        checkNarrowEditor(phrase);
        QVERIFY(!QTest::currentTestFailed());
        checkFullLibrary(fixture);
    }

    /**
     * Проверяем обе стороны перехода между инструментами. Синтетический WAV
     * слушаем до и после прикрепления, без системного плеера и платных вызовов.
     */
    void soundService() {
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_SHOWCASE_TEST_PORT");
        if (!port || !ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный сервер showcase-qt");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        TestPlayer player;
        QQmlApplicationEngine engine;
        loadClient(engine, port, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1440, 960);
        window->setProperty("multimedia", false);
        click("rail-tools");
        click("entry-sound");
        QTRY_VERIFY(item("sound-service"));
        QTRY_COMPARE(item("sound-service")->property("value").toString(), "qwen-token");
        QTRY_VERIFY(item("sound-text") && item("sound-instruction"));
        QVERIFY(!item("sound-create")->isEnabled());
        const QString phrase = "Выберите доставку. Под ценой появится сумма скидки.";
        item("sound-text")->setProperty("text", phrase);
        item("sound-text")->setProperty("cursorPosition", 3);
        click("sound-stress");
        QTRY_COMPARE(item("sound-text")->property("text").toString(), QString(phrase).insert(3, "+"));
        click("sound-stress");
        QTRY_COMPARE(item("sound-text")->property("text").toString(), phrase);
        item("sound-instruction")->setProperty("text", "Спокойно, с паузой после первого предложения.");
        click("sound-tab-library");
        QTRY_VERIFY(item("sound-filter")->isVisible());
        click("sound-create");
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 1);
        QVERIFY(!item("sound-filter")->isVisible());
        choose("sound-pace", Qt::Key_Down);
        QTRY_COMPARE(item("sound-pace")->property("value").toString(), "fast");
        window->resize(390, 844);
        QTRY_VERIFY(item("sound-switch-view")->isVisible());
        QTRY_VERIFY(!item("sound-results")->isVisible());
        click("sound-create");
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 2);
        QTRY_VERIFY(item("sound-results")->isVisible());
        QTRY_VERIFY(itemBounds("sound-list").contains(itemBounds("sound-play-0")));
        snapshot("sound-takes-phone", "sound-page");
        window->resize(1440, 960);
        QTRY_VERIFY(item("sound-composer")->isVisible());
        QTRY_VERIFY(itemBounds("sound-composer").right() < itemBounds("sound-results").left());
        snapshot("sound-studio", "sound-page");
        compareTakes(player);
        QVERIFY(!QTest::currentTestFailed());
        snapshot("sound-library", "sound-page");
        window->resize(360, 720);
        QTRY_VERIFY(item("sound-tab-choice")->isVisible());
        snapshot("sound-compact", "sound-page");
        window->resize(1440, 960);
        QTRY_VERIFY(item("sound-tab-speech") && item("sound-tab-speech")->isVisible());
        click("sound-insert");
        QTRY_VERIFY(item("sound-scene-confirm") && item("sound-scene-confirm")->isEnabled());
        snapshot("sound-scene", "sound-scene-sheet");
        click("sound-scene-confirm");
        QTRY_VERIFY(item("film-listen") && item("film-listen")->isVisible());
        QTRY_VERIFY(item("film-wave") && item("film-wave")->isVisible());
        QTRY_COMPARE(item("film-scene-voice")->property("text").toString(), "Long An Huan");
        click("film-listen");
        QTRY_VERIFY(player.url.isLocalFile());
        checkWave(player.url);
        snapshot("sound-recorded");
        click("film-sound");
        QTRY_VERIFY(item("sound-detach") && item("sound-detach")->isVisible());
        QTRY_VERIFY(item("sound-text") && !item("sound-text")->property("text").toString().isEmpty());
        QVERIFY(item("sound-text")->property("text").toString() != phrase);
        click("sound-detach");
        QTRY_COMPARE(item("sound-text")->property("text").toString(), phrase);
        window->resize(360, 720);
        QTRY_VERIFY(item("sound-tab-choice")->isVisible());
        snapshot("sound-compact-voice", "sound-page");
        QTRY_VERIFY(itemBounds("sound-form").contains(itemBounds("sound-text")));
        QVERIFY(!item("sound-results")->isVisible());
    }

    /**
     * Автор меняет реплику, может отменить сборку и вернуться из другого
     * раздела. Результат демонстрации нельзя отправить в системный плеер.
     */
    void taskToResult() {
        QQmlApplicationEngine engine;
        start(engine);
        QVERIFY(!QTest::currentTestFailed());
        fromTask();
        QVERIFY(!QTest::currentTestFailed());
        click("film-scene-1");
        QTRY_COMPARE(item("film-scenes")->property("currentIndex").toInt(), 1);
        snapshot("film-editor");
        click("film-edit");
        QTRY_VERIFY(item("film-speech"));
        const QString phrase = "Выберите доставку. Под ценой появится сумма скидки.";
        item("film-speech")->setProperty("text", phrase);
        click("film-copy-narration");
        QCOMPARE(item("film-subtitles")->property("text").toString(), phrase);
        item("film-caption")->setProperty("text", "Скидка на доставку");
        snapshot("film-edit");
        click("film-save-scene");
        QTRY_VERIFY(item("film-build")->isEnabled());
        click("film-edit");
        QTRY_COMPARE(item("film-speech")->property("text").toString(), phrase);
        click("film-edit-close");
        click("film-settings");
        QTRY_VERIFY(item("film-stop") && item("film-stop")->isVisible());
        QVERIFY(item("film-stop")->property("text").toString().contains("итоговой сумме"));
        click("film-prepare");
        QVERIFY(item("film-prepare")->isVisible());
        click("film-setup-close");

        window->resize(360, 720);
        QTRY_VERIFY(item("film-tab-0") && item("film-tab-0")->isVisible());
        click("film-tab-0");
        snapshot("film-phone");
        click("film-tab-1");
        snapshot("film-phone-text");
        click("film-tab-2");
        click("film-build");
        QTRY_VERIFY(item("film-cancel")->isVisible());
        click("film-cancel");
        QTRY_VERIFY(item("film-build")->isEnabled());
        QVERIFY(!item("film-delivery")->isVisible());

        window->resize(1360, 850);
        click("film-build");
        QTRY_VERIFY(item("film-cancel")->isVisible());
        snapshot("film-running");
        click("rail-chats");
        QTRY_VERIFY(!item("film-editor"));
        click("rail-tools");
        click("entry-showcase");
        QTRY_VERIFY(item("film-delivery") && item("film-delivery")->isVisible());
        QVERIFY(!item("film-play")->isVisible());
        snapshot("film-result");
        click("section-back");
        QTRY_VERIFY(item("film-library"));
        click("film-filter-done");
        QTRY_COMPARE(item("film-library")->property("count").toInt(), 1);
        click("film-filter-");
        snapshot("film-library");
    }

    /**
     * На маленьком экране форма доступна и без исходной задачи. Черновик
     * без стенда сохраняется, но запись до выбора стенда невозможна.
     */
    void library() {
        QQmlApplicationEngine engine;
        start(engine, "en");
        QVERIFY(!QTest::currentTestFailed());
        click("rail-tools");
        click("entry-showcase");
        QTRY_VERIFY(item("film-row-0"));
        click("film-list");
        click("film-grid");
        window->resize(320, 340);
        QTRY_VERIFY(itemBounds("film-library").bottom() <= window->height());
        QTRY_VERIFY(!itemBounds("film-demo").isEmpty());
        item("film-search")->setProperty("text", "no_such_video");
        QTRY_COMPARE(item("film-library")->property("count").toInt(), 0);
        QTRY_VERIFY(itemBounds("film-library").contains(itemBounds("film-empty")));
        QTRY_VERIFY(!itemBounds("film-demo").intersects(itemBounds("film-empty")));
        item("film-search")->setProperty("text", "");
        QTRY_VERIFY(!itemBounds("film-demo").isEmpty());
        window->resize(320, 568);
        click("film-create");
        QTRY_VERIFY(item("film-title"));
        item("film-title")->setProperty("text", "Draft without an environment");
        QTRY_VERIFY(item("film-draft")->isEnabled());
        QVERIFY(!item("film-prepare")->isEnabled());
        snapshot("film-phone-setup");
        click("film-draft");
        QTRY_VERIFY(item("film-editor"));
        click("film-settings");
        QTRY_VERIFY(item("film-title")->isVisible());
        QCOMPARE(item("film-title")->property("text").toString(), "Draft without an environment");
        click("film-setup-close");
        click("section-back");
        QTRY_VERIFY(item("film-search"));
        item("film-search")->setProperty("text", "Draft without");
        QTRY_COMPARE(item("film-library")->property("count").toInt(), 1);
        click("film-row-0");
        QTRY_VERIFY(item("film-editor"));
    }

    /**
     * Основная доска адресуется номером. Принятие меняет только демоданные,
     * после чего точное совпадение среди готовых стендов предлагает цель.
     */
    void primaryTask() {
        QQmlApplicationEngine engine;
        start(engine);
        QVERIFY(!QTest::currentTestFailed());
        click("rail-board");
        QTRY_VERIFY(item("section-search"));
        item("section-search")->setProperty("text", "#1837");
        QTRY_COMPARE(item("section-list")->property("count").toInt(), 1);
        click("section-row-0");
        QTRY_VERIFY(item("board-transition") && item("board-transition")->isEnabled());
        click("board-transition");
        click("board-confirm");
        QTRY_VERIFY(item("board-present") && item("board-present")->isVisible()
            && item("board-present")->isEnabled());
        QCOMPARE(item("board-transition")->property("text").toString(), "Возобновить");
        click("board-present");
        QTRY_VERIFY(item("film-number"));
        QCOMPARE(item("film-number")->property("text").toString(), "1837");
        QTRY_COMPARE(item("film-target")->property("value").toString(), "sandbox:1837");
        snapshot("film-primary");
        click("film-number");
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_5);
        QTRY_COMPARE(item("film-number")->property("text").toString(), "5");
        QVERIFY(item("film-target")->property("value").toString().isEmpty());
        QVERIFY(!item("film-prepare")->isEnabled());
        choose("film-target", Qt::Key_Down);
        QTRY_COMPARE(item("film-target")->property("value").toString(), "sandbox:1790");
        item("film-stop")->setProperty("text", "Показать выбор города");
        click("film-sandboxes");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        click("rail-tools");
        click("entry-showcase");
        QTRY_VERIFY(item("film-stop") && item("film-stop")->isVisible());
        QCOMPARE(item("film-stop")->property("text").toString(), "Показать выбор города");
        QCOMPARE(item("film-number")->property("text").toString(), "5");
        QCOMPARE(item("film-target")->property("value").toString(), "sandbox:1790");
        click("film-setup-close");
        QVERIFY(!item("film-editor"));
    }

    /**
     * Обычная проверка требует только Qt. Сквозная строка появляется
     * в отдельном процессе, которому сервер тестов передал временный порт.
     */
    void delivery_data() {
        QTest::addColumn<int>("port");
        QTest::newRow("files") << 0;
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_SHOWCASE_TEST_PORT");
        if (port > 0 && qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")) {
            QTest::newRow("service") << port;
        }
    }

    /**
     * Кадр и файлы проходят всю цепочку Qt, C ABI, Go и HTTP с сессией.
     * Публикуем только снимок тестовой библиотеки и синтетические байты.
     */
    void delivery() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }

        QTest::failOnWarning(QRegularExpression(".*"));
        QFETCH(int, port);
        if (port) {
            fromService(port);
            return;
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        const QByteArray id = "11ab22cd33ef44aa";
        const auto route = "/api/showcase/" + id;
        fixture.respond("/api/plugins", R"({"plugins":[{"id":"showcase","enabled":true,
            "system":true,"nav":{"path":"/showcase","group":"tools","order":50}}]})");
        fixture.respond("/api/showcase/voices", R"({"engines":[]})");
        fixture.respond("/api/showcase", R"({"projects":[{"id":"11ab22cd33ef44aa",
            "title":"Как найти готовый ролик","state":"done","sceneCount":1,
            "targetLabel":"Тестовый проект","hasFinal":true}],"targets":[]})");

        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true, true);
        QCOMPARE(engine.rootObjects().size(), 1);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().first());
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1360, 860);
        QTRY_VERIFY(item("rail-tools") && item("rail-tools")->isVisible());
        click("rail-tools");
        click("entry-showcase");
        QTRY_VERIFY(item("film-row-0"));
        QTest::qWait(100);

        QByteArray frame;
        QBuffer buffer(&frame);
        QVERIFY(buffer.open(QIODevice::WriteOnly));
        QVERIFY(window->grabWindow().save(&buffer, "PNG"));
        const QByteArray movie = R"({"id":"11ab22cd33ef44aa","title":"Как найти готовый ролик",
            "schemaVersion":2,"revision":7,"recordingReady":true,
            "target":{"status":"ready","scope":{"targetLabel":"Тестовый проект"}},
            "scenes":[{"id":"scene-0000000001","order":1,"title":"Выбрать готовые ролики",
                "narration":"В разделе «Презентации» нажмите «Готовые».",
                "subtitleText":"Нажмите «Готовые».","screenId":"showcase","timing":{"totalMs":6000},
                "actions":[{"kind":"click","targetId":"finished"}],
                "frame":{"id":"frame-000000000001","kind":"frame","byteSize":SIZE}}],
            "latestFinal":{"current":true,"video":{"id":"final-000000000001","kind":"final",
                "durationMs":6000,"byteSize":5},"subtitles":{"id":"subtitles-000000000001",
                "kind":"subtitles","byteSize":3}}})";
        fixture.respond(route, QByteArray(movie).replace("SIZE", QByteArray::number(frame.size())));
        const auto artifacts = route + "/artifacts/";
        fixture.respond(artifacts + "frame-000000000001", frame, "image/png");
        fixture.respond(artifacts + "final-000000000001", "video", "video/mp4");
        fixture.respond(artifacts + "subtitles-000000000001", "srt", "application/x-subrip");

        click("film-row-0");
        QTRY_VERIFY(item("film-frame"));
        QTRY_COMPARE(item("film-frame")->property("status").toInt(), 1);
        QVERIFY(item("film-save-mp4")->isEnabled());
        QVERIFY(item("film-save-srt")->isVisible());
        snapshot("film-published");
        click("film-toggle-frame");
        QTRY_VERIFY(item("film-action-0")->isVisible());
        click("film-toggle-frame");
        QTRY_COMPARE(item("film-frame")->property("status").toInt(), 1);

        PageReader reader(fixture.port, this);
        QSignalSpy reply(&reader, &PageReader::received);
        const auto download = QUrl::fromLocalFile(config.filePath("export.mp4"));
        QVERIFY(!reader.fetchFilm(id, "final-000000000001", "mp4", QUrl("https://example.test/a.mp4")));
        QVERIFY(!reader.fetchFilm(id, "subtitles-000000000001", "srt", download));
        QVERIFY(reader.fetchFilm(id, "final-000000000001", "mp4", download));
        QVERIFY(!reader.fetchFilm(id, "final-000000000001", "mp4", download));
        QTRY_COMPARE(reply.size(), 1);
        QCOMPARE(reply.takeFirst().first().toMap().value("error").toString(), "");
        QFile output(download.toLocalFile());
        QVERIFY(output.open(QIODevice::ReadOnly));
        QCOMPARE(output.readAll(), "video");
        output.close();

        fixture.respond(artifacts + "final-000000000001", "bad", "video/mp4");
        QVERIFY(reader.fetchFilm(id, "final-000000000001", "mp4", download));
        QTRY_COMPARE(reply.size(), 1);
        QVERIFY(!reply.takeFirst().first().toMap().value("error").toString().isEmpty());
        QVERIFY(output.open(QIODevice::ReadOnly));
        QCOMPARE(output.readAll(), "video");

        const auto subtitles = QUrl::fromLocalFile(config.filePath("export.srt"));
        QVERIFY(reader.fetchFilm(id, "subtitles-000000000001", "srt", subtitles));
        QTRY_COMPARE(reply.size(), 1);
        QCOMPARE(reply.takeFirst().first().toMap().value("error").toString(), "");
        QFile srt(subtitles.toLocalFile());
        QVERIFY(srt.open(QIODevice::ReadOnly));
        QCOMPARE(srt.readAll(), "srt");
    }
};

QTEST_MAIN(ShowcaseTest)
#include "showcaseTest.moc"
