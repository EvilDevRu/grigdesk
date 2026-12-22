#include "connection_fixture.h"
#include "windowTest.h"
#include "video/recordings.h"

#include <QClipboard>
#include <QFile>
#include <QProcess>
#include <QStandardPaths>

class VideoTest final : public WindowTest {
    Q_OBJECT

    /**
     * Открываем через реальное меню инструментов, чтобы заодно проверить
     * регистрацию плагина и привязку к состоянию основного окна.
     */
    void open(QQmlApplicationEngine &engine, const QString &language = "ru") {
        loadClient(engine, 0, language, true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1400, 924);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-tools");
        click("entry-video");
        QTRY_VERIFY(item("videoPage"));
        QTRY_VERIFY(item("videoStart") && item("videoStart")->isEnabled());
    }

    /**
     * Короткая синтетическая запись с движением. Ограничиваем число потоков,
     * не читаем файлы, микрофон и камеру пользователя.
     */
    static bool sample(const QString &path) {
        const auto ffmpeg = QStandardPaths::findExecutable("ffmpeg");
        if (ffmpeg.isEmpty()) {
            return false;
        }
        const QStringList args = {
            "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=480x270:rate=12",
            "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
            "-t", "4", "-c:v", "mpeg4", "-threads", "1", "-q:v", "6", "-c:a", "aac", path
        };
        return QProcess::execute(ffmpeg, args) == 0;
    }

    /**
     * Сначала забираем оба файла по обычному multipart. Сегменты покрывают
     * только начало файлов, проверка ловит сдвиг второй части по концу речи.
     */
    static QByteArray respond(const QByteArray &path, const QByteArray &request, int &uploads) {
        if (path == "/api/plugins") {
            return R"({"plugins":[{"id":"video","enabled":true,"system":true,
                "nav":{"path":"/video","group":"tools","order":10},"values":{}}]})";
        }
        if (path == "/api/media/upload" && request.contains("Content-Type: multipart/form-data;")
            && request.contains("name=\"file\"") && request.contains("ftyp")) {
            return "{\"jobId\":\"upload-" + QByteArray::number(++uploads) + "\"}";
        }
        if (path == "/api/media/ingest/upload-1" || path == "/api/media/ingest/upload-2") {
            return R"({"status":"done","result":{"duration":4,"transcript":{"segments":[
                {"start":0,"end":0.5,"text":"Проверить макет"},
                {"start":1,"end":2,"text":"Согласовать цену"}
            ]}}})";
        }
        if (path == "/api/trackers") {
            return R"({"enabledIDs":[],"drivers":[]})";
        }
        return {};
    }

private slots:
    /**
     * Проверяем плеер, доступность ручного разбора без модели и переход
     * между частями. В сборке без Qt Multimedia остаются текст и черновики.
     */
    void localRecording() {
        QVERIFY(ConnectionFixture::isolated());
        if (QStandardPaths::findExecutable("ffmpeg").isEmpty()) {
            QSKIP("Для создания тестовой видеозаписи нужен ffmpeg");
        }
        QTemporaryDir tmp;
        QVERIFY(tmp.isValid());
        const auto first = tmp.filePath("Алтай 01.mp4");
        const auto second = tmp.filePath("Алтай 02.mp4");
        QVERIFY(sample(first));
        QVERIFY(QFile::copy(first, second));

        int uploads = 0;
        ConnectionFixture server;
        server.extra = [&uploads](const auto &path, const auto &request) {
            return respond(path, request, uploads);
        };
        server.install();
        server.listen();
        QQmlApplicationEngine engine;
        loadClient(engine, server.port, "ru", true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1400, 924);
        QTRY_VERIFY(item("rail-tools"));
        click("rail-tools");
        click("entry-video");
        QTRY_VERIFY(item("videoBrowse"));
        snapshot("video-empty");
        auto *session = window->property("video").value<QObject *>();
        QVERIFY(session);
        auto *queue = session->property("queue").value<QObject *>();
        QVERIFY(queue);
        const QVariantList files{
            QUrl::fromLocalFile(first).toString(),
            QUrl::fromLocalFile(second).toString()
        };
        QVERIFY(QMetaObject::invokeMethod(queue, "inspect", Q_ARG(QVariant, files)));
        QTRY_VERIFY(item("videoStart")->isEnabled());
        QVERIFY(!item("videoSuggest")->isEnabled());
        snapshot("video-files");
        click("videoStart");
        QTRY_VERIFY(item("videoCues"));
        QCOMPARE(uploads, 2);
        QTRY_COMPARE(item("videoCues")->property("count").toInt(), 4);
        click("videoCue4");
        QTRY_COMPARE(item("videoTime")->property("text").toString(), "00:05");
        if (window->property("multimedia").toBool()) {
            QObject *player = window->findChild<QObject *>("videoNativePlayer");
            QVERIFY(player);
            QTRY_COMPARE(player->property("source").toUrl(), QUrl::fromLocalFile(second));
            QTRY_VERIFY(player->property("position").toInt() >= 900);
            QTRY_VERIFY(player->property("hasVideo").toBool());
            QTRY_VERIFY(player->property("hasAudio").toBool());
            click("videoPlay");
            QTRY_VERIFY(player->property("playing").toBool());
            QTRY_VERIFY(player->property("position").toInt() >= 1400);
            click("videoPlay");
            QTRY_VERIFY(!player->property("playing").toBool());
            snapshot("video-playback");
            const auto frame = window->grabWindow();
            const auto scene = item("meetingPlayer")->mapToScene(QPointF(110, 150));
            const auto pixel = frame.pixelColor((scene * frame.devicePixelRatio()).toPoint());
            QVERIFY2(pixel.saturation() > 140, "Проигрыватель не вывел цветной кадр");
            click("videoCue2");
            QTRY_COMPARE(player->property("source").toUrl(), QUrl::fromLocalFile(first));
            QTRY_VERIFY(player->property("position").toInt() >= 900);
            click("videoPlay");
            QTRY_VERIFY(player->property("playing").toBool());
            QTRY_COMPARE_WITH_TIMEOUT(player->property("source").toUrl(), QUrl::fromLocalFile(second), 8000);
            QTRY_VERIFY(player->property("playing").toBool());
            click("videoPlay");
            QTRY_VERIFY(!player->property("playing").toBool());
            click("videoCue4");
            QTRY_COMPARE(item("videoTime")->property("text").toString(), "00:05");
        } else {
            QVERIFY(!item("videoPlay")->isEnabled());
            snapshot("video-no-player");
        }
        click("videoCueTask");
        QTRY_VERIFY(item("videoDraftTitle"));
        QCOMPARE(item("videoDraftTitle")->property("text").toString(), "Согласовать цену");
        QVERIFY(!item("videoSend")->isEnabled());
    }

    /**
     * Проходим путь от двух частей до проверки отправки. Демо изолировано
     * от живого трекера, кнопка подтверждения меняет только данные процесса.
     */
    void meeting() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        open(engine);
        QVERIFY(item("videoStart"));
        snapshot("video-record");
        window->resize(398, 846);
        snapshot("video-record-phone");
        window->resize(1400, 924);
        click("videoStart");
        QTRY_VERIFY(item("videoReviewDraft1"));
        QTRY_COMPARE(item("videoTime")->property("text").toString(), "08:42");
        snapshot("video-review");
        window->resize(398, 846);
        snapshot("video-review-phone");
        window->resize(1400, 924);
        click("videoMark2");
        QTRY_COMPARE(item("videoTime")->property("text").toString(), "15:06");
        click("videoMark1");
        QTRY_COMPARE(item("videoTime")->property("text").toString(), "08:42");
        click("videoReviewDraft1");
        QTRY_VERIFY(item("videoSend") && item("videoSend")->isEnabled());
        choose("videoGroup", Qt::Key_Down);
        choose("video-responsible", Qt::Key_Down);
        QVERIFY(!item("videoGroup")->property("value").toString().isEmpty());
        QVERIFY(!item("video-responsible")->property("value").toString().isEmpty());
        click("videoAttachClip");
        QTRY_VERIFY(item("videoWider") && item("videoWider")->isVisible());
        snapshot("video-tasks");
        window->resize(398, 846);
        snapshot("video-tasks-phone");
        window->resize(1400, 924);
        click("videoSend");
        QTRY_VERIFY(item("videoConfirm") && item("videoConfirm")->isVisible());
        snapshot("video-confirm");
        click("videoConfirm");
        QTRY_VERIFY(item("videoCreated") && item("videoCreated")->isVisible());
        QVERIFY(!item("videoSend")->isEnabled());
    }

    /**
     * На минимальной высоте страницы проверяем доступность основных
     * действий. Смена раскладки не сбрасывает позицию или черновик.
     */
    void narrowWindow() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        open(engine);
        window->resize(320, 340);
        QTRY_VERIFY(itemBounds("videoStep2").right() <= window->width());

        const auto firstStep = itemBounds("videoStep0");
        const auto lastStep = itemBounds("videoStep2");

        QVERIFY(!firstStep.isEmpty() && !lastStep.isEmpty());
        click("videoStart");
        QTRY_VERIFY(item("videoTime"));
        QTRY_VERIFY(item("videoStep2")->isEnabled());
        QTRY_VERIFY(item("videoCues")->height() > 80);
        QCOMPARE(itemBounds("videoStep0"), firstStep);
        QCOMPARE(itemBounds("videoStep2"), lastStep);
        QVERIFY(itemBounds("videoNew").left() >= lastStep.right());
        click("videoNew");
        QTRY_VERIFY(item("videoConfirm") && item("videoConfirm")->isVisible());
        click("videoCancel");
        click("videoStep0");
        QTRY_VERIFY(item("videoStart"));
        QCOMPARE(itemBounds("videoStep0"), firstStep);
        click("videoStep1");
        QTRY_VERIFY(item("videoTime"));
        QCOMPARE(itemBounds("videoStep2"), lastStep);
        snapshot("video-short");
        window->resize(320, 540);
        QTRY_VERIFY(item("videoToTasks") && item("videoToTasks")->isEnabled());
        snapshot("video-small");
        click("videoToTasks");
        QTRY_VERIFY(item("videoSend") && item("videoSend")->isEnabled());
        snapshot("video-small-draft");
        click("videoSend");
        QTRY_VERIFY(item("videoConfirm") && item("videoConfirm")->isVisible());
        snapshot("video-small-confirm");
        click("videoCancel");
        QTRY_VERIFY(item("videoSend")->isEnabled());
        window->resize(965, 620);
        snapshot("video-tablet");
        click("videoStep1");
        QTRY_VERIFY(item("videoTime"));
        QTRY_COMPARE(item("videoTime")->property("text").toString(), "08:42");
    }

    /**
     * Удаление пустой строки восстанавливает возможность отправить группу.
     * Отмена подтверждения оставляет все строки доступными для правки.
     */
    void batch() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        open(engine);
        click("videoStart");
        QTRY_VERIFY(item("videoReviewDraft1"));
        click("videoReviewDraft1");
        QTRY_VERIFY(item("videoBatch") && item("videoBatch")->isEnabled());
        click("videoAddDraft");
        QTRY_VERIFY(!item("videoBatch")->isEnabled());
        click("videoRemove");
        click("videoConfirm");
        QTRY_VERIFY(item("videoBatch")->isEnabled());
        click("videoBatch");
        click("videoCancel");
        QVERIFY(item("videoBatch")->isEnabled());
        click("videoBatch");
        snapshot("video-batch");
        click("videoConfirm");
        QTRY_VERIFY(item("videoCreated") && item("videoCreated")->isVisible());
        for (const auto *name : {"videoDraft0", "videoDraft1", "videoDraft2"}) {
            click(name);
            QTRY_VERIFY(item("videoCreated")->isVisible());
            QVERIFY(!item("videoSend")->isEnabled());
            QVERIFY(!item("videoRemove")->isEnabled());
        }
        QVERIFY(!item("videoBatch")->isEnabled());
    }

    /**
     * Вкладка разбора выгружается при переходе в чат. По возвращении
     * выбранный черновик, фильтр и привязка должны остаться в окне.
     */
    void returnFromChat() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        open(engine, "en");
        QVERIFY(item("videoStart"));
        click("videoStart");
        QTRY_VERIFY(item("videoReviewDraft1"));
        item("videoSearch")->setProperty("text", "цену за человека");
        QTRY_COMPARE(item("videoCues")->property("count").toInt(), 1);
        click("videoCopy");
        QVERIFY(QGuiApplication::clipboard()->text().contains("цену за человека"));
        QVERIFY(QGuiApplication::clipboard()->text().contains("кнопку бронирования"));
        click("videoTab1");
        QTRY_VERIFY(item("videoFullText")->isVisible());
        click("videoTab0");
        click("videoCueTask");
        QTRY_VERIFY(item("videoDraftTitle"));
        click("videoDraftTitle");
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QGuiApplication::clipboard()->setText("Price for the tour");
        QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier);
        click("rail-chats");
        QTRY_VERIFY(!item("videoPage"));
        click("rail-tools");
        click("entry-video");
        QTRY_VERIFY(item("videoDraftTitle"));
        QCOMPARE(item("videoDraftTitle")->property("text").toString(), "Price for the tour");
        click("videoStep1");
        QTRY_VERIFY(item("videoSearch"));
        QCOMPARE(item("videoSearch")->property("text").toString(), "цену за человека");
        click("videoNew");
        click("videoConfirm");
        QTRY_VERIFY(item("videoStart"));
        QVERIFY(!item("videoSearch"));
    }

    /**
     * Не открываем сетевые URL, каталоги и ссылки в качестве записи.
     * Путь результата выбирается отдельно, запись защищена от замены ссылки.
     */
    void files() {
        QTemporaryDir tmp;
        QVERIFY(tmp.isValid());
        const auto name = tmp.filePath("встреча 1.mp4");
        QFile file(name);
        QVERIFY(file.open(QFile::WriteOnly));
        QCOMPARE(file.write("video"), 5);
        file.close();
        const auto url = QUrl::fromLocalFile(name);
        const auto rows = Recordings::inspect({url}).value("rows").toList();
        QCOMPARE(rows.size(), 1);
        QCOMPARE(rows[0].toMap().value("bytes").toLongLong(), 5);
        QCOMPARE(rows[0].toMap().value("name").toString(), "встреча 1.mp4");
        QVERIFY(Recordings::inspect({QUrl("https://example.invalid/tour.mp4")}).contains("error"));
        QVERIFY(Recordings::inspect({QUrl::fromLocalFile(tmp.path())}).contains("error"));
        const auto link = tmp.filePath("alias.mp4");
        QVERIFY(QFile::link(name, link));
        QVERIFY(Recordings::inspect({QUrl::fromLocalFile(link)}).contains("error"));
        QVERIFY(!Recordings::saveText(url, "текст"));
        QFile transcript(tmp.filePath("meeting.txt"));
        QVERIFY(Recordings::saveText(QUrl::fromLocalFile(transcript.fileName()), "текст"));
        QVERIFY(transcript.open(QFile::ReadOnly));
        QCOMPARE(QString::fromUtf8(transcript.readAll()), "текст");
    }
};

QTEST_MAIN(VideoTest)
#include "videoTest.moc"
