#include "windowTest.h"
#include "audio/speechRecording.h"
#include "connection_fixture.h"
#include "chat/images.h"
#include "chat/textFormatter.h"
#include "testPlayer.h"
#include "testVideo.h"

#include <QAbstractItemModel>
#include <QJSValue>
#include <QBuffer>
#include <QClipboard>
#include <QDateTime>
#include <QDir>
#include <QElapsedTimer>
#include <QFile>
#include <QImageReader>
#include <QLibrary>
#include <QPointer>
#include <QQmlComponent>
#include <QQmlExpression>
#include <QQmlIncubationController>
#include <QRandomGenerator>
#include <QScopeGuard>
#include <QSet>
#include <QSignalBlocker>
#include <QSignalSpy>
#include <QTextBlock>
#include <QTextCursor>
#include <QTextLayout>
#include <QTimer>
#include <QUrlQuery>
#include <QtTest/qtestwheel.h>

namespace {

// Восемь секунд тишины PCM, моно 8 кГц, 16 бит. Середина дорожки позволяет
// проверить перемотку на паузе даже без звукового устройства в тестовом профиле.
QByteArray chatWave() {
    return QByteArray::fromHex(
        "5249464624f4010057415645666d74201000000001000100401f0000803e0000020010006461746100f40100")
        + QByteArray(128000, '\0');
}

/**
 * Сервер отдаёт одни и те же байты для ссылки и карточки. Исходник можно
 * удалить сразу после генерации, клиент получает ролик только через очередь.
 */
QByteArray chatVideo() {
    QTemporaryDir directory;
    QFile clip(directory.filePath("clip.mp4"));
    if (!directory.isValid() || !sampleVideo(clip.fileName()) || !clip.open(QFile::ReadOnly)) {
        return {};
    }

    return clip.readAll();
}

/**
 * Тестовая фикстура отвечает на запрос метаданных результатов теми же
 * именами и видом, что пришли в путях. Содержимое медиа здесь не читается.
 */
QByteArray mediaResultMeta(const QByteArray &request, const QString &kind, int size) {
    const auto boundary = request.indexOf("\r\n\r\n");
    const auto paths = QJsonDocument::fromJson(
        boundary < 0 ? QByteArray() : request.mid(boundary + 4)).object().value("paths").toArray();
    QJsonArray files;
    for (const auto &value : paths) {
        const auto path = value.toString();
        files.append(QJsonObject{{"path", path}, {"name", QFileInfo(path).fileName()},
            {"kind", kind}, {"size", size}, {"available", true}});
    }
    return QJsonDocument(QJsonObject{{"files", files}}).toJson();
}

const QByteArray mediaRoute = "/api/chat/release/media";

/**
 * Метаданные доступны сразу. Запросы самого файла учитываем отдельно,
 * чтобы заметить фоновую загрузку и повторное скачивание при сохранении.
 */
void serveMediaResults(ConnectionFixture &fixture, const QString &text, const QByteArray &bytes,
                       const QByteArray &mime, QList<QByteArray> &requests) {
    const QJsonArray rows{QJsonObject{{"role", "assistant"}, {"text", text}}};
    const QJsonObject chat{{"id", "release"}, {"messages", rows}, {"revision", 1}};
    const QJsonObject slice{{"offset", 0}, {"end", 1}, {"total", 1}};
    const auto kind = QString::fromLatin1(mime.split('/').first());
    const auto size = bytes.size();

    fixture.install();
    fixture.listen();
    fixture.keepEvents = true;
    fixture.respond(ConnectionFixture::history,
                    QJsonDocument(QJsonObject{{"chat", chat}, {"window", slice}}).toJson());
    fixture.respond(mediaRoute, bytes, mime);
    fixture.extra = [&requests, kind, size](const QByteArray &path, const QByteArray &request) {
        if (path == "/api/chat/release/results/meta") {
            return mediaResultMeta(request, kind, size);
        }
        if (path == mediaRoute || path == "/api/chat/release/results/file"
            || path.startsWith("/api/chat/attachment/")) {
            requests.append(request);
        }

        return QByteArray{};
    };
}

/**
 * Фиксируем отправку в тестовый разговор и завершаем тот же ход при опросе.
 * Остальные маршруты остаются у фикстуры конкретного сценария.
 */
QByteArray acceptChatTurn(const QByteArray &path, const QByteArray &request, QList<QJsonObject> &posts) {
    if (path == "/api/chat") {
        const auto payload = request.mid(request.indexOf("\r\n\r\n") + 4);
        posts.append(QJsonDocument::fromJson(payload).object());
        const auto id = posts.last()["turnId"];
        return QJsonDocument(QJsonObject{{"accepted", true}, {"turnId", id}}).toJson();
    }
    if (path == "/api/chat/turns" && !posts.isEmpty()) {
        const auto id = posts.last()["turnId"].toString();
        const QJsonObject turn{{"chatKey", "release"}, {"state", "done"}};
        return QJsonDocument(QJsonObject{{"turns", QJsonObject{{id, turn}}}}).toJson();
    }
    return {};
}

}

// Изолированная очередь выхода позволяет задержать ответ сервера
// и проверить повторный системный крестик без обращения к установленному серверу.
class ExitReader final : public QObject {
    Q_OBJECT

public:
    QStringList requests;

    Q_INVOKABLE void fetch(const QVariantMap &query) {
        requests.append(query.value("kind").toString());
    }

signals:
    void received(const QVariantMap &page);
};

// Вместо устройства записываем 75 секунд тишины. Настоящий клиент готовит WAV
// и отправляет его только на изолированный сервер после нажатия «Стоп».
class TestMicrophone final : public QObject {
    Q_OBJECT

public:
    int starts = 0;
    SpeechRecording recording;

    Q_INVOKABLE void start() {
        ++starts;
        QVERIFY(recording.append(QByteArray(75 * 32000, '\0')));
    }

    Q_INVOKABLE void stop(bool discard) {
        if (discard) {
            discardParts();
            emit captured({}, true, false);
            return;
        }
        QVERIFY(recording.rewind());
        nextPart();
    }

    Q_INVOKABLE void discardParts() {
        recording = SpeechRecording();
    }

    Q_INVOKABLE void nextPart() {
        const auto pcm = recording.take();
        emit captured(QString::fromLatin1(pcm.toBase64()), false, recording.more());
    }

signals:
    void captured(const QString &pcm, bool cancelled, bool more);
};

class HistoryTest final : public WindowTest {
    Q_OBJECT

    /**
     * Встроенные проект и каталог дают настоящий экран без личного профиля.
     * Для проверок ленты заменяем только полученную порцию истории.
     */
    void open(QQmlApplicationEngine &engine, const QString &language = "ru") {
        QTest::failOnWarning(QRegularExpression(".*"));
        loadClient(engine, 0, language, true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1370, 980);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("messageProvider-4"));
    }

    /**
     * Даты всегда относятся к одному дню, независимо от часового пояса машины.
     * Настройки следующего хода в тесте отличаются от автора исторического ответа.
     */
    QVariantMap row(const QString &role, const QString &text, int minute = 31) {
        const auto day = QDate::currentDate();
        const auto stamp = QDateTime(day, QTime(17, minute)).toMSecsSinceEpoch();
        return {
            {"role", role},
            {"text", text},
            {"files", QVariantList{}},
            {"actions", QVariantList{}},
            {"changed", ""},
            {"provider", ""},
            {"modelName", ""},
            {"actualModel", ""},
            {"runId", ""},
            {"blockId", ""},
            {"sentAt", stamp},
            {"stopped", false},
            {"startedAt", 0}
        };
    }

    QVariantMap tool(const QString &name, qint64 at, const QString &status = "done") {
        return {
            {"title", name},
            {"at", at},
            {"status", status}
        };
    }

    /**
     * Доставляем снимок через тот же сигнал, что и асинхронный адаптер.
     * Тест не использует настройки машины и не читает историю настоящих чатов.
     */
    void replace(const QVariantList &rows) {
        auto readers = window->property("readers").toMap();
        auto *history = readers.value("history").value<PageReader *>();
        QVERIFY(history);
        auto chat = window->property("selected").toMap();
        chat["title"] = "Проверка импорта";
        QVERIFY(!chat.value("id").toString().isEmpty());
        history->received({
            {"chat", chat},
            {"rows", rows},
            {"cursor", ""}
        });
        QTest::qWait(100);
    }

    /**
     * При входе по ключу дожидаемся рабочей области внутри оболочки.
     * Она доступна и на чистом профиле, когда ещё нечего выбрать в списке.
     */
    void openServerWindow(QQmlApplicationEngine &engine, int port, int width, bool withMedia = false) {
        window = nullptr;
        // У изолированного профиля может не быть звуковой карты или службы PulseAudio.
        // Ошибки разметки и управления плеером остаются ошибками теста.
        QTest::failOnWarning(QRegularExpression(withMedia ? "qrc:/|\\.qml:" : ".*"));
        loadClient(engine, port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(width, 960);
    }

    /**
     * Для проверки уже существующего чата открываем первую карточку.
     * Переходим к сценарию после получения первой страницы истории.
     */
    void openServer(QQmlApplicationEngine &engine, int port, int width, bool withMedia = false) {
        openServerWindow(engine, port, width, withMedia);
        QVERIFY(window);
        QTRY_VERIFY(item("card-0"));
        click("card-0");
        QTRY_VERIFY(window->property("ready").toBool());
    }

    /**
     * У каждого теста свой каталог записанных чатов, чтобы создание не меняло
     * общие карточки демо. Историю возвращаем с проектом и моделью из реального PATCH.
     */
    void serveNewChats(ConnectionFixture &fixture, QList<QJsonObject> &created) {
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.respond("/api/providers", R"({"providers":[{
            "id":"custom","available":true,"models":[{"id":"Model"}]}]})");
        fixture.respond("/api/projects", R"({"projects":[{"id":"atlas","title":"Atlas"}]})");
        fixture.respond("/api/browser/server", R"({"target":"server","tabs":[]})");
        fixture.extra = [&created](const QByteArray &path, const QByteArray &request) {
            if (!path.startsWith("/api/chat/store/chat/") || path == ConnectionFixture::history) {
                return QByteArray{};
            }

            const auto id = QString::fromUtf8(path.split('/').last());
            if (request.startsWith("PATCH ")) {
                const auto body = request.mid(request.indexOf("\r\n\r\n") + 4);
                auto head = QJsonDocument::fromJson(body).object().value("patch").toObject();
                head["id"] = id;
                head["revision"] = 1;
                head["updatedAt"] = QDateTime::currentMSecsSinceEpoch();
                created.append(head);
                return QJsonDocument(QJsonObject{{"head", head}}).toJson();
            }

            if (created.isEmpty() || created.last().value("id").toString() != id) {
                return QByteArray{};
            }
            auto chat = created.last();
            chat["messages"] = QJsonArray{};
            return QJsonDocument(QJsonObject{
                {"serverHistoryProtocol", 1},
                {"chat", chat},
                {"window", QJsonObject{{"offset", 0}, {"end", 0}, {"total", 0}}}
            }).toJson();
        };
    }

    /**
     * Ищем подпись в документе видимого делегата. Индекс символа нужен
     * для клика по ссылке после переноса строк на узком экране.
     */
    QQuickItem *findText(QQuickItem *root, const QString &label, int &position) {
        if (auto *edit = root->property("textDocument").value<QQuickTextDocument *>()) {
            const auto cursor = edit->textDocument()->find(label);
            if (!cursor.isNull()) {
                position = cursor.selectionStart() + 2;
                return root;
            }
        }
        for (auto *child : root->childItems()) {
            if (auto *found = findText(child, label, position)) {
                return found;
            }
        }
        return nullptr;
    }

    /**
     * Проверяем именно подсветку фрагментов в документе Qt. Окраска
     * всей строки результата сама по себе эту проверку не пройдёт.
     */
    int marked(QQuickItem *root, const QString &label) {
        int position = 0;
        auto *text = root ? findText(root, label, position) : nullptr;
        if (!text) {
            return -1;
        }

        auto *doc = text->property("textDocument").value<QQuickTextDocument *>()->textDocument();
        int count = 0;
        for (auto block = doc->begin(); block.isValid(); block = block.next()) {
            const auto formats = block.layout()->formats();
            for (const auto &range : formats) {
                if (range.format.background().style() != Qt::NoBrush
                    && !block.text().mid(range.start, range.length).compare(label, Qt::CaseInsensitive)) {
                    ++count;
                }
            }
        }
        return count;
    }

    /**
     * Координаты берём из свёрстанного текста. Так мышь попадает в нужный
     * символ и после переноса строки, изменения масштаба или смены шрифта.
     */
    QPoint textPoint(QQuickItem *edit, int position) {
        QRectF area;
        if (!QMetaObject::invokeMethod(edit, "positionToRectangle", Q_RETURN_ARG(QRectF, area),
                                       Q_ARG(int, position))) {
            return {};
        }

        return edit->mapToScene(area.center()).toPoint();
    }

    /**
     * Нажатие на текст проходит через TextEdit и обработчик самого чата.
     * Прямой вызов метода плеера пропустил бы потерю адреса при разборе Markdown.
     */
    void clickLink(const QString &label, Qt::MouseButton button = Qt::LeftButton) {
        QTRY_VERIFY(item("message-0"));
        QTest::qWait(60);
        int position = 0;
        auto *edit = findText(item("message-0"), label, position);
        QVERIFY2(edit, qPrintable(label));
        const auto point = textPoint(edit, position);
        QVERIFY(itemBounds("thread").contains(point));
        QTest::mouseClick(window, button, Qt::NoModifier, point);
    }

    /**
     * Принимаем предложенное диалогом имя только в пустой папке тестового профиля.
     * Сравниваем файл побайтно и удаляем его даже в случае ошибки проверки.
     */
    void verifyMediaSave(QObject *dialog, const QString &name, const QByteArray &expected) {
        QTRY_VERIFY(dialog->property("visible").toBool());
        QFile result(dialog->property("selectedFile").toUrl().toLocalFile());
        QCOMPARE(result.fileName(), QDir::homePath() + "/Downloads/" + name);
        QVERIFY(!result.exists());
        const auto cleanup = qScopeGuard([&result]() {
            result.remove();
        });
        QVERIFY(QMetaObject::invokeMethod(dialog, "accept"));
        QTRY_VERIFY(result.exists());
        QVERIFY(result.open(QFile::ReadOnly));
        QCOMPARE(result.readAll(), expected);
    }

    /**
     * У синтетической видеотаблицы насыщенные полосы разных цветов.
     * Проверяем сам кадр, чтобы поймать пустой видеовыход при работающем таймере.
     */
    bool videoPainted() {
        const auto bounds = itemBounds("chatVideoFrame");
        if (bounds.isEmpty()) {
            return false;
        }
        const auto frame = window->grabWindow();
        // Как и в snapshot(), берём плотность окна. У программного кадра
        // метка масштаба может остаться равной единице даже на экране HiDPI.
        const auto scale = window->devicePixelRatio();
        const auto area = QRectF(bounds.topLeft() * scale, bounds.size() * scale).toAlignedRect();
        const auto picture = frame.copy(area).scaled(32, 18);
        int saturated = 0;
        for (int y = 0; y < picture.height(); ++y) {
            for (int x = 0; x < picture.width(); ++x) {
                const auto pixel = picture.pixelColor(x, y);
                if (pixel.saturation() > 140 && pixel.value() > 120) {
                    ++saturated;
                }
            }
        }
        return saturated > 40;
    }

    /**
     * Один декодер показывает кадр в ленте и поверх всего окна.
     * Уход по Escape восстанавливает прежнее окно и позицию на паузе.
     */
    void verifyVideoControls(QQuickItem *media, const QString &host, const QString &name) {
        QTRY_VERIFY(media->property("video").toBool());
        QTRY_VERIFY(media->property("playing").toBool());
        QTRY_VERIFY(item("chatMediaSeek")->isEnabled());
        QTRY_VERIFY(itemBounds(host).contains(itemBounds("chatVideoFrame")));
        QTRY_VERIFY(videoPainted());

        click("chatMediaToggle");
        QTRY_VERIFY(!media->property("playing").toBool());
        click("chatMediaSeek");
        QTRY_VERIFY(item("chatMediaSeek")->property("value").toInt() >= 1500);
        const auto position = item("chatMediaSeek")->property("value").toInt();
        const auto original = window->visibility();
        auto *player = media->property("player").value<QObject *>();
        QVERIFY(player);
        QTRY_VERIFY(player->property("receivedFrame").toBool());
        QTRY_VERIFY(item("chatMediaMute")->isVisible());
        click("chatMediaMute");
        QVERIFY(player->property("muted").toBool());
        click("chatMediaMute");
        QVERIFY(!player->property("muted").toBool());
        snapshot(name + "-paused", host);

        click("chatMediaFull");
        QTRY_COMPARE(window->visibility(), QWindow::FullScreen);
        QTRY_VERIFY(item("chatVideoScreen") && item("chatVideoScreen")->isVisible());
        QTRY_VERIFY(itemBounds("chatVideoFrame").width() >= window->width() - 2);
        QTRY_VERIFY(videoPainted());
        snapshot(name + "-full", "chatVideoScreen");

        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_COMPARE(window->visibility(), original);
        QTRY_VERIFY(!media->property("expanded").toBool());
        QTRY_VERIFY(itemBounds(host).contains(itemBounds("chatVideoFrame")));
        QCOMPARE(media->property("player").value<QObject *>(), player);
        QVERIFY(!media->property("playing").toBool());
        QCOMPARE(item("chatMediaSeek")->property("value").toInt(), position);
        QTRY_VERIFY(videoPainted());
        snapshot(name + "-return", host);
    }

    /**
     * На узком экране кнопки остаются внутри панели. Полноэкранный слой
     * принимает команды перемотки и паузы, а после выхода снова доступен кадр.
     */
    void verifyVideoKeys(QQuickItem *media) {
        window->resize(390, 844);
        QTRY_VERIFY(itemBounds("chatMedia").contains(itemBounds("chatMediaFull")));
        QTRY_VERIFY(itemBounds("chatMedia").contains(itemBounds("chatMediaClose")));
        snapshot("video-phone", "conversation");
        click("chatMediaFull");
        QTRY_VERIFY(media->property("expanded").toBool());
        QTest::keyClick(window, Qt::Key_Left);
        QTRY_VERIFY(item("chatMediaSeek")->property("value").toInt() < 500);
        QTest::keyClick(window, Qt::Key_Space);
        QTRY_VERIFY(media->property("playing").toBool());
        QTest::keyClick(window, Qt::Key_Space);
        QTRY_VERIFY(!media->property("playing").toBool());
        click("chatMediaFull");
        QTRY_VERIFY(!media->property("expanded").toBool());
        QTRY_VERIFY(videoPainted());
        click("chatVideoFrame");
        QTRY_VERIFY(media->property("playing").toBool());
    }

    /**
     * Моделируем порции по двадцать реплик. После добавления сообщения
     * границы сдвигаются, а после очистки прежние курсоры теряют смысл.
     */
    static QByteArray historyWindow(int total, const QByteArray &request, int epoch = -1) {
        const auto url = QUrl::fromEncoded(request.split(' ').value(1));
        const QUrlQuery query(url);
        const auto before = query.queryItemValue("before");
        const auto limit = query.queryItemValue("limit").toInt();
        const int end = before.isEmpty() ? total : before.toInt();
        const int offset = qMax(0, end - (limit ? qMin(20, limit) : 20));
        QJsonArray rows;
        for (int i = offset; i < end; ++i) {
            rows.append(QJsonObject{
                {"role", "user"},
                {"text", QString("Строка №%1.").arg(i + 1)}
            });
        }
        return QJsonDocument(QJsonObject{
            {"chat", QJsonObject{
                {"id", "release"},
                {"revision", total ? total : 42},
                {"messages", rows}
            }},
            {"window", QJsonObject{
                {"offset", offset},
                {"end", end},
                {"total", total},
                {"historyEpoch", epoch < 0 ? (total ? 0 : 1) : epoch},
                {"hasOlder", offset > 0},
                {"before", offset ? QString::number(offset) : QString()}
            }}
        }).toJson();
    }

    /**
     * Окно готовых строк режется по курсору так же, как historyWindow, но с
     * произвольным содержимым и поколением. Ответ строится в момент выпуска,
     * поэтому удержанный запрос видит изменившийся сервер.
     */
    static QByteArray slice(const QVariantList &rows, const QByteArray &request, int epoch = 0) {
        const auto url = QUrl::fromEncoded(request.split(' ').value(1));
        const QUrlQuery query(url);
        const auto before = query.queryItemValue("before");
        const int end = before.isEmpty() ? rows.size() : before.toInt();
        const int offset = qMax(0, end - 20);
        QJsonArray messages;
        for (int i = offset; i < end; ++i) {
            messages.append(QJsonObject::fromVariantMap(rows[i].toMap()));
        }
        return QJsonDocument(QJsonObject{
            {"chat", QJsonObject{{"id", "release"}, {"revision", 42}, {"messages", messages}}},
            {"window", QJsonObject{
                {"offset", offset},
                {"end", end},
                {"total", rows.size()},
                {"historyEpoch", epoch},
                {"hasOlder", offset > 0},
                {"before", offset ? QString::number(offset) : QString()}
            }}
        }).toJson();
    }

    /**
     * Разная высота реплик, разделители дат и пояснения на границе порций.
     * Каждые шесть строк: вопрос, пояснение и итог одного запуска. День меняется
     * каждые семь строк со сдвигом, поэтому у прежней первой строки последнего
     * окна после вставки ранней порции пропадает разделитель, а её раскрытая
     * группа дополняется пояснением, оставшимся на прошлой странице.
     */
    static QVariantList richRows(int total) {
        QVariantList rows;
        const auto base = QDateTime(QDate::currentDate().addDays(-40), QTime(9, 0)).toMSecsSinceEpoch();
        for (int i = 0; i < total; ++i) {
            const int run = i / 6;
            const qint64 stamp = base + ((i + 2) / 7) * 86400000LL + (i % 7) * 60000;
            if (i % 6 == 0) {
                rows.append(QVariantMap{
                    {"role", "user"},
                    {"text", "Вопрос №" + QString::number(i + 1) + "."},
                    {"sentAt", stamp}
                });
                continue;
            }
            QJsonObject answer{
                {"role", "assistant"},
                {"runId", "run-" + QString::number(run)},
                {"modelRef", QJsonObject{{"provider", "custom"}, {"model", "Model"}}},
                {"sentAt", stamp},
                {"startedAt", stamp - 120000}
            };
            QString text = "Ответ №" + QString::number(i + 1) + ".";
            for (int line = 0; line < i % 4; ++line) {
                text += "\n\nПодробное пояснение абзаца на несколько строк текста.";
            }
            answer["text"] = text;
            if (i % 6 == 1) {
                answer["kind"] = "assistant-block";
                answer["assistantMessageId"] = "block-" + QString::number(run);
                answer["text"] = "Пояснение №" + QString::number(i + 1) + " перед итогом.";
            } else {
                const auto id = "t" + QString::number(i);
                answer["steps"] = QJsonArray{
                    QJsonObject{{"k", "tool"}, {"name", "Read"}, {"id", id}, {"at", stamp - 90000}},
                    QJsonObject{{"k", "res"}, {"id", id}, {"at", stamp - 80000}, {"ok", true}},
                    QJsonObject{{"k", "text"}, {"id", "block-" + QString::number(run)},
                        {"at", stamp - 60000}}
                };
            }
            rows.append(answer.toVariantMap());
        }
        return rows;
    }

    /**
     * Настоящее колесо над точкой окна: угол 120 на шаг либо pixelDelta тачпада.
     * Положительное вращение читает более ранние строки.
     */
    void wheel(const QPoint &point, int steps, bool pad = false) {
        for (int i = 0; i < qAbs(steps); ++i) {
            const int sign = steps > 0 ? 1 : -1;
            QTest::wheelEvent(window, QPointF(point), pad ? QPoint() : QPoint(0, 120 * sign),
                              pad ? QPoint(0, 40 * sign) : QPoint(), Qt::NoModifier);
            QTest::qWait(12);
        }
        QTest::qWait(60);
    }

    /**
     * Точка над областью прокрутки в долях её ширины и высоты: поля и колонка.
     */
    QPoint overThread(qreal fx, qreal fy) {
        const auto bounds = itemBounds("thread");
        return QPoint(qRound(bounds.left() + fx * bounds.width()),
                      qRound(bounds.top() + fy * bounds.height()));
    }

    qreal contentY() {
        return item("thread")->property("contentY").toReal();
    }

    /**
     * Локализованная надпись чата по ключу каталога qt.json.
     */
    QString label(const QString &key) {
        const auto value = item("conversation")->property("labels");
        if (value.metaType() == QMetaType::fromType<QJSValue>()) {
            return value.value<QJSValue>().property(key).toString();
        }
        if (value.canConvert<QVariantMap>()) {
            return value.toMap().value(key).toString();
        }
        auto *labels = value.value<QObject *>();
        return labels ? labels->property(key.toUtf8()).toString() : QString();
    }

    /**
     * Экранная координата текста реплики: точка чтения, а не край делегата.
     * Отрицательное значение за пределами экрана означает отсутствие точки.
     */
    qreal readingY(const QString &name) {
        auto *row = item(name);
        auto *anchor = row ? row->property("readingAnchor").value<QQuickItem *>() : nullptr;
        return anchor ? anchor->mapToScene(QPointF()).y() : -1e6;
    }

    /**
     * Текст строки модели по индексу, даже если делегат ещё не создан:
     * так проверяются новые ответы за пределами видимой области.
     */
    QString threadText(int index) {
        auto *thread = item("thread");
        auto *model = thread ? qobject_cast<QAbstractItemModel *>(
            thread->property("model").value<QObject *>()) : nullptr;
        if (!model || index < 0 || index >= model->rowCount()) {
            return {};
        }
        const auto roles = model->roleNames();
        for (auto role = roles.cbegin(); role != roles.cend(); ++role) {
            if (role.value() == "text") {
                return model->data(model->index(index, 0), role.key()).toString();
            }
        }
        return {};
    }

    /**
     * Ждём окончания инерции колеса и свайпа: замер якоря до остановки
     * сравнивал бы разные моменты движения.
     */
    bool settledThread() {
        auto *thread = item("thread");
        if (!thread) {
            return false;
        }
        return QTest::qWaitFor([thread] {
            return !thread->property("moving").toBool()
                && !thread->property("flicking").toBool();
        }, 5000);
    }

    /**
     * Порция и фоновая сверка должны закончиться до проверки следующего чтения.
     * Отложенное повторное чтение также относится к текущей проверке.
     */
    bool settleHistory() {
        auto *thread = item("thread");
        auto *model = thread ? qobject_cast<QObject *>(
            thread->property("model").value<QObject *>()) : nullptr;
        if (!model) {
            return false;
        }
        return QTest::qWaitFor([model] {
            return !model->property("loading").toBool()
                && !model->property("refreshing").toBool()
                && !model->property("refreshPending").toBool();
        }, 5000);
    }

    /**
     * Вертикальная полоса — прямой ребёнок списка; ищем по типу, поскольку
     * у штатного стиля нет objectName.
     */
    QQuickItem *scrollBar() {
        for (auto *child : item("thread")->childItems()) {
            if (child->inherits("QQuickScrollBar")) {
                return child;
            }
        }
        return nullptr;
    }

    /**
     * Вложенная горизонтальная прокрутка кода и таблицы: ищем Flickable
     * внутри готового содержимого сообщения.
     */
    QQuickItem *childFlickable(QQuickItem *root) {
        for (auto *child : root->childItems()) {
            if (child->inherits("QQuickFlickable")) {
                return child;
            }
            if (auto *found = childFlickable(child)) {
                return found;
            }
        }
        return nullptr;
    }

    /**
     * Ключ берём у делегата списка. После нового сообщения карточка может
     * сменить позицию, а названия двух чатов могут совпадать.
     */
    QString cardId(int index) {
        auto *card = item("card-" + QString::number(index));
        return card ? card->parentItem()->property("key").toString() : QString();
    }

    QString preview(int index = 0) {
        auto *caption = item("chatPreview-" + QString::number(index));
        return caption ? caption->property("source").toString() : QString();
    }

    /**
     * В небольшой тестовой выборке все карточки помещаются в окне.
     * Сверяем именно видимые кольца, включая чаты с других устройств.
     */
    QSet<QString> runningIds() {
        QSet<QString> ids;
        for (int index = 0; ; ++index) {
            const auto id = cardId(index);
            if (id.isEmpty()) {
                break;
            }
            auto *ring = item("chatRing-" + QString::number(index));
            if (ring && ring->isVisible()) {
                ids.insert(id);
            }
        }
        return ids;
    }

    /**
     * Эталон для окна — серверный фильтр working=1 того же подключения. Читает
     * отдельная очередь, чтобы не смешиваться с пагинацией самой модели.
     */
    void serverWorking(QQmlApplicationEngine &engine, QSet<QString> &ids) {
        auto readers = window->property("readers").toMap();
        auto *source = readers.value("runningChats").value<PageReader *>();
        QVERIFY(source);
        auto *reader = source->independent(&engine);
        QSignalSpy spy(reader, &PageReader::received);
        reader->fetch({
            {"module", "chats"},
            {"kind", "list"},
            {"filter", "working"},
            {"archived", false},
            {"search", ""},
            {"project", ""}
        });
        QVERIFY(spy.wait(10000));
        const auto page = spy.first().first().toMap();
        QVERIFY2(page.value("error").toString().isEmpty(), qPrintable(page.value("error").toString()));
        for (const auto &row : page.value("rows").toList()) {
            ids.insert(row.toMap().value("id").toString());
        }
    }

    /**
     * Открываем карточку по ключу из текущей выдачи сервера.
     * Все чаты сценария видны без прокрутки.
     */
    void clickCardById(const QString &id) {
        for (int index = 0; ; ++index) {
            const auto key = cardId(index);
            if (key.isEmpty()) {
                break;
            }
            if (key == id) {
                click("card-" + QString::number(index));
                return;
            }
        }
        QFAIL(qPrintable("Нет карточки " + id));
    }

private slots:
    /**
     * Меняем порт при получении первого poll сервером. Независимая очередь
     * отбрасывает его ответ, а действующий наблюдатель опрашивает второй порт.
     */
    void monitorFollowsPort() {
        QVERIFY(ConnectionFixture::isolated());
        ConnectionFixture previous;
        ConnectionFixture current;
        previous.install();
        previous.listen();
        current.listen();

        QQmlApplicationEngine engine;
        PageReader source(previous.port, &engine);
        auto *reader = source.independent(&engine);
        QSignalSpy replies(reader, &PageReader::received);
        QSignalSpy resets(reader, &PageReader::invalidated);
        QQmlComponent component(&engine, QUrl("qrc:/ui/state/OperationMonitor.qml"));
        const QVariantMap query{{"module", "chats"}, {"chatId", "sample"}, {"turnId", "turn"}};
        const std::unique_ptr<QObject> observer(component.createWithInitialProperties({
            {"reader", QVariant::fromValue(reader)}, {"request", query}, {"interval", 100}
        }));
        QVERIFY2(observer, qPrintable(component.errorString()));
        connect(reader, &PageReader::received, observer.get(), [&observer]() {
            observer->setProperty("request", QVariant());
        });

        int previousPolls = 0;
        int currentPolls = 0;
        previous.extra = [&](const QByteArray &path, const QByteArray &) {
            if (path == "/api/chat/turns") {
                ++previousPolls;
                source.usePort(current.port);
                return QByteArray(R"({"turns":{"turn":{"chatKey":"sample","state":"done"}}})");
            }
            return QByteArray{};
        };
        current.extra = [&](const QByteArray &path, const QByteArray &) {
            if (path == "/api/chat/turns") {
                ++currentPolls;
                return QByteArray(R"({"turns":{"turn":{"chatKey":"sample","state":"accepting"}}})");
            }
            return QByteArray{};
        };

        QTRY_COMPARE(replies.count(), 1);
        QCOMPARE(previousPolls, 1);
        QCOMPARE(currentPolls, 1);
        QCOMPARE(resets.count(), 1);
        QCOMPARE(replies.first().first().toMap().value("state").toString(), "accepting");
    }

    /**
     * Подтверждение обязательно до Stop. Отмена и новый запрос не должны
     * унаследовать согласие, после Stop окно остаётся до получения итога.
     */
    void desktopExit() {
        ExitReader reader;
        QQmlApplicationEngine engine;
        open(engine);
        window->resize(1100, 740);
        QVERIFY(window->setProperty("exitReader", QVariant::fromValue(&reader)));
        const QVariantList rows = {
            QVariantMap{{"kind", "chat"}, {"title", "Поиск по каталогу"}, {"detail", "Codex"}},
            QVariantMap{{"kind", "background"}, {"title", "Проверка сборки"}, {"detail", "Codex"}},
            QVariantMap{{"kind", "pipeline"}, {"title", "Обновление витрины"}, {"detail", "#142"}},
            QVariantMap{{"kind", "queued"}, {"title", "Импорт остатков"}, {"detail", ""}}
        };
        QVERIFY(!window->close());
        QCOMPARE(reader.requests, QStringList{"inspect"});
        reader.received({{"phase", "confirm"}, {"rows", rows}});
        QTRY_VERIFY(item("confirmExit") && item("confirmExit")->isVisible());
        snapshot("exit-confirm", "exitDialog");
        QVERIFY(!window->close());
        QCOMPARE(reader.requests.size(), 1);
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("confirmExit") || !item("confirmExit")->isVisible());
        QVERIFY(!window->close());
        QCOMPARE(reader.requests.size(), 2);
        reader.received({{"phase", "confirm"}, {"rows", rows}});
        click("confirmExit");
        QCOMPARE(reader.requests.last(), "stop");
        snapshot("exit-stop", "exitDialog");
        reader.received({{"phase", "drain"}, {"rows", rows.mid(0, 2)}});
        QCOMPARE(reader.requests.last(), "drain");
        snapshot("exit-drain", "exitDialog");
        QTest::keyClick(window, Qt::Key_Escape);
        QVERIFY(!window->close());
        QCOMPARE(reader.requests.size(), 4);
        reader.received({{"phase", "done"}});
        QTRY_VERIFY(!window->isVisible());
    }

    /**
     * Закрываем либо рабочее окно, либо форму подключения после отключения.
     * В обоих случаях локальный сервер по-прежнему принадлежит клиенту.
     */
    void desktopExitWindows_data() {
        QTest::addColumn<bool>("disconnectFirst");
        QTest::newRow("workspace") << false;
        QTest::newRow("landing") << true;
    }

    /**
     * Qt при выходе закрывает и скрытое окно запуска. Проверяем возврат из exec(),
     * поскольку рабочее окно исчезает даже при отмене выхода другим окном.
     */
    void desktopExitWindows() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        QFETCH(bool, disconnectFirst);
        QTest::failOnWarning(QRegularExpression(".*"));

        ConnectionFixture fixture;
        fixture.waitForParent = true;
        fixture.install();

        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_COMPARE(fixture.launches(), 1);
        fixture.listen();

        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        auto *landing = root->property("landing").value<QQuickWindow *>();
        QVERIFY(landing && !landing->isVisible());

        auto *reader = window->property("exitReader").value<PageReader *>();
        QVERIFY(reader);
        QSignalSpy replies(reader, &PageReader::received);

        if (disconnectFirst) {
            click("connectionStatus");
            click("disconnectComputer");
            QTRY_VERIFY(!root->property("workspace").value<QObject *>());
            activate(landing);
        }

        QTimer::singleShot(5000, &engine, []() {
            QCoreApplication::exit(1);
        });

        QVERIFY(!window->close());
        QCOMPARE(QGuiApplication::exec(), 0);
        QVERIFY(!window->isVisible());
        QCOMPARE(replies.size(), 2);
        QCOMPARE(replies.first().first().toMap().value("phase").toString(), "drain");
        QCOMPARE(replies.last().first().toMap().value("phase").toString(), "done");
    }

    /**
     * Действие продолжения относится только к прерванному хвосту истории.
     * Ручная остановка и более поздний ответ его не предлагают.
     */
    void resumeInterrupted() {
        QQmlApplicationEngine engine;
        open(engine);
        auto cut = row("assistant", "Прервано");
        cut["stopped"] = true;
        cut["interrupted"] = true;
        cut["provider"] = "codex";
        cut["actions"] = QVariantList{tool("Изменён файл", cut["sentAt"].toLongLong() - 15000)};
        replace({row("user", "Проверь поиск по артикулу"), cut});
        QTRY_VERIFY(item("resumeInterrupted-1") && item("resumeInterrupted-1")->isVisible());
        snapshot("resume-interrupted", "thread");
        auto manual = row("assistant", "Стоп");
        manual["stopped"] = true;
        replace({cut, manual});
        QVERIFY(!item("resumeInterrupted-0") || !item("resumeInterrupted-0")->isVisible());
        QVERIFY(!item("resumeInterrupted-1") || !item("resumeInterrupted-1")->isVisible());
    }

    /**
     * Настоящий сервер отдаёт отметку карточки и последний прерванный ход.
     * Отправка кнопкой сохраняет набранный текст и снимает отметку.
     */
    void resumeServer() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
                || qEnvironmentVariableIsEmpty("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        QQmlApplicationEngine engine;
        openServer(engine, port, 1180);
        QVERIFY(window);
        QTRY_VERIFY(item("interrupted-0") && item("interrupted-0")->isVisible());
        const QString draft = "Сохранить на потом";
        QVERIFY(item("input")->setProperty("text", draft));
        click("resumeInterrupted-1");
        QTRY_VERIFY(!item("interrupted-0") || !item("interrupted-0")->isVisible());
        QTRY_VERIFY(!item("resumeInterrupted-1") || !item("resumeInterrupted-1")->isVisible());
        QTRY_VERIFY(item("message-3"));
        QCOMPARE(item("input")->property("text").toString(), draft);
    }

    /**
     * Старое пояснение попадает в тот же ответ, сдвигая индекс выбранного шага.
     * Оба текста подходят под запрос, поэтому недостаточно проверить счётчик.
     */
    void searchStepIdentity() {
        QVERIFY(ConnectionFixture::isolated());
        QVariantList rows;
        for (int i = 1; i <= 2; ++i) {
            rows.append(QVariantMap{
                {"role", "assistant"}, {"kind", "assistant-block"}, {"runId", "run-1"},
                {"assistantMessageId", QString("block-%1").arg(i)},
                {"text", QString("Проверка этапа %1").arg(i)}, {"sentAt", 1700000000000LL + i * 5000}
            });
        }
        rows.append(QVariantMap{
            {"role", "assistant"}, {"runId", "run-1"}, {"text", "Итог"}, {"sentAt", 1700000020000LL}
        });
        for (int i = 0; i < 18; ++i) {
            rows.append(QVariantMap{
                {"role", "user"}, {"text", QString("Тестовая реплика %1").arg(i)},
                {"sentAt", 1700000030000LL + i * 10000}
            });
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [&rows](const QByteArray &path, const QByteArray &request) {
            return path == ConnectionFixture::history ? slice(rows, request) : QByteArray();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 19);
        QVERIFY(settleHistory());
        click("find");
        auto *field = item("searchMessages");
        QVERIFY(field);
        field->setProperty("text", "Проверка этапа");
        auto *counter = item("searchCount");
        QVERIFY(counter);
        QTRY_VERIFY(item("matchedStep"));
        QTRY_COMPARE(counter->property("text").toString(), QStringLiteral("1 из 1"));
        QCOMPARE(item("matchedStep")->property("title").toString(), "Проверка этапа 2");
        wheel(overThread(0.5, 0.5), 4);
        QVERIFY(settleHistory());
        QTRY_COMPARE(counter->property("text").toString(), "2 из 2");
        QTRY_VERIFY(item("matchedStep"));
        QCOMPARE(item("matchedStep")->property("title").toString(), "Проверка этапа 2");
        QTRY_COMPARE(marked(item("matchedStep"), "Проверка этапа"), 1);
        snapshot("search-prepend", "conversation");
    }

    /**
     * Обычная прокрутка добавляет совпадения без перехода.
     * До выбора показываем количество, назад с этой позиции открывает последнее.
     */
    void searchAfterScroll() {
        QVERIFY(ConnectionFixture::isolated());
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [](const QByteArray &path, const QByteArray &request) {
            return path == ConnectionFixture::history ? historyWindow(40, request) : QByteArray();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QVERIFY(settleHistory());
        click("find");
        auto *field = item("searchMessages");
        QVERIFY(field);
        field->setProperty("text", "Строка №1");
        wheel(overThread(0.5, 0.5), 40);
        QTRY_COMPARE(thread->property("count").toInt(), 40);
        QVERIFY(settleHistory());
        auto *counter = item("searchCount");
        QVERIFY(counter);
        QTRY_COMPARE(counter->property("text").toString(), QStringLiteral("Найдено 11"));
        QCOMPARE(item("conversation")->property("current").toInt(), -1);
        click("searchPrevious");
        QTRY_VERIFY(item("message-18") && item("message-18")->property("hit").toBool());
        field->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(item("message-0") && item("message-0")->property("hit").toBool());
    }

    /**
     * Оба варианта проходят обычный вход. Во втором случае сервер принимает
     * соединение, но первая выдача списка ещё недоступна.
     */
    void listStartup_data() {
        QTest::addColumn<bool>("interrupted");
        QTest::newRow("ready") << false;
        QTest::newRow("retry") << true;
    }

    /**
     * Окно подписывается на события и загружает карточки один раз. При временной
     * недоступности каталога во время повтора видна загрузка без кнопки ошибки.
     */
    void listStartup() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        QFETCH(bool, interrupted);
        QTest::failOnWarning(QRegularExpression(".*"));
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;

        const QByteArray route = "/api/chat/store/list";
        int lists = 0;
        int working = 0;
        int waiting = 0;

        if (interrupted) {
            fixture.respond(route, "{}", "application/json", "503 Service Unavailable");
        }

        fixture.extra = [&](const QByteArray &path, const QByteArray &request) {
            if (path == "/api/chat/waiting") {
                ++waiting;
            }
            if (path == route) {
                if (request.contains("working=1")) {
                    ++working;
                } else {
                    ++lists;
                    if (interrupted && lists == 1) {
                        fixture.respond(route, {});
                    }
                }
            }

            return QByteArray();
        };

        QQmlApplicationEngine engine;
        loadClient(engine, fixture.port, "ru", true);
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(fixture.events);

        if (interrupted) {
            auto *pages = window->findChild<QObject *>("chats");
            QVERIFY(pages);
            QTRY_VERIFY(pages->property("retried").toBool());
            QVERIFY(pages->property("loading").toBool());
            QVERIFY(pages->property("failure").toString().isEmpty());
            QVERIFY(!item("more") || !item("more")->isVisible());
            snapshot("chat-list-loading", "sidebar");
        }

        QTRY_VERIFY(item("card-0"));
        QCOMPARE(cardId(0), "release");
        QTest::qWait(600);
        QCOMPARE(lists, interrupted ? 2 : 1);
        QCOMPARE(working, 1);
        QCOMPARE(waiting, 1);
    }

    /**
     * Удерживаем ответ демо-списка, чтобы отдельно увидеть паузу ввода и ожидание сервера.
     * Даже после прокрутки статус остаётся на экране, а крестик доступен во время поиска.
     */
    void listSearch() {
        QQmlApplicationEngine engine;
        open(engine);
        auto *field = item("searchChats");
        auto *state = item("chatListState");
        auto *pages = window->findChild<QObject *>("chats");
        auto *reader = window->property("readers").toMap().value("list").value<PageReader *>();
        QVERIFY(field && state && pages && reader);
        window->resize(1370, 480);
        QTRY_VERIFY(item("list")->property("contentHeight").toReal() > item("list")->height());
        QVERIFY(QMetaObject::invokeMethod(item("list"), "positionViewAtEnd"));
        QTRY_VERIFY(!item("list")->property("atYBeginning").toBool());

        click("searchChats");
        QSignalBlocker hold(reader);
        field->setProperty("text", "релиз");
        QCOMPARE(state->property("text").toString(), "Идёт поиск…");
        QTRY_VERIFY(pages->property("loading").toBool());
        QCOMPARE(state->property("text").toString(), "Идёт поиск…");
        QVERIFY(itemBounds("list").contains(itemBounds("chatListState")));
        auto *icon = item("searchChats-icon");
        auto *clear = item("searchChats-clear");
        QVERIFY(icon && clear);
        QCOMPARE(icon->property("name").toString(), "loader");
        QTRY_VERIFY(icon->rotation() > 0);
        // У платформы offscreen наведение по умолчанию может быть выключено.
        clear->setProperty("hoverEnabled", true);
        const auto center = itemBounds("searchChats-clear").center().toPoint();
        QTest::mouseMove(window, center);
        QTRY_VERIFY(clear->property("hovered").toBool());
        auto *surface = clear->property("background").value<QObject *>();
        QVERIFY(surface);
        QCOMPARE(surface->property("color").value<QColor>().alpha(), 0);
        snapshot("chat-search-busy", "sidebar");

        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, center);
        QVERIFY(clear->property("down").toBool());
        QVERIFY(!surface->property("highlighted").toBool());
        hold.unblock();
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, center);
        QVERIFY(field->property("text").toString().isEmpty());
        QCOMPARE(icon->property("name").toString(), "search");
        QCOMPARE(icon->rotation(), 0);
        QTRY_VERIFY(item("card-0"));
        field->setProperty("text", "нет такого разговора");
        QTRY_COMPARE(state->property("text").toString(), "Ничего не найдено");
        QCOMPARE(icon->property("name").toString(), "search");
        QVERIFY(itemBounds("list").contains(itemBounds("chatListState")));
    }

    /**
     * Проверяем видимый результат поиска на ранней странице. Обрыв потока
     * скрывает очистку истории, которую окно обнаружит только после подписки.
     */
    void remoteHistory() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        int total = 40;
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [&total](const QByteArray &path, const QByteArray &request) {
            return path == "/api/chat/store/chat/release" ? historyWindow(total, request) : QByteArray();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window);
        QTRY_VERIFY(fixture.events);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        // Ранние строки читаются движением вверх над лентой: постоянной кнопки нет.
        QVERIFY(!item("older"));
        for (int batch = 0; batch < 20 && thread->property("count").toInt() < 40; ++batch) {
            wheel(overThread(0.5, 0.5), 30);
        }
        QTRY_COMPARE(thread->property("count").toInt(), 40);
        for (int batch = 0; batch < 20 && !thread->property("atYBeginning").toBool(); ++batch) {
            wheel(overThread(0.5, 0.5), 30);
        }
        QTRY_VERIFY(thread->property("atYBeginning").toBool());
        const auto top = itemBounds("thread").top();
        click("find");
        auto *search = item("searchMessages");
        QVERIFY(search);
        QTRY_VERIFY(itemBounds("thread").top() > top);
        search->setProperty("text", "Строка №5.");
        QTRY_VERIFY(item("message-4") && item("message-4")->property("hit").toBool());
        item("input")->setProperty("text", "Черновик");
        const auto anchor = itemBounds("message-4");
        QVERIFY(itemBounds("thread").contains(anchor.center()));

        total++;
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\"}\n\n");
        QTRY_COMPARE(thread->property("count").toInt(), 41);
        QTRY_VERIFY(item("message-4") && item("message-4")->property("hit").toBool());
        QVERIFY(QMetaObject::invokeMethod(thread, "forceLayout"));
        QVERIFY(qAbs(itemBounds("message-4").y() - anchor.y()) < 2);
        QCOMPARE(search->property("text").toString(), "Строка №5.");

        fixture.events->disconnectFromHost();
        fixture.events = nullptr;
        total = 0;
        QTRY_VERIFY(fixture.events);
        QTRY_COMPARE(thread->property("count").toInt(), 0);
        QCOMPARE(window->property("chatId").toString(), "release");
        QCOMPARE(item("input")->property("text").toString(), "Черновик");
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\",\"gone\":true}\n\n");
        QTRY_VERIFY(window->property("chatId").toString().isEmpty());
    }

    /**
     * Широкое окно 1760×900: область прокрутки занимает всю ширину между
     * шапкой и полем ввода, а реплики остаются колонкой 780 px, совпадающей
     * с полем ввода. Колесо над левым полем, правым полем и колонкой двигает
     * ленту в обе стороны, как колесо тачпада с pixelDelta и сенсорный свайп.
     */
    void historyWheel() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [](const QByteArray &path, const QByteArray &request) {
            return path == ConnectionFixture::history ? historyWindow(40, request) : QByteArray();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1760);
        QVERIFY(window);
        window->resize(1760, 900);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QVERIFY(settleHistory());
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        QCOMPARE(thread->width(), item("conversation")->width());
        QCOMPARE(thread->width(), 1297.0);
        QCOMPARE(item("message-0")->width(), 780.0);
        QCOMPARE(item("composer")->width(), 780.0);
        QCOMPARE(itemBounds("message-0").center().x(), itemBounds("composer").center().x());
        const auto bounds = itemBounds("thread");
        QVERIFY(bounds.contains(itemBounds("message-19").center()));
        QStringList downShifts;
        QStringList upShifts;
        qInfo("historyWheel 1760x900: thread %.0f, message %.0f, composer %.0f",
            thread->width(), item("message-0")->width(), item("composer")->width());

        // Прокрутка вверх оставляет список между границами.
        const auto leading = thread->property("originY").toReal() - thread->property("topMargin").toReal();
        wheel(overThread(0.5, 0.5), 3);
        QVERIFY(contentY() > leading);
        QVERIFY(!thread->property("atYEnd").toBool());
        QVERIFY(!thread->property("follow").toBool());
        // Вниз над левым полем, правым полем и колонкой.
        for (const qreal fx : {0.03, 0.97, 0.5}) {
            const auto before = contentY();
            wheel(overThread(fx, 0.4), -2);
            QVERIFY2(contentY() > before, qPrintable(QString::number(fx)));
            downShifts << QString::number(qRound(contentY() - before));
        }
        // Вверх над теми же тремя областями.
        for (const qreal fx : {0.03, 0.97, 0.5}) {
            const auto before = contentY();
            wheel(overThread(fx, 0.4), 1);
            QVERIFY2(contentY() < before, qPrintable(QString::number(fx)));
            upShifts << QString::number(qRound(before - contentY()));
        }
        qInfo("historyWheel: down %s, up %s px", qPrintable(downShifts.join("/")),
            qPrintable(upShifts.join("/")));
        // Тачпад с pixelDelta без angleDelta.
        auto before = contentY();
        wheel(overThread(0.5, 0.5), 3, true);
        QVERIFY(contentY() < before);
        before = contentY();
        wheel(overThread(0.5, 0.5), -3, true);
        QVERIFY(contentY() > before);
        // Сенсорный свайп от середины ленты вниз открывает более ранние строки.
        before = contentY();
        swipe(overThread(0.5, 0.3), QPoint(0, 120));
        QTRY_VERIFY(contentY() < before);
        // Полоса прокрутки у правого края области не перекрывает колонку.
        auto *bar = scrollBar();
        QVERIFY(bar && bar->isVisible());
        QVERIFY(bar->mapToScene(QPointF()).x() >= bounds.right() - 16);
        QVERIFY(!item("toLast") || !itemBounds("toLast").intersects(itemBounds("composer")));
        auto *handle = bar->property("contentItem").value<QQuickItem *>();
        QVERIFY(handle);
        const auto handleBounds = handle->mapRectToScene(QRectF(QPointF(), handle->size()));
        QVERIFY(!itemBounds("toLast").intersects(handleBounds));
        // Перетаскивание полосы двигает ленту и не перекрывается кнопкой.
        wheel(overThread(0.5, 0.5), -2);
        QTRY_VERIFY(!thread->property("atYEnd").toBool());
        const auto dragFrom = handleBounds.center().toPoint();
        const auto beforeDrag = contentY();
        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, dragFrom);
        for (int step = 1; step <= 6; ++step) {
            QTest::mouseMove(window, dragFrom + QPoint(0, step * 8));
            QTest::qWait(12);
        }
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, dragFrom + QPoint(0, 48));
        QTRY_VERIFY(contentY() > beforeDrag);
        qInfo("historyWheel: scrollbar drag %d px", qRound(contentY() - beforeDrag));
        snapshot("history-wheel", "conversation");
    }

    /**
     * Во время прокрутки остановленный ход заменяет отдельные пояснения одной строкой.
     * Проверяем и видимые строки, и таблицу, которую список мог начать готовить за краем окна.
     */
    void historyCollapse() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        const auto table = QStringLiteral("| Проверка | Результат |\n|---|---|\n")
            + QStringLiteral("| Шаг | Да |\n").repeated(9);
        QVariantList rows;
        for (int i = 0; i < 12; ++i) {
            rows.append(QVariantMap{
                {"role", "assistant"}, {"runId", "run-1"}, {"kind", "assistant-block"},
                {"assistantMessageId", QString("block-%1").arg(i)},
                {"sentAt", 1700000000000LL + i * 5000},
                {"text", i == 11 ? table : QStringLiteral("Проверка шага %1").arg(i)}
            });
        }

        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [&rows](const QByteArray &path, const QByteArray &request) {
            return path == ConnectionFixture::history ? slice(rows, request) : QByteArray();
        };

        QQmlIncubationController paused;
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1313);
        QVERIFY(window);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 12);
        QTRY_VERIFY(item("messageTable"));
        QVERIFY(settleHistory());

        // Удерживаем фоновое создание строк до прихода итога, независимо от скорости машины.
        auto *previous = engine.incubationController();
        engine.setIncubationController(&paused);
        QPointer<QQuickItem> original = item("messageTable");
        QVERIFY(QMetaObject::invokeMethod(thread, "positionViewAtBeginning"));
        QTRY_VERIFY(!original);
        wheel(overThread(0.5, 0.6), -8, true);
        QVERIFY(settledThread());

        // После вставки итога, но до следующего кадра, снятая строка уже не должна рисоваться.
        auto *pages = qobject_cast<QAbstractItemModel *>(thread->property("model").value<QObject *>());
        QVERIFY(pages);
        const auto view = itemBounds("thread");
        QPointer<QQuickItem> old;
        for (int i = rows.size() - 1; i >= 0; --i) {
            const auto name = "cell-" + QString::number(i);
            if (view.intersects(itemBounds(name))) {
                old = item(name);
                break;
            }
        }
        QVERIFY(old && old->isVisible());
        bool hidden = false;
        const auto insertion = connect(pages, &QAbstractItemModel::rowsInserted, thread, [&] {
            hidden = !old || !old->isVisible() || !thread->isAncestorOf(old);
        });
        rows.append(QVariantMap{
            {"role", "assistant"}, {"runId", "run-1"}, {"stopped", true},
            {"text", "⏹ Ход остановлен."}, {"sentAt", 1700000060000LL}
        });
        QVERIFY(QMetaObject::invokeMethod(pages, "refresh"));
        QTRY_COMPARE(thread->property("count").toInt(), 1);
        disconnect(insertion);
        paused.incubateFor(500);
        engine.setIncubationController(previous);
        QVERIFY(hidden);

        rows.append(row("user", "Продолжай"));
        rows.append(row("assistant", "Продолжаю проверку"));
        QVERIFY(QMetaObject::invokeMethod(pages, "refresh"));
        QTRY_COMPARE(thread->property("count").toInt(), 3);
        QTRY_VERIFY(item("message-2"));
        QVERIFY(!item("messageTable"));
        QCOMPARE(threadText(0), QStringLiteral("⏹ Ход остановлен."));
        QVERIFY(itemBounds("message-0").bottom() < itemBounds("message-1").top());
        snapshot("history-collapsed", "thread");

        click("progress-0");
        QTRY_VERIFY(item("messageTable"));
        QVERIFY(itemBounds("message-0").contains(itemBounds("messageTable")));
        click("card-0");
        QTRY_COMPARE(thread->property("count").toInt(), 3);
        QVERIFY(settleHistory());
        QTRY_VERIFY(!item("messageTable"));
    }

    /**
     * 120 строк порциями по 20. Прокрутка вверх сама читает раннюю страницу без
     * кнопки; следующая порция — при дальнейшем движении к началу. У начала
     * истории запросы прекращаются, а повторные события колеса во время
     * ожидания не дублируют запрос с тем же курсором.
     */
    void historyAutoLoad() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        QStringList cursors;
        fixture.extra = [&cursors](const QByteArray &path, const QByteArray &request) {
            if (path != ConnectionFixture::history) {
                return QByteArray();
            }
            const QUrlQuery query(QUrl::fromEncoded(request.split(' ').value(1)));
            cursors.append(query.queryItemValue("before"));
            return historyWindow(120, request);
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1440);
        QVERIFY(window);
        window->resize(1440, 900);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QVERIFY(settleHistory());
        cursors.clear();
        QVERIFY(!item("older"));
        QVERIFY(!item("olderBusy") || !item("olderBusy")->isVisible());

        // Медленный ответ: множество событий колеса — один запрос.
        fixture.holdOlder = true;
        wheel(overThread(0.5, 0.5), 40);
        QTRY_COMPARE(fixture.held.size(), 1);
        QTRY_VERIFY(item("olderBusy") && item("olderBusy")->isVisible());
        // Удержанный запрос ещё не получил ответа: его курсор проверяем в самом запросе.
        const auto heldUrl = QUrl::fromEncoded(fixture.held.first().second.split(' ').value(1));
        QCOMPARE(QUrlQuery(heldUrl).queryItemValue("before"), QStringLiteral("100"));
        QCOMPARE(thread->property("count").toInt(), 20);
        fixture.holdOlder = false;
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(thread->property("count").toInt(), 40);
        QTRY_VERIFY(!item("olderBusy") || !item("olderBusy")->isVisible());
        QVERIFY(settleHistory());
        QCOMPARE(thread->property("count").toInt(), 40);

        // Дальнейшее движение к началу читает следующую порцию.
        cursors.clear();
        for (int step = 0; step < 120 && thread->property("count").toInt() == 40; ++step) {
            wheel(overThread(0.5, 0.5), 1);
        }
        QTRY_COMPARE(thread->property("count").toInt(), 60);
        QCOMPARE(cursors, QStringList{"80"});
        // Открытие чата, композер и размер окна не читают историю сами.
        cursors.clear();
        item("input")->setProperty("text", "Строка\nвторая\nтретья");
        QTRY_VERIFY(item("composer")->height() > 60);
        window->resize(1200, 800);
        QTest::qWait(150);
        QCOMPARE(cursors, QStringList());
        QCOMPARE(thread->property("count").toInt(), 60);
        // До начала: каждая порция читается один раз, у начала запросы прекращаются.
        for (int batch = 0; batch < 20 && thread->property("count").toInt() < 120; ++batch) {
            wheel(overThread(0.5, 0.5), 50);
        }
        QTRY_COMPARE(thread->property("count").toInt(), 120);
        QCOMPARE(cursors, (QStringList{"60", "40", "20"}));
        // После восстановления якоря лента возвращается к настоящему началу
        // только от движения человека: колесо вверх не читает новых страниц.
        for (int batch = 0; batch < 20 && !thread->property("atYBeginning").toBool(); ++batch) {
            wheel(overThread(0.5, 0.5), 30);
        }
        QTRY_VERIFY(thread->property("atYBeginning").toBool());
        cursors.clear();
        wheel(overThread(0.5, 0.5), 15);
        QTest::qWait(200);
        QCOMPARE(cursors, QStringList());
        QCOMPARE(thread->property("count").toInt(), 120);
    }

    /**
     * Положение читаемой реплики при подгрузке: запоминаем экранную координату
     * текста, дожидаемся фактической вставки ранней страницы и сравниваем её
     * снова. Разная высота реплик, пропавший разделитель даты и раскрытая
     * группа, дополненная пояснением с прошлой страницы, — сдвиг не более 2 px.
     */
    void historyAnchor() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"time":true})"));
        prefs.sync();
        const auto rows = richRows(118);
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [&rows](const QByteArray &path, const QByteArray &request) {
            return path == ConnectionFixture::history ? slice(rows, request) : QByteArray();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1440);
        QVERIFY(window);
        window->resize(1440, 900);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 17);
        QVERIFY(settleHistory());
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        auto *first = item("message-0");
        QVERIFY(first);
        QVERIFY(first->property("newDay").toBool());
        const QString firstText = first->property("text").toString();
        // Ищем реплику по тексту: индекс после вставки ранней страницы сдвигается.
        const auto findRow = [&](const QString &text) {
            for (int i = 0; i < thread->property("count").toInt(); ++i) {
                auto *row = item("message-" + QString::number(i));
                if (row && row->property("text").toString() == text) {
                    return i;
                }
            }
            return -1;
        };
        // Первая реплика окна выше видимой области: показываем начало без
        // намерения читать историю, чтобы раскрыть её перед подгрузкой.
        QVERIFY(QMetaObject::invokeMethod(thread, "positionViewAtBeginning"));
        QTest::qWait(50);
        click("progress-0");
        QTRY_VERIFY(first->property("opened").toBool());
        const auto progress = first->property("progress").value<QObject *>();
        QVERIFY(progress);
        const int steps = progress->property("count").toInt();

        // Движение к началу запрашивает раннюю страницу; ответ задержан.
        fixture.holdOlder = true;
        wheel(overThread(0.5, 0.5), 40);
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(settledThread());
        const auto top = itemBounds("thread").top();
        const auto before = readingY("message-0");
        QVERIFY(before > top && before < top + 300);
        fixture.holdOlder = false;
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(thread->property("count").toInt() > 17);
        QTRY_VERIFY(findRow(firstText) >= 0);
        const int moved = findRow(firstText);
        auto *shifted = item("message-" + QString::number(moved));
        QVERIFY(shifted);
        // Прежняя первая реплика теперь идёт после вставленных групп.
        QTRY_VERIFY(!shifted->property("newDay").toBool());
        QTRY_VERIFY(shifted->property("opened").toBool());
        QTRY_VERIFY(shifted->property("progress").value<QObject *>()
                    ->property("count").toInt() > steps);
        QTRY_VERIFY(qAbs(readingY("message-" + QString::number(moved)) - before) <= 2);
        qInfo("historyAnchor: first page drift %.2f px",
            readingY("message-" + QString::number(moved)) - before);
        QVERIFY(!thread->property("follow").toBool());

        // Повторная подгрузка при дальнейшем движении: та же точность для
        // следующей видимой реплики с другим числом абзацев.
        fixture.holdOlder = true;
        for (int step = 0; step < 120 && fixture.held.isEmpty(); ++step) {
            wheel(overThread(0.5, 0.5), 1);
        }
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(settledThread());
        int visible = -1;
        for (int i = 0; i < thread->property("count").toInt(); ++i) {
            const auto rect = itemBounds("message-" + QString::number(i));
            if (!rect.isEmpty() && rect.bottom() > top) {
                visible = i;
                break;
            }
        }
        QVERIFY(visible >= 0);
        const QString visibleText = item("message-" + QString::number(visible))
            ->property("text").toString();
        const auto anchor = readingY("message-" + QString::number(visible));
        const auto previous = thread->property("count").toInt();
        fixture.holdOlder = false;
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(thread->property("count").toInt() > previous);
        QTRY_VERIFY(findRow(visibleText) >= 0);
        const int movedSecond = findRow(visibleText);
        QTRY_VERIFY(qAbs(readingY("message-" + QString::number(movedSecond)) - anchor) <= 2);
        qInfo("historyAnchor: second page drift %.2f px",
            readingY("message-" + QString::number(movedSecond)) - anchor);
        snapshot("history-anchor", "thread");
    }

    /**
     * Возврат к последним сообщениям колесом восстанавливает слежение; новый
     * ответ по SSE остаётся видимым внизу, а при чтении истории не сдвигает
     * ленту. «К последним» возвращает к концу и убирает кнопку.
     */
    void historyFollow() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        int total = 60;
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [&total](const QByteArray &path, const QByteArray &request) {
            if (path != ConnectionFixture::history) {
                return QByteArray();
            }
            // Каждому размеру этой истории соответствует один снимок. Сверка
            // без добавления строки должна попасть в быстрый путь по baseHash.
            auto page = QJsonDocument::fromJson(historyWindow(total, request)).object();
            auto range = page.value("window").toObject();
            range["baseHash"] = QString("%1").arg(total, 64, 16, QChar('0'));
            page["window"] = range;
            return QJsonDocument(page).toJson();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1440);
        QVERIFY(window);
        window->resize(1440, 900);
        QTRY_VERIFY(fixture.events);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QVERIFY(settleHistory());
        const auto lastIndex = [&] {
            return thread->property("count").toInt() - 1;
        };
        const auto findVisible = [&] {
            const auto top = itemBounds("thread").top();
            for (int i = 0; i < thread->property("count").toInt(); ++i) {
                const auto rect = itemBounds("message-" + QString::number(i));
                if (!rect.isEmpty() && rect.bottom() > top) {
                    return i;
                }
            }
            return -1;
        };
        const auto findText = [&](const QString &text) {
            for (int i = 0; i < thread->property("count").toInt(); ++i) {
                if (threadText(i) == text) {
                    return i;
                }
            }
            return -1;
        };

        // Несколько ранних порций.
        wheel(overThread(0.5, 0.5), 200);
        QTRY_COMPARE(thread->property("count").toInt(), 60);
        // Якорь сохраняет читаемую реплику; до настоящего начала лента
        // доходит следующим движением колеса, уже без новых запросов.
        for (int batch = 0; batch < 20 && !thread->property("atYBeginning").toBool(); ++batch) {
            wheel(overThread(0.5, 0.5), 30);
        }
        QTRY_VERIFY(thread->property("atYBeginning").toBool());
        QVERIFY(!thread->property("follow").toBool());
        QTRY_VERIFY(item("toLast") && item("toLast")->isVisible());

        // Колесо вниз до последней реплики: у конца слежение возвращается.
        for (int batch = 0; batch < 20 && !thread->property("atYEnd").toBool(); ++batch) {
            wheel(overThread(0.5, 0.5), -50);
        }
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        QTRY_VERIFY(thread->property("follow").toBool());
        QTRY_VERIFY(!item("toLast") || !item("toLast")->isVisible());
        QCOMPARE(threadText(lastIndex()), QStringLiteral("Строка №60."));
        QTRY_VERIFY(itemBounds("thread").contains(
            itemBounds("message-" + QString::number(lastIndex())).center()));

        // Новый ответ по SSE виден внизу; обновление конца может ограничить
        // загруженное окно последними строками, но конец остаётся на экране.
        total++;
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\"}\n\n");
        QTRY_VERIFY(threadText(lastIndex()) == QStringLiteral("Строка №61."));
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        QTRY_VERIFY(item("message-" + QString::number(lastIndex())) != nullptr);
        QTRY_VERIFY(itemBounds("thread").contains(
            itemBounds("message-" + QString::number(lastIndex())).center()));

        // Чтение истории: новый ответ не перебрасывает к концу.
        wheel(overThread(0.5, 0.5), 10);
        QTRY_VERIFY(!thread->property("follow").toBool());
        QVERIFY(settledThread());
        QTRY_VERIFY(item("toLast") && item("toLast")->isVisible());
        // Обновление метаданных не должно восстанавливать слежение из
        // предыдущего снимка. Дожидаемся самого ответа и обработки раскладки.
        auto *pages = thread->property("model").value<QObject *>();
        QVERIFY(pages);
        QSignalSpy staging(pages, SIGNAL(stagingChanged()));
        QVERIFY(staging.isValid());
        QVERIFY(QMetaObject::invokeMethod(pages, "refresh"));
        QTRY_VERIFY(staging.count() >= 2 && !pages->property("refreshing").toBool());
        QVERIFY(settledThread());
        QVERIFY(!thread->property("follow").toBool());

        const int visible = findVisible();
        QVERIFY(visible >= 0);
        const QString keptText = threadText(visible);
        const auto kept = readingY("message-" + QString::number(visible));
        total++;
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\"}\n\n");
        QTRY_VERIFY(threadText(lastIndex()) == QStringLiteral("Строка №62."));
        QTRY_VERIFY(!thread->property("follow").toBool());
        QTRY_VERIFY(findText(keptText) >= 0);
        const int moved = findText(keptText);
        QTRY_VERIFY(item("message-" + QString::number(moved)) != nullptr);
        QTRY_VERIFY(qAbs(readingY("message-" + QString::number(moved)) - kept) <= 2);
        qInfo("historyFollow: SSE reading drift %.2f px",
            readingY("message-" + QString::number(moved)) - kept);
        QVERIFY(!itemBounds("thread").intersects(itemBounds("message-" + QString::number(lastIndex()))));

        // «К последним» сразу показывает конец и убирает кнопку.
        click("toLast");
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        QTRY_VERIFY(thread->property("follow").toBool());
        QTRY_VERIFY(!item("toLast") || !item("toLast")->isVisible());
        QTRY_VERIFY(itemBounds("thread").contains(
            itemBounds("message-" + QString::number(lastIndex())).center()));

        // Повторный выбор той же карточки не меняет chatId, но открывает
        // последнее окно истории заново, даже если человек читал начало.
        wheel(overThread(0.5, 0.5), 3);
        QTRY_VERIFY(!thread->property("follow").toBool());
        click("card-0");
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QTRY_COMPARE(threadText(19), QStringLiteral("Строка №62."));
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        QVERIFY(thread->property("follow").toBool());
    }

    /**
     * Высокие реплики последнего окна: первичное измерение должно сразу дать
     * окончательную высоту строки. Открытие, возврат настоящим колесом и один
     * клик «К последним» оставляют конец видимым, а раскладка в покое не плывёт.
     */
    void historyTallRows() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        // У вопроса, цитаты, таблицы и кода разные внутренние раскладки.
        // Поздний рост даже предпоследней строки может вытеснить последнюю.
        const auto lines = [] {
            QStringList text;
            for (int i = 1; i <= 40; ++i) {
                text << QStringLiteral("Строка ответа №%1 с пояснением.").arg(i);
            }
            return text.join(QStringLiteral("  \n"));
        }();
        const auto code = [] {
            QStringList blocks;
            for (int block = 0; block < 2; ++block) {
                QStringList text;
                for (int i = 1; i <= 22; ++i) {
                    text << QStringLiteral("const value%1 = %2 + block%3;")
                        .arg(i).arg(i * 3).arg(block);
                }
                blocks << QStringLiteral("```text\n") + text.join('\n') + QStringLiteral("\n```");
            }
            return blocks.join(QStringLiteral("\n\n"));
        }();

        const auto table = QStringLiteral("| Имя | Цена |\n|---|---|\n")
            + QStringLiteral("| Товар | 50 |\n").repeated(22);

        const QList<QPair<QString, QString>> variants{
            {QStringLiteral("lines"), lines},
            {QStringLiteral("code"), code},
            {QStringLiteral("question"), lines},
            {QStringLiteral("quote"), QStringLiteral("> ") + QString(lines).replace("\n", "\n> ")},
            {QStringLiteral("table"), table},
            {QStringLiteral("images"), QStringLiteral("![Пример](art/icon.png)\n\n").repeated(3)}
        };

        for (const auto &variant : variants) {
            const bool longQuestion = variant.first == "question";
            QVariantList rows;

            for (int i = 0; i < 40; ++i) {
                if (i % 2 == 0) {
                    const auto question = longQuestion ? variant.second
                        : QStringLiteral("Вопрос №%1.").arg(i / 2 + 1);

                    rows.append(row("user", question));
                    continue;
                }

                auto answer = row("assistant", longQuestion ? QStringLiteral("Готово.") : variant.second);

                answer["runId"] = QStringLiteral("run-%1").arg(i);
                answer["provider"] = "custom";
                answer["modelName"] = "Model";
                rows.append(answer);
            }
            // Запросы с курсором старой порции считаем отдельно от открытия окна.
            QStringList earlier;
            int requests = 0;
            bool painted = false;
            bool openedAtEnd = false;
            ConnectionFixture fixture;
            fixture.install();
            fixture.listen();
            fixture.keepEvents = true;

            if (variant.first == "images") {
                QBuffer png;
                QVERIFY(png.open(QIODevice::WriteOnly));
                QVERIFY(QImage(":/icon.png").scaled(460, 460).save(&png, "PNG"));
                fixture.respond("/api/chat/release/image", png.data(), "image/png");
            }

            fixture.extra = [&](const QByteArray &path, const QByteArray &request) {
                if (path != ConnectionFixture::history) {
                    return QByteArray();
                }

                // Подписываемся до выдачи строк. Ожидание готовности окна уже
                // пропустило бы кадр с началом истории перед скачком к концу.
                ++requests;
                if (requests == 1) {
                    connect(window, &QQuickWindow::frameSwapped, window, [&] {
                        if (painted) {
                            return;
                        }

                        auto *list = item("thread");

                        if (list && list->property("count").toInt()) {
                            painted = true;
                            openedAtEnd = list->property("atYEnd").toBool()
                                && itemBounds("thread").intersects(itemBounds("message-19"));
                        }
                    });
                }

                const QUrlQuery query(QUrl::fromEncoded(request.split(' ').value(1)));
                const auto cursor = query.queryItemValue("before");
                if (!cursor.isEmpty()) {
                    earlier.append(cursor);
                }
                return slice(rows, request);
            };
            QQmlApplicationEngine engine;
            openServer(engine, fixture.port, 1679);
            QVERIFY(window);
            window->resize(1679, 1026);
            QTRY_VERIFY(fixture.events);
            auto *thread = item("thread");
            QVERIFY(thread);
            QTRY_COMPARE(thread->property("count").toInt(), 20);
            QVERIFY(settleHistory());
            QTRY_VERIFY2(painted, qPrintable(variant.first));
            QVERIFY2(openedAtEnd, qPrintable(variant.first));
            QTRY_VERIFY2(item("message-19"), qPrintable(variant.first));

            if (variant.first == "images") {
                QPointer<QQuickItem> image = findItem(item("message-19"), "messageImage");

                QTRY_VERIFY(image && image->property("ready").toBool());
            }

            qInfo("historyTallRows %s: thread %.0fx%.0f, message %.0f",
                qPrintable(variant.first), thread->width(), thread->height(),
                item("message-19")->width());
            QCOMPARE(thread->width(), 1216.0);
            // Высота области — остаток колонки после шапки и поля ввода: лента
            // кончается ровно в отступе поля (Skin.space.xs). Жёсткое число
            // зависело бы от шрифта и плотности, поэтому проверяем связь, а не сумму.
            const qreal gap = item("composer")->mapToScene(QPointF(0, 0)).y()
                - thread->mapToScene(QPointF(0, thread->height())).y();
            QVERIFY2(qAbs(gap - 4.0) < 0.5,
                qPrintable(QStringLiteral("%1: отступ ленты над полем ввода %2").arg(
                    qPrintable(variant.first)).arg(gap)));
            QVERIFY2(thread->height() > 700.0,
                qPrintable(QStringLiteral("%1: низкая область ленты %2")
                    .arg(qPrintable(variant.first)).arg(thread->height())));
            QCOMPARE(item("message-19")->width(), 780.0);
            const auto tall = itemBounds(longQuestion ? "message-18" : "message-19");
            QVERIFY2(tall.height() > thread->height(),
                qPrintable(QStringLiteral("%1: реплика не выше области: %2 <= %3")
                    .arg(variant.first).arg(tall.height()).arg(thread->height())));

            // Видимые строки и координаты их текста: один contentY обманчив
            // при смене originY, поэтому сравниваем ещё и набор индексов.
            const auto visible = [&] {
                QStringList values;
                const auto view = itemBounds("thread");
                for (int i = 0; i < thread->property("count").toInt(); ++i) {
                    auto *row = item("message-" + QString::number(i));
                    if (!row) {
                        continue;
                    }
                    const auto rect = row->mapRectToScene(QRectF(QPointF(), row->size()));
                    if (rect.bottom() <= view.top() || rect.top() >= view.bottom()) {
                        continue;
                    }
                    values << QStringLiteral("%1@%2").arg(i).arg(
                        readingY("message-" + QString::number(i)), 0, 'f', 1);
                }
                return values.join(',');
            };
            const auto measure = [&] {
                auto *bar = scrollBar();
                return QStringLiteral("contentY %1, contentHeight %2, originY %3, bar %4, "
                    "видимые %5")
                    .arg(contentY(), 0, 'f', 1)
                    .arg(thread->property("contentHeight").toReal(), 0, 'f', 1)
                    .arg(thread->property("originY").toReal(), 0, 'f', 1)
                    .arg(bar ? bar->property("size").toReal() : -1.0, 0, 'f', 4)
                    .arg(visible());
            };
            const auto lastName = [&] {
                return QStringLiteral("message-%1").arg(thread->property("count").toInt() - 1);
            };
            const auto endProblem = [&](const QString &label) {
                const auto name = lastName();
                if (!item(name)) {
                    return label + ": последний делегат не создан";
                }
                if (!thread->property("follow").toBool()) {
                    return label + ": follow=false";
                }
                if (!thread->property("atYEnd").toBool()) {
                    return label + ": atYEnd=false";
                }
                if (item("toLast") && item("toLast")->isVisible()) {
                    return label + ": toLast видима";
                }
                const auto view = itemBounds("thread");
                const auto end = itemBounds(name);
                if (end.isEmpty()) {
                    return label + ": последняя реплика не видна";
                }
                auto *footer = thread->property("footerItem").value<QQuickItem *>();
                const auto foot = footer
                    ? footer->mapRectToScene(QRectF(QPointF(), footer->size()))
                    : QRectF(view.bottomLeft(), QSizeF(0, 0));
                const auto gap = thread->property("spacing").toReal();
                if (end.bottom() + 15 > view.bottom()) {
                    return label + ": нет отступа под последней репликой";
                }
                if (end.bottom() > foot.top() + 1.0) {
                    return label + QStringLiteral(": конец реплики ниже footer: %1 > %2")
                        .arg(end.bottom()).arg(foot.top());
                }
                if (end.bottom() < foot.top() - gap - 2.0) {
                    return label + QStringLiteral(": конец реплики не у footer: %1 < %2")
                        .arg(end.bottom()).arg(foot.top() - gap - 2.0);
                }
                return QString();
            };
            const auto settle = [&](const QString &label) {
                QElapsedTimer clock;
                clock.start();
                QString previous;
                qint64 stableSince = -1;
                while (clock.elapsed() < 5000) {
                    QTest::qWait(20);
                    const auto now = measure();
                    if (now != previous) {
                        previous = now;
                        stableSince = clock.elapsed();
                        continue;
                    }
                    if (thread->property("moving").toBool()
                            || thread->property("flicking").toBool() || stableSince < 0) {
                        continue;
                    }
                    if (clock.elapsed() - stableSince >= 200) {
                        return QString();
                    }
                }
                return QStringLiteral("%1: раскладка не стабилизировалась: %2")
                    .arg(label, measure());
            };
            const auto stableFrames = [&](const QString &label) {
                auto *bar = scrollBar();
                if (!bar) {
                    return label + ": нет полосы прокрутки";
                }
                QSignalSpy offsetSpy(thread, SIGNAL(contentYChanged()));
                QSignalSpy heightSpy(thread, SIGNAL(contentHeightChanged()));
                QSignalSpy originSpy(thread, SIGNAL(originYChanged()));
                QSignalSpy barSpy(bar, SIGNAL(sizeChanged()));
                const auto state = measure();
                const auto last = itemBounds(lastName());
                const auto earlierCount = earlier.size();
                const auto requestCount = requests;
                for (int frame = 0; frame < 10; ++frame) {
                    QTest::qWait(50);
                    if (measure() != state) {
                        return QStringLiteral("%1: геометрия изменилась в покое: %2")
                            .arg(label, measure());
                    }
                    if (itemBounds(lastName()) != last) {
                        return label + ": последний делегат сдвинулся в покое";
                    }
                    const auto problem = endProblem(label);
                    if (!problem.isEmpty()) {
                        return problem;
                    }
                }
                if (offsetSpy.count() || heightSpy.count() || originSpy.count()
                        || barSpy.count()) {
                    return QStringLiteral("%1: сигналы в покое: contentY %2, высота %3,"
                        " origin %4, бегунок %5").arg(label).arg(offsetSpy.count())
                        .arg(heightSpy.count()).arg(originSpy.count()).arg(barSpy.count());
                }
                if (earlier.size() != earlierCount || requests != requestCount) {
                    return label + ": в покое ушли запросы ранних сообщений";
                }
                qInfo("historyTallRows %s: в покое %s", qPrintable(label), qPrintable(measure()));
                return QString();
            };

            // Открытие: конец видим, ранние порции без движения вверх не читались.
            QVERIFY2(earlier.isEmpty(),
                qPrintable("запросы с before при открытии: " + earlier.join(",")));
            auto problem = settle("открытие " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));
            problem = endProblem("открытие " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));
            problem = stableFrames("открытие " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));

            // Длина инерционного движения зависит от времени отрисовки. Даже
            // над большой таблицей уходим дальше порога появления кнопки.
            wheel(overThread(0.5, 0.5), 8);
            QTRY_VERIFY(item("toLast") && item("toLast")->isVisible());
            QVERIFY(!thread->property("follow").toBool());
            QVERIFY2(earlier.isEmpty(), qPrintable("before до начала ленты: " + earlier.join(",")));
            for (int batch = 0; batch < 30 && !thread->property("atYEnd").toBool(); ++batch) {
                wheel(overThread(0.5, 0.5), -4);
            }
            problem = settle("возврат колесом " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));
            problem = endProblem("возврат колесом " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));
            problem = stableFrames("возврат колесом " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));
            QVERIFY2(earlier.isEmpty(),
                qPrintable("before без движения к началу: " + earlier.join(",")));

            // Повторный уход вверх и один клик «К последним».
            wheel(overThread(0.5, 0.5), 8);
            QTRY_VERIFY(item("toLast") && item("toLast")->isVisible());
            QVERIFY(!thread->property("follow").toBool());
            QVERIFY2(earlier.isEmpty(), qPrintable("before без движения к началу: "
                + earlier.join(",")));
            click("toLast");
            problem = settle("toLast " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));
            problem = endProblem("toLast " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));
            problem = stableFrames("toLast " + variant.first);
            QVERIFY2(problem.isEmpty(), qPrintable(problem));
            QVERIFY2(earlier.isEmpty(),
                qPrintable("before после toLast: " + earlier.join(",")));
        }
    }

    /**
     * Медленный ответ ранней страницы: лента остаётся под управлением, «К последним»
     * и SSE во время ожидания не теряют данные, смена чата отбрасывает поздний ответ,
     * отказ сети и смена поколения дают компактный повтор без бесконечных запросов.
     */
    void historySlow() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        int total = 60;
        int epoch = 0;
        bool conflict = false;
        QStringList requests;
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.respond("/api/chat/store/chat/second", QJsonDocument(QJsonObject{
            {"serverHistoryProtocol", 1},
            {"chat", QJsonObject{{"id", "second"}, {"title", "Второй"}, {"model", "GPT-5.3"},
                {"messages", QJsonArray{QJsonObject{{"role", "user"}, {"text", "Другой разговор"}}}}}},
            {"window", QJsonObject{{"offset", 0}, {"end", 1}, {"total", 1}}}
        }).toJson());
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) {
            if (path == ConnectionFixture::history) {
                const QUrlQuery query(QUrl::fromEncoded(request.split(' ').value(1)));
                requests.append(query.queryItemValue("before"));
                return conflict ? QByteArray() : historyWindow(total, request, epoch);
            }
            if (path == "/api/chat/store/list") {
                return QByteArray(R"({"listProtocol":2,"historyWindowProtocol":1,
                    "serverHistoryProtocol":1,"turnProtocol":1,"workdirProtocol":1,
                    "sessions":[{"id":"release","title":"Подготовка релиза","model":"GPT-5.3"},
                        {"id":"second","title":"Второй","model":"GPT-5.3"}],
                    "archived":[],"page":{"hasMore":false},"summary":{"active":2}})");
            }
            return QByteArray();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1440);
        QVERIFY(window);
        window->resize(1440, 900);
        QTRY_VERIFY(fixture.events);
        auto *thread = item("thread");
        QVERIFY(thread);
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QVERIFY(settleHistory());
        requests.clear();
        auto *pageModel = qobject_cast<QAbstractItemModel *>(thread->property("model").value<QObject *>());
        QVERIFY(pageModel);
        const auto reachTop = [&] {
            fixture.holdOlder = true;
            for (int batch = 0; batch < 30 && fixture.held.isEmpty(); ++batch) {
                wheel(overThread(0.5, 0.5), 30);
            }
        };
        const auto heldCursor = [&] {
            if (fixture.held.isEmpty()) {
                return QString();
            }
            const auto url = QUrl::fromEncoded(fixture.held.first().second.split(' ').value(1));
            return QUrlQuery(url).queryItemValue("before");
        };
        const auto failureVisible = [&] {
            return item("olderFailure") && item("olderFailure")->isVisible();
        };

        // Во время ожидания лента прокручивается вниз, «К последним» работает,
        // поздний ответ не возвращает к прежнему якорю.
        reachTop();
        QTRY_COMPARE(fixture.held.size(), 1);
        QCOMPARE(heldCursor(), QStringLiteral("40"));
        const auto waiting = contentY();
        wheel(overThread(0.5, 0.5), -3);
        QVERIFY(contentY() > waiting);
        click("toLast");
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        qInfo("historySlow: toLast distance to end %.2f px",
            thread->property("originY").toReal() + thread->property("contentHeight").toReal()
            - contentY() - thread->property("height").toReal());
        fixture.holdOlder = false;
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(thread->property("count").toInt(), 40);
        QTRY_VERIFY(thread->property("atYEnd").toBool());
        QTRY_VERIFY(thread->property("follow").toBool());

        // SSE во время ожидания: продолжение применяется, затем сверка повторяется.
        requests.clear();
        reachTop();
        QTRY_COMPARE(fixture.held.size(), 1);
        QCOMPARE(heldCursor(), QStringLiteral("20"));
        total++;
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\"}\n\n");
        // Пока летит ранняя страница, сверка ждёт её ответа и не шлёт конкурирующее чтение.
        QTRY_VERIFY(pageModel->property("refreshPending").toBool());
        QVERIFY(requests.isEmpty());
        fixture.holdOlder = false;
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(thread->property("count").toInt(), 61);
        QTRY_VERIFY(threadText(thread->property("count").toInt() - 1)
            == QStringLiteral("Строка №61."));
        QVERIFY(requests.size() >= 2);
        QCOMPARE(requests.value(0), QStringLiteral("20"));
        QVERIFY(requests.contains(QString()));
        QVERIFY(settleHistory());
        QCOMPARE(thread->property("count").toInt(), 61);

        // Смена чата во время ожидания: ответ прежнего чата не попадает в новый.
        click("card-1");
        QTRY_COMPARE(window->property("chatId").toString(), "second");
        QTRY_COMPARE(thread->property("count").toInt(), 1);
        QTRY_VERIFY(item("cell-0"));
        QPointer<QQuickItem> question = item("cell-0");
        QCOMPARE(question->property("text").toString(), QStringLiteral("Другой разговор"));

        // Лента должна отпустить вопрос до потери его индекса. После возврата
        // из клика Qt уже мог провести следующую раскладку и скрыть ошибку.
        bool detached = false;
        const auto removal = connect(pageModel, &QAbstractItemModel::rowsAboutToBeRemoved, thread, [&] {
            detached = !question || !thread->isAncestorOf(question);
        });
        click("card-0");
        disconnect(removal);
        QVERIFY(detached);
        QTRY_COMPARE(window->property("chatId").toString(), "release");
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QVERIFY(settleHistory());
        reachTop();
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(!question);
        click("card-1");
        QTRY_COMPARE(window->property("chatId").toString(), "second");
        QTRY_COMPARE(thread->property("count").toInt(), 1);
        fixture.holdOlder = false;
        QCOMPARE(fixture.release(), 1);
        QVERIFY(settleHistory());
        QCOMPARE(thread->property("count").toInt(), 1);
        QCOMPARE(window->property("chatId").toString(), "second");
        click("card-0");
        QTRY_COMPARE(thread->property("count").toInt(), 20);

        // Отказ сети: строки и положение сохранены, компактный повтор без автоцикла.
        wheel(overThread(0.5, 0.5), 3);
        QTRY_VERIFY(!thread->property("follow").toBool());
        requests.clear();
        fixture.disconnect();
        for (int batch = 0; batch < 30 && !failureVisible(); ++batch) {
            wheel(overThread(0.5, 0.5), 30);
        }
        QTRY_VERIFY(failureVisible());
        QCOMPARE(thread->property("count").toInt(), 20);
        QTRY_VERIFY(!item("olderBusy") || !item("olderBusy")->isVisible());
        QSignalSpy retries(pageModel, SIGNAL(loadingChanged()));
        wheel(overThread(0.5, 0.5), 10);
        QVERIFY(settledThread());
        QCOMPARE(retries.count(), 0);
        QVERIFY(requests.isEmpty());
        QCOMPARE(thread->property("count").toInt(), 20);
        fixture.listen();
        click("olderRetry");
        QTRY_COMPARE(thread->property("count").toInt(), 40);
        QVERIFY(!failureVisible());

        // История на сервере изменилась: устаревший курсор даёт expired,
        // повтор перечитывает последнее окно вместо склейки чужих поколений.
        conflict = true;
        fixture.respond(ConnectionFixture::history, R"({"error":"chat_window_changed"})",
                        "application/json", "409 Conflict");
        for (int batch = 0; batch < 30 && !failureVisible(); ++batch) {
            wheel(overThread(0.5, 0.5), 30);
        }
        QTRY_VERIFY(failureVisible());
        QCOMPARE(item("olderFailureText")->property("text").toString(), label("expired"));
        QCOMPARE(thread->property("count").toInt(), 40);
        conflict = false;
        // Снимаем и тело, и статус прежнего отказа: далее отвечает обработчик.
        fixture.respond(ConnectionFixture::history, QByteArray());
        click("olderRetry");
        QTRY_COMPARE(thread->property("count").toInt(), 20);
        QCOMPARE(pageModel->property("firstOffset").toInt(), 41);
        QCOMPARE(threadText(19), QStringLiteral("Строка №61."));
        QVERIFY(!failureVisible());

        // Смена поколения во время ожидания: страницы не склеиваются.
        reachTop();
        QTRY_COMPARE(fixture.held.size(), 1);
        QCOMPARE(heldCursor(), QStringLiteral("41"));
        epoch = 1;
        fixture.holdOlder = false;
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(failureVisible());
        QCOMPARE(thread->property("count").toInt(), 20);
        epoch = 0;
        snapshot("history-slow", "conversation");
    }

    /**
     * Все штатные размеры окна: область прокрутки занимает всю доступную
     * ширину, колонка реплик совпадает с полем ввода, а колесо над полями
     * и центром двигает ленту и в узком окне.
     */
    void historySizes() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.extra = [](const QByteArray &path, const QByteArray &request) {
            return path == ConnectionFixture::history ? historyWindow(40, request) : QByteArray();
        };
        {
            QQmlApplicationEngine engine;
            openServer(engine, fixture.port, 1760);
            QVERIFY(window);
            auto *thread = item("thread");
            QVERIFY(thread);
            QTRY_COMPARE(thread->property("count").toInt(), 20);
            QVERIFY(settleHistory());
            const QList<QSize> sizes{
                {1760, 900}, {1440, 900}, {1200, 800}, {900, 700},
                {630, 700}, {390, 844}, {320, 640}
            };
            for (const auto &size : sizes) {
                window->resize(size);
                QTRY_COMPARE(window->property("zoom").toDouble(), 1.0);
                QTRY_COMPARE(window->contentItem()->size(), QSizeF(size));
                QTest::qWait(80);
                auto *conversation = item("conversation");
                QVERIFY(conversation);
                QTRY_VERIFY(conversation->isVisible());
                QTRY_COMPARE(thread->width(), conversation->width());
                QCOMPARE(item("composer")->width(), conversation->property("measure").toInt());
                QCOMPARE(item("message-0")->width(), item("composer")->width());
                QCOMPARE(itemBounds("message-0").center().x(), itemBounds("composer").center().x());
                wheel(overThread(0.5, 0.5), 2);
                QVERIFY(settledThread());
                const auto before = contentY();
                wheel(overThread(0.03, 0.4), -1);
                QTRY_VERIFY2(contentY() > before, qPrintable(QString::number(size.width())));
                const auto bar = scrollBar();
                if (bar && bar->isVisible()) {
                    QVERIFY(bar->mapToScene(QPointF()).x() >= itemBounds("thread").right() - 16);
                }
            }
        }
        // Масштаб 150% уменьшает логическое окно: колонка и колесо остаются рабочими.
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"scale":150})"));
        prefs.sync();
        QQmlApplicationEngine scaled;
        openServer(scaled, fixture.port, 900);
        QVERIFY(window);
        window->resize(900, 700);
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.5);
        auto *scaledThread = item("thread");
        QVERIFY(scaledThread);
        QTRY_COMPARE(scaledThread->property("count").toInt(), 20);
        QVERIFY(settleHistory());
        QTRY_VERIFY(item("conversation")->isVisible());
        QTRY_COMPARE(scaledThread->width(), item("conversation")->width());
        QCOMPARE(item("composer")->width(), item("conversation")->property("measure").toInt());
        wheel(overThread(0.5, 0.5), 2);
        QVERIFY(settledThread());
        const auto scaledBefore = contentY();
        wheel(overThread(0.5, 0.5), -1);
        QTRY_VERIFY(contentY() > scaledBefore);
    }

    /**
     * У подключённого телефона есть микрофон и полный набор настроек ответа.
     * Проверяем доступность кнопок на узком экране и вставку текста без отправки.
     */
    void composerDictation() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.respond("/api/browser/server", R"({"target":"server","tabs":[]})");
        fixture.respond("/api/providers", R"({"providers":[{
            "id":"Codex","available":true,"modes":[{"id":"read","label":"Чтение"}],
            "chatSpeed":{"modes":["standard","fast"]},
            "models":[{"id":"GPT-5.3","efforts":["medium","high"],"defaultEffort":"medium",
                       "chatSpeedModes":["standard","fast"]}]
        }]})");
        fixture.respond(ConnectionFixture::history, R"({"serverHistoryProtocol":1,
            "chat":{"id":"release","title":"Подготовка релиза","revision":5,
                "modelRef":{"provider":"Codex","model":"GPT-5.3"},"mode":"read","effort":"high",
                "contextWindow":100000,"contextTokens":24000,"messages":[]},
            "window":{"offset":0,"end":0,"total":0}})");
        int parts = 0;
        fixture.extra = [&parts](const QByteArray &path, const QByteArray &) -> QByteArray {
            if (path != "/api/chat/transcribe") {
                return {};
            }
            return ++parts == 1 ? R"({"text":"запуск"})" : R"({"text":"на телефоне"})";
        };

        TestMicrophone microphone;
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 392);
        QVERIFY(window);
        QVERIFY(window->setProperty("microphone", QVariant::fromValue(&microphone)));
        auto *landing = engine.rootObjects().first()->property("landing").value<QQuickWindow *>();
        QVERIFY(landing);
        QQmlExpression touch(qmlContext(landing), landing,
            "minimumWidth = minimumWidth; minimumHeight = minimumHeight; "
            "Skin.touch = true; DeviceProfile.prefs = Object.assign({}, "
            "DeviceProfile.prefs, {systemFrame: true})");
        touch.evaluate();
        QVERIFY2(!touch.hasError(), qPrintable(touch.error().toString()));
        activate(window);
        QTRY_VERIFY(item("permissions")->isVisible() && item("tuning")->isVisible());
        QCOMPARE(item("tuning")->property("shownEffort").toString(), "high");
        QTRY_VERIFY(item("voice")->isVisible() && item("voice")->isEnabled());
        auto *input = item("input");
        QVERIFY(input);
        auto *session = item("context")->property("session").value<QObject *>();
        QVERIFY(session);
        const QVariantMap turn{
            {"chatId", "release"},
            {"turnId", "turn"}
        };
        for (int width : {392, 360, 320, 432, 560, 640, 1024, 1440}) {
            window->resize(width, 640);
            QTRY_COMPARE(window->contentItem()->width(), width);
            QTRY_COMPARE(item("composer")->width(), item("conversation")->property("measure").toInt());
            // После resize вложенные панели получают новую геометрию в следующем кадре.
            QTRY_COMPARE(itemBounds("send").right(),
                itemBounds("composer").right() - item("composer")->property("inset").toInt());
            QTRY_VERIFY(itemBounds("voice").right() < itemBounds("send").left());
            snapshot(QString("mobile-input-%1").arg(width), "composer");
            const auto voice = itemBounds("voice");
            const auto send = itemBounds("send");
            QCOMPARE(voice.size(), QSizeF(44, 44));
            QCOMPARE(send.size(), voice.size());
            QCOMPARE(voice.center().y(), send.center().y());
            QVERIFY(itemBounds("composer").contains(send));
            auto previous = itemBounds("attach");
            for (const auto &name : {"options", "tuning", "permissions", "voice"}) {
                const auto button = itemBounds(name);
                QVERIFY(button.left() >= previous.right());
                QCOMPARE(button.center().y(), previous.center().y());
                QVERIFY(button.width() >= 44);
                previous = button;
            }
            QVERIFY(session->setProperty("turns", QVariantList{turn}));
            QTRY_VERIFY(item("stopTurn")->isVisible());
            QTRY_VERIFY(!itemBounds("stopTurn").isEmpty());
            if (item("composer")->property("small").toBool()) {
                QTRY_VERIFY(itemBounds("stopTurn").bottom() <= itemBounds("voice").top());
            }
            snapshot(QString("mobile-busy-%1").arg(width), "composer");
            QTRY_COMPARE(itemBounds("voice"), voice);
            QCOMPARE(itemBounds("send"), send);
            QTRY_VERIFY(itemBounds("composer").contains(itemBounds("stopTurn")));
            QVERIFY(!itemBounds("stopTurn").intersects(voice));
            QVERIFY(session->setProperty("turns", QVariantList{}));
        }

        // При открытой клавиатуре обе остановки и отмена должны оставаться доступны.
        window->resize(320, 340);
        QTRY_COMPARE(window->contentItem()->height(), 340);
        input->setProperty("text", "Проверь");
        QTRY_VERIFY(item("send")->isEnabled());
        fixture.holdPath = "/api/chat/transcribe";
        click("voice");
        QCOMPARE(microphone.starts, 1);
        QVERIFY(!item("send")->isEnabled());
        QCOMPARE(item("voice")->property("symbol").toString(), "stop");
        snapshot("mobile-recording", "composer");
        QVERIFY(session->setProperty("turns", QVariantList{turn}));
        QTRY_VERIFY(!itemBounds("stopTurn").isEmpty());
        QTRY_VERIFY(itemBounds("cancelDictation").right() <= itemBounds("stopTurn").left());
        QTRY_VERIFY(itemBounds("stopTurn").bottom() <= itemBounds("voice").top());
        QTRY_VERIFY(itemBounds("composer").contains(itemBounds("send")));
        QVERIFY(window->contentItem()->boundingRect().contains(itemBounds("voice")));
        snapshot("mobile-recording-busy", "composer");
        click("cancelDictation");
        QTRY_VERIFY(!window->property("dictating").toBool());
        QVERIFY(session->setProperty("turns", QVariantList{}));
        QCOMPARE(input->property("text").toString(), "Проверь");
        QCOMPARE(fixture.held.size(), 0);
        click("voice");
        QCOMPARE(microphone.starts, 2);
        click("voice");
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(fixture.held.first().second.contains("dictation.wav"));
        QVERIFY(!item("voice")->isEnabled());
        snapshot("mobile-transcribing", "composer");
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(fixture.held.size(), 1);
        QCOMPARE(input->property("text").toString(), "Проверь");
        QVERIFY(!item("send")->isEnabled());
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(input->property("text").toString(), "Проверь запуск на телефоне");
        QCOMPARE(parts, 2);
        QVERIFY(item("send")->isEnabled());
        snapshot("mobile-draft", "composer");
    }

    /**
     * Сложное содержимое: горизонтальная прокрутка кода и таблицы сохраняется,
     * а вертикальное колесо над ними прокручивает переписку.
     */
    void nestedScroll() {
        QQmlApplicationEngine engine;
        open(engine);
        window->resize(900, 500);
        auto *thread = item("thread");
        QVERIFY(thread);
        const auto longCode = QStringLiteral("```js\n")
            + QStringLiteral("const value = 1234567890 + abcdefghijklmnopqrstuvwxyz;\n").repeated(50)
            + QStringLiteral("```");
        auto codeAnswer = row("assistant", longCode);
        codeAnswer["provider"] = "custom";
        codeAnswer["modelName"] = "Model";
        replace({codeAnswer});
        QTRY_VERIFY(item("messageCode"));
        auto *codeView = childFlickable(item("messageCode"));
        QVERIFY(codeView);
        QTRY_VERIFY(codeView->property("contentWidth").toReal() > codeView->width() + 1);
        const auto codeVisible = codeView->mapRectToScene(QRectF(QPointF(), codeView->size()))
            .intersected(itemBounds("thread"));
        QVERIFY(!codeVisible.isEmpty());
        const auto codePoint = codeVisible.center().toPoint();
        const auto codeX = codeView->property("contentX").toReal();
        QTest::wheelEvent(window, QPointF(codePoint), QPoint(-120, 0), QPoint(), Qt::NoModifier);
        QTRY_VERIFY(codeView->property("contentX").toReal() > codeX);
        const auto codeY = contentY();
        QTest::wheelEvent(window, QPointF(codePoint), QPoint(0, 120), QPoint(), Qt::NoModifier);
        QTRY_VERIFY(contentY() < codeY);

        window->resize(500, 500);
        const QString table = "| A | B | C | D | E | F | G | H |\n"
            "|---|---|---|---|---|---|---|---|\n";
        const auto record = QStringLiteral("| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |\n");
        auto tableAnswer = row("assistant", table + record.repeated(35));
        tableAnswer["provider"] = "custom";
        tableAnswer["modelName"] = "Model";
        replace({tableAnswer});
        QTRY_VERIFY(item("messageTable"));
        auto *tableView = childFlickable(item("messageTable"));
        QVERIFY(tableView);
        QTRY_VERIFY(tableView->property("contentWidth").toReal() > tableView->width() + 1);
        const auto tableVisible = tableView->mapRectToScene(QRectF(QPointF(), tableView->size()))
            .intersected(itemBounds("thread"));
        QVERIFY(!tableVisible.isEmpty());
        const auto tablePoint = tableVisible.center().toPoint();
        const auto tableX = tableView->property("contentX").toReal();
        QTest::wheelEvent(window, QPointF(tablePoint), QPoint(-120, 0), QPoint(), Qt::NoModifier);
        QTRY_VERIFY(tableView->property("contentX").toReal() > tableX);
        const auto tableY = contentY();
        QTest::wheelEvent(window, QPointF(tablePoint), QPoint(0, 120), QPoint(), Qt::NoModifier);
        QTRY_VERIFY(contentY() < tableY);
    }

    /**
     * Каталог и окно идут через настоящий транспорт клиента. Сервер подтверждает
     * ход, чтобы проверить очистку черновика и содержимое каждого типа отправки.
     */
    void executorCommands() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.respond("/api/providers", R"({"providers":[{
            "id":"custom","available":true,"models":[{"id":"Model"}],"commands":[
                {"cmd":"/status","desc":"Статус сессии","run":"prompt"},
                {"cmd":"/plan","desc":"Составить план","run":"prompt","args":true,"userMessage":true},
                {"cmd":"/help","desc":"Справка","run":"none","hint":"Только в терминале"},
                {"cmd":"/old","kind":"skill","desc":"Недоступный навык","run":"prompt"}
            ]}]})");
        fixture.respond("/api/chat/store/chat/release", R"({"serverHistoryProtocol":1,
            "chat":{"id":"release","title":"Подготовка релиза","revision":5,"sessionId":"saved",
                "modelRef":{"provider":"custom","model":"Model"},"messages":[]},
            "window":{"offset":0,"end":0,"total":0},
            "commandCatalog":{
                "commands":[{"cmd":"/compact","desc":"Сжать контекст","run":"prompt"}],
                "skills":[
                    {"cmd":"/diff-review","kind":"skill","desc":"Ревью изменений","run":"prompt"},
                    {"cmd":"/local","kind":"skill","desc":"Проверка проекта","run":"prompt"},
                    {"cmd":"$Review","desc":"Ревью изменений","run":"prompt"}]
            }})");
        fixture.respond("/api/chat/workdir/preview",
            R"({"revision":5,"transfer":"resume","workspaceKey":"sandbox"})");
        fixture.respond("/api/chat/compact", R"({"compact":{"kind":"native"}})");
        fixture.respond("/api/browser/server", R"({"target":"server","tabs":[]})");
        QList<QJsonObject> posts;
        fixture.extra = [&posts](const QByteArray &path, const QByteArray &request) {
            return acceptChatTurn(path, request, posts);
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1160);
        auto *input = item("input");
        QVERIFY(input);
        input->forceActiveFocus();
        input->setProperty("text", "/");
        input->setProperty("cursorPosition", 1);
        QTRY_VERIFY(item("chatCommand/status"));
        QTRY_VERIFY(item("chatCommand/help") && !item("chatCommand/help")->isEnabled());
        QTRY_VERIFY(item("chatCommand/compact"));
        QTRY_VERIFY(item("chatCommand/diff-review"));
        QVERIFY(!item("chatCommand/old"));
        QVERIFY(!item("chatCommand/Review"));
        snapshot("executor-commands", "chatCommandMenu");
        QTest::keyClick(window, Qt::Key_Down);
        QTest::keyClick(window, Qt::Key_Tab);
        QTRY_COMPARE(input->property("text").toString(), "/plan ");
        input->setProperty("text", "/diff");
        input->setProperty("cursorPosition", 5);
        QTRY_VERIFY(item("chatCommandList") && item("chatCommandList")->property("count").toInt() == 1);
        QTRY_VERIFY(item("chatCommand/diff-review"));
        snapshot("diff-review", "chatCommandMenu");
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(input->property("text").toString(), "/diff-review ");
        QVERIFY(posts.isEmpty());
        input->setProperty("text", "/diff-review проверь изменения");
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(posts.size(), 1);
        QCOMPARE(posts.first()["message"].toString(), "/diff-review проверь изменения");
        QVERIFY(!posts.first().contains("slashCommand"));
        QVERIFY(!posts.first().contains("userCommand"));
        QTRY_VERIFY(input->property("text").toString().isEmpty());
        QTRY_VERIFY(item("composer")->property("editable").toBool());
        window->resize(410, 770);
        input->forceActiveFocus();
        input->setProperty("text", "$");
        input->setProperty("cursorPosition", 1);
        QTRY_VERIFY(item("chatCommand$local"));
        QVERIFY(!item("chatCommand$old"));
        snapshot("executor-skills", "chatCommandMenu");
        QTest::keyClick(window, Qt::Key_Escape);
        QCOMPARE(input->property("text").toString(), "$");
        QTRY_VERIFY(!item("chatCommandList"));
        input->setProperty("text", "$re");
        click("chatCommand$Review");
        QTRY_COMPARE(input->property("text").toString(), "$Review ");
        window->resize(1160, 960);
        input->setProperty("text", "/tmp/file");
        QTRY_VERIFY(!item("chatCommandList"));
        input->setProperty("text", "$LOCAL пример");
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(posts.size(), 2);
        QCOMPARE(posts.last()["message"].toString(), "/local пример");
        QVERIFY(!posts.last().contains("slashCommand"));
        QTRY_VERIFY(input->property("text").toString().isEmpty());
        QTRY_VERIFY(item("composer")->property("editable").toBool());
        input->setProperty("text", "/sta");
        input->forceActiveFocus();
        QTRY_VERIFY(item("chatCommand/status") && item("chatCommand/status")->isEnabled());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(posts.size(), 3);
        QCOMPARE(posts.last()["slashCommand"].toString(), "/status");
        QCOMPARE(posts.last()["message"].toString(), "/status");
        QTRY_VERIFY(input->property("text").toString().isEmpty());
        QTRY_VERIFY(item("composer")->property("editable").toBool());
        input->setProperty("text", "/compact");
        input->forceActiveFocus();
        QTRY_VERIFY(item("chatCommand/compact") && item("chatCommand/compact")->isEnabled());
        QTest::keyClick(window, Qt::Key_Return);
        click("context-cancel");
        QCOMPARE(input->property("text").toString(), "/compact");
        click("send");
        click("context-confirm");
        QTRY_VERIFY(input->property("text").toString().isEmpty());
        QCOMPARE(posts.size(), 3);
        QTRY_VERIFY(item("composer")->property("editable").toBool());
        input->forceActiveFocus();
        input->setProperty("text", "/plan\nподготовь план");
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(posts.size(), 4);
        QCOMPARE(posts.last()["userCommand"].toString(), "/plan");
        QCOMPARE(posts.last()["message"].toString(), "/plan\nподготовь план");
        QVERIFY(!posts.last().contains("slashCommand"));
    }

    /**
     * Смена доступа может прийти из другого окна без изменения ревизии чата.
     * Отслеживаем выбор с клавиатуры и замену навыков открытого разговора.
     */
    void commandProfile() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.respond("/api/providers", R"({"providers":[{
            "id":"custom","available":true,"models":[{"id":"Model"}],"commands":[
                {"cmd":"/help","desc":"Справка","run":"none"}
            ]}]})");
        fixture.respond("/api/chat/store/chat/release", R"({"serverHistoryProtocol":1,
            "chat":{"id":"release","revision":5,"sessionId":"saved","messages":[],
                "modelRef":{"provider":"custom","model":"Model"}},
            "window":{"offset":0,"end":0,"total":0},
            "commandCatalog":{"commands":[],"skills":[
                {"cmd":"/helper","kind":"skill","desc":"Первый профиль","run":"prompt"}
            ]}})");

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1160);
        auto *input = item("input");
        QVERIFY(input);
        input->forceActiveFocus();
        input->setProperty("text", "/help");
        QTRY_VERIFY(item("chatCommand/help") && !item("chatCommand/help")->isEnabled());
        QTRY_VERIFY(item("chatCommand/helper") && item("chatCommand/helper")->property("selected").toBool());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(input->property("text").toString(), "/helper ");

        input->setProperty("text", "$");
        QTRY_VERIFY(item("chatCommand$helper"));
        QTRY_VERIFY(fixture.events);
        fixture.respond("/api/providers", R"({"providers":[{
            "id":"custom","available":true,"models":[{"id":"Model"}],"commands":[
                {"cmd":"/other","kind":"skill","desc":"Второй профиль","run":"prompt"}
            ]}]})");
        fixture.respond("/api/chat/store/chat/release", R"({"serverHistoryProtocol":1,
            "chat":{"id":"release","revision":5,"sessionId":"saved","messages":[],
                "modelRef":{"provider":"custom","model":"Model"}},
            "window":{"offset":0,"end":0,"total":0}})");
        fixture.events->write("event: providers-update\ndata: {\"credentials\":\"custom\"}\n\n");
        QTRY_VERIFY(item("chatCommand$other"));
        QTRY_VERIFY(!item("chatCommand$helper"));
        QCOMPARE(input->property("text").toString(), "$");
    }

    /**
     * Первый ход остаётся активным, пока второе сообщение ждёт создания чата.
     * Два нажатия Enter дают один ход. Останавливаем только первый разговор.
     */
    void independentChats() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
                || qEnvironmentVariableIsEmpty("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        QQmlApplicationEngine engine;
        openServer(engine, port, 1370);
        QVERIFY(window);
        const auto first = window->property("chatId").toString();
        QVERIFY(!first.isEmpty());
        item("input")->setProperty("text", "Первый вопрос");
        click("send");
        QTRY_VERIFY(item("stopTurn")->isVisible());
        click("newChat");
        QVERIFY(!window->property("dialogOpen").toBool());
        QVERIFY(window->property("chatId").toString().isEmpty());
        QVERIFY(item("input")->hasActiveFocus());
        QVERIFY(item("input")->property("text").toString().isEmpty());
        QVERIFY(!item("stopTurn")->isVisible());
        QCOMPARE(item("composer")->property("notice").toString(), "");
        QVERIFY(item("input")->setProperty("text", "Второй вопрос"));
        QTest::keyClick(window, Qt::Key_Return);
        QVERIFY(item("composer")->property("queued").toBool());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(window->property("ready").toBool());
        const auto second = window->property("chatId").toString();
        QVERIFY(!second.isEmpty() && second != first);
        QTRY_COMPARE(item("input")->property("text").toString(), "");
        QTRY_VERIFY(item("stopTurn")->isVisible());

        const QSet<QString> both{first, second};
        QTRY_COMPARE(runningIds(), both);
        QVERIFY(!item("operation-spark"));
        snapshot("independent-chats", "sidebar");
        clickCardById(first);
        QTRY_COMPARE(window->property("chatId").toString(), first);
        QTRY_VERIFY(item("stopTurn")->isVisible());
        click("stopTurn");
        QTRY_VERIFY(!item("stopTurn")->isVisible());
        QTRY_COMPARE(runningIds(), QSet<QString>{second});
        clickCardById(second);
        QTRY_COMPARE(window->property("chatId").toString(), second);
        QFile selected(QDir(qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT")).filePath("selected-second"));
        QVERIFY(selected.open(QIODevice::WriteOnly));
        QCOMPARE(selected.write("1"), 1);
        selected.close();
        QTRY_VERIFY_WITH_TIMEOUT(item("message-1"), 10000);
        QCOMPARE(item("message-1")->property("text").toString(), "Второй итог");
        QTRY_VERIFY(runningIds().isEmpty());
    }

    /**
     * Проверяем кольца двух своих ходов и трёх внешних. После завершения хода
     * и восстановления потока набор ключей должен совпадать с фильтром working=1.
     */
    void runningChats() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
                || qEnvironmentVariableIsEmpty("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        QQmlApplicationEngine engine;
        openServer(engine, port, 1370);
        QVERIFY(window);
        clickCardById("qt-first");
        QTRY_COMPARE(window->property("chatId").toString(), "qt-first");
        QTRY_VERIFY(window->property("ready").toBool());
        item("input")->setProperty("text", "Первый вопрос");
        click("send");
        QTRY_VERIFY(item("stopTurn")->isVisible());
        click("newChat");
        QTRY_VERIFY(window->property("chatId").toString() != "qt-first");
        QTRY_VERIFY(window->property("ready").toBool());
        const auto second = window->property("chatId").toString();
        QVERIFY(!second.isEmpty() && second != "qt-first");
        item("input")->setProperty("text", "Второй вопрос");
        click("send");
        QTRY_VERIFY(item("stopTurn")->isVisible());

        QSet<QString> expected{"qt-first", second, "qt-ext-1", "qt-ext-2", "qt-ext-3"};
        QTRY_COMPARE(runningIds(), expected);
        QSet<QString> server;
        serverWorking(engine, server);
        QCOMPARE(runningIds(), server);
        snapshot("external-chats", "sidebar");

        clickCardById("qt-ext-2");
        QTRY_COMPARE(window->property("chatId").toString(), "qt-ext-2");
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(window->property("selected").toMap().value("title").toString(), "Внешний чат 2");
        QTRY_VERIFY(item("message-0"));
        QCOMPARE(item("message-0")->property("text").toString(), "Внешний вопрос 2");

        expected.remove("qt-ext-1");
        QTRY_COMPARE(runningIds(), expected);
        clickCardById("qt-ext-3");
        QTRY_COMPARE(window->property("chatId").toString(), "qt-ext-3");

        // Поток событий оборван и восстановлен; тем временем начался ещё один
        // чужой ход. После сверки при переподписке список снова совпадает с сервером.
        expected.insert("qt-ext-4");
        QTRY_COMPARE(runningIds(), expected);
        QSet<QString> restored;
        serverWorking(engine, restored);
        QCOMPARE(runningIds(), restored);
    }

    /**
     * Два окна с разными профилями подключены к одному изолированному серверу.
     * Второе уточняет первый ход и само начинает следующий без обновления экрана.
     */
    void sharedConversation() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
                || qEnvironmentVariableIsEmpty("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        const bool phone = qEnvironmentVariable("GRIGDESK_QT_TEST_DEVICE") == "phone";
        const auto scenario = qEnvironmentVariable("GRIGDESK_QT_TEST_SCENARIO");
        const bool parallel = scenario == "parallel";
        const bool reconnect = scenario == "reconnect";
        const bool queued = parallel || scenario == "queue";
        QQmlApplicationEngine engine;
        openServer(engine, port, phone != reconnect ? 410 : 1370);
        QVERIFY(window);
        QCOMPARE(window->property("chatId").toString(), "qt-shared");

        const QString request = "Вопрос с компьютера";
        const QString note = "Уточнение с телефона";
        const QString next = "Второй вопрос с телефона";
        const QString draft = "Сохранённый черновик";
        auto *input = item("input");
        QVERIFY(input);
        input->setProperty("text", phone ? (queued ? next : note) : request);
        QTRY_VERIFY(item("send")->isEnabled());
        if (phone && !parallel) {
            QTRY_VERIFY_WITH_TIMEOUT(item("message-0"), 12000);
            QCOMPARE(item("message-0")->property("text").toString(), request);
            if (queued) {
                QTRY_COMPARE(item("composer")->property("actionText").toString(),
                             "Отправить после текущего хода");
            } else {
                QTRY_VERIFY(item("composer")->property("immediate").toBool());
            }
            QVERIFY(!item("stopTurn")->isVisible());
            QCOMPARE(input->property("text").toString(), queued ? next : note);
        }
        click("send");
        QTRY_VERIFY_WITH_TIMEOUT(input->property("text").toString().isEmpty(), 10000);
        if (queued) {
            QTRY_VERIFY_WITH_TIMEOUT(item("message-3"), 12000);
            QCOMPARE(item("thread")->property("count").toInt(), 4);
            const QStringList expected{request, next, "Общий итог", "Второй итог"};
            for (int i = 0; i < expected.size(); ++i) {
                const auto name = QString("message-%1").arg(i);
                QTRY_VERIFY(item(name));
                QCOMPARE(item(name)->property("text").toString(), expected.at(i));
            }
            return;
        }
        if (!phone) {
            input->setProperty("text", draft);
            if (reconnect) {
                QTRY_VERIFY(item("stopTurn")->isVisible());
                const auto stop = itemBounds("stopTurn");
                const auto send = itemBounds("send");
                QVERIFY(!stop.intersects(send));
                QVERIFY(itemBounds("composer").contains(send));
                QVERIFY(itemBounds("composer").contains(stop));
            }
        }
        // Пока агент работает, вторая строка может содержать само уточнение.
        // Ждём итог в модели, затем проверяем, как окно свернуло уточнение в шаги.
        QTRY_COMPARE_WITH_TIMEOUT(threadText(1), QStringLiteral("Общий итог"), 12000);
        QTRY_VERIFY(item("message-1"));
        QCOMPARE(item("message-1")->property("text").toString(), "Общий итог");
        auto *progress = item("message-1")->property("progress").value<QObject *>();
        QVERIFY(progress);
        QVERIFY(progress->property("count").toInt() >= 1);
        click("progress-1");
        QTRY_VERIFY(item("message-1")->property("opened").toBool());
        int notePosition = 0;
        QTRY_VERIFY(findText(item("message-1"), note, notePosition));
        QCOMPARE(item("thread")->property("count").toInt(), 2);
        if (phone) {
            QTRY_VERIFY(!item("composer")->property("immediate").toBool());
            input->setProperty("text", next);
            QTRY_VERIFY(item("send")->isEnabled());
            click("send");
        }
        QTRY_VERIFY_WITH_TIMEOUT(item("message-3"), 12000);
        QTRY_VERIFY(item("message-2"));
        QCOMPARE(item("message-2")->property("text").toString(), next);
        QCOMPARE(item("message-3")->property("text").toString(), "Второй итог");
        QCOMPARE(item("thread")->property("count").toInt(), 4);
        QTRY_COMPARE(input->property("text").toString(), phone ? QString() : draft);
    }

    /**
     * Непрочитанный чат отмечается после показа истории одним PATCH с ревизией ленты.
     * Список снимает акцент времени, меню предлагает ручную отметку, а сообщение сразу
     * после прочтения уходит без отказа. Ответ, пришедший в другом разделе, остаётся
     * непрочитанным до возвращения к чату. Файл-метка сообщает тесту сервера, когда
     * окно уже ушло из раздела чатов.
     */
    void readMark() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
            || qEnvironmentVariableIsEmpty("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        QQmlApplicationEngine engine;
        openServer(engine, port, 1370);
        QVERIFY(window);
        activate(window);
        QCOMPARE(window->property("chatId").toString(), "qt-read");
        QTRY_VERIFY(item("chatStamp-0") && !item("chatStamp-0")->property("color").value<QColor>().alpha());
        click("actions");
        QCOMPARE(item("menu-unread")->property("text").toString(), "Отметить непрочитанным");
        QTest::keyClick(window, Qt::Key_Escape);
        // Закрытие Popup может освободить его содержимое, а не только скрыть.
        QTRY_VERIFY(!item("menu-unread") || !item("menu-unread")->isVisible());

        // В веб-версии остался другой черновик. Список Qt следует за полем ввода
        // до квитанции, затем за отправленной репликой и ответом агента.
        item("input")->setProperty("text", "Сразу после прочтения");
        QTRY_COMPARE(preview(), "Черновик · Сразу после прочтения");
        QTRY_VERIFY(item("send")->isEnabled());
        click("send");
        QTRY_VERIFY_WITH_TIMEOUT(item("stopTurn")->isVisible(), 10000);
        QTRY_VERIFY(item("input")->property("text").toString().isEmpty());
        QTRY_COMPARE(preview(), "Ты: Сразу после прочтения");
        snapshot("chat-sent-preview", "sidebar");
        click("rail-projects");
        QTRY_VERIFY(!item("thread")->isVisible());
        QFile marker(QDir(qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT")).filePath("left-chats"));
        QVERIFY(marker.open(QIODevice::WriteOnly));
        QCOMPARE(marker.write("1"), 1);
        marker.close();

        QTRY_VERIFY_WITH_TIMEOUT(item("chatStamp-0")
            && item("chatStamp-0")->property("color").value<QColor>().alpha(), 15000);
        click("rail-chats");
        QTRY_VERIFY(item("thread")->isVisible());
        QTRY_VERIFY_WITH_TIMEOUT(item("chatStamp-0")
            && !item("chatStamp-0")->property("color").value<QColor>().alpha(), 15000);
        QTRY_VERIFY(item("message-3"));
        QCOMPARE(item("message-3")->property("text").toString(), "Итог после прочтения");
        QTRY_COMPARE(preview(), "Итог после прочтения");
        snapshot("chat-reply-preview", "sidebar");
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(window->property("failure").toString(), "");
    }

    /**
     * Строка действия хронологии находится по её тексту: у рядов ленты
     * нет собственных имён, а свёрнутая серия видна только первым вызовом.
     */
    QQuickItem *findCaption(QQuickItem *root, const QString &label) {
        if (root->property("text").toString() == label) {
            return root;
        }
        for (auto *child : root->childItems()) {
            if (auto *found = findCaption(child, label)) {
                return found;
            }
        }
        return nullptr;
    }

    // Заметки политики занимают место в хронологии, но не меняют число вызовов.
    // Отказ до запуска и предупреждение о выполненной команде различаются.
    void commandPolicy() {
        QQmlApplicationEngine engine;
        open(engine);
        auto answer = row("assistant", "Готово");
        answer["actions"] = QVariantList{
            QVariantMap{{"commandPolicy", "ssh"}},
            QVariantMap{{"commandPolicy", "db"}},
            QVariantMap{{"commandPolicy", "unparsed"}},
            QVariantMap{{"commandPolicy", "unrequested"}}
        };
        replace({answer});
        QTRY_VERIFY(item("message-0")->property("failedAction").toBool());
        QCOMPARE(item("message-0")->property("actionCount").toInt(), 0);
        click("progress-0");
        QTRY_VERIFY(item("commandPolicy-0-3"));
        QVERIFY(item("commandPolicy-0-0")->property("text").toString().contains("SSH"));
        QVERIFY(item("commandPolicy-0-1")->property("text").toString().contains("базе данных"));
        QVERIFY(item("commandPolicy-0-2")->property("text").toString().contains("Разобрать"));
        QVERIFY(item("commandPolicy-0-3")->property("text").toString().contains("выполнил"));
    }

    /**
     * Живая строка хода появляется сразу под репликой, называет действие и
     * держит таймер, не меняя высоту поля ввода. Хронология раскрывается посреди
     * хода, а после итога остаётся свёрнутой строкой над ответом с тем же отступом.
     * Метка в папке профиля разрешает фикстуре закончить ход.
     */
    void turnProgress() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
                || qEnvironmentVariableIsEmpty("GRIGDESK_WINDOW_KEY_PATH")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        QQmlApplicationEngine engine;
        openServer(engine, port, 1370);
        QVERIFY(window);
        QVERIFY(!item("turnIndicator") || !item("turnIndicator")->isVisible());
        const auto composerHeight = item("composer")->height();
        // Заполняем окно, иначе свободное место ленты маскирует отсутствие отступа.
        const auto request = QString("Проверь ход работы.\n").repeated(42);
        item("input")->setProperty("text", request);
        QTRY_VERIFY(item("send")->isEnabled());
        auto *desk = item("composer")->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *drafts = desk->property("drafts").value<QObject *>();
        QVERIFY(drafts);
        QVERIFY(QMetaObject::invokeMethod(drafts, "flush"));
        click("send");
        QTRY_VERIFY_WITH_TIMEOUT(item("turnIndicator") && item("turnIndicator")->isVisible(), 10000);
        QTRY_COMPARE(item("input")->property("text").toString(), QString());
        const auto shown = [](const QString &name) {
            QFile marker(qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT") + "/" + name);
            return marker.open(QFile::WriteOnly);
        };
        QTRY_COMPARE(item("turnCurrent")->property("text").toString(), "Запрос принят · ждём ответа");
        QVERIFY(shown("turn-accepted"));
        QTRY_COMPARE(item("turnCurrent")->property("text").toString(), "Исполнитель на связи · ждём ответа");
        QVERIFY(shown("turn-ready"));
        QTRY_COMPARE(item("turnCurrent")->property("text").toString(), "Готовит ответ · ≈32 ток.");
        QCOMPARE(item("turnIndicator")->property("stepCount").toInt(), 0);
        QVERIFY(shown("turn-estimate"));
        QTRY_COMPARE(item("turnCurrent")->property("text").toString(), "Готовит ответ · 19 ток.");
        const auto statusLeft = itemBounds("turnBrain").left();
        QCOMPARE(itemBounds("progress--1").top() - itemBounds("turnIndicator").top(), 8);
        QVERIFY(shown("turn-measured"));
        QTRY_COMPARE(item("turnCurrent")->property("text").toString(), "Выполняет команду npm test");
        QTRY_VERIFY(!item("turnClock")->property("text").toString().isEmpty());
        QVERIFY(item("progress--1"));
        QVERIFY(!item("turnSpinner"));
        auto *brain = item("turnBrain");
        QVERIFY(brain && brain->isVisible());
        QCOMPARE(brain->property("name").toString(), "brain");
        QTRY_VERIFY(brain->property("ready").toBool());
        QVERIFY(itemBounds("turnBrain").right() < itemBounds("turnCurrent").left());
        QTRY_VERIFY(brain->opacity() < 0.6);
        QVERIFY(item("turnCurrent")->opacity() < 0.95);
        QCOMPARE(item("turnClock")->opacity(), 1.0);
        QTRY_VERIFY(brain->opacity() > 0.9);
        const auto first = item("turnClock")->property("text").toString();
        QTRY_VERIFY_WITH_TIMEOUT(item("turnClock")->property("text").toString() != first, 4000);
        QCOMPARE(item("composer")->height(), composerHeight);
        QCOMPARE(item("composer")->property("notice").toString(), "");
        const auto indicator = itemBounds("turnIndicator");
        const auto thread = itemBounds("thread");
        QVERIFY(indicator.bottom() + 15 <= thread.bottom());
        QVERIFY(indicator.bottom() + 18 >= thread.bottom());
        QVERIFY(indicator.left() >= thread.left() + 40 && indicator.right() <= thread.right() + 1);
        QVERIFY(item("stopTurn")->isVisible());
        const auto summary = item("progress--1")->property("description").toString();
        QVERIFY2(summary.startsWith("Ход работы") && summary.contains("2 действия"), qPrintable(summary));
        const auto collapsed = item("turnIndicator")->height();
        snapshot("turn-active", "conversation");

        click("progress--1");
        QTRY_VERIFY(item("turnIndicator")->height() > collapsed);
        // Пояснение, чтение файла и команда: та же сводка, что у итога, но до ответа.
        QTRY_COMPARE(item("turnIndicator")->property("stepCount").toInt(), 3);
        QCOMPARE(item("turnIndicator")->property("actionCount").toInt(), 2);
        QTRY_VERIFY(findCaption(item("turnIndicator"), "Читает файл Conversation.qml"));
        QTRY_VERIFY(itemBounds("turnIndicator").bottom() + 15 <= itemBounds("thread").bottom());
        snapshot("turn-history", "conversation");
        click("actionClick--1-2");
        QTRY_VERIFY(item("actionCommand--1-2"));
        QCOMPARE(item("actionCommand--1-2")->property("text").toString(), "npm test");
        QPointer<QQuickItem> command = item("actionCommand--1-2");

        // Пока исполнитель ждёт, меняется только история. Уточнение должно
        // встать под первой командой и показаться даже после прокрутки вверх.
        wheel(overThread(0.5, 0.5), 10);
        QTRY_VERIFY(!item("thread")->property("follow").toBool());
        QVERIFY(itemBounds("actionCommand--1-2").bottom() > itemBounds("thread").bottom());

        const QString note = "Проверь ещё пробелы в изменениях.";

        item("input")->setProperty("text", note);
        QTRY_VERIFY(item("composer")->property("immediate").toBool());
        QTRY_VERIFY(item("send")->isEnabled());
        click("send");
        QTRY_VERIFY(item("input")->property("text").toString().isEmpty());
        QTRY_VERIFY(findCaption(item("turnIndicator"), note));
        QTRY_VERIFY(itemBounds("turnIndicator").bottom() <= itemBounds("thread").bottom());
        QCOMPARE(item("thread")->property("count").toInt(), 1);
        QCOMPARE(item("turnIndicator")->property("stepCount").toInt(), 4);
        QCOMPARE(item("turnIndicator")->property("actionCount").toInt(), 2);

        QFile clarified(qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT") + "/turn-clarified");
        QVERIFY(clarified.open(QFile::WriteOnly));
        clarified.close();
        QTRY_VERIFY(item("actionStep--1-4"));
        QTRY_COMPARE(item("turnIndicator")->property("actionCount").toInt(), 3);
        QCOMPARE(item("turnIndicator")->property("stepCount").toInt(), 5);
        QVERIFY(command && command == item("actionCommand--1-2"));
        QPointer<QQuickItem> text = findCaption(item("turnIndicator"), note);
        QVERIFY(text && text->isVisible());
        QTRY_VERIFY(text && itemBounds("actionCommand--1-2").bottom() < text->mapToScene({}).y());
        QTRY_VERIFY(text && text->mapToScene({}).y() + text->height() < itemBounds("actionStep--1-4").top());
        QTRY_VERIFY(itemBounds("thread").contains(itemBounds("actionStep--1-4")));
        snapshot("turn-clarified", "turnIndicator");

        click("progress--1");
        QTRY_COMPARE(item("turnIndicator")->height(), collapsed);
        QTRY_VERIFY(item("message-2") && item("message-2")->property("text").toString() == note);

        QFile marker(qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT") + "/turn-active");
        QVERIFY(marker.open(QFile::WriteOnly));
        marker.close();

        QTRY_VERIFY_WITH_TIMEOUT(item("message-1"), 20000);
        QTRY_VERIFY_WITH_TIMEOUT(!item("turnIndicator")->isVisible(), 10000);
        QTRY_VERIFY(!item("turnBrain") || item("turnBrain")->opacity() == 1.0);
        QTRY_VERIFY(!item("turnCurrent") || item("turnCurrent")->opacity() == 1.0);
        QTRY_VERIFY(item("progress-1") && item("progress-1")->isVisible());
        QTRY_COMPARE(item("thread")->property("count").toInt(), 2);
        QCOMPARE(item("message-1")->property("text").toString(), "Структура изучена, реализация проверена.");
        const auto done = item("progress-1")->property("description").toString();
        QVERIFY2(done.startsWith("Ход работы") && done.contains("3 действия") && done.contains("00:"),
                 qPrintable(done));
        QCOMPARE(itemBounds("progress-1").left(), indicator.left());
        auto *body = item("message-1")->property("readingAnchor").value<QQuickItem *>();
        QVERIFY(body);
        QCOMPARE(statusLeft, body->mapToScene({}).x());
        QCOMPARE(item("composer")->height(), composerHeight);
        snapshot("turn-done", "conversation");
        click("progress-1");
        QTRY_VERIFY(findCaption(item("message-1"), "Читает файл Conversation.qml"));
        QTRY_VERIFY(findCaption(item("message-1"), "Выполняет команду npm test"));
        snapshot("turn-done-open", "conversation");
        QTRY_VERIFY(findCaption(item("message-1"), note));
        QTRY_VERIFY(item("actionStep-1-4"));
        QTRY_VERIFY(findCaption(item("message-1"), "npm test"));
    }

    /**
     * Только HTTP(S) без данных входа открывается во внешнем браузере. Подпись ссылки
     * и тег изображения не могут добавить к HTML новый ресурс или обработчик.
     */
    void markup() {
        TextFormatter formatter;
        const QVariantMap style{
            {"size", 15},
            {"space", 10},
            {"leading", 124},
            {"link", QColor("#83bbff")},
            {"code", QColor("#252a34")}
        };
        const auto parts = formatter.messageBlocks(
            "**Вывод**\n"
            "[Ссылка](https://example.test/x?a=b&c=d) [локальная](file:///a)\n\n"
            "<img src='http://invalid'> `x < y`\n\n"
            "> [!WARNING]\n> Не меняйте очередь.\n\n"
            "```ts file.ts\n  a < b\n\n  c\n```\n\n"
            "```ts\nother\n```\n", style);
        QCOMPARE(parts.size(), 4);
        const auto html = parts[0].toMap().value("html").toString();
        QVERIFY(html.contains("color:#83bbff"));
        QVERIFY(html.contains("background-color:#252a34"));
        QVERIFY(html.contains("x &lt; y"));
        QVERIFY(html.contains("a=b&amp;c=d"));
        QVERIFY(!html.contains("<img", Qt::CaseInsensitive));
        QVERIFY(!html.contains("file:"));
        QCOMPARE(parts[1].toMap().value("tone").toString(), "Warning");
        QCOMPARE(parts[2].toMap().value("source").toString(), "  a < b\n\n  c");
        QCOMPARE(parts[3].toMap().value("source").toString(), "other");
        QVERIFY(formatter.messageBlocks(QString(300000, 'x'), style).isEmpty());
        QVERIFY(formatter.messageBlocks(QString("a\r").repeated(4097), style).isEmpty());
        QVERIFY(formatter.messageBlocks(QString("> цитата\n\nтекст\n\n").repeated(70), style).isEmpty());
        const auto header = QString("|h").repeated(33) + "|\n" + QString("|---").repeated(33) + "|\n";
        QVERIFY(formatter.messageBlocks(header + "|1|2|\n", style).isEmpty());
        const auto wideCode = formatter.messageBlocks("```txt\n" + header + "```", style);
        QCOMPARE(wideCode.size(), 1);
        QCOMPARE(wideCode.first().toMap().value("kind").toString(), "code");
    }

    /**
     * Для локального звука допустимо только действие чата. Обычная веб-ссылка
     * сохраняет свой адрес, буквальный пример в коде не создаёт команду.
     */
    void audioMarkup() {
        TextFormatter formatter;
        const QVariantMap style{{"size", 15}};
        const auto parts = formatter.messageBlocks(
            "[Прослушать](sandbox:/mnt/data/a.mp3)\n"
            "[**Скачать** WAV](</data/Моя запись.WAV>) · [Скачать MP3](sandbox:/mnt/data/a.mp3)\n"
            "[Download](./art/50%25.flac) [Save](file:///a.aiff) ![Трек](b.ogg)\n"
            "[Послушать](https://example.test/file.mp3)\n"
            "[x](grigdesk-media:play:secret.wav) [x](../outside.opus) [x](file://host/a.aac)\n"
            "[x](data:audio/wav,1.wav) `[Пример](test.amr)` Скачать файл.wav", style);
        QCOMPARE(parts.size(), 1);
        const auto html = parts.first().toMap().value("html").toString();
        QCOMPARE(html.count("href="), 7);
        QVERIFY(html.contains("grigdesk-media:play:%2Fmnt%2Fdata%2Fa.mp3"));
        QVERIFY(html.contains("grigdesk-media:save:" + QUrl::toPercentEncoding("/data/Моя запись.WAV")));
        QVERIFY(html.contains("grigdesk-media:save:%2Fmnt%2Fdata%2Fa.mp3"));
        QVERIFY(html.contains("grigdesk-media:save:art%2F50%25.flac"));
        QVERIFY(html.contains("grigdesk-media:save:%2Fa.aiff"));
        QVERIFY(html.contains("grigdesk-media:play:b.ogg"));
        QVERIFY(html.contains("href=\"https://example.test/file.mp3\""));
        QVERIFY(!html.contains("<img"));
        QVERIFY(!html.contains("file:"));
        QVERIFY(!html.contains("secret.wav"));

        const auto alt = formatter.messageBlocks("![Послушать](track.m4a)", style);
        QCOMPARE(alt.size(), 1);
        QVERIFY(alt.first().toMap().value("html").toString().contains("grigdesk-media:play:track.m4a"));
    }

    /**
     * Локальный ролик становится действием чата во всех форматах раздела «Видео».
     * Чужие протоколы и обходы каталогов не должны создавать кнопок.
     */
    void videoMarkup() {
        TextFormatter formatter;
        const QVariantMap style{{"size", 15}};
        for (const auto *ext : {"mp4", "MOV", "M4V", "mpg4", "qt", "mkv", "avi", "divx", "webm",
                                "mpg", "mpeg", "mpe", "m1v", "m2v", "vob", "ts", "m2ts", "MTS", "m2t",
                                "3gp", "3gpp", "3g2", "3gpp2", "flv", "f4v", "wmv", "asf", "ogv"}) {
            const auto body = QString("[Смотреть](clip.%1) · [**Скачать**](clip.%1)").arg(ext);
            const auto parts = formatter.messageBlocks(body, style);
            const auto html = parts.value(0).toMap().value("html").toString();
            QVERIFY(html.contains(QString("grigdesk-media:play:clip.%1").arg(ext)));
            QVERIFY(html.contains(QString("grigdesk-media:save:clip.%1").arg(ext)));
        }
        const auto input = "[Смотреть](https://example.test/clip.mp4) [x](../bad.webm) [app.ts](src/app.ts) "
                           "[video.ts](src/video.ts) [player.ts](src/player.ts) [app.mts](src/app.mts) "
                           "[x](grigdesk-media:play:bad.mp4) [x](file://host/a.mov) "
                           "[x](data:video/mp4,abc.mp4) \x60[фильм](bad.mp4)\x60";
        const auto html = formatter.messageBlocks(input, style).value(0).toMap().value("html").toString();
        QCOMPARE(html.count("href="), 1);
        QVERIFY(html.contains("href=\"https://example.test/clip.mp4\""));
    }

    /**
     * Ответ с разметкой проверяем через реальную ленту. Сохранение после просмотра
     * должно использовать открытые байты даже после исчезновения файла с сервера.
     */
    void videoFiles() {
        if (!ConnectionFixture::isolated() || QStandardPaths::findExecutable("ffmpeg").isEmpty()) {
            QSKIP("Нужны изолированный профиль CTest и ffmpeg");
        }
        TestPlayer external;
        const auto bytes = chatVideo();
        QVERIFY(!bytes.isEmpty());
        const QString text =
            "### Проверка видео\n"
            "Подготовил ролик для проверки цвета и движения.\n\n"
            "[Смотреть](</artifacts/Проверка цвета.mp4>) · [Скачать MP4](</artifacts/Проверка цвета.mp4>)";

        QList<QByteArray> requests;
        ConnectionFixture fixture;
        serveMediaResults(fixture, text, bytes, "video/mp4", requests);

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 620, true);
        QVERIFY(window);
        window->resize(620, 825);
        auto *media = item("chatMedia");
        QVERIFY(media && !media->isVisible());
        auto *dialog = media->property("picker").value<QObject *>();
        QVERIFY(dialog);
        QVERIFY(QDir().mkpath(QDir::homePath() + "/Downloads"));
        QCOMPARE(requests.size(), 0);
        clickLink("Смотреть");
        QTRY_VERIFY(media->property("ready").toBool());
        const auto preview = media->property("file").toUrl();
        QVERIFY(QFile::exists(preview.toLocalFile()));
        QCOMPARE(media->property("title").toString(), "Проверка цвета.mp4");
        if (window->property("multimedia").toBool()) {
            verifyVideoControls(media, "chatMedia", "video");
            verifyVideoKeys(media);
            QVERIFY(external.url.isEmpty());
        } else {
            QTRY_COMPARE(external.url, preview);
        }
        fixture.notFound(mediaRoute);
        click("chatMediaSave");
        verifyMediaSave(dialog, "Проверка цвета.mp4", bytes);
        QCOMPARE(requests.size(), 1);
        click("chatMediaClose");
        QTRY_VERIFY(!QFile::exists(preview.toLocalFile()));
        fixture.respond(mediaRoute, bytes, "video/mp4");
        clickLink("Скачать MP4");
        verifyMediaSave(dialog, "Проверка цвета.mp4", bytes);
        QCOMPARE(requests.size(), 2);
        QVERIFY(!media->property("ready").toBool());

        // Заголовок MP4 проходит проверку, но декодеру не хватает данных.
        // Внешний плеер должен получать временную копию только по нажатию.
        if (window->property("multimedia").toBool()) {
            const auto incomplete = bytes.left(32);
            fixture.respond(mediaRoute, incomplete, "video/mp4");
            clickLink("Смотреть");
            QTRY_VERIFY(media->property("ready").toBool());
            QTRY_VERIFY(media->property("external").toBool());
            QVERIFY(!media->property("video").toBool());
            QVERIFY(external.url.isEmpty());
            snapshot("video-fallback", "chatMedia");
            click("chatMediaToggle");
            QTRY_COMPARE(external.url, media->property("file").toUrl());
            click("chatMediaSave");
            verifyMediaSave(dialog, "Проверка цвета.mp4", incomplete);
            QCOMPARE(requests.size(), 3);
            click("chatMediaClose");
            QTRY_VERIFY(!QFile::exists(external.url.toLocalFile()));
        }
    }

    /**
     * Окно получает файл по защищённому соединению только после клика.
     * Проверяем обе поставки Qt и две команды сохранения на узкой и широкой ленте.
     */
    void audioFiles() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        TestPlayer external;
        QVERIFY(QDir().mkpath(QDir::homePath() + "/Downloads"));

        const auto bytes = chatWave();
        const QString text =
            "### Вариант А — «Тиски»\n"
            "[Прослушать «Тиски»](</artifacts/Тиски (1).wav>)\n"
            "[Скачать WAV](</artifacts/Тиски (1).wav>) · [Скачать MP3](/artifacts/a.mp3)\n\n"
            "### Вариант Б — «Привод»\n"
            "[Прослушать «Привод»](/api/chat/attachment/second.wav)\n"
            "[Скачать FLAC](/artifacts/b.flac) · [Скачать OGG](./sounds/other.ogg)";

        QList<QByteArray> requests;
        ConnectionFixture fixture;
        serveMediaResults(fixture, text, bytes, "audio/wav", requests);
        fixture.respond("/api/chat/attachment/second.wav", bytes, "application/octet-stream");

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370, true);
        QTRY_VERIFY(item("message-0"));
        auto *audio = item("chatMedia");
        QVERIFY(audio && !audio->isVisible());
        auto *dialog = audio->property("picker").value<QObject *>();
        QVERIFY(dialog);
        QCOMPARE(requests.size(), 0);
        clickLink("Скачать MP3");
        QTRY_VERIFY(dialog->property("visible").toBool());
        QCOMPARE(dialog->property("selectedFile").toUrl().fileName(), "a.mp3");
        QVERIFY(QMetaObject::invokeMethod(dialog, "reject"));
        QTRY_VERIFY(!dialog->property("visible").toBool());
        QCOMPARE(requests.size(), 0);
        clickLink("Прослушать «Тиски»");
        QTRY_VERIFY(audio->property("ready").toBool());
        QCOMPARE(requests.size(), 1);
        QVERIFY(requests.first().endsWith(QString("{\"path\":\"/artifacts/Тиски (1).wav\"}").toUtf8()));
        QCOMPARE(audio->property("title").toString(), "Тиски (1).wav");
        const auto preview = audio->property("file").toUrl();
        QFile local(preview.toLocalFile());
        QVERIFY(local.open(QFile::ReadOnly));
        QCOMPARE(local.readAll(), bytes);
        local.close();
        if (window->property("multimedia").toBool()) {
            QTRY_VERIFY(audio->property("playing").toBool());
            QTRY_VERIFY(item("chatMediaSeek")->isEnabled());
            click("chatMediaToggle");
            QTRY_VERIFY(!audio->property("playing").toBool());
            click("chatMediaSeek");
            QTRY_VERIFY(item("chatMediaSeek")->property("value").toInt() > 3000);
            QVERIFY(external.url.isEmpty());
        } else {
            QTRY_COMPARE(external.url, preview);
        }
        snapshot("audio", "conversation");
        window->resize(520, 645);
        snapshot("audio-example", "conversation");
        fixture.notFound(mediaRoute);
        click("chatMediaSave");
        verifyMediaSave(dialog, "Тиски (1).wav", bytes);
        QCOMPARE(requests.size(), 1);
        click("chatMediaClose");
        QTRY_VERIFY(!audio->isVisible());
        QTRY_VERIFY(!local.exists());
        window->resize(390, 844);
        clickLink("Прослушать «Привод»");
        QTRY_VERIFY(audio->property("ready").toBool());
        QVERIFY(requests.last().startsWith("GET /api/chat/attachment/second.wav "));
        QTRY_VERIFY(itemBounds("chatMedia").contains(itemBounds("chatMediaSave")));
        snapshot("audio-mobile", "chatMedia");
        click("chatMediaClose");
        // На телефоне карточки с плеерами занимают больше одного экрана.
        QVERIFY(QMetaObject::invokeMethod(item("thread"), "positionViewAtBeginning"));
        clickLink("Скачать WAV");
        QTRY_VERIFY(dialog->property("visible").toBool());
        QCOMPARE(dialog->property("selectedFile").toUrl().fileName(), "Тиски (1).wav");
        QVERIFY(QMetaObject::invokeMethod(dialog, "reject"));
        QTRY_VERIFY(!dialog->property("visible").toBool());
        clickLink("Прослушать «Тиски»");
        QTRY_VERIFY(!audio->property("failure").toString().isEmpty());
        QVERIFY(!audio->property("ready").toBool());
        click("chatMediaClose");
        const auto flac = QByteArray("fLaC", 4) + QByteArray(8192, '\0');
        fixture.respond("/api/chat/release/media", flac, "audio/flac");
        clickLink("Скачать FLAC");
        verifyMediaSave(dialog, "b.flac", flac);
        QCOMPARE(requests.size(), 4);
        QVERIFY(!audio->property("ready").toBool());
        QVERIFY(QMetaObject::invokeMethod(item("thread"), "positionViewAtEnd"));
        click("copyMessage-0");
        QCOMPARE(QGuiApplication::clipboard()->text(), text);

        QVERIFY(QMetaObject::invokeMethod(item("thread"), "positionViewAtBeginning"));
        clickLink("Прослушать «Привод»");
        QTRY_VERIFY(audio->property("ready").toBool());
        const auto second = audio->property("file").toUrl().toLocalFile();
        QVERIFY(QFile::exists(second));
        QTRY_VERIFY(fixture.events);
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\",\"gone\":true}\n\n");
        QTRY_VERIFY(window->property("chatId").toString().isEmpty());
        QTRY_VERIFY(!QFile::exists(second));
    }

    /**
     * Проверка сигнатуры и прерывание до получения байтов не должны повредить
     * существующий файл. После сброса очередь доставляет только следующее чтение.
     */
    void audioDestination() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QTemporaryDir directory;
        QVERIFY(directory.isValid());
        QFile file(directory.filePath("existing.wav"));
        QVERIFY(file.open(QIODevice::WriteOnly | QIODevice::NewOnly));
        QCOMPARE(file.write("original"), 8);
        file.close();
        const auto destination = QUrl::fromLocalFile(file.fileName());
        PageReader reader(fixture.port, this);
        QSignalSpy reply(&reader, &PageReader::received);
        const QByteArray route = "/api/chat/release/media";
        fixture.respond(route, "<html>expired</html>", "audio/wav");
        QVERIFY(!reader.fetchChatMedia("release", "a.mp3", destination));
        QVERIFY(!reader.fetchChatMedia("release", "a.wav", QUrl("file://remote/tmp/a.wav")));
        QVERIFY(reader.fetchChatMedia("release", "a.wav", destination));
        QTRY_COMPARE(reply.size(), 1);
        QCOMPARE(reply.takeFirst().first().toMap().value("error").toString(), "invalid");
        QVERIFY(file.open(QFile::ReadOnly));
        QCOMPARE(file.readAll(), "original");
        file.close();

        fixture.respond(route, "RIFF....WAVEfmt ", "audio/wav");
        fixture.extra = [&](const QByteArray &path, const QByteArray &) {
            if (path == route) {
                reader.reset();
                reader.fetch({{"module", "chats"}, {"kind", "list"}});
            }
            return QByteArray{};
        };
        QVERIFY(reader.fetchChatMedia("release", "a.wav", destination));
        QTRY_COMPARE(reply.size(), 1);
        QVERIFY(reply.takeFirst().first().toMap().contains("rows"));
        QVERIFY(file.open(QFile::ReadOnly));
        QCOMPARE(file.readAll(), "original");
        QCOMPARE(QDir(directory.path()).entryList(QDir::Files | QDir::Hidden), QStringList{"existing.wav"});
    }

    /**
     * Серверная фикстура хранит вложение и файл в папке зарегистрированного запуска.
     * Путь из разметки и исходное имя вложения проходят через настоящую историю.
     */
    void mediaServer() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        const auto scenario = qEnvironmentVariable("GRIGDESK_QT_TEST_SCENARIO");
        const bool video = scenario == "video";
        if (!port || !ConnectionFixture::isolated() || (!video && scenario != "audio")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        TestPlayer external;
        QQmlApplicationEngine engine;
        openServer(engine, port, 410, true);
        QTRY_VERIFY(item("message-0"));
        auto *media = item("chatMedia");
        QVERIFY(media);
        auto *dialog = media->property("picker").value<QObject *>();
        QVERIFY(dialog);
        const QString filename = video ? "Ролик (2).mp4" : "Запись (2).wav";
        const QString attachment = video ? "Оригинал видео.mp4" : "Оригинал звук.wav";
        QTRY_VERIFY(item("chatResultPlay-0-0") && item("chatResultPlay-0-0")->isVisible());
        if (!video) {
            QTRY_VERIFY(item("chatAttachmentSeek"));
        }
        click("chatResultPlay-0-0");
        QTRY_VERIFY(media->property("ready").toBool());
        QCOMPARE(media->property("title").toString(), filename);
        const auto first = media->property("file").toUrl().toLocalFile();
        QVERIFY(QFile::exists(first));
        if (window->property("multimedia").toBool()) {
            QTRY_VERIFY(media->property("playing").toBool());
            if (video) {
                QTRY_VERIFY(itemBounds("chatResult-0-0").contains(itemBounds("chatVideoFrame")));
                QTRY_VERIFY(videoPainted());
            }
        } else {
            QTRY_COMPARE(external.url.toLocalFile(), first);
        }
        click("chatAttachmentPlay");
        QTRY_VERIFY(media->property("ready").toBool());
        QCOMPARE(media->property("title").toString(), attachment);
        QTRY_VERIFY(!QFile::exists(first));
        if (video && window->property("multimedia").toBool()) {
            QTRY_VERIFY(videoPainted());
        } else if (!video) {
            QTRY_VERIFY(media->property("inMessage").toBool());
            QVERIFY(!media->isVisible());
            QVERIFY(!item("chatResultSeek-0-0")->isEnabled());
            if (window->property("multimedia").toBool()) {
                QTRY_VERIFY(item("chatAttachmentSeek")->isEnabled());
            }
        }
        snapshot(scenario + "-attachment", "conversation");
        click("chatAttachmentSave");
        QTRY_VERIFY(dialog->property("visible").toBool());
        const auto destination = dialog->property("selectedFile").toUrl().toLocalFile();
        QCOMPARE(destination, QDir::homePath() + "/Downloads/" + attachment);
        QVERIFY(QMetaObject::invokeMethod(dialog, "accept"));
        QTRY_VERIFY(QFile::exists(destination));
        click(video ? "chatMediaClose" : "chatAudioClose");
    }

    /**
     * Строка макета между обычными абзацами сохраняет JSON-путь как есть.
     * В блоке кода и при попытке подставить URL она остаётся исходным текстом.
     */
    void visualizationMarkup() {
        TextFormatter formatter;
        const QVariantMap style{{"size", 15}};
        const QString marker = QStringLiteral("\uE200visualize\uE202{\"path\":\"%1\"}\uE201");
        const auto path = QStringLiteral("/run/Мой [план] (2)_new.HTML");
        const auto line = marker.arg(path);
        const auto parts = formatter.messageBlocks("**До**\r\n" + line + "\nПосле", style);
        QCOMPARE(parts.size(), 3);
        QCOMPARE(parts[0].toMap().value("kind").toString(), "text");
        QCOMPARE(parts[1].toMap().value("kind").toString(), "visualization");
        QCOMPARE(parts[1].toMap().value("path").toString(), path);
        QCOMPARE(parts[1].toMap().value("name").toString(), "Мой [план] (2)_new.HTML");
        QCOMPARE(formatter.preview(line), "Мой [план] (2)_new.HTML");
        QCOMPARE(parts[2].toMap().value("kind").toString(), "text");
        const auto code = formatter.messageBlocks("~~~\n" + line + "\n~~~", style);
        QCOMPARE(code.size(), 1);
        QCOMPARE(code.first().toMap().value("source").toString(), line);
        const QStringList invalid{
            marker.arg("file:///example.html"), marker.arg("https://example.test/x.htm"),
            marker.arg("/folder/../secret.html"), marker.arg("/.state/item.html"),
            marker.arg("/data.txt"), line.chopped(1), "    " + line, "`" + line + "`"
        };
        for (const auto &source : invalid) {
            for (const auto &part : formatter.messageBlocks(source, style)) {
                QVERIFY(part.toMap().value("kind").toString() != "visualization");
            }
        }
    }

    /**
     * Длинный закрытый ход остаётся доступным в поиске. Позиция совпадения
     * должна оказаться внутри видимой области, даже когда оно в конце ленты.
     */
    void lookup() {
        QQmlApplicationEngine engine;
        open(engine);
        auto answer = row("assistant", "Готово");
        answer["runId"] = "run";
        answer["modelName"] = "GPT-5.3";
        QVariantList actions;
        for (int i = 0; i < 80; ++i) {
            actions.append(tool("read-" + QString::number(i), 0));
        }
        answer["actions"] = actions;
        replace({answer, row("user", "Спасибо")});

        click("find");
        auto *search = item("searchMessages");
        QVERIFY(search && search->isVisible());
        search->setProperty("text", "READ-70");
        QTRY_VERIFY(item("matchedStep"));
        auto *thread = item("thread");
        const auto visible = [this, thread]() {
            auto *hit = item("matchedStep");
            if (!hit) {
                return false;
            }
            const auto y = hit->mapToItem(thread, QPointF()).y();
            return y >= 0 && y + hit->height() <= thread->height();
        };
        QTRY_VERIFY(visible());
        snapshot("history-search", "thread");
        QVERIFY(visible());
        search->setProperty("text", "Спасибо");
        QTRY_VERIFY(!item("matchedStep"));
        QTRY_VERIFY(item("message-1")->property("hit").toBool());
        QTRY_COMPARE(marked(item("message-1"), "Спасибо"), 1);

        answer["actions"] = QVariantList{
            tool("grigdesk_help", 0),
            tool("grigdesk_help", 0),
            tool("grigdesk_help", 0, "failed")
        };
        replace({answer});
        // Штатный инструмент ищется по глагольной подписи и по исходному имени.
        search->setProperty("text", "документацию");
        QTRY_VERIFY(item("matchedStep"));
        QTRY_VERIFY(item("message-0")->property("failedAction").toBool());
        QCOMPARE(item("matchedStep")->property("index").toInt(), 0);
        search->setProperty("text", "grigdesk_help");
        QTRY_COMPARE(marked(item("matchedStep"), "grigdesk_help"), 1);
        QTRY_VERIFY(item("message-0")->property("failedAction").toBool());
        QCOMPARE(item("matchedStep")->property("index").toInt(), 0);
        search->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("matchedStep")->property("index").toInt(), 1);
        QVERIFY(item("matchedStep")->isVisible());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("matchedStep")->property("status").toString(), "failed");
        QVERIFY(item("matchedStep")->isVisible());
    }

    /**
     * Три одинаковые команды остаются тремя строками. Значок стоит рядом с
     * первой строкой, а подсветка переходит от команды к тексту и коду ответа.
     */
    void searchPresentation() {
        QQmlApplicationEngine engine;
        open(engine);
        auto answer = row("assistant", "Проверка **текста** и ТЕКСТА.\n\n```js\nconst x = 'текста';\n```");
        auto command = tool("Bash", 0);
        command["detail"] = "npm test " + QString("tests/commands/example.test.mjs ").repeated(7);
        answer["actions"] = QVariantList{command, command, command};
        answer["files"] = QVariantList{"Пример.csv"};
        replace({answer});
        click("find");
        auto *field = item("searchMessages");
        QVERIFY(field);
        field->setProperty("text", "NPM TEST");
        QTRY_COMPARE(marked(item("matchedStep"), "npm test"), 1);
        QTRY_COMPARE(item("searchCount")->property("text").toString(), "1 из 3");
        for (int i = 0; i < 3; ++i) {
            const auto suffix = QString::number(i);
            QTRY_VERIFY(item("actionStep-0-" + suffix) && item("actionStep-0-" + suffix)->isVisible());
            const auto line = itemBounds("actionStep-0-" + suffix);
            const auto icon = itemBounds("actionIcon-0-" + suffix);
            QVERIFY(line.height() > 2 * icon.height());
            QVERIFY(icon.center().y() - line.top() <= 12);
        }
        snapshot("search-commands", "conversation");
        field->setProperty("text", "текста");
        QTRY_COMPARE(marked(item("message-0"), "текста"), 2);
        QTRY_COMPARE(marked(item("codeSource"), "текста"), 1);
        snapshot("search-markdown", "conversation");
        field->setProperty("text", "пример");
        QTRY_COMPARE(marked(item("message-0"), "пример"), 1);
        field->setProperty("text", "");
        QTRY_COMPARE(marked(item("message-0"), "пример"), 0);
        QTRY_COMPARE(marked(item("message-0"), "текста"), 0);
        QTRY_COMPARE(marked(item("codeSource"), "текста"), 0);
    }

    /**
     * Системная заметка, остановка и ошибка не подписываются активной моделью.
     * Отключение оформления сохраняет весь исходник и убирает сетку таблицы.
     */
    void states() {
        QQmlApplicationEngine engine;
        open(engine, "en");
        auto stopped = row("assistant", "> [!TIP]\n> Inspect the saved draft first.");
        stopped["stopped"] = true;
        stopped["provider"] = "custom";
        stopped["modelName"] = "Model A";
        const auto failure = row("error", "The connection closed. Your changes are still in the draft.");
        replace({row("note", "Workspace changed"), stopped, failure});
        QCOMPARE(item("messageAuthor-0")->property("text").toString(), "System message");
        QCOMPARE(item("messageAuthor-1")->property("text").toString(), "custom");
        QCOMPARE(item("messageAuthor-2")->property("text").toString(), "Error");
        snapshot("history-states", "thread");
        replace({row("assistant", "| Test | Result |\n|---|---|\n| 1 | Pass |")});
        QTRY_VERIFY(item("messageTable"));
        QCOMPARE(item("messageAuthor-0")->property("text").toString(), "Agent");
        QCOMPARE(item("messageProvider-0")->property("provider").toString(), "");
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["markdown"] = false;
        QVERIFY(profile->setProperty("prefs", prefs));
        QTRY_VERIFY(!item("messageTable"));
    }

    /**
     * Одну строку инструментов заменяет раскрываемый список. Проверяем
     * ширину таблицы, автора, доступность пояснения и исходный Markdown в буфере.
     */
    void answer() {
        QQmlApplicationEngine engine;
        open(engine);
        auto question = row("user", "Проверь оба импорта. Нужно перезапускать очередь?", 29);
        auto note = row("assistant", "Сверю журналы обоих импортов через [SSH](https://example.test).", 30);
        note["intermediate"] = true;
        note["runId"] = "one";
        note["blockId"] = "p";
        const QString source =
            "## Перезапускать очередь не нужно\n\n"
            "Проверил сервер через [SSH GrigDesk](https://example.test). Обновление уже установлено.\n\n"
            "| Импорт | Прочитано | Состояние |\n"
            "| --- | ---: | --- |\n"
            "| **Яндекс** №12 | **16** / 241 | В работе |\n"
            "| **Google** №13 | **0** / 209 | Повтор в 17:50 |\n\n"
            "**Яндекс** за три минуты прочитал ещё 11 дат. На одну дату уходит 12–15 секунд.\n\n"
            "**Google** дважды получил `HTTP 502` до выкладки. Повтор запустится автоматически.\n\n"
            "Все три прокси включены, блокировок нет.";
        auto answer = row("assistant", source);
        const auto end = answer.value("sentAt").toLongLong();
        answer["runId"] = "one";
        answer["startedAt"] = end - 134000;
        answer["modelName"] = "GPT-5.3";
        answer["actions"] = QVariantList{
            tool("grigdesk_help", end - 120000),
            tool("grigdesk_help", end - 112000),
            tool("grigdesk_help", end - 108000),
            QVariantMap{
                {"anchor", "p"},
                {"at", end - 60000}
            },
            tool("supervised_ssh", end - 30000)
        };

        replace({question, note, answer});
        QCOMPARE(item("thread")->property("count").toInt(), 2);
        QTRY_VERIFY(item("messageTable"));
        QTRY_VERIFY(item("progress-1"));
        auto *toggle = item("progress-1");
        QVERIFY(toggle->width() > 160);
        const auto initial = item("message-1")->height();
        QCOMPARE(item("messageProvider-1")->property("provider").toString(), "Codex");
        snapshot("history", "thread");
        click("progress-1");
        QTRY_VERIFY(item("message-1")->property("opened").toBool());
        QTRY_VERIFY(item("message-1")->height() > initial);
        snapshot("progress", "thread");
        const auto grouped = item("message-1")->height();
        // Три одинаковых вызова справки остаются тремя отдельными строками,
        // серии с вложенным счётчиком больше не создаются.
        auto *progress = item("message-1")->property("progress").value<QObject *>();
        QVERIFY(progress);
        QCOMPARE(progress->property("count").toInt(), 5);
        QVERIFY(!item("toolSeries-0"));
        QVERIFY(findCaption(item("message-1"), "Проверяет документацию"));
        QCOMPARE(item("actionStatus-1-0")->property("name").toString(), "check");
        click("progress-1");
        QTRY_COMPARE(item("message-1")->height(), initial);
        click("copyMessage-1");
        QCOMPARE(QGuiApplication::clipboard()->text(), source);
        click("replyMessage-1");
        QTRY_VERIFY(item("input")->property("text").toString().startsWith("> ## "));
        item("input")->setProperty("text", "");
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["theme"] = 1;
        prefs["tint"] = 1;
        QVERIFY(profile->setProperty("prefs", prefs));
        window->resize(390, 1080);
        QTRY_VERIFY(item("messageTable")->property("compact").toBool());
        snapshot("narrow", "thread");
    }

    /**
     * Выделяем мышью часть старого ответа вместе с жирным текстом и ссылкой.
     * Меню получает видимое выделение, а команда для всей реплики сохраняет Markdown.
     */
    void textMenuSelection() {
        QQmlApplicationEngine engine;
        open(engine);
        window->resize(1220, 510);
        const QString url = "https://example.org/guide?theme=dark&lang=ru#start";
        const QString source = "См. **подробный** [пример](" + url + ") в руководстве.";
        replace({row("assistant", source), row("user", "Спасибо!")});
        auto *input = item("input");
        QVERIFY(input);
        input->setProperty("text", "Продолжим");
        const QString selected = "подробный пример";
        int position = 0;
        auto *edit = findText(item("message-0"), selected, position);
        QVERIFY(edit);
        const auto start = textPoint(edit, position - 2);
        const auto end = textPoint(edit, position - 2 + selected.size());
        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, start);
        QTest::mouseMove(window, (start + end) / 2);
        QTest::mouseMove(window, end);
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, end);
        QCOMPARE(edit->property("selectedText").toString(), selected);

        clickLink("пример", Qt::RightButton);
        QTRY_VERIFY(!itemBounds("text-menu-copy").isEmpty());
        QVERIFY(window->property("dialogOpen").toBool());
        QVERIFY(item("text-menu-link")->isVisible());
        QCOMPARE(item("text-menu-link")->property("detail").toString(), url);
        QCOMPARE(edit->property("selectedText").toString(), selected);
        QVERIFY(itemBounds("chatTextMenu").top() > end.y());
        snapshot("text-menu-selection", "conversation");
        click("text-menu-copy");
        QCOMPARE(QGuiApplication::clipboard()->text(), selected);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        QTest::keyClick(window, Qt::Key_F10, Qt::ShiftModifier);
        QTRY_VERIFY(!itemBounds("text-menu-copy").isEmpty());
        QVERIFY(item("text-menu-copy")->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_Up);
        QTRY_VERIFY(item("text-menu-quote")->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(input->property("text").toString(), "Продолжим\n\n> " + selected + "\n");
        QVERIFY(input->hasActiveFocus());
        QCOMPARE(item("thread")->property("count").toInt(), 2);

        clickLink("пример", Qt::RightButton);
        QTRY_VERIFY(!itemBounds("text-menu-link").isEmpty());
        QVERIFY(!item("text-menu-copy")->isVisible());
        click("text-menu-link");
        QCOMPARE(QGuiApplication::clipboard()->text(), url);
        clickLink("руководстве", Qt::RightButton);
        QTRY_VERIFY(!itemBounds("text-menu-message").isEmpty());
        QVERIFY(!item("text-menu-link")->isVisible());
        click("text-menu-message");
        QCOMPARE(QGuiApplication::clipboard()->text(), source);

        clickLink("пример", Qt::RightButton);
        QTRY_VERIFY(!itemBounds("text-menu-link").isEmpty());
        replace({row("assistant", "Обновлённый ответ")});
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
    }

    /**
     * Удержание ссылки на справку не должно запускать переход. У остальных
     * ссылок сравниваем содержимое буфера с адресом либо путём без схемы Qt.
     */
    void textMenuLinks() {
        QQmlApplicationEngine engine;
        open(engine, "en");
        window->resize(390, 740);
        replace({row("assistant", "[Read more](#/help/chats) · [Play](</data/First track.mp3>)\n\n"
            "> [Report](</data/Report 2026.pdf>)\n\n"
            "See `https://example.org/inline`.\n\n"
            "| Status | Next |\n|---|---|\n| **Completed** | [Open](https://example.org/next) |")});
        int position = 0;
        auto *edit = findText(item("message-0"), "Read more", position);
        QVERIFY(edit);
        const auto point = textPoint(edit, position);
        static auto *device = QTest::createTouchDevice();
        auto touch = QTest::touchEvent(window, device, false);
        touch.press(0, point, window).commit();
        QTRY_VERIFY_WITH_TIMEOUT(!itemBounds("text-menu-link").isEmpty(), 2500);
        touch.release(0, point, window).commit();
        QVERIFY(!window->property("guideOpen").toBool());
        QCOMPARE(item("text-menu-link")->property("text").toString(), "Copy link");
        QVERIFY(window->contentItem()->boundingRect().contains(itemBounds("chatTextMenu")));
        snapshot("text-menu-phone", "chatTextMenu");
        click("text-menu-link");
        QCOMPARE(QGuiApplication::clipboard()->text(), "#/help/chats");

        clickLink("Play", Qt::RightButton);
        click("text-menu-link");
        QCOMPARE(QGuiApplication::clipboard()->text(), "/data/First track.mp3");
        clickLink("Report", Qt::RightButton);
        click("text-menu-link");
        QCOMPARE(QGuiApplication::clipboard()->text(), "/data/Report 2026.pdf");
        clickLink("inline", Qt::RightButton);
        click("text-menu-link");
        QCOMPARE(QGuiApplication::clipboard()->text(), "https://example.org/inline");
        clickLink("Open", Qt::RightButton);
        click("text-menu-link");
        QCOMPARE(QGuiApplication::clipboard()->text(), "https://example.org/next");
        clickLink("Completed", Qt::RightButton);
        click("text-menu-block");
        QCOMPARE(QGuiApplication::clipboard()->text(), "Completed");
    }

    /**
     * Код, адрес в вопросе и черновик используют разные источники текста.
     * Проверяем переносы строк, вставку в выделение и закрытие без действия.
     */
    void textMenuDraft() {
        QQmlApplicationEngine engine;
        open(engine);
        const QString snippet = "if ready:\n    print('done')";
        replace({row("assistant", "```py\n" + snippet + "\n```")});
        clickLink("print", Qt::RightButton);
        click("text-menu-block");
        QCOMPARE(QGuiApplication::clipboard()->text(), snippet);
        replace({row("user", "Сверь https://example.org/one и https://example.org/two.")});
        clickLink("two", Qt::RightButton);
        QTRY_VERIFY(!itemBounds("text-menu-link").isEmpty());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(QGuiApplication::clipboard()->text(), snippet);
        clickLink("two", Qt::RightButton);
        click("text-menu-link");
        QCOMPARE(QGuiApplication::clipboard()->text(), "https://example.org/two");

        auto *input = item("input");
        QVERIFY(input);
        input->setProperty("text", "Заменить");
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_Menu);
        click("text-menu-select");
        QCOMPARE(input->property("selectedText").toString(), "Заменить");
        const auto cursor = textPoint(input, 3);
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, cursor);
        QTRY_VERIFY(!itemBounds("text-menu-paste").isEmpty());
        QVERIFY(itemBounds("chatTextMenu").bottom() < cursor.y());
        QVERIFY(!item("text-menu-message")->isVisible());
        QVERIFY(!item("text-menu-quote")->isVisible());
        click("text-menu-paste");
        QTRY_COMPARE(input->property("text").toString(), "https://example.org/two");
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Menu);
        click("text-menu-cut");
        QTRY_COMPARE(input->property("text").toString(), "");
        QCOMPARE(QGuiApplication::clipboard()->text(), "https://example.org/two");

        const QString lines = "Сначала\n    вторая строка";
        input->setProperty("text", lines);
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Menu);
        QTRY_VERIFY(!itemBounds("text-menu-copy").isEmpty());
        QTest::keyClick(window, Qt::Key_C, Qt::ControlModifier);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(QGuiApplication::clipboard()->text(), lines);
        QCOMPARE(input->property("text").toString(), lines);

        const QString url = "https://example.org/doc_(v2)";
        input->setProperty("text", "См. " + url);
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, textPoint(input, 10));
        QTRY_VERIFY(!itemBounds("text-menu-link").isEmpty());
        click("text-menu-link");
        QCOMPARE(QGuiApplication::clipboard()->text(), url);

        const auto blank = textPoint(input, input->property("length").toInt()) + QPoint(40, 0);
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, blank);
        QTRY_VERIFY(!itemBounds("text-menu-paste").isEmpty());
        QVERIFY(!item("text-menu-link")->isVisible());
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, itemBounds("thread").center().toPoint());
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        input->setProperty("text", "До  после");
        input->setProperty("cursorPosition", 0);
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, textPoint(input, 3));
        click("text-menu-paste");
        QTRY_COMPARE(input->property("text").toString(), "До " + url + " после");
        QVERIFY(input->hasActiveFocus());
    }

    /**
     * Блок с диффом имеет отдельное действие копирования. Проверяем пробелы
     * в исходнике и независимость автора от выбранной для нового вопроса модели.
     */
    void code() {
        QQmlApplicationEngine engine;
        open(engine);
        auto request = row("user", "Покажи изменения алгоритма повтора.", 29);
        request["files"] = QVariantList{"импорт, декабрь.csv", "описание.txt"};
        auto answer = row("assistant",
            "### Пауза между попытками растёт\n\n"
            "Первый повтор пройдёт через **30 секунд**, второй — через **минуту**.\n\n"
            "```ts retry.ts\n"
            "export function retryDelay(attempt: number) {\n"
            "  const delay = 30_000 * 2 ** attempt\n"
            "  return Math.min(delay, 120_000)\n"
            "}\n"
            "```\n\n"
            "Теперь при `HTTP 502` задержку вычисляет функция `retryDelay`.\n\n"
            "```diff import.ts\n"
            " if (response.status === 502) {\n"
            "-  await wait(30_000)\n"
            "+  await wait(retryDelay(attempt))\n"
            " }\n"
            "```\n");
        answer["modelName"] = "Sonnet 4.6";
        replace({request, answer});
        QTRY_VERIFY(item("messageCode"));
        QCOMPARE(item("messageProvider-1")->property("provider").toString(), "Claude");
        QCOMPARE(item("composerProvider")->property("provider").toString(), "Codex");
        snapshot("code", "thread");
        click("copyCode");
        const auto text = QGuiApplication::clipboard()->text();
        QVERIFY(text.startsWith("export function"));
        QVERIFY(text.contains("\n  const delay"));
        QVERIFY(text.endsWith("\n}"));
    }

    /**
     * У простой цепочки есть два представления и общий исходник. Если граф
     * не линейный, нельзя показать обманчивую последовательность вместо ветвей.
     */
    void diagram() {
        QQmlApplicationEngine engine;
        open(engine);
        const QString chain = "flowchart LR\nA[HTTP 502] --> B[Пауза] --> C[Повтор] --> D[Импорт]";
        auto answer = row("assistant", "## Как обрабатывается ошибка\n\n"
            "> [!NOTE]\n> Импорт продолжится с последней сохранённой страницы.\n\n"
            "```mermaid\n" + chain + "\n```");
        answer["provider"] = "deepseek";
        answer["modelName"] = "DeepSeek";
        replace({answer});
        QTRY_VERIFY(item("messageDiagram"));
        QVERIFY(!item("messageDiagram")->property("stacked").toBool());
        snapshot("history-diagram", "thread");
        click("toggleDiagram");
        QTRY_VERIFY(!item("messageDiagram"));
        QVERIFY(item("codeSource")->isVisible());
        QCOMPARE(item("codeSource")->property("text").toString(), chain);
        click("toggleDiagram");
        window->resize(340, 900);
        QTRY_VERIFY(item("messageDiagram"));
        QTRY_VERIFY(item("messageDiagram")->property("stacked").toBool());
        replace({row("assistant", "```mermaid\nflowchart LR\nA --> B\nA --> C\n```")});
        QVERIFY(!item("messageDiagram"));
        QVERIFY(item("codeSource")->isVisible());
    }

    /**
     * У длинного кода своя прокрутка. Проверяем, что сворачивание не удалило
     * конец ответа, а широкая таблица не расширяет ленту даже при крупном тексте.
     */
    void overflow() {
        QQmlApplicationEngine engine;
        open(engine);
        window->resize(340, 1000);
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["size"] = 20;
        QVERIFY(profile->setProperty("prefs", prefs));

        const auto longLine = QString(500, 'x');
        const auto source = longLine + "\n" + QString("return 1;\n").repeated(36) + "return 2;";
        auto message = row("assistant", "```js\n" + source + "\n```");
        message["provider"] = "custom";
        message["modelName"] = longLine;
        replace({message});
        auto *thread = item("thread");
        auto *code = item("messageCode");
        QVERIFY(code);
        QVERIFY(code->width() <= thread->width());
        const auto height = code->height();
        click("copyCode");
        QCOMPARE(QGuiApplication::clipboard()->text(), source);
        click("find");
        auto *field = item("searchMessages");
        QVERIFY(field);
        field->setProperty("text", "return 2");
        QTRY_VERIFY(code->height() > height);
        QTRY_COMPARE(marked(item("codeSource"), "return 2"), 1);
        click("find");
        QTRY_COMPARE(code->height(), height);
        click("expandCode");
        QTRY_VERIFY(code->height() > height);

        const QString table = "| A | B | C | D | E | F | G | H |\n"
            "|---|---|---|---|---|---|---|---|\n";
        const auto record = QString("| 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 |\n");
        replace({row("assistant", table + record.repeated(35))});
        QTRY_VERIFY(item("messageTable"));
        QVERIFY(item("messageTable")->width() <= thread->width());
        snapshot("history-wide-table", "thread");
    }

    /**
     * Запрос проходит через изолированный сервер, настоящую очередь истории
     * и декодер. Просмотрщик должен открывать тот же кадр без второго чтения.
     */
    void picture() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(180, 180).save(&png, "PNG"));
        fixture.respond("/api/chat/atlas/image", png.data(), "image/png");
        int requests = 0;
        fixture.extra = [&requests](const QByteArray &path, const QByteArray &) {
            if (path == "/api/chat/atlas/image") {
                ++requests;
            }
            return QByteArray{};
        };

        QQmlApplicationEngine engine;
        open(engine);
        auto readers = window->property("readers").toMap();
        auto *reader = readers.value("history").value<PageReader *>();
        QVERIFY(reader);
        reader->usePort(fixture.port);
        auto answer = row("assistant", "## Иконка приложения\n\n![Логотип](art/icon.png)");
        answer["provider"] = "Codex";
        replace({answer});
        QTRY_VERIFY(item("messageImage"));
        QTRY_VERIFY(item("messageImage")->property("ready").toBool());
        QCOMPARE(requests, 1);
        click("chatOpenImage");
        QTRY_VERIFY(item("chatCloseImage") && item("chatCloseImage")->isVisible());
        QVERIFY(!window->property("dialogOpen").toBool());
        QVERIFY(!item("thread")->isVisible());
        QVERIFY(item("sidebar")->isVisible());
        snapshot("picture");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("thread")->isVisible());
        QCOMPARE(requests, 1);

        replace({row("assistant", "![Чужой адрес](https://example.test/other.jpg)")});
        QTRY_VERIFY(item("messageImage"));
        QVERIFY(!item("messageImage")->property("ready").toBool());
        QCOMPARE(requests, 1);
        QCOMPARE(item("messageImage")->property("title").toString(), "Чужой адрес");
        QBuffer large;
        QVERIFY(large.open(QIODevice::WriteOnly));
        QImage square(2048, 2048, QImage::Format_RGB32);
        square.fill(Qt::blue);
        QVERIFY(square.save(&large, "PNG"));
        fixture.respond("/api/chat/atlas/image", large.data(), "image/png");
        replace({row("assistant", QString("![Логотип](art/icon.png)\n\n").repeated(6))});
        QTRY_VERIFY(item("chatLoadImage"));
        QTRY_COMPARE(requests, 5);
        QTRY_VERIFY(item("messageImage")->property("ready").toBool());
        QCOMPARE(item("chatImageFrame")->property("sourceSize").toSize(), square.size());
        click("chatLoadImage");
        QTRY_COMPARE(requests, 6);
        QVERIFY(item("chatLoadImage"));
        QVERIFY(decodeChatImage("<svg/>").isNull());
        QVERIFY(decodeChatImage("not an image").isNull());
    }

    /**
     * Два пикселя разных цветов проверяют порядок каналов как плагина Qt,
     * так и системного декодера Linux, если плагин не установлен.
     */
    void pictureWebP() {
        if (!QImageReader::supportedImageFormats().contains("webp")
            && !QLibrary::resolve("libwebp.so.7", "WebPGetInfo")) {
            QSKIP("Нет декодера WebP");
        }

        const auto bytes = QByteArray::fromBase64("UklGRh4AAABXRUJQVlA4TBEAAAAvAQAAAA+w//Mf8x8VMqL/AQA=");
        const auto image = decodeChatImage(bytes);
        QCOMPARE(image.size(), QSize(2, 1));
        QCOMPARE(image.pixelColor(0, 0), QColor(Qt::red));
        QCOMPARE(image.pixelColor(1, 0), QColor(Qt::green));
    }

    /**
     * Уведомления о новой реплике и команде обновляют настоящее окно истории.
     * Превью остаётся в ленте даже во время просмотра, пока сам путь не изменился.
     */
    void activityImageUpdates() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        QVariantMap read{
            {"k", "tool"},
            {"id", "pic"},
            {"name", "Read"},
            {"sub", "art/first.png"}
        };
        auto answer = row("assistant", "Проверил файл.");
        answer["runId"] = "images";
        answer["steps"] = QVariantList{read};
        QVariantList rows;
        int requests = 0;
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(180, 180).save(&png, "PNG"));
        fixture.respond("/api/chat/release/image", png.data(), "image/png");
        fixture.respond("/api/browser/server", R"({"target":"server","tabs":[]})");
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) {
            if (path == "/api/chat/release/image") {
                ++requests;
            }
            return path == ConnectionFixture::history ? slice(rows, request) : QByteArray();
        };

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QTRY_VERIFY(fixture.events);
        auto *indicator = item("turnIndicator");
        QVERIFY(indicator);
        auto *session = indicator->property("session").value<QObject *>();
        QVERIFY(session);
        const QVariantMap action{
            {"key", "pic"},
            {"title", "Read"},
            {"image", "art/first.png"},
            {"status", "done"}
        };
        const QVariantMap turn{
            {"runId", "images"},
            {"steps", 2},
            {"actions", QVariantList{action}}
        };
        const QVariantMap watcher{
            {"chatId", "release"},
            {"turnId", "turn"},
            {"turn", turn}
        };
        QVERIFY(session->setProperty("turns", QVariantList{watcher}));
        QTRY_COMPARE(indicator->property("stepCount").toInt(), 1);
        click("progress--1");
        click("actionClick--1-0");
        QTRY_VERIFY(item("messageImage") && item("messageImage")->property("ready").toBool());
        QPointer<QQuickItem> frame = item("chatImageFrame");
        QVERIFY(frame);
        const auto source = frame->property("source").toUrl();
        QCOMPARE(requests, 1);

        const auto notify = [&]() {
            fixture.events->write("event: chat-store\ndata: {\"id\":\"release\"}\n\n");
        };
        QVERIFY(session->setProperty("turns", QVariantList{}));
        rows.append(answer);
        notify();
        QTRY_VERIFY(item("actionStep-0-0"));
        QVERIFY(frame && frame == item("chatImageFrame"));
        QCOMPARE(requests, 1);

        rows.append(row("assistant", "Проверяю дальше."));
        notify();
        QTRY_VERIFY(item("message-1"));
        QVERIFY(frame && frame == item("chatImageFrame"));
        QCOMPARE(frame->property("source").toUrl(), source);

        click("chatImageFrame");
        QTRY_VERIFY(item("chatImageViewport")->isVisible());
        const QVariantMap command{
            {"k", "tool"},
            {"id", "cmd"},
            {"name", "Bash"},
            {"command", "date"}
        };
        answer["steps"] = QVariantList{read, command};
        rows[0] = answer;
        notify();
        QTRY_VERIFY(item("actionStep-0-1"));
        QVERIFY(item("chatImageViewport")->isVisible());
        QVERIFY(frame && frame == item("chatImageFrame"));
        QCOMPARE(frame->property("source").toUrl(), source);
        QCOMPARE(requests, 1);

        read["sub"] = "art/second.png";
        answer["steps"] = QVariantList{read, command};
        rows[0] = answer;
        notify();
        QTRY_COMPARE(requests, 2);
        QTRY_VERIFY(item("thread")->isVisible());
        QTRY_VERIFY(item("messageImage")->property("ready").toBool());
        QCOMPARE(item("messageImage")->property("sourcePath").toString(), "art/second.png");
    }

    /**
     * Строка чтения загружает растр только при раскрытии. Клик по самому
     * превью открывает тот же кадр, а встроенные данные обходятся без сети.
     */
    void activityImage() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(32, 32).save(&png, "PNG"));
        fixture.respond("/api/chat/atlas/image", png.data(), "image/png");
        int requests = 0;
        fixture.extra = [&requests](const QByteArray &path, const QByteArray &) {
            if (path == "/api/chat/atlas/image") {
                ++requests;
            }
            return QByteArray{};
        };

        QQmlApplicationEngine engine;
        open(engine);
        auto readers = window->property("readers").toMap();
        auto *reader = readers.value("history").value<PageReader *>();
        QVERIFY(reader);
        reader->usePort(fixture.port);
        auto answer = row("assistant", "Проверил изображение.");
        answer["runId"] = "images";
        QBuffer wide;
        QVERIFY(wide.open(QIODevice::WriteOnly));
        const QImage photo(":/ui/modules/video/demo.jpg");
        QVERIFY(photo.scaled(1920, 1080).save(&wide, "JPEG"));
        const auto uri = "data:image/jpeg;base64," + QString::fromLatin1(wide.data().toBase64());
        QVERIFY(uri.size() > 8192);
        answer["actions"] = QVariantList{
            QVariantMap{
                {"title", "Read"}, {"key", "logo"}, {"detail", "logo.png"},
                {"status", "done"}, {"image", "art/logo.png"}
            },
            QVariantMap{
                {"title", "Read"}, {"key", "inline"}, {"detail", "photo.jpg"},
                {"status", "done"}, {"image", uri}
            },
            QVariantMap{
                {"title", "Read"}, {"key", "text"}, {"detail", "notes.md"}, {"status", "done"}
            }
        };
        replace({answer});
        click("progress-0");
        QTRY_VERIFY(item("actionIcon-0-0"));
        QCOMPARE(item("actionIcon-0-0")->property("name").toString(), "image");
        QCOMPARE(item("actionIcon-0-2")->property("name").toString(), "file");
        QVERIFY(!item("actionStep-0-2")->property("expandable").toBool());
        QVERIFY(!item("messageImage"));
        QCOMPARE(requests, 0);

        click("actionClick-0-0");
        QTRY_VERIFY(item("messageImage") && item("messageImage")->property("ready").toBool());
        auto *icon = item("chatImageFrame");
        QVERIFY(icon);
        QTRY_COMPARE(icon->size(), QSizeF(32, 32));
        QVERIFY(item("messageImage")->height() < 150);
        snapshot("activity-icon", "thread");
        click("chatImageFrame");
        QTRY_VERIFY(item("chatCloseImage") && item("chatCloseImage")->isVisible());
        QTRY_COMPARE(icon->size(), QSizeF(32, 32));
        snapshot("activity-icon-viewer");
        click("chatCloseImage");
        QTRY_VERIFY(!item("chatCloseImage") || !item("chatCloseImage")->isVisible());
        click("actionClick-0-0");
        QTRY_VERIFY(!item("messageImage"));
        QCOMPARE(requests, 1);
        click("actionClick-0-1");
        QTRY_VERIFY(item("messageImage") && item("messageImage")->property("ready").toBool());
        auto *picture = item("chatImageFrame");
        QVERIFY(picture);
        QTRY_COMPARE(picture->property("paintedHeight").toInt(), 360);
        QCOMPARE(picture->property("paintedWidth").toInt(), 640);
        snapshot("activity-image", "thread");
        click("chatImageFrame");
        QTRY_VERIFY(item("chatCloseImage") && item("chatCloseImage")->isVisible());
        QTRY_VERIFY(picture->property("paintedWidth").toReal() > 640);
        const auto width = picture->property("paintedWidth").toReal();
        const auto height = picture->property("paintedHeight").toReal();
        QVERIFY(width <= window->width() && height <= window->height());
        QVERIFY(qAbs(width - height * 16 / 9) < 2);
        click("chatZoomIn");
        QTRY_VERIFY(picture->width() > width);
        click("chatZoomReset");
        QTRY_COMPARE(picture->width(), width);
        const auto cursor = itemBounds("chatImageViewport").center().toPoint() + QPoint(100, 0);
        const auto underCursor = picture->mapFromScene(cursor).x() / width;
        wheel(cursor, 1);
        QTRY_VERIFY(picture->width() > width);
        QVERIFY(qAbs(picture->mapFromScene(cursor).x() / picture->width() - underCursor) < 0.01);
        wheel(cursor, -1);
        QTRY_COMPARE(picture->width(), width);
        snapshot("image-viewer", "conversation");
        click("chatCloseImage");
        QTRY_COMPARE(picture->property("paintedHeight").toInt(), 360);
        window->resize(390, 844);
        QTRY_VERIFY(picture->property("paintedWidth").toReal() <= 390);
        const auto narrowWidth = picture->property("paintedWidth").toReal();
        const auto narrowHeight = picture->property("paintedHeight").toReal();
        QVERIFY(narrowWidth > 0 && narrowWidth <= item("messageImage")->width());
        QVERIFY(qAbs(narrowWidth - narrowHeight * 16 / 9) < 2);
        snapshot("activity-image-narrow", "thread");

        const auto scroll = item("thread")->property("contentY").toReal();
        static auto *device = QTest::createTouchDevice();
        auto touch = QTest::touchEvent(window, device, false);
        const auto tap = itemBounds("chatImageFrame").center().toPoint();
        touch.press(0, tap, window).commit();
        touch.release(0, tap, window).commit();
        QTRY_VERIFY(item("chatImageViewport")->isVisible());
        auto *viewport = item("chatImageViewport");
        QTRY_COMPARE(picture->width(), viewport->width());
        const auto center = itemBounds("chatImageViewport").center().toPoint();
        snapshot("image-phone", "conversation");

        // Разводим два пальца, затем сдвигаем кадр одним. Горизонтальный
        // жест не должен открыть список чатов или прокрутить скрытую ленту.
        QPoint delta(32, 0);
        touch.press(0, center - delta, window).press(1, center + delta, window).commit();
        for (int step = 1; step <= 10; ++step) {
            delta += QPoint(11, 0);
            touch.move(0, center - delta, window).move(1, center + delta, window).commit();
            QTest::qWait(12);
        }
        touch.release(0, center - delta, window).release(1, center + delta, window).commit();
        QTRY_VERIFY(picture->width() > viewport->width() * 1.5);
        const auto before = itemBounds("chatImageFrame").left();
        swipe(center, QPoint(112, 0));
        QTRY_VERIFY(itemBounds("chatImageFrame").left() > before + 30);
        QVERIFY(!window->property("swiped").toBool());
        snapshot("image-phone-zoom", "conversation");
        click("chatZoomReset");
        QTRY_COMPARE(picture->width(), viewport->width());
        for (int i = 0; i < 2; ++i) {
            touch.press(0, center, window).commit();
            touch.release(0, center, window).commit();
            QTest::qWait(45);
        }
        QTRY_COMPARE(picture->width(), 2 * viewport->width());
        QTest::keyClick(window, Qt::Key_Back);
        QTRY_VERIFY(item("thread")->isVisible());
        QCOMPARE(item("thread")->property("contentY").toReal(), scroll);
        QCOMPARE(requests, 1);
    }

    QVariantList draftFiles(QObject *drafts, const QString &chatId) {
        QVariant draft;

        if (!QMetaObject::invokeMethod(drafts, "get",
                Q_RETURN_ARG(QVariant, draft), Q_ARG(QVariant, chatId))) {
            return {};
        }

        return draft.toMap().value("files").toList();
    }

    /**
     * Закрываем окно сразу после ввода и создаём новый движок с тем же профилем.
     * Восстановление проверяем и в карточке, и в поле, затем так же проверяем очистку.
     */
    void draftReopen() {
        QVERIFY(ConnectionFixture::isolated());
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        const QString text = "Первая строка\nВторая строка  ";

        for (int step = 0; step < 3; ++step) {
            QQmlApplicationEngine engine;
            openServer(engine, fixture.port, 1370);
            QVERIFY(window && item("input") && item("chatPreview-0"));

            auto *input = item("input");
            QCOMPARE(input->property("text").toString(), step == 1 ? text : QString());
            const auto preview = item("chatPreview-0")->property("source").toString();
            QCOMPARE(preview.contains("Первая строка"), step == 1);

            const auto path = window->property("draftLocation").toUrl().toLocalFile();
            QVERIFY(!path.isEmpty());
            const auto shared = QFile::ReadGroup | QFile::WriteGroup | QFile::ReadOther | QFile::WriteOther;
            QVERIFY(!(QFileInfo(path).permissions() & shared));
            const QSettings stored(path, QSettings::IniFormat);
            const auto key = QStringLiteral("chatDrafts/local_%1_release").arg(fixture.port);
            QCOMPARE(stored.contains(key), step == 1);

            if (step < 2) {
                input->setProperty("text", step == 0 ? text : QString());
            }
            QVERIFY(window->close());
        }
    }

    /**
     * Разметка внутри кода остаётся буквальным текстом. Короткая граница
     * обрезает только исходник превью и не оставляет половину символа.
     */
    void markdownPreview() {
        TextFormatter formatter;
        QCOMPARE(formatter.preview("## **Тема**\n\n> Подробности\t сообщения"), "Тема Подробности сообщения");
        QCOMPARE(formatter.preview("Пример `[файл](a.md)` и [ссылка](b.md)"), "Пример [файл](a.md) и ссылка");
        QCOMPARE(formatter.preview("См. [отчёт](https://example.org/a)", 19), "См. отчёт");
        QCOMPARE(formatter.preview("A😀B", 2), "A");
        QCOMPARE(formatter.preview("C#  #42  2 * 3 и snake_case"), "C# #42 2 * 3 и snake_case");
    }

    /**
     * В строке списка видны подписи ссылок, включая ссылку с обрезанным адресом.
     * Разбор для превью сохраняет исходник в поле и даёт поиску видимый текст.
     */
    void chatListPreview() {
        QQmlApplicationEngine engine;
        open(engine);
        auto *cards = qobject_cast<QAbstractItemModel *>(
            item("sidebar")->property("pages").value<QObject *>());
        QVERIFY(cards && cards->rowCount() >= 4);
        const auto role = cards->roleNames().key("preview");
        const QString reply = "Да, открою [карточку задачи](#/help/tasks).";
        const QString report = "**Готов**\n[отчёт](https://example.org/a_(b)) по `C#`";
        const QString cut = "См. [документ](/data/report";
        QVERIFY(cards->setData(cards->index(0, 0), reply, role));
        QVERIFY(cards->setData(cards->index(1, 0), report, role));
        QVERIFY(cards->setData(cards->index(2, 0), cut, role));
        QTRY_COMPARE(preview(), "Да, открою карточку задачи.");
        QCOMPARE(preview(1), "Готов отчёт по C#");
        QCOMPARE(preview(2), "См. документ");
        // В фоновом чате у картинки другое расширение и регистр.
        // Чтение файла или открытие разговора для этой пометки не требуется.
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *drafts = desk->property("drafts").value<QObject *>();
        const QVariantList files{"file:///data/example.WEBP"};
        QVERIFY(drafts && QMetaObject::invokeMethod(drafts, "attach",
            Q_ARG(QVariant, cardId(3)), Q_ARG(QVariant, files)));
        QTRY_COMPARE(preview(3), "Черновик (изображение)");
        window->resize(1370, 540);
        snapshot("chat-list-preview", "sidebar");

        const QString draft = "Сверь ![снимок](<путь к файлу.png>) с #42";
        item("input")->setProperty("text", draft);
        QTRY_COMPARE(preview(), "Черновик · Сверь снимок с #42");
        QCOMPARE(item("input")->property("text").toString(), draft);
        item("input")->setProperty("text", "");
        QTRY_COMPARE(preview(), "Да, открою карточку задачи.");

        item("searchChats")->setProperty("text", "релиз");
        QTRY_VERIFY(!preview().isEmpty() && !item("searchChats")->property("busy").toBool());
        const QString found = "[Релиз](#/help/updates) <b>";
        QVERIFY(cards->setData(cards->index(0, 0), found, role));
        QTRY_COMPARE(preview(), "Релиз <b>");
        const auto marked = item("chatPreview-0")->property("text").toString();
        QVERIFY(marked.contains("<b>Релиз</b>") && marked.endsWith("&lt;b&gt;"));
    }

    /**
     * Неотправленное изображение открывает просмотр, а крестик удаляет отдельно.
     * Вставка из буфера добавляет PNG в черновик, текст по-прежнему вставляется.
     */
    void draftImages() {
        QQmlApplicationEngine engine;
        open(engine);
        auto *composer = item("composer");
        QVERIFY(composer);
        auto *desk = composer->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *drafts = desk->property("drafts").value<QObject *>();
        QVERIFY(drafts);
        const auto chatId = desk->property("chatId").toString();

        QVERIFY(!chatId.isEmpty());

        QTemporaryDir files;
        QVERIFY(files.isValid());

        const auto picture = files.filePath("shot.png");

        QVERIFY(QImage(":/icon.png").scaled(120, 80).save(picture, "PNG"));

        const auto wide = files.filePath("wide.png");

        QVERIFY(QImage(":/icon.png").scaled(2400, 1600).save(wide, "PNG"));

        const auto document = files.filePath("notes.txt");
        QFile note(document);

        QVERIFY(note.open(QIODevice::WriteOnly));
        note.write("draft");
        note.close();

        const QVariantList trio{QUrl::fromLocalFile(picture).toString(),
            QUrl::fromLocalFile(wide).toString(), QUrl::fromLocalFile(document).toString()};

        QVERIFY(QMetaObject::invokeMethod(drafts, "attach",
            Q_ARG(QVariant, chatId), Q_ARG(QVariant, trio)));
        QTRY_VERIFY(item("attachmentPreview") && item("attachmentPreview")->isVisible());
        QTRY_VERIFY(item("attachmentFile"));
        QCOMPARE(preview(), "Черновик (файлы)");

        // Чип картинки несёт миниатюру кадра, а не только значок.
        QTRY_COMPARE(item("deskButtonThumb")->property("status").toInt(), 1);
        QCOMPARE(item("deskButtonThumb")->property("width").toInt(), 24);
        QCOMPARE(item("deskButtonThumb")->property("source").toUrl(), QUrl::fromLocalFile(picture));

        // Маленький кадр не растягивается: галерея показывает исходный размер.
        click("attachmentPreview");
        QTRY_VERIFY(item("imageGallery") && item("imageGallery")->isVisible());
        QTRY_COMPARE(item("galleryImage")->property("width").toInt(), 120);
        QCOMPARE(item("galleryImage")->property("height").toInt(), 80);
        QCOMPARE(item("galleryCount")->property("text").toString(), "1 / 2");
        QCOMPARE(item("galleryName")->property("text").toString(), "shot.png");
        snapshot("draft-image-small");

        // Большой кадр вписывается в панель с сохранением пропорций.
        click("galleryNext");
        QTRY_COMPARE(item("galleryName")->property("text").toString(), "wide.png");
        QTRY_VERIFY(item("galleryImage")->property("width").toInt() > 0);

        const auto shown = item("galleryImage")->property("width").toDouble();
        const auto shownHeight = item("galleryImage")->property("height").toDouble();

        QVERIFY(shown < 2400);
        QVERIFY(shown <= item("imageGallery")->property("width").toDouble());
        QVERIFY(qAbs(shown / shownHeight - 1.5) < 0.01);
        snapshot("draft-image-wide");
        click("galleryPrev");
        QTRY_COMPARE(item("galleryName")->property("text").toString(), "shot.png");

        // Закрытие галереи не удаляет вложения черновика.
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("imageGallery")->isVisible());
        QCOMPARE(draftFiles(drafts, chatId).size(), 3);
        click("attachmentPreview");
        QTRY_VERIFY(item("imageGallery")->isVisible());
        click("galleryClose");
        QTRY_VERIFY(!item("imageGallery")->isVisible());
        QCOMPARE(draftFiles(drafts, chatId).size(), 3);

        click("attachmentRemove");
        QCOMPARE(draftFiles(drafts, chatId).size(), 2);
        click("attachmentRemove");
        QCOMPARE(draftFiles(drafts, chatId).size(), 1);
        QCOMPARE(preview(), "Черновик (файл)");
        click("attachmentFile");
        QTRY_VERIFY(!item("attachmentFile"));
        QCOMPARE(draftFiles(drafts, chatId).size(), 0);
        QVERIFY(QFileInfo::exists(picture));
        QVERIFY(QFileInfo::exists(wide));
        QVERIFY(QFileInfo::exists(document));

        const auto original = preview();
        const auto clipboardImage = QImage(":/icon.png").scaled(64, 48);
        QGuiApplication::clipboard()->setImage(clipboardImage);
        item("input")->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier);
        QTRY_VERIFY(item("attachmentPreview"));
        const auto pasted = draftFiles(drafts, chatId);

        QCOMPARE(pasted.size(), 1);
        QCOMPARE(preview(), "Черновик (изображение)");
        snapshot("draft-image-preview", "sidebar");

        const auto path = QUrl(pasted.first().toString()).toLocalFile();

        QVERIFY(path.endsWith(".png"));
        QVERIFY(!QImage(path).isNull());

        QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier);
        QTRY_COMPARE(preview(), "Черновик (изображения)");
        QVERIFY(QMetaObject::invokeMethod(drafts, "detach", Q_ARG(QVariant, chatId), Q_ARG(QVariant, 1)));
        QCOMPARE(preview(), "Черновик (изображение)");

        QGuiApplication::clipboard()->setText("вставка текстом");
        QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier);
        QTRY_VERIFY(item("input")->property("text").toString().contains("вставка текстом"));
        QCOMPARE(preview(), "Черновик · вставка текстом");
        QCOMPARE(draftFiles(drafts, chatId).size(), 1);
        click("attachmentRemove");
        QTRY_VERIFY(!QFileInfo::exists(path));
        QCOMPARE(draftFiles(drafts, chatId).size(), 0);

        QGuiApplication::clipboard()->setImage(clipboardImage);
        item("input")->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier);
        QTRY_COMPARE(draftFiles(drafts, chatId).size(), 1);
        const auto sent = draftFiles(drafts, chatId);
        const auto sentPath = QUrl(sent.first().toString()).toLocalFile();
        const QVariantMap job{
            {"chatId", chatId}, {"text", item("input")->property("text")}, {"files", sent}
        };
        QVERIFY(QFileInfo::exists(sentPath));
        QVERIFY(QMetaObject::invokeMethod(drafts, "acknowledge", Q_ARG(QVariant, job)));
        QCOMPARE(draftFiles(drafts, chatId).size(), 0);
        QTRY_COMPARE(preview(), original);
        QVERIFY(!QFileInfo::exists(sentPath));

        // Размер кадра допустим, а несжимаемые пиксели дают PNG больше 10 МБ.
        QImage large(2100, 2100, QImage::Format_RGB32);
        QRandomGenerator noise(42);
        for (int y = 0; y < large.height(); ++y) {
            auto *pixels = reinterpret_cast<QRgb *>(large.scanLine(y));
            for (int x = 0; x < large.width(); ++x) {
                pixels[x] = noise.generate() | 0xff000000u;
            }
        }
        QGuiApplication::clipboard()->setImage(large);
        item("input")->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier);
        QTRY_COMPARE(window->property("failure").toString(), label("pasteImageLimit"));
        QCOMPARE(draftFiles(drafts, chatId).size(), 0);
        const QDir temp(QFileInfo(path).absolutePath());
        QVERIFY(temp.entryList({"clipboard-*.png"}, QDir::Files).isEmpty());
        QGuiApplication::clipboard()->clear();
    }

    /**
     * Длинная команда приходит из тестовой очереди SSH. Прокрутка не сдвигает
     * адрес и решение, а в буфер попадает исходник без номеров и переносов окна.
     */
    void sshApproval() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный HOME из CTest");
        }

        const auto script = QString::fromUtf8(R"sh(cd /srv/atlas && node <<'NODE'
const fs = require('node:fs')
const path = require('node:path')

const reports = fs.readdirSync('reports')
  .filter(name => name.endsWith('.json'))
  .map(name => {
    const file = path.join('reports', name)
    return JSON.parse(fs.readFileSync(file, 'utf8'))
  })

for (const report of reports) {
  const { name, version, tests } = report
  const failed = tests.filter(test => test.status === 'failed')
  console.log(name, version, tests.length)

  for (const test of failed) {
    console.log('  <test>', test.name)
  }
}
NODE
)sh");
        const QJsonObject entry{
            {"pid", "ssh1"}, {"origin", "ssh"}, {"chatKey", "release"}, {"chatTitle", "Подготовка релиза"},
            {"tab", QJsonObject{{"projectId", "atlas"}, {"label", "Сборка · 2"}}},
            {"server", QJsonObject{{"host", "staging.example.org"}, {"port", 22}}},
            {"user", "deploy"}, {"command", script}
        };
        ConnectionFixture fixture;
        fixture.install();
        fixture.keepEvents = true;
        fixture.respond("/api/chat/waiting", QJsonDocument(QJsonObject{
            {"waiting", QJsonArray{entry}}
        }).toJson());
        fixture.listen();

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1280);
        QTRY_VERIFY(!itemBounds("inline-requestBody").isEmpty());
        QTRY_VERIFY(itemBounds("chatRequestPanel").contains(itemBounds("inline-allow-ssh1")));
        QCOMPARE(item("inline-requestDestination")->property("text").toString(),
                 "deploy@staging.example.org:22");
        QCOMPARE(item("inline-requestTab")->property("text").toString(), "atlas / Сборка · 2");
        const auto initial = itemBounds("requestScroll").height();
        snapshot("ssh-approval", "chatRequestPanel");
        click("enlargeRequest");
        QTRY_VERIFY(itemBounds("requestScroll").height() > initial);
        QVERIFY(itemBounds("chatRequestPanel").bottom() <= itemBounds("composer").top());
        snapshot("ssh-approval-expanded", "chatRequestPanel");
        click("enlargeRequest");
        QTRY_COMPARE(itemBounds("requestScroll").height(), initial);

        window->resize(390, 700);
        QTRY_VERIFY(itemBounds("chatRequestPanel").width() < 390);
        const auto address = itemBounds("inline-requestDestination");
        const auto allow = itemBounds("inline-allow-ssh1");
        const auto viewport = itemBounds("requestScroll");
        QVERIFY(address.bottom() <= viewport.top());
        QVERIFY(viewport.bottom() <= allow.top());
        snapshot("ssh-approval-narrow", "chatRequestPanel");

        const auto center = viewport.center().toPoint();
        auto *scroll = item("requestScroll");
        wheel(center, -1, true);
        QTRY_VERIFY(scroll->property("contentY").toReal() > 0);
        const auto afterPad = scroll->property("contentY").toReal();
        wheel(center, -1);
        QTRY_VERIFY(scroll->property("contentY").toReal() > afterPad);
        QTRY_VERIFY(!scroll->property("moving").toBool());
        const auto afterWheel = scroll->property("contentY").toReal();
        swipe(center, QPoint(0, -68));
        QTRY_VERIFY(scroll->property("contentY").toReal() > afterWheel);
        QTRY_VERIFY(!scroll->property("moving").toBool());
        QCOMPARE(itemBounds("inline-requestDestination"), address);
        QCOMPARE(itemBounds("inline-allow-ssh1"), allow);
        click("inline-requestCopy");
        QCOMPARE(QGuiApplication::clipboard()->text(), script);
        QVERIFY(item("inline-deny-ssh1")->isEnabled());

        item("input")->setProperty("text", "Черновик");
        window->resize(320, 340);
        QTRY_VERIFY(itemBounds("chatRequestPanel").width() < 320);
        QTRY_VERIFY(itemBounds("composer").isEmpty());
        snapshot("ssh-approval-small");
        QVERIFY(itemBounds("requestScroll").height() >= 16);
        QVERIFY(itemBounds("chatRequestPanel").contains(itemBounds("inline-deny-ssh1")));
        QVERIFY(itemBounds("chatRequestPanel").contains(itemBounds("inline-allow-ssh1")));
        click("foldRequest");
        QTRY_VERIFY(!itemBounds("composer").isEmpty());
        QCOMPARE(item("input")->property("text").toString(), "Черновик");
        click("foldRequest");
        QTRY_VERIFY(itemBounds("requestScroll").height() >= 16);
        QVERIFY(itemBounds("composer").isEmpty());
    }

    /**
     * Длинная команда в узком окне переносится без потери текста.
     * Копируется сам скрипт с отступами, повторное нажатие закрывает блок.
     */
    void activityCommand() {
        QQmlApplicationEngine engine;
        open(engine);
        auto answer = row("assistant", "Проверка завершена.");
        answer["runId"] = "commands";
        const auto script = QString("find ./cache -type f -name '*.lock' -print | sort | uniq -c\n")
            + "if test -d ./cache\nthen\n  du -sh ./cache\nfi\n";
        auto command = tool("Bash", answer.value("sentAt").toLongLong());
        command["key"] = "first";
        command["detail"] = script.section('\n', 0, 0);
        command["command"] = script;
        auto summary = tool("Bash", answer.value("sentAt").toLongLong());
        summary["detail"] = "du -sh ./cache";
        answer["actions"] = QVariantList{command, summary};
        replace({answer});
        click("progress-0");
        QTRY_VERIFY(item("actionStep-0-1"));
        QVERIFY(item("actionStep-0-0")->property("expandable").toBool());
        QVERIFY(!item("actionStep-0-1")->property("expandable").toBool());
        QVERIFY(!item("actionCommand-0-0"));
        click("actionClick-0-0");
        QTRY_VERIFY(item("actionCommand-0-0"));
        QCOMPARE(item("actionCommand-0-0")->property("text").toString(), script);
        snapshot("activity-command", "message-0");
        const auto height = item("actionCommand-0-0")->height();
        window->resize(390, 980);
        QTRY_VERIFY(item("actionCommand-0-0")->height() > height);
        snapshot("activity-command-narrow", "message-0");
        click("copyCommand-0-0");
        QCOMPARE(QGuiApplication::clipboard()->text(), script);
        click("actionClick-0-0");
        QTRY_VERIFY(!item("actionCommand-0-0"));
    }

    /**
     * Реальная строка «Ход работы» раскрывает действия, а действие — свой дифф.
     * Кнопка показывает статус, счётчики и строки патча; файл без патча честно
     * сообщает «Дифф недоступен». В узком окне строки остаются читаемыми.
     */
    void activityDiff() {
        QQmlApplicationEngine engine;
        open(engine);
        auto answer = row("assistant", "Исправление готово", 40);
        answer["runId"] = "diff";
        const auto stamp = answer.value("sentAt").toLongLong();
        answer["startedAt"] = stamp - 60000;
        const auto change = [](const QString &path, const QString &kind, int added, int removed,
                                const QVariantList &rows) {
            return QVariantMap{
                {"path", path}, {"kind", kind}, {"added", added}, {"removed", removed},
                {"rows", rows}
            };
        };
        const auto line = [](const QString &kind, const QString &text) {
            return QVariantMap{{"kind", kind}, {"text", text}};
        };
        QVariantList actions;
        actions.append(QVariantMap{
            {"title", "Edit"}, {"key", "e1"}, {"detail", "ChatPage.qml"},
            {"status", "done"}, {"at", stamp - 50000}, {"changeKind", "update"},
            {"added", 2}, {"removed", 1},
            {"changes", QVariantList{change("/repo/ChatPage.qml", "update", 2, 1,
                QVariantList{line("ctx", "same"), line("del", "old value"),
                    line("add", "new value"), line("add", "added line")})}},
            {"files", QVariantList{"/repo/ChatPage.qml"}}
        });
        actions.append(QVariantMap{
            {"title", "Edit"}, {"key", "e2"}, {"detail", "NewFile.qml"},
            {"status", "done"}, {"at", stamp - 42000}, {"changeKind", "add"},
            {"added", 1}, {"removed", 0},
            {"changes", QVariantList{change("/repo/NewFile.qml", "add", 1, 0,
                QVariantList{line("add", "created line")})}}
        });
        actions.append(QVariantMap{
            {"title", "Edit"}, {"key", "e3"}, {"detail", "OldFile.qml"},
            {"status", "done"}, {"at", stamp - 34000}, {"changeKind", "delete"},
            {"added", 0}, {"removed", 1},
            {"changes", QVariantList{change("/repo/OldFile.qml", "delete", 0, 1,
                QVariantList{line("del", "removed line")})}}
        });
        actions.append(QVariantMap{
            {"title", "Edit"}, {"key", "e4"}, {"detail", "2 файла"},
            {"status", "done"}, {"at", stamp - 30000}, {"changeKind", ""},
            {"added", 2}, {"removed", 0},
            {"changes", QVariantList{
                change("/repo/One.qml", "update", 1, 0, QVariantList{line("add", "one")}),
                change("/repo/Second.qml", "add", 1, 0, QVariantList{line("add", "two")})
            }}
        });
        actions.append(QVariantMap{
            {"title", "Write"}, {"key", "w1"}, {"detail", "Report.md"},
            {"status", "running"}, {"at", stamp - 25000}, {"changeKind", "add"},
            {"files", QVariantList{"/repo/Report.md"}}
        });
        actions.append(QVariantMap{
            {"title", "Bash"}, {"key", "b1"}, {"detail", "go test"},
            {"status", "failed"}, {"at", stamp - 20000}
        });
        actions.append(QVariantMap{
            {"title", "Read"}, {"key", "r1"}, {"detail", "Unknown.qml"},
            {"status", ""}, {"at", stamp - 15000}
        });
        actions.append(QVariantMap{
            {"title", "Read"}, {"key", "r2"}, {"detail", "Checked.qml"},
            {"status", "done"}, {"at", stamp - 10000}
        });
        answer["actions"] = actions;
        replace({answer});
        click("progress-0");
        QTRY_VERIFY(item("message-0")->property("opened").toBool());
        QTRY_VERIFY(item("actionStep-0-0"));
        QTRY_VERIFY(findCaption(item("message-0"), "Изменяет файл ChatPage.qml"));
        QTRY_VERIFY(findCaption(item("message-0"), "Создаёт файл NewFile.qml"));
        QTRY_VERIFY(findCaption(item("message-0"), "Удаляет файл OldFile.qml"));
        QTRY_VERIFY(findCaption(item("message-0"), "Выполняет команду go test"));
        QCOMPARE(item("actionStatus-0-0")->property("name").toString(), "check");
        QCOMPARE(item("actionStatus-0-4")->property("name").toString(), "loader");
        QCOMPARE(item("actionStatus-0-5")->property("name").toString(), "alert");
        QCOMPARE(item("actionStatus-0-6")->property("name").toString(), "minus");
        QCOMPARE(item("actionStatus-0-7")->property("name").toString(), "check");
        QVERIFY(!findCaption(item("message-0"), "old value"));
        click("actionClick-0-0");
        QTRY_VERIFY(findCaption(item("message-0"), "old value"));
        QTRY_VERIFY(findCaption(item("message-0"), "new value"));
        QTRY_VERIFY(findCaption(item("message-0"), "Было"));
        QTRY_VERIFY(findCaption(item("message-0"), "Стало"));
        QTRY_VERIFY(findCaption(item("message-0"), "/repo/ChatPage.qml"));
        // Обновление общего состояния после клика доходит до той же строки.
        auto *pages = item("thread")->property("model").value<QObject *>();
        QVERIFY(pages);
        QVERIFY(QMetaObject::invokeMethod(pages, "rememberDiff",
            Q_ARG(QVariant, "diff"), Q_ARG(QVariant, "e1"), Q_ARG(QVariant, false)));
        QTRY_VERIFY(!item("actionStep-0-0")->property("diffOpen").toBool());
        click("actionClick-0-0");
        QTRY_VERIFY(findCaption(item("message-0"), "new value"));
        snapshot("activity-diff-wide", "thread");
        click("actionClick-0-3");
        QTRY_VERIFY(findCaption(item("message-0"), "/repo/Second.qml"));
        click("actionClick-0-4");
        QTRY_VERIFY(findCaption(item("message-0"), "/repo/Report.md"));
        QTRY_VERIFY(findCaption(item("message-0"), "Дифф недоступен"));
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["theme"] = 1;
        QVERIFY(profile->setProperty("prefs", prefs));
        snapshot("activity-diff-light", "thread");
        window->resize(390, 1080);
        QTRY_VERIFY(findCaption(item("message-0"), "new value"));
        snapshot("activity-diff-narrow", "thread");
    }


    /**
     * В ответе сервера пришла ссылка на заголовок из настоящего руководства.
     * Переход и клавиша F1 проходят через текст чата, окно и ядро Go.
     */
    void guideFromChat() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        QQmlApplicationEngine engine;
        openServer(engine, port, 1250);
        QTRY_VERIFY(item("message-0"));
        clickLink("Открыть руководство");
        QTRY_VERIFY(window->property("guideOpen").toBool());
        QTRY_VERIFY(item("guideArticle") && item("guideArticle")->isVisible());
        QTRY_VERIFY(item("guideArticle")->property("text").toString().contains("Установка приложения"));
        QTRY_VERIFY(item("guideViewport")->property("contentY").toReal() > 0);
        snapshot("guide-link");
        click("guideClose");
        QTRY_VERIFY(!window->property("guideOpen").toBool());

        QTest::keyClick(window, Qt::Key_F1);
        QTRY_VERIFY(window->property("guideOpen").toBool());
        QTRY_VERIFY(item("guideArticle") && item("guideArticle")->isVisible());
        QTRY_VERIFY(item("guideArticle")->property("text").toString().contains("Разговоры с агентами"));
        QCOMPARE(item("guideViewport")->property("contentY").toReal(), 0);
        click("guideClose");
        QTRY_VERIFY(!window->property("guideOpen").toBool());
        QVERIFY(item("message-0")->isVisible());
    }

    /**
     * Настоящий сервер отдаёт подготовленные файлы запуска: метаданные,
     * текст документа, скачивание PDF и недоступность удалённой ссылки.
     * Сценарий запускается фикстурой tests/qt/chat-server.test.mjs.
     */
    void chatResults() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }
        QVERIFY(QDir().mkpath(QDir::homePath() + "/Downloads"));
        QQmlApplicationEngine engine;
        openServer(engine, port, 1370);
        QTRY_VERIFY(item("chatResult-0-0"));
        QTRY_VERIFY(item("chatResult-0-0")->property("available").toBool());
        QTRY_VERIFY(item("chatResult-0-1")->property("available").toBool());
        QTRY_VERIFY(!item("chatResult-0-2")->property("available").toBool());
        QVERIFY(findCaption(item("chatResult-0-0"), "Промпт (1).md"));
        QVERIFY(findCaption(item("chatResult-0-1"), "отчёт.pdf"));
        QVERIFY(findCaption(item("chatResult-0-2"), "Файл больше недоступен"));
        QGuiApplication::clipboard()->clear();
        click("chatResultCopyContent-0-0");
        QTRY_VERIFY(QGuiApplication::clipboard()->text().contains("Привет из документа"));
        click("chatResultCopyPath-0-0");
        QTRY_VERIFY(QGuiApplication::clipboard()->text().endsWith("/Промпт (1).md"));
        click("chatResultOpen-0-0");
        QTRY_VERIFY(item("chatResultPreview-0-0"));
        QVERIFY(item("chatResultPreview-0-0")->property("text").toString()
            .contains("Привет из документа"));
        snapshot("result-chat-preview", "conversation");

        click("chatResultDownload-0-1");
        auto *cardsRoot = item("chatResults-0");
        QVERIFY(cardsRoot);
        auto *dialog = cardsRoot->property("picker").value<QObject *>();
        QVERIFY(dialog);
        QTRY_VERIFY(dialog->property("visible").toBool());
        const auto destination = dialog->property("selectedFile").toUrl().toLocalFile();
        QCOMPARE(QFileInfo(destination).fileName(), "отчёт.pdf");
        QVERIFY(!QFile::exists(destination));
        const auto cleanup = qScopeGuard([destination]() { QFile::remove(destination); });
        QVERIFY(QMetaObject::invokeMethod(dialog, "accept"));
        QTRY_VERIFY(QFile::exists(destination));
        QFile saved(destination);
        QVERIFY(saved.open(QFile::ReadOnly));
        QVERIFY(saved.readAll().startsWith("%PDF-1.7"));
        QTRY_VERIFY(findCaption(item("chatResult-0-1"), "Файл сохранён"));
    }

    /**
     * Даже единственная ссылка «Скачать» без разметки даёт плеер в карточке.
     * Кадр, пауза и загруженные байты сохраняются при переходах между слоями.
     */
    void resultVideo() {
        if (!ConnectionFixture::isolated() || QStandardPaths::findExecutable("ffmpeg").isEmpty()) {
            QSKIP("Нужны изолированный профиль CTest и ffmpeg");
        }
        TestPlayer external;
        const auto bytes = chatVideo();
        QVERIFY(!bytes.isEmpty());
        const auto text = QString("Подготовил ролик для проверки.\n").repeated(36)
            + "\n[Скачать](/run/Ролик%2050%25.MP4)";

        QList<QByteArray> requests;
        ConnectionFixture fixture;
        serveMediaResults(fixture, text, bytes, "video/mp4", requests);

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 620, true);
        QVERIFY(window);
        window->resize(620, 900);
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["markdown"] = false;
        QVERIFY(profile->setProperty("prefs", prefs));
        QTRY_VERIFY(item("chatResultPlay-0-0") && item("chatResultPlay-0-0")->isVisible());
        auto *media = item("chatMedia");
        QVERIFY(media && !media->isVisible());
        QTRY_VERIFY(item("chatResultSeek-0-0"));
        QVERIFY(!item("chatResultSeek-0-0")->isEnabled());
        QVERIFY(item("chatResultDownload-0-0")->isVisible());
        QVERIFY(item("chatResultCopyPath-0-0")->isVisible());
        snapshot("result-video-idle", "chatResult-0-0");
        QVERIFY(requests.isEmpty());

        fixture.holdPath = mediaRoute;
        click("chatResultPlay-0-0");
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(!item("chatResultDownload-0-0")->isEnabled());
        QTRY_VERIFY(itemBounds("chatResult-0-0").contains(itemBounds("chatMediaClose")));
        fixture.holdPath.clear();
        fixture.notFound(mediaRoute);
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(!media->property("failure").toString().isEmpty());
        QTRY_COMPARE(item("chatMediaToggle")->property("symbol").toString(), "refresh");
        QTRY_VERIFY(itemBounds("chatResult-0-0").contains(itemBounds("chatMediaToggle")));
        fixture.respond(mediaRoute, bytes, "video/mp4");
        click("chatMediaToggle");
        QTRY_VERIFY(media->property("ready").toBool());
        QCOMPARE(requests.size(), 2);
        QVERIFY(requests.first().endsWith(QString("{\"path\":\"/run/Ролик 50%.MP4\"}").toUtf8()));
        QVERIFY(media->property("inMessage").toBool());
        const auto preview = media->property("file").toUrl();
        fixture.notFound(mediaRoute);
        if (window->property("multimedia").toBool()) {
            verifyVideoControls(media, "chatResult-0-0", "result-video");
            window->resize(320, 844);
            QTRY_VERIFY(itemBounds("chatResult-0-0").contains(itemBounds("chatMediaFull")));
            QTRY_VERIFY(itemBounds("chatResult-0-0").contains(itemBounds("chatMediaClose")));
            snapshot("result-video-narrow", "chatResult-0-0");
        } else {
            QTRY_COMPARE(external.url, preview);
        }

        QVERIFY(QDir().mkpath(QDir::homePath() + "/Downloads"));
        click("chatResultDownload-0-0");
        verifyMediaSave(media->property("picker").value<QObject *>(), "Ролик 50%.MP4", bytes);
        const auto *player = media->property("player").value<QObject *>();
        const auto position = player ? player->property("position").toInt() : 0;
        QVERIFY(QMetaObject::invokeMethod(item("thread"), "positionViewAtBeginning"));
        QTRY_VERIFY(media->isVisible());
        if (window->property("multimedia").toBool()) {
            QCOMPARE(media->property("player").value<QObject *>(), player);
            QTRY_VERIFY(itemBounds("chatMedia").contains(itemBounds("chatVideoFrame")));
            QTRY_VERIFY(videoPainted());
            QCOMPARE(item("chatMediaSeek")->property("value").toInt(), position);
            QVERIFY(!media->property("playing").toBool());

            // Возвращаем кадр в карточку, затем пересоздаём её как при сверке истории.
            // Выход плеера должен пережить удаление своего визуального родителя.
            QVERIFY(QMetaObject::invokeMethod(item("thread"), "positionViewAtEnd"));
            QTRY_VERIFY(itemBounds("thread").contains(itemBounds("chatResultPlay-0-0").center()));
            click("chatResultPlay-0-0");
            QTRY_VERIFY(media->property("playing").toBool());
            QTRY_VERIFY(itemBounds("chatResult-0-0").contains(itemBounds("chatVideoFrame")));
            click("chatMediaToggle");
            QTRY_VERIFY(!media->property("playing").toBool());
            QVERIFY(QMetaObject::invokeMethod(item("chatResults-0"), "sync", Q_ARG(QVariant, true)));
            QTRY_VERIFY(itemBounds("chatMedia").contains(itemBounds("chatVideoFrame")));
            QTRY_VERIFY(videoPainted());
            QCOMPARE(media->property("player").value<QObject *>(), player);
        }
        QCOMPARE(requests.size(), 2);
        QCOMPARE(media->property("file").toUrl(), preview);
        click("chatMediaClose");
        QTRY_VERIFY(!QFile::exists(preview.toLocalFile()));
        QTRY_VERIFY(item("chatResultPlay-0-0") && item("chatResultPlay-0-0")->isVisible());
    }

    /**
     * У двух файлов сразу видны разные шкалы, но временная копия только одна.
     * Проверяем управление без Markdown и скачивание уже прослушанных байтов.
     */
    void resultAudio() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        TestPlayer external;
        QVERIFY(QDir().mkpath(QDir::homePath() + "/Downloads"));

        const auto bytes = chatWave();
        const QString text = "Два варианта озвучки.\n\n"
            "[Скачать WAV](/run/Голос%201.wav) · [Прослушать](/run/Голос%201.wav) · "
            "[Второй дубль](/run/Голос%202.wav)";

        QList<QByteArray> requests;
        ConnectionFixture fixture;
        serveMediaResults(fixture, text, bytes, "audio/wav", requests);

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370, true);
        QVERIFY(window);
        QTRY_VERIFY(item("chatResultPlay-0-0") && item("chatResultPlay-0-1"));
        QVERIFY(!item("chatResult-0-2"));
        auto *media = item("chatMedia");
        QVERIFY(media && !media->isVisible());
        QTRY_VERIFY(itemBounds("chatResult-0-0").contains(itemBounds("chatResultSeek-0-0")));
        QVERIFY(!item("chatResultSeek-0-0")->isEnabled());
        QVERIFY(item("chatResultDownload-0-0")->isVisible());
        QVERIFY(item("chatResultCopyPath-0-0")->isVisible());
        snapshot("result-audio-idle", "chatResult-0-0");
        QCOMPARE(requests.size(), 0);

        click("chatResultPlay-0-0");
        QTRY_VERIFY(media->property("ready").toBool());
        QVERIFY(!media->isVisible());
        QCOMPARE(requests.size(), 1);
        QVERIFY(requests.first().endsWith(QString("{\"path\":\"/run/Голос 1.wav\"}").toUtf8()));
        const auto preview = media->property("file").toUrl();
        if (window->property("multimedia").toBool()) {
            QTRY_VERIFY(media->property("playing").toBool());
            QTRY_COMPARE(item("chatResultPlay-0-0")->property("symbol").toString(), "pause");
            QCOMPARE(item("chatResultPlay-0-1")->property("symbol").toString(), "play");
            QVERIFY(!item("chatResultSeek-0-1")->isEnabled());
            click("chatResultPlay-0-0");
            QTRY_VERIFY(!media->property("playing").toBool());
            click("chatResultSeek-0-0");
            QTRY_VERIFY(item("chatResultSeek-0-0")->property("value").toInt() > 3000);
            QVERIFY(!media->property("playing").toBool());
            snapshot("result-audio-paused", "chatResult-0-0");
            click("chatResultPlay-0-0");
            QTRY_VERIFY(media->property("playing").toBool());
            snapshot("result-audio-playing", "chatResult-0-0");
        } else {
            QTRY_COMPARE(external.url, preview);
        }

        fixture.notFound(mediaRoute);
        click("chatResultDownload-0-0");
        verifyMediaSave(media->property("picker").value<QObject *>(), "Голос 1.wav", bytes);
        QCOMPARE(requests.size(), 1);
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["markdown"] = false;
        QVERIFY(profile->setProperty("prefs", prefs));
        window->resize(320, 900);
        QTRY_VERIFY(itemBounds("thread").contains(itemBounds("chatResultPlay-0-1").center()));
        click("chatResultPlay-0-1");
        QTRY_VERIFY(!media->property("failure").toString().isEmpty());
        QTRY_VERIFY(!QFile::exists(preview.toLocalFile()));
        QCOMPARE(item("chatResultPlay-0-1")->property("symbol").toString(), "refresh");
        fixture.respond(mediaRoute, bytes, "audio/wav");
        click("chatResultPlay-0-1");
        QTRY_VERIFY(media->property("ready").toBool());
        QCOMPARE(media->property("title").toString(), "Голос 2.wav");
        QCOMPARE(requests.size(), 3);
        QVERIFY(!item("chatResultSeek-0-0")->isEnabled());
        QTRY_VERIFY(itemBounds("chatResult-0-1").contains(itemBounds("chatAudioClose")));
        snapshot("result-audio-narrow", "chatResult-0-1");
        const auto second = media->property("file").toUrl();
        window->resize(320, 390);
        QTRY_VERIFY(item("thread")->height() < item("message-0")->height());
        QVERIFY(QMetaObject::invokeMethod(item("thread"), "positionViewAtBeginning"));
        QTRY_VERIFY(media->isVisible());
        QCOMPARE(media->property("file").toUrl(), second);
        QCOMPARE(requests.size(), 3);
        snapshot("result-audio-scrolled", "chatMedia");
        click("chatMediaClose");
        QTRY_VERIFY(!media->property("ready").toBool());
        QVERIFY(!media->isVisible());
    }

    /**
     * Обычная ссылка в середине фразы показывает картинку без клика.
     * Просмотрщик использует тот же кадр, а вставка с отдельной ссылкой
     * скачивания не должна показывать вторую копию в карточке.
     */
    void resultImages() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        QBuffer png;
        QVERIFY(png.open(QIODevice::WriteOnly));
        QVERIFY(QImage(":/icon.png").scaled(180, 180).save(&png, "PNG"));
        const QString text = "Проверка показала [новую версию](/run/update%20%231.png).\n\n"
            "![Значок](/run/icon.png)\n\n[Скачать](/run/icon.png)";
        const QJsonArray rows{QJsonObject{{"role", "assistant"}, {"text", text}}};
        const QJsonObject chat{{"id", "release"}, {"messages", rows}, {"revision", 1}};
        const QJsonObject slice{{"offset", 0}, {"end", 1}, {"total", 1}};
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.respond("/api/chat/store/chat/release",
                        QJsonDocument(QJsonObject{{"chat", chat}, {"window", slice}}).toJson());
        fixture.respond("/api/chat/release/image", png.data(), "image/png");
        QList<QByteArray> requests;
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) {
            if (path == "/api/chat/release/results/meta") {
                return mediaResultMeta(request, "image", png.size());
            }
            if (path == "/api/chat/release/image") {
                requests.append(request.split(' ').value(1));
            }
            return QByteArray{};
        };

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QTRY_VERIFY(item("chatResult-0-0") && item("chatResult-0-0")->property("available").toBool());
        QTRY_VERIFY(item("chatResult-0-1") && item("chatResult-0-1")->property("available").toBool());
        auto *card = item("chatResult-0-0");
        QTRY_VERIFY(findItem(card, "messageImage"));
        QTRY_VERIFY(findItem(card, "messageImage")->property("ready").toBool());
        QVERIFY(!findItem(item("chatResult-0-1"), "messageImage"));
        QTRY_COMPARE(requests.size(), 2);
        QVERIFY(requests.contains("/api/chat/release/image?path=%2Frun%2Fupdate+%231.png"));
        const auto frame = findItem(card, "chatOpenImage");
        QVERIFY(frame && frame->isVisible() && frame->height() == 180);
        QVERIFY(itemBounds("chatResult-0-0").contains(frame->mapRectToScene(frame->boundingRect())));
        QVERIFY(item("chatResultDownload-0-0")->isVisible());
        QVERIFY(item("chatResultCopyPath-0-0")->isVisible());
        snapshot("result-image", "chatResult-0-0");
        const auto center = frame->mapToScene(frame->boundingRect().center()).toPoint();
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, center);
        QTRY_VERIFY(item("chatCloseImage") && item("chatCloseImage")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("thread")->isVisible());
        QCOMPARE(requests.size(), 2);

        // Без разметки вторую картинку теперь показывает сама карточка.
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["markdown"] = false;
        QVERIFY(profile->setProperty("prefs", prefs));
        window->resize(390, 960);
        const auto second = [&]() {
            auto *result = item("chatResult-0-1");
            return result ? findItem(result, "messageImage") : nullptr;
        };
        QTRY_VERIFY(second() && second()->property("ready").toBool());
        QTRY_VERIFY(itemBounds("chatResult-0-1").contains(
            second()->mapRectToScene(second()->boundingRect())));
        snapshot("result-image-narrow", "chatResult-0-1");
        prefs["markdown"] = true;
        QVERIFY(profile->setProperty("prefs", prefs));
        QTRY_VERIFY(!second() && item("chatResult-0-1"));
    }

    /**
     * Подготовленные ссылки в ответе дают карточки под репликой: метаданные
     * читаются без содержимого, просмотр и копирование — по нажатию, PDF
     * сохраняется через диалог, удалённый файл явно недоступен. После
     * перезагрузки истории карточки восстанавливаются из текста сообщения.
     */
    void resultsServer() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        QVERIFY(QDir().mkpath(QDir::homePath() + "/Downloads"));
        const QByteArray mdPath = "/run/Промпт (1).md";
        const QString mdContent = QStringLiteral("# Промпт\n\nСтрока для проверки.\n");
        const QByteArray txtPath = "/run/заметка с пробелом.txt";
        const QString txtContent = QStringLiteral("Текстовый результат\n");
        const QByteArray pdfBytes = "%PDF-1.7\nbody";
        int historyRevision = 1;
        const auto historyJson = [&]() {
            const auto messages = QJsonArray{
                QJsonObject{
                    {"role", "assistant"},
                    {"text", QStringLiteral("Готово.\n\n"
                        "[prompt-qt-chat.md](</run/Промпт (1).md>)\n\n"
                        "[PDF](/run/отчёт.pdf) · [XLSX](/run/таблица.xlsx) · "
                        "[ZIP](/run/архив.zip)\n\n"
                        "[Текст](</run/заметка с пробелом.txt>)\n\n"
                        "[Удалённый](/run/gone.md)\n\n"
                        "[Повтор](</run/Промпт (1).md>)\n\n"
                        "[Картинка](/run/картинка.png)")},
                    {"runId", "res-run"},
                    {"sentAt", 1770000000000LL}
                }
            };
            return QJsonDocument(QJsonObject{
                {"serverHistoryProtocol", 1},
                {"chat", QJsonObject{
                    {"id", "release"}, {"title", "Результаты"}, {"model", "GPT-5.3"},
                    {"revision", historyRevision}, {"messages", messages}
                }},
                {"window", QJsonObject{{"offset", 0}, {"end", messages.size()},
                    {"total", messages.size()}}}
            }).toJson();
        };
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.respond("/api/chat/store/chat/release", historyJson());
        fixture.respond("/api/chat/release/results/file", pdfBytes, "application/pdf");
        fixture.notFound("/api/chat/release/image");
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) {
            if (path == "/api/chat/store/chat/release") {
                return historyJson();
            }
            const auto boundary = request.indexOf("\r\n\r\n");
            const auto body = boundary < 0 ? QByteArray() : request.mid(boundary + 4);
            const auto json = QJsonDocument::fromJson(body).object();
            if (path == "/api/documents/resolve") {
                const auto requested = json.value("path").toString().toUtf8();
                if (requested == mdPath || requested == txtPath) {
                    const bool markdown = requested == mdPath;
                    const auto name = QString::fromUtf8(markdown
                        ? "Промпт (1).md" : "заметка с пробелом.txt");
                    const auto content = markdown ? mdContent : txtContent;
                    const auto source = QStringLiteral("chat:release:0");
                    return QJsonDocument(QJsonObject{
                        {"ref", QJsonObject{{"source", source}, {"path", name}}},
                        {"name", name},
                        {"format", markdown ? "markdown" : "text"},
                        {"size", content.toUtf8().size()},
                        {"source", QJsonObject{{"id", source}, {"label", "run"}}}
                    }).toJson();
                }
                return QByteArray(R"({"error":"document_not_found"})");
            }
            if (path == "/api/documents/file") {
                const auto url = QUrl::fromEncoded("http://fixture" + request.split(' ').value(1));
                const QUrlQuery query(url);
                QString name = QUrl::fromPercentEncoding(
                    query.queryItemValue("path", QUrl::FullyEncoded).toUtf8());
                name.replace('+', ' ');
                if (name == "Промпт (1).md" || name == "заметка с пробелом.txt") {
                    const bool markdown = name == "Промпт (1).md";
                    const auto content = markdown ? mdContent : txtContent;
                    return QJsonDocument(QJsonObject{
                        {"name", name},
                        {"format", markdown ? "markdown" : "text"},
                        {"size", content.toUtf8().size()},
                        {"content", content}
                    }).toJson();
                }
                return QByteArray(R"({"error":"document_not_found"})");
            }
            if (path == "/api/chat/release/results/meta") {
                QJsonArray files;
                for (const auto &value : json.value("paths").toArray()) {
                    const auto item = value.toString();
                    if (item == "/run/отчёт.pdf") {
                        files.append(QJsonObject{{"path", item}, {"name", "отчёт.pdf"},
                            {"kind", "pdf"}, {"size", pdfBytes.size()}, {"available", true}});
                    } else if (item == "/run/таблица.xlsx") {
                        files.append(QJsonObject{{"path", item}, {"name", "таблица.xlsx"},
                            {"kind", "xlsx"}, {"size", 7}, {"available", true}});
                    } else if (item == "/run/архив.zip") {
                        files.append(QJsonObject{{"path", item}, {"name", "архив.zip"},
                            {"kind", "zip"}, {"size", 6}, {"available", true}});
                    } else if (item == "/run/картинка.png") {
                        files.append(QJsonObject{{"path", item}, {"name", "картинка.png"},
                            {"kind", "image"}, {"size", 5}, {"available", true}});
                    } else {
                        files.append(QJsonObject{{"path", item}, {"name", "gone.md"},
                            {"available", false}, {"error", "unavailable"}});
                    }
                }
                return QJsonDocument(QJsonObject{{"files", files}}).toJson();
            }
            return QByteArray();
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QTRY_VERIFY(fixture.events);
        QTRY_VERIFY(item("message-0"));
        QTRY_VERIFY(item("chatResult-0-0"));
        QTRY_VERIFY(item("chatResult-0-0")->property("available").toBool());
        QTRY_VERIFY(item("chatResult-0-4")->property("available").toBool());
        QTRY_VERIFY(!item("chatResult-0-5")->property("available").toBool());
        QTRY_VERIFY(item("chatResult-0-6")->property("available").toBool());
        QCOMPARE(item("chatResult-0-1")->property("kind").toString(), "pdf");
        QCOMPARE(item("chatResult-0-6")->property("kind").toString(), "image");
        QTRY_VERIFY(findCaption(item("chatResult-0-6"), label("chatImageMissing")));
        QVERIFY(item("chatResultDownload-0-6")->isVisible());
        QCOMPARE(item("chatResult-0-2")->property("kind").toString(), "xlsx");
        QCOMPARE(item("chatResult-0-3")->property("kind").toString(), "zip");
        QVERIFY(findCaption(item("chatResult-0-5"), "Файл больше недоступен"));
        int ignored = 0;
        QVERIFY(findText(item("message-0"), "Удалённый", ignored));

        // Дубликат ссылки не создаёт вторую карточку; карточка открывает
        // полный текст и копирует всё содержимое одной кнопкой.
        QGuiApplication::clipboard()->clear();
        click("chatResultCopyContent-0-0");
        QTRY_COMPARE(QGuiApplication::clipboard()->text(), mdContent);
        click("chatResultOpen-0-0");
        QTRY_VERIFY(item("chatResultPreview-0-0"));
        QCOMPARE(item("chatResultPreview-0-0")->property("text").toString(), mdContent);
        click("chatResultCopyPath-0-0");
        QTRY_COMPARE(QGuiApplication::clipboard()->text(), QString::fromUtf8(mdPath));
        snapshot("result-preview", "conversation");

        // Ссылка в тексте ответа ведёт к той же карточке.
        click("chatResultOpen-0-0");
        QTRY_VERIFY(!item("chatResultPreview-0-0"));
        QMetaObject::invokeMethod(item("thread"), "positionViewAtBeginning");
        QTest::qWait(200);
        clickLink("prompt-qt-chat.md");
        QTRY_VERIFY(item("chatResultPreview-0-0"));
        QCOMPARE(item("chatResultPreview-0-0")->property("text").toString(), mdContent);

        // PDF скачивается через диалог выбора места на устройстве.
        click("chatResultDownload-0-1");
        auto *cardsRoot = item("chatResults-0");
        QVERIFY(cardsRoot);
        auto *dialog = cardsRoot->property("picker").value<QObject *>();
        QVERIFY(dialog);
        QTRY_VERIFY(dialog->property("visible").toBool());
        verifyMediaSave(dialog, "отчёт.pdf", pdfBytes);
        QTRY_VERIFY(findCaption(item("chatResult-0-1"), "Файл сохранён"));

        // Без Markdown карточки и доступ к файлам остаются.
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        auto prefs = profile->property("prefs").toMap();
        prefs["markdown"] = false;
        QVERIFY(profile->setProperty("prefs", prefs));
        QTRY_VERIFY(item("chatResult-0-0") && item("chatResult-0-0")->property("available").toBool());
        click("chatResultCopyPath-0-0");
        QTRY_COMPARE(QGuiApplication::clipboard()->text(), QString::fromUtf8(mdPath));
        prefs = profile->property("prefs").toMap();
        prefs["markdown"] = true;
        QVERIFY(profile->setProperty("prefs", prefs));
        snapshot("result-cards-dark", "conversation");
        prefs = profile->property("prefs").toMap();
        prefs["theme"] = 1;
        QVERIFY(profile->setProperty("prefs", prefs));
        snapshot("result-cards-light", "conversation");

        // Повторное чтение истории восстанавливает карточки из сообщения.
        historyRevision = 2;
        fixture.events->write("event: chat-store\ndata: {\"id\":\"release\","
                              "\"revision\":2,\"history\":true}\n\n");
        QTRY_VERIFY(item("chatResult-0-0") && item("chatResult-0-0")->property("available").toBool());
        QTRY_VERIFY(item("chatResult-0-4")->property("available").toBool());
        fixture.respond("/api/documents/file", R"({"error":"file_too_large"})",
                        "application/json", "413 Payload Too Large");
        QVERIFY(QMetaObject::invokeMethod(item("thread"), "positionViewAtEnd"));
        QTRY_VERIFY(itemBounds("thread").contains(itemBounds("chatResultOpen-0-4").center()));
        click("chatResultOpen-0-4");
        QTRY_VERIFY(findCaption(item("chatResult-0-4"), label("chatResultTooLarge")));
        QVERIFY(!item("chatResult-0-4")->property("contentLoading").toBool());
        window->resize(390, 1080);
        QTRY_VERIFY(item("chatResult-0-0")->isVisible());
        snapshot("result-cards-narrow", "conversation");
    }

    /**
     * Все сценарии начинаются с одного и того же переключения скорости.
     * Для каждого открываем новое окно, чтобы квитанции не влияли на соседний сценарий.
     */
    void responseWhileSaving_data() {
        QTest::addColumn<QString>("choice");
        QTest::newRow("model") << QString("model");
        QTest::newRow("speedRejected") << QString("speedRejected");
        QTest::newRow("modelRejected") << QString("modelRejected");
        QTest::newRow("send") << QString("send");
        QTest::newRow("enter") << QString("enter");
    }

    /**
     * Удерживаем ответ именно на проверку скорости. Выбор модели, Enter и
     * кнопка отправки должны сработать до ответа, запись — только после него.
     */
    void responseWhileSaving() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        QFETCH(QString, choice);
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;
        fixture.respond("/api/browser/server", R"({"target":"server","tabs":[]})");
        fixture.respond("/api/providers", R"({"providers":[{
            "id":"custom","available":true,"chatSpeed":{"modes":["standard","fast"]},
            "modes":[{"id":"read","label":"read"}],
            "models":[{"id":"Model","chatSpeedModes":["standard","fast"],
                       "efforts":["low","high"],"defaultEffort":"high"},
                      {"id":"Second","chatSpeedModes":["standard","fast"],
                       "efforts":["low"],"defaultEffort":"high"}]}]})");
        fixture.respond("/api/chat/workdir/preview",
            R"({"revision":6,"transfer":"resume","workspaceKey":"sandbox"})");
        auto chat = QJsonDocument::fromJson(R"({"id":"release","title":"Проверка скорости",
            "model":"Model","modelRef":{"provider":"custom","model":"Model"},"messages":[],
            "mode":"read","speed":"standard","revision":5})").object();
        QList<QJsonObject> patches;
        QList<QJsonObject> posts;
        fixture.extra = [&](const QByteArray &path, const QByteArray &request) {
            if (path != ConnectionFixture::history) {
                return acceptChatTurn(path, request, posts);
            }
            if (request.startsWith("PATCH ")) {
                const auto body = request.mid(request.indexOf("\r\n\r\n") + 4);
                patches.append(QJsonDocument::fromJson(body).object());
                const auto options = patches.last().value("patch").toObject();
                for (auto entry = options.begin(); entry != options.end(); ++entry) {
                    chat[entry.key()] = entry.value();
                }
                chat["revision"] = chat["revision"].toInt() + 1;
                return QJsonDocument(QJsonObject{{"head", chat}}).toJson();
            }
            return QJsonDocument(QJsonObject{
                {"serverHistoryProtocol", 1},
                {"chat", chat},
                {"window", QJsonObject{{"offset", 0}, {"total", 0}, {"end", 0}}}
            }).toJson();
        };

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window);
        auto *input = item("input");
        QVERIFY(input);
        input->setProperty("text", "Проверка сообщения");
        QTRY_VERIFY(item("send")->isEnabled());
        QTRY_COMPARE(item("tuning")->property("effortName").toString(), "Высокое");
        if (choice == "model") {
            snapshot("default-effort", "composer");
        }
        click("tuning");
        QTRY_VERIFY(item("effort-default")->property("selected").toBool());
        fixture.holdPath = "/api/providers";
        click("speed-fast");
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(fixture.held.first().second.startsWith("GET /api/providers?wait=1&chatProvider=custom "));
        QVERIFY(item("options")->isEnabled());
        QVERIFY(item("send")->isEnabled());
        QVERIFY(!input->property("readOnly").toBool());

        const bool send = choice == "send" || choice == "enter";
        if (!send) {
            click("options");
            click("pickModel-custom/Second");
            QVERIFY(!item("options")->isEnabled());
        } else {
            if (choice == "enter") {
                click("closeResponse");
                input->forceActiveFocus();
                QTest::keyClick(window, Qt::Key_Return);
            } else {
                click("send");
            }
            QCOMPARE(item("send")->property("symbol").toString(), "clock");
            QVERIFY(!item("send")->isEnabled());
            input->forceActiveFocus();
            QTest::keyClick(window, Qt::Key_Return);
        }
        QVERIFY(posts.isEmpty() && patches.isEmpty());

        // При отказе в смене скорости закрываем форму с устаревшим выбором.
        // Если скорость уже сохранена, разрешаем повторить выбор другой модели.
        if (choice == "speedRejected" || choice == "modelRejected") {
            const bool saved = choice == "modelRejected";
            if (saved) {
                QCOMPARE(fixture.release(), 1);
                QTRY_COMPARE(fixture.held.size(), 1);
            }
            fixture.holdPath.clear();
            fixture.respond("/api/providers", R"({"providers":[]})");
            QCOMPARE(fixture.release(), 1);
            QTRY_VERIFY(item("options")->isEnabled());
            QCOMPARE(item("options")->property("active").toBool(), saved);
            QCOMPARE(patches.size(), saved ? 1 : 0);
            QCOMPARE(input->property("text").toString(), "Проверка сообщения");
            QVERIFY(posts.isEmpty());
            return;
        }

        fixture.holdPath.clear();
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(!patches.isEmpty());
        QCOMPARE(patches.first()["expectedRevision"].toInt(), 5);
        QCOMPARE(patches.first()["patch"].toObject()["speed"].toString(), "fast");
        QVERIFY(patches.first()["patch"].toObject()["effort"].toString().isEmpty());
        if (!send) {
            QTRY_COMPARE(window->property("selected").toMap()["model"].toString(), "Second");
            QTRY_COMPARE(item("tuning")->property("effortName").toString(), "По умолч.");
            QCOMPARE(patches.size(), 2);
            QCOMPARE(patches.last()["expectedRevision"].toInt(), 6);
            QCOMPARE(patches.last()["patch"].toObject()["speed"].toString(), "fast");
            QCOMPARE(input->property("text").toString(), "Проверка сообщения");
            QVERIFY(posts.isEmpty());
        } else {
            QTRY_VERIFY(input->property("text").toString().isEmpty());
            QCOMPARE(item("send")->property("symbol").toString(), "up");
            QCOMPARE(patches.size(), 1);
            QCOMPARE(posts.size(), 1);
            QCOMPARE(posts.first()["message"].toString(), "Проверка сообщения");
            QCOMPARE(posts.first()["chatKey"].toString(), "release");
        }
    }

    /**
     * Студия выбирает исполнителя с поддержкой аудиозапроса, даже если
     * у другого выше приоритет. Запрос остаётся в локальном поле редактора.
     */
    void soundDraft() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        QList<QJsonObject> created;
        ConnectionFixture fixture;
        serveNewChats(fixture, created);
        fixture.respond("/api/plugins", R"({"plugins":[{"id":"sound","enabled":true,
            "system":true,"nav":{"path":"/sound","group":"tools","order":45}}]})");
        fixture.respond("/api/providers", R"({"providers":[
            {"id":"custom","available":true,"models":[{"id":"Model"}]},
            {"id":"codex","available":true,"capabilities":{"soundDraft":true},
             "models":[{"id":"gpt-test","name":"GPT Test"}]}]})");
        fixture.respond("/api/sound", R"({"takes":[]})");
        fixture.respond("/api/sound/voices", R"({"profiles":[],"preferred":"qwen-token"})");

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1380);
        QVERIFY(window);
        QTRY_VERIFY(item("input"));
        item("input")->setProperty("text", "Продолжить текущий разговор");
        click("rail-tools");
        click("entry-sound");
        click("sound-tab-effect");
        QTRY_VERIFY(item("sound-text"));
        const QString request = "Тихий щелчок закрывающейся защёлки";
        item("sound-text")->setProperty("text", request);
        click("sound-tab-music");
        QTRY_VERIFY(item("sound-text")->property("text").toString().isEmpty());
        item("sound-text")->setProperty("text", "Спокойный оригинальный фон без вокала");
        click("sound-tab-effect");
        QTRY_COMPARE(item("sound-text")->property("text").toString(), request);
        QTRY_VERIFY(item("sound-create")->isEnabled());
        snapshot("sound-effect", "sound-page");
        click("sound-create");
        QTRY_COMPARE(created.size(), 1);
        const auto chat = created.first();
        QCOMPARE(chat["modelRef"].toObject()["provider"].toString(), "codex");
        QCOMPARE(chat["modelRef"].toObject()["model"].toString(), "gpt-test");
        QVERIFY(!QJsonDocument(chat).toJson().contains(request.toUtf8()));
        QTRY_COMPARE(window->property("chatId").toString(), chat.value("id").toString());
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("input") && item("input")->property("text").toString().contains(request));
        const auto draft = item("input")->property("text").toString();
        QVERIFY(!draft.contains("вокала"));
        QVERIFY(!draft.contains("текущий разговор"));
        QVERIFY(!item("message-0"));
        snapshot("sound-draft");
    }

    /**
     * Переносим звук ответа через настоящий читатель чата и возвращаем готовый
     * WAV через независимый плеер. Окно не отправляет файл до подтверждения.
     */
    void soundImport() {
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }

        TestPlayer external;
        QQmlApplicationEngine engine;
        openServer(engine, port, 1250, true);
        QVERIFY(window);
        click("chatResultPlay-0-0");
        QTRY_VERIFY(item("chatAudioStudio") && item("chatAudioStudio")->isVisible());
        const auto first = item("chatMedia")->property("file").toUrl().toLocalFile();
        QFile source(first);
        QVERIFY(source.open(QFile::ReadOnly));
        const auto bytes = source.readAll();
        source.close();
        click("chatAudioStudio");
        QTRY_VERIFY(item("sound-import-confirm") && item("sound-import-confirm")->isVisible());
        QTRY_VERIFY(item("sound-list"));
        QCOMPARE(item("sound-list")->property("count").toInt(), 0);
        snapshot("sound-import", "sound-import-sheet");
        click("sound-import-confirm");
        QTRY_COMPARE(item("sound-list")->property("count").toInt(), 1);
        auto *page = item("sound-page");
        QVERIFY(page);
        auto *player = page->property("player").value<QObject *>();
        QVERIFY(player);
        click("sound-play-0");
        QTRY_VERIFY(!player->property("file").toString().isEmpty());
        if (window->property("multimedia").toBool()) {
            QTRY_VERIFY(player->property("playing").toBool());
            click("sound-play-0");
            QTRY_VERIFY(!player->property("playing").toBool());
            click("sound-wave-0");
            QTRY_VERIFY(player->property("fraction").toDouble() >= 0.4);
            QTRY_VERIFY(player->property("playing").toBool());
        } else {
            QTRY_VERIFY(external.url.isLocalFile() && external.url.toLocalFile() != first);
        }
        click("sound-download");
        auto *dialog = page->property("dialog").value<QObject *>();
        QVERIFY(dialog);
        QTRY_VERIFY(dialog->property("visible").toBool());
        const auto name = dialog->property("selectedFile").toUrl().fileName();
        QVERIFY(name.startsWith("grigdesk-") && name.endsWith(".wav"));
        verifyMediaSave(dialog, name, bytes);
    }

    /**
     * Закрепление карточки занимает сессию одновременно с обновлением моделей.
     * Клик должен пережить оба ответа, без повторного создания и потери ошибки записи.
     */
    void newChatWhileBusy() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        QList<QJsonObject> created;
        ConnectionFixture fixture;
        serveNewChats(fixture, created);
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window);
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        QTRY_VERIFY(fixture.events && !catalog->property("fetching").toBool());
        fixture.holdPath = "/api/providers";
        fixture.events->write("event: providers-update\ndata: {}\n\n");
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(item("newChat")->isEnabled());

        fixture.holdPath = ConnectionFixture::history;
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, itemBounds("card-0").center().toPoint());
        click("chat-menu-pin");
        QTRY_COMPARE(fixture.held.size(), 2);
        // click() ждёт доступности кнопки. Здесь важен именно первый клик во время записи.
        const auto plus = itemBounds("newChat").center().toPoint();
        QVERIFY(item("newChat")->isEnabled());
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, plus);
        QCOMPARE(item("newChat")->property("symbol").toString(), "clock");
        QVERIFY(!item("newChat")->isEnabled());
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, plus);
        QTest::keyClick(window, Qt::Key_N, Qt::ControlModifier);
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(!catalog->property("fetching").toBool());
        QVERIFY(created.isEmpty());

        fixture.respond(ConnectionFixture::history, "{}", "application/json", "403 Forbidden");
        fixture.holdPath = "/api/providers";
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(fixture.held.first().second.startsWith("GET /api/providers?wait=1&chatProvider=custom "));
        QCOMPARE(item("newChat")->property("symbol").toString(), "plus");
        QVERIFY(item("newChat")->isEnabled() && item("input")->isVisible());
        QVERIFY(item("input")->setProperty("text", "Пишу до проверки"));
        const auto failure = window->property("failure").toString();
        QVERIFY(!failure.isEmpty());
        QTest::keyClick(window, Qt::Key_N, Qt::ControlModifier);
        fixture.holdPath.clear();
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(created.size(), 1);
        QTRY_COMPARE(window->property("chatId").toString(), created.first().value("id").toString());
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(window->property("failure").toString(), failure);
        QCOMPARE(item("input")->property("text").toString(), "Пишу до проверки");
        QVERIFY(item("newChat")->isEnabled());
        QCOMPARE(item("newChat")->property("symbol").toString(), "plus");
        QCOMPARE(created.size(), 1);
    }

    /**
     * В одном обработчике ответа отправка уточнения сменяется ожиданием квитанции.
     * Команда с клавиатуры не должна попасть в этот промежуток или сменить проект.
     */
    void newChatAfterClarification() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }

        QList<QJsonObject> created;
        ConnectionFixture fixture;
        serveNewChats(fixture, created);
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window && item("sidebar"));
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *session = desk->property("session").value<QObject *>();
        QVERIFY(session);
        const auto before = window->property("chatId");
        click("railAvatar-atlas");
        const QVariantMap action{{"kind", "clarify"}, {"chatId", before}};
        QVERIFY(session->setProperty("action", action));
        QVERIFY(session->property("busy").toBool());

        QTest::keyClick(window, Qt::Key_N, Qt::ControlModifier);
        QTRY_COMPARE(item("newChat")->property("symbol").toString(), "clock");
        QCOMPARE(item("newChat")->property("description").toString(), label("chatCreationQueued"));
        click("allProjects");
        QTest::keyClick(window, Qt::Key_N, Qt::ControlModifier);

        QVERIFY(session->setProperty("action", QVariant{}));
        QVERIFY(!session->property("busy").toBool());
        const QVariantMap note{{"pending", action}};
        QVERIFY(session->setProperty("notes", QVariantList{note}));
        QVERIFY(session->property("checkingNote").toBool());
        QCoreApplication::processEvents();
        QCOMPARE(window->property("chatId"), before);
        QVERIFY(!item("newChat")->isEnabled());
        QVERIFY(created.isEmpty());
        QVERIFY(session->setProperty("notes", QVariantList{}));
        QTRY_COMPARE(created.size(), 1);
        QTRY_VERIFY(window->property("chatId") != before);
        QTRY_VERIFY(window->property("ready").toBool());
        const auto workdir = window->property("selected").toMap().value("workdir").toMap();
        QCOMPARE(workdir.value("projectId").toString(), "atlas");
    }

    /**
     * При пустом каталоге сразу открывается поле ввода. Обрыв снимает и создание,
     * и отправку. Поздний ответ каталога не открывает чат на новом подключении.
     */
    void newChatDisconnected() {
        QQmlApplicationEngine engine;
        open(engine);
        QVERIFY(window && item("sidebar"));
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(desk && catalog);
        QVERIFY(QMetaObject::invokeMethod(desk, "backToList"));
        QTRY_VERIFY(item("emptyNewChat")->isVisible());
        const auto models = catalog->property("models");
        QVERIFY(catalog->setProperty("models", QVariantList{}));
        QVERIFY(catalog->setProperty("fetching", true));
        click("emptyNewChat");
        QVERIFY(item("newChat")->isEnabled() && !item("emptyNewChat")->isVisible());
        QVERIFY(item("input")->isVisible() && item("input")->isEnabled());
        QVERIFY(item("input")->setProperty("text", "Сохранить при обрыве"));
        click("send");
        QVERIFY(item("composer")->property("queued").toBool());

        QVERIFY(desk->setProperty("connected", false));
        QVERIFY(!item("composer")->property("queued").toBool());
        QCOMPARE(item("newChat")->property("symbol").toString(), "plus");
        QVERIFY(!item("newChat")->isEnabled());
        QCOMPARE(item("emptyNewChat")->property("text").toString(), label("offlineState"));
        QVERIFY(desk->setProperty("connected", true));
        QVERIFY(catalog->setProperty("models", models));
        QVERIFY(catalog->setProperty("fetching", false));
        QCoreApplication::processEvents();
        QVERIFY(item("newChat")->isEnabled() && item("emptyNewChat")->isEnabled());
        QVERIFY(window->property("chatId").toString().isEmpty());
        click("emptyNewChat");
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(item("input")->property("text").toString(), "Сохранить при обрыве");
        QCOMPARE(item("thread")->property("count").toInt(), 0);
    }

    /**
     * С предпочтением запрашиваем конкретного исполнителя. Без предпочтения
     * сервер отдаёт первую подходящую карточку по порядку регистрации.
     */
    void newChatEarlyModel_data() {
        QTest::addColumn<QString>("model");
        QTest::addColumn<QByteArray>("path");
        QTest::newRow("preferred") << QString("custom/Model") << QByteArray("chatProvider=custom");
        QTest::newRow("automatic") << QString() << QByteArray("chatStart=1");
    }

    /**
     * Ответ общего каталога остаётся у сервера до открытия разговора.
     * Проверяем адресный выбор и первый вход без чатов и предпочтений.
     */
    void newChatEarlyModel() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        QFETCH(QString, model);
        QFETCH(QByteArray, path);
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QString(R"({"preferred":"%1"})").arg(model));
        prefs.sync();
        QList<QJsonObject> created;
        ConnectionFixture fixture;
        serveNewChats(fixture, created);
        fixture.respond("/api/providers", R"({"providers":[{
            "id":"custom","available":true,"modes":[{"id":"read","label":"read"}],
            "models":[{"id":"Model","efforts":["low","high"]}]}]})");
        fixture.holdPath = "/api/providers";
        QQmlApplicationEngine engine;
        if (model.isEmpty()) {
            fixture.respond("/api/chat/store/list", R"({
                "listProtocol":2,"historyWindowProtocol":1,"serverHistoryProtocol":1,
                "turnProtocol":1,"workdirProtocol":1,"sessions":[],"archived":[],
                "page":{"hasMore":false},"summary":{"active":0}})");
            openServerWindow(engine, fixture.port, 1370);
        } else {
            openServer(engine, fixture.port, 1370);
        }
        QVERIFY(window);
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(fixture.held.first().second.startsWith("GET /api/providers?wait=1 "));
        if (model.isEmpty()) {
            window->resize(1370, 820);
            QTRY_VERIFY(item("emptyNewChat")->isVisible());
            click("emptyNewChat");
        } else {
            QVERIFY(item("input")->setProperty("text", "Текст старого чата"));
            click("newChat");
        }
        QVERIFY(item("input")->isVisible() && item("input")->isEnabled());
        QVERIFY(item("input")->property("text").toString().isEmpty());
        QVERIFY(item("newChat")->isEnabled());
        QTRY_VERIFY(item("input")->hasActiveFocus());
        QVERIFY(item("input")->setProperty("text", "Черновик нового чата"));
        QTRY_COMPARE(fixture.held.size(), 2);
        QVERIFY(fixture.held.last().second.startsWith("GET /api/providers?wait=1&" + path + " "));
        if (model.isEmpty()) {
            snapshot("empty-chat-draft");
            click("send");
            QVERIFY(item("composer")->property("queued").toBool());
            snapshot("empty-chat-queued");
            click("send");
            QVERIFY(!item("composer")->property("queued").toBool());
        }
        QVERIFY(created.isEmpty());
        fixture.holdPath.clear();
        fixture.held.swapItemsAt(0, 1);
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(created.size(), 1);
        QTRY_VERIFY(window->property("ready").toBool());
        QVERIFY(catalog->property("fetching").toBool());
        QTRY_VERIFY(item("permissions")->isVisible() && item("permissions")->isEnabled());
        QTRY_VERIFY(item("tuning")->isVisible() && item("tuning")->isEnabled());
        QCOMPARE(item("tuning")->property("effortName").toString(), "По умолч.");
        QCOMPARE(item("input")->property("text").toString(), "Черновик нового чата");
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(!catalog->property("fetching").toBool());
        QCOMPARE(created.size(), 1);
        if (!model.isEmpty()) {
            clickCardById("release");
            QTRY_COMPARE(item("input")->property("text").toString(), "Текст старого чата");
        }
    }

    /**
     * Проверка модели идёт на своём канале. Переход в другой разговор
     * сразу разрешает писать в нём и отменяет отправку из нового черновика.
     */
    void newChatBackground() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        QList<QJsonObject> created;
        ConnectionFixture fixture;
        serveNewChats(fixture, created);
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window);
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        QTRY_VERIFY(!catalog->property("fetching").toBool());
        fixture.holdPath = "/api/providers";
        click("newChat");
        QTRY_COMPARE(fixture.held.size(), 1);
        QVERIFY(item("input")->setProperty("text", "Не отправлять после перехода"));
        click("send");
        QVERIFY(item("composer")->property("queued").toBool());
        clickCardById("release");
        QTRY_VERIFY(window->property("ready").toBool());
        QVERIFY(!item("composer")->property("queued").toBool());
        QVERIFY(item("input")->setProperty("text", "Другое сообщение"));
        QVERIFY(item("send")->isEnabled());
        fixture.holdPath.clear();
        QCOMPARE(fixture.release(), 1);
        QTRY_COMPARE(created.size(), 1);
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk);
        QTRY_VERIFY(!desk->property("startingChat").toBool());
        QCOMPARE(window->property("chatId").toString(), "release");
        QCOMPARE(item("input")->property("text").toString(), "Другое сообщение");
    }

    /**
     * Предыдущий чат ещё сохраняет параметры, а новый ждёт первую историю.
     * Отправку принимаем сразу, но отменяем при несовпадении прав в ответе.
     */
    void newChatOpening() {
        if (!ConnectionFixture::isolated()) {
            QSKIP("Нужен изолированный профиль CTest");
        }
        QList<QJsonObject> created;
        ConnectionFixture fixture;
        serveNewChats(fixture, created);
        const auto serve = fixture.extra;
        fixture.extra = [serve, &fixture](const QByteArray &path, const QByteArray &request) {
            if (request.startsWith("PATCH ")) {
                fixture.holdPath = path;
            }
            return serve(path, request);
        };
        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window && item("sidebar"));
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *session = desk->property("session").value<QObject *>();
        QVERIFY(session);
        const QVariantMap action{{"kind", "options"}, {"chatId", window->property("chatId")}};
        QVERIFY(session->setProperty("action", action));
        click("newChat");
        QVERIFY(item("input")->isVisible() && item("input")->isEnabled());
        QTRY_COMPARE(fixture.held.size(), 1);
        QCOMPARE(created.size(), 1);
        QVERIFY(!window->property("ready").toBool());
        QVERIFY(item("input")->setProperty("text", "Проверить права"));
        click("send");
        QVERIFY(item("composer")->property("queued").toBool());
        created.last()["mode"] = "changed";
        fixture.holdPath.clear();
        QCOMPARE(fixture.release(), 1);
        QTRY_VERIFY(window->property("ready").toBool());
        QVERIFY(item("composer")->property("queued").toBool());
        QVERIFY(session->setProperty("action", QVariant{}));
        QTRY_VERIFY(!item("composer")->property("queued").toBool());
        QCOMPARE(window->property("failure").toString(), label("chatSendChanged"));
        QCOMPARE(item("input")->property("text").toString(), "Проверить права");
        QCOMPARE(item("thread")->property("count").toInt(), 0);
    }

    /**
     * Пустой ответ отменяет отправку, сохраняя текст и файлы.
     * Повтор после восстановления возвращает только черновик, без отправки.
     */
    void newChatDraftRetry() {
        QQmlApplicationEngine engine;
        open(engine);
        QVERIFY(window && item("sidebar"));
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(desk && catalog);
        auto *drafts = desk->property("drafts").value<QObject *>();
        QVERIFY(drafts);
        QVERIFY(catalog->setProperty("models", QVariantList{}));
        QVERIFY(catalog->setProperty("fetching", true));
        click("newChat");
        const auto temporary = desk->property("draftId");
        QVERIFY(item("input")->setProperty("text", "Проверь вложение"));
        const QStringList files{"file:///example.txt"};
        QVERIFY(QMetaObject::invokeMethod(drafts, "attach",
            Q_ARG(QVariant, temporary), Q_ARG(QVariant, files)));
        QTRY_VERIFY(item("attachmentFile"));
        click("send");
        QVERIFY(item("composer")->property("queued").toBool());
        QVERIFY(catalog->setProperty("fetching", false));
        QTRY_VERIFY(item("retryNewChat")->isVisible());
        QVERIFY(!item("composer")->property("queued").toBool());
        QVERIFY(item("input")->isEnabled());
        click("retryNewChat");
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(item("thread")->property("count").toInt(), 0);
        QCOMPARE(item("input")->property("text").toString(), "Проверь вложение");
        QTRY_VERIFY(item("attachmentFile") && item("attachmentFile")->isVisible());
        QVERIFY(window->property("failure").toString().isEmpty());

        // Если проверка уже закончилась до клика на пустом экране,
        // можно начать писать и запустить проверку повторно.
        QVERIFY(QMetaObject::invokeMethod(desk, "backToList"));
        QVERIFY(catalog->setProperty("models", QVariantList{}));
        click("emptyNewChat");
        QTRY_VERIFY(item("retryNewChat")->isVisible());
        QVERIFY(item("input")->isVisible() && item("input")->isEnabled());
        QVERIFY(item("input")->setProperty("text", "Вторая попытка"));
        click("retryNewChat");
        QTRY_VERIFY(window->property("ready").toBool());
        QCOMPARE(item("input")->property("text").toString(), "Вторая попытка");
    }

    /**
     * Сервер задерживает подтверждение дольше таймера сверки. Раннее событие
     * и ответ должны дать одну строку и одно изменение счётчика.
     */
    void createChatServer() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
                || qEnvironmentVariable("GRIGDESK_QT_TEST_SCENARIO") != "createChat") {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }

        QQmlApplicationEngine engine;
        openServer(engine, port, 1370);
        QCOMPARE(cardId(0), "qt-keep");
        auto *catalog = window->property("catalog").value<QObject *>();
        QVERIFY(catalog);
        QTRY_VERIFY(!catalog->property("fetching").toBool());
        click("newChat");
        click("options");
        QTRY_VERIFY(item("modelSearch") && item("modelSearch")->isVisible());
        QVERIFY(item("modelSearch")->setProperty("text", "other"));
        QTRY_VERIFY(item("pickModel-other/test-model"));
        QVERIFY(!window->property("ready").toBool());
        QTRY_VERIFY(window->property("chatId").toString() != "qt-keep");
        QTRY_VERIFY(window->property("ready").toBool());
        QVERIFY(item("modelSearch") && item("modelSearch")->isVisible());
        QCOMPARE(item("modelSearch")->property("text").toString(), "other");
        click("closeModels");
        QTRY_COMPARE(item("list")->property("count").toInt(), 2);
        QTRY_COMPARE(cardId(0), window->property("chatId").toString());
        QTRY_COMPARE(cardId(1), "qt-keep");
        QTRY_VERIFY(item("active")->property("text").toString().endsWith("  2"));
        QTest::qWait(750);
        QCOMPARE(item("list")->property("count").toInt(), 2);
    }

    /**
     * Сервер удерживает ответ на создание, пока окно выбирает другого исполнителя.
     * Совпадающее имя модели не даёт перенести права и отправку предыдущего адресата.
     */
    void newChatOptionsServer() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        const auto scenario = qEnvironmentVariable("GRIGDESK_QT_TEST_SCENARIO");
        const bool conflict = scenario == "draftConflict";
        const bool background = conflict || scenario == "draftBackground";
        if (!port || !ConnectionFixture::isolated() || (!background && scenario != "draftOptions")) {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }

        QQmlApplicationEngine engine;
        openServer(engine, port, 1370);
        QVERIFY(window && item("sidebar"));
        auto *catalog = window->property("catalog").value<QObject *>();
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(catalog && desk);
        auto *start = desk->property("start").value<QObject *>();
        QVERIFY(start);
        QTRY_VERIFY(!catalog->property("fetching").toBool());
        click("newChat");
        QTRY_VERIFY(start->property("creating").toBool());
        for (const auto &name : {"options", "tuning", "permissions"}) {
            QVERIFY2(item(name) && item(name)->isVisible() && item(name)->isEnabled(), name);
        }
        QVERIFY(item("chat-project") && item("chat-project")->isVisible());
        QVERIFY(!item("chat-project")->isEnabled());
        QVERIFY(item("actions") && item("actions")->isVisible());
        QTRY_VERIFY(item("chatWelcome") && item("chatWelcome")->isVisible());
        QTRY_COMPARE(item("chatWelcome")->property("emptyText").toString(), label("noMessages"));
        QVERIFY(item("context") && item("context")->isVisible());
        QCOMPARE(item("options")->property("provider").toString(), "test-provider");
        QVERIFY(item("input")->setProperty("text", "Проверь выбор исполнителя"));
        snapshot("draft-warm", "composer");
        click("send");
        QVERIFY(item("composer")->property("queued").toBool());
        click("permissions");
        click("chatMode-default");
        click("confirmAccess");
        QVERIFY(!item("composer")->property("queued").toBool());
        QCOMPARE(start->property("options").value<QJSValue>().property("mode").toString(), "default");

        click("options");
        click("modelGroup-all");
        QTRY_VERIFY(item("pickModel-test-provider/test-model"));
        QTRY_VERIFY(item("pickModel-other/test-model"));
        snapshot("draft-providers", "chatControls");
        click("pickModel-other/test-model");
        QTRY_COMPARE(item("options")->property("provider").toString(), "other");
        click("tuning");
        click("effort-high");
        click("closeResponse");
        QCOMPARE(item("tuning")->property("shownEffort").toString(), "high");
        click("send");
        QVERIFY(item("composer")->property("queued").toBool());
        QVERIFY(start->property("creating").toBool());

        if (background) {
            auto *drafts = desk->property("drafts").value<QObject *>();
            QVERIFY(drafts);
            QVERIFY(QMetaObject::invokeMethod(drafts, "attach", Q_ARG(QVariant, desk->property("draftId")),
                Q_ARG(QVariant, QStringList{"file:///draft-fixture.txt"})));
            QTRY_VERIFY(item("attachmentFile"));
            click("send");
            QVERIFY(item("composer")->property("queued").toBool());
            clickCardById("qt-keep");
            QTRY_VERIFY(window->property("ready").toBool());
            QVERIFY(!item("composer")->property("queued").toBool());
            QVERIFY(item("input")->setProperty("text", "Текст соседнего чата"));
        }

        QFile marker(QDir(qEnvironmentVariable("GRIGDESK_QT_TEST_ROOT")).filePath("draft-ready"));
        QVERIFY(marker.open(QIODevice::WriteOnly));
        marker.close();
        if (background) {
            QTRY_VERIFY(!start->property("creating").toBool());
            QTRY_COMPARE(item("list")->property("count").toInt(), 2);
            QCOMPARE(window->property("chatId").toString(), "qt-keep");
            QCOMPARE(item("input")->property("text").toString(), "Текст соседнего чата");
            auto id = cardId(0);
            if (id == "qt-keep") {
                id = cardId(1);
            }
            clickCardById(id);
            QTRY_VERIFY(window->property("ready").toBool());
            if (conflict) {
                QTRY_COMPARE(window->property("failure").toString(), label("chatDraftOptionsUnsaved"));
                QTRY_COMPARE(window->property("selected").toMap().value("mode").toString(), "default");
                QCOMPARE(item("options")->property("provider").toString(), "test-provider");
            } else {
                QTRY_COMPARE(window->property("selected").toMap().value("effort").toString(), "high");
                QCOMPARE(item("options")->property("provider").toString(), "other");
                QCOMPARE(window->property("selected").toMap().value("mode").toString(), "read");
            }
            QCOMPARE(item("input")->property("text").toString(), "Проверь выбор исполнителя");
            QVERIFY(item("attachmentFile") && item("attachmentFile")->isVisible());
            QVERIFY(!item("composer")->property("queued").toBool());
            QCOMPARE(item("thread")->property("count").toInt(), 0);
            return;
        }

        QTRY_VERIFY(!start->property("composing").toBool());
        QTRY_COMPARE(item("thread")->property("count").toInt(), 2);
        QTRY_VERIFY(item("message-1"));
        QTRY_COMPARE(item("message-1")->property("text").toString(), "Выбор подтверждён");
        QCOMPARE(item("options")->property("provider").toString(), "other");
        QCOMPARE(window->property("selected").toMap().value("mode").toString(), "read");
        QCOMPARE(window->property("selected").toMap().value("effort").toString(), "high");
    }

    /**
     * Серверный сценарий сохраняет открытый разговор и меняет только две
     * фоновые карточки. События удаления могут прийти раньше ответа DELETE.
     */
    void chatListServer() {
        const auto port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_CHAT_PORT");
        if (!port || !ConnectionFixture::isolated()
                || qEnvironmentVariable("GRIGDESK_QT_TEST_SCENARIO") != "listActions") {
            QSKIP("Нужна фикстура tests/qt/chat-server.test.mjs");
        }

        QQmlApplicationEngine engine;
        openServer(engine, port, 1370);
        QCOMPARE(cardId(0), "qt-keep");
        QCOMPARE(cardId(1), "qt-one");
        QCOMPARE(cardId(2), "qt-two");
        const auto selectPair = [&]() {
            const auto first = itemBounds("card-1").center().toPoint();
            QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, first);
            click("chat-menu-select");
            click("card-2");
            click("chat-selection-actions");
        };
        selectPair();
        click("chat-menu-read");
        QTRY_VERIFY(!item("card-1")->parentItem()->property("unread").toBool());
        QVERIFY(!item("card-2")->parentItem()->property("unread").toBool());
        selectPair();
        click("chat-menu-delete");
        click("chat-delete-confirm");
        QTRY_COMPARE(item("list")->property("count").toInt(), 1);
        QTRY_VERIFY(!item("chat-selection-count")->isVisible());
        QCOMPARE(cardId(0), "qt-keep");
        QCOMPARE(window->property("chatId").toString(), "qt-keep");
        QVERIFY(window->property("failure").toString().isEmpty());
    }

    /**
     * После открепления первой карточки третья остаётся на месте, но её сосед
     * сверху меняется. Заголовок дня должен перейти к откреплённому чату.
     */
    void chatListUnpin() {
        QVERIFY(ConnectionFixture::isolated());
        ConnectionFixture fixture;
        fixture.install();
        fixture.listen();
        fixture.keepEvents = true;

        const QDateTime noon(QDate::currentDate(), QTime(12, 0));
        const auto today = noon.toMSecsSinceEpoch();
        const auto yesterday = noon.addDays(-1).toMSecsSinceEpoch();
        const auto card = [](const QString &id, const QString &title, qint64 updated, bool pinned = false) {
            return QJsonObject{
                {"id", id},
                {"title", title},
                {"updatedAt", updated},
                {"pinned", pinned}
            };
        };
        auto release = card("release", "Подготовка релиза", today, true);

        fixture.extra = [&](const QByteArray &path, const QByteArray &request) {
            if (path == ConnectionFixture::history && request.startsWith("PATCH ")) {
                release["pinned"] = false;
                return QJsonDocument(QJsonObject{{"head", release}}).toJson();
            }
            if (path != "/api/chat/store/list" || request.contains("working=1")) {
                return QByteArray();
            }

            QJsonArray rows{
                card("notes", "Заметки", 0, true),
                card("plan", "План", today),
                card("report", "Отчёт", yesterday)
            };
            rows.insert(release["pinned"].toBool() ? 0 : 1, release);

            return QJsonDocument(QJsonObject{
                {"listProtocol", 2},
                {"historyWindowProtocol", 1},
                {"serverHistoryProtocol", 1},
                {"sessions", rows},
                {"archived", QJsonArray{}},
                {"page", QJsonObject{}}
            }).toJson();
        };

        QQmlApplicationEngine engine;
        openServer(engine, fixture.port, 1370);
        QVERIFY(window);
        const auto heading = [this](int index) {
            auto *caption = item("group-" + QString::number(index));
            return caption && caption->isVisible() ? caption->property("text").toString() : QString();
        };

        QTRY_COMPARE(cardId(2), "plan");
        QTRY_COMPARE(heading(2), label("today").toUpper());

        const auto point = itemBounds("card-0").center().toPoint();
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, point);
        click("chat-menu-unpin");

        QTRY_COMPARE(cardId(0), "notes");
        QCOMPARE(cardId(1), "release");
        QCOMPARE(cardId(2), "plan");
        QTRY_COMPARE(heading(1), label("today").toUpper());
        QTRY_VERIFY(heading(2).isEmpty());
        QCOMPARE(heading(3), label("yesterday").toUpper());
        snapshot("chat-list-unpin", "sidebar");

        // Новый день наступает без повторного чтения карточек.
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk && desk->setProperty("today", noon.addDays(1)));
        QVERIFY(QMetaObject::invokeMethod(item("list"), "forceLayout"));
        QCOMPARE(heading(0), label("pinned").toUpper());
        QCOMPARE(heading(1), label("yesterday").toUpper());
        QVERIFY(heading(2).isEmpty());
        QCOMPARE(heading(3), label("earlier").toUpper());
    }

    /**
     * Меню одного чата занимает меньше места. Для группы оставляем ширину
     * под счётчик без переноса команды и сохраняем привязку к правому краю кнопки.
     */
    void chatListMenuAppearance() {
        QQmlApplicationEngine engine;
        open(engine);
        QVERIFY(window);
        activate(window);
        auto *profile = window->property("profile").value<QObject *>();
        QVERIFY(profile);
        const auto initial = profile->property("prefs").toMap();
        auto prefs = initial;
        prefs["density"] = 0;
        prefs["rounding"] = 1;
        prefs["tint"] = 1;
        QVERIFY(profile->setProperty("prefs", prefs));
        QTRY_VERIFY(!itemBounds("card-2").isEmpty());
        const auto point = itemBounds("card-2").center().toPoint();
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, point);
        QTRY_VERIFY(!itemBounds("chat-menu-unread").isEmpty());
        QTRY_COMPARE(item("chat-menu-unread")->height(), item("chat-menu-pin")->height());
        const auto compact = itemBounds("chatListMenu");
        QVERIFY(!compact.isEmpty());
        QVERIFY(compact.width() <= 240 && compact.height() <= 200);
        snapshot("chat-menu-compact", "chatListMenu");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(itemBounds("chatListMenu").isEmpty());

        prefs = initial;
        prefs["theme"] = 1;
        prefs["tint"] = 1;
        prefs["scale"] = 125;
        QVERIFY(profile->setProperty("prefs", prefs));
        QTRY_COMPARE(window->property("zoom").toDouble(), 1.25);
        QTRY_VERIFY(!itemBounds("card-0").isEmpty());

        const auto pinned = itemBounds("card-0").center().toPoint();
        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, pinned);
        QTRY_VERIFY(!itemBounds("chat-menu-unpin").isEmpty());
        QCOMPARE(item("chat-menu-detail")->property("text").toString(), "Atlas · GPT-5.3");
        auto *select = item("chat-menu-select");
        QTest::mouseMove(window, itemBounds("chat-menu-select").center().toPoint());
        QTRY_VERIFY(select->property("hovered").toBool());
        snapshot("chat-menu-light", "chatListMenu");
        click("chat-menu-select");
        click("card-1");
        click("card-2");
        click("chat-selection-actions");

        QTRY_COMPARE(item("chat-menu-title")->property("text").toString(), "Выбрано 3");
        QVERIFY(!item("chat-menu-select")->isVisible());
        QVERIFY(item("chat-menu-pin-hint")->isVisible());
        QCOMPARE(item("chat-menu-pin-hint")->property("text").toString(), "2");
        QCOMPARE(item("chat-menu-unpin-hint")->property("text").toString(), "1");
        QCOMPARE(item("chat-menu-read-hint")->property("text").toString(), "1");
        QCOMPARE(item("chat-menu-unread-hint")->property("text").toString(), "2");
        QTRY_COMPARE(item("chat-menu-unread")->height(), item("chat-menu-pin")->height());
        const auto edge = itemBounds("chat-selection-actions").right();
        QTRY_VERIFY(qAbs(itemBounds("chatListMenu").right() - edge) <= 1);
        QVERIFY(window->contentItem()->boundingRect().contains(itemBounds("chatListMenu")));
        snapshot("chat-group-light", "chatListMenu");
        QTest::mouseMove(window, itemBounds("chat-menu-delete").center().toPoint());
        QTRY_VERIFY(item("chat-menu-delete")->property("hovered").toBool());
        snapshot("chat-delete-hover", "chatListMenu");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(itemBounds("chatListMenu").isEmpty());
        click("chat-selection-cancel");
        QVERIFY(profile->setProperty("prefs", initial));
    }

    /**
     * Работаем с демо в конце набора. Правый клик и выбор нескольких чатов
     * не должны открывать их или сбрасывать отметку непрочитанного ответа.
     */
    void chatListActions() {
        QQmlApplicationEngine engine;
        open(engine);
        QVERIFY(window);
        activate(window);
        const auto opened = window->property("chatId");
        const auto context = [&](int index) {
            const auto card = "card-" + QString::number(index);
            QTRY_VERIFY(!itemBounds(card).isEmpty());
            QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, itemBounds(card).center().toPoint());
            QTRY_VERIFY(!itemBounds("chat-menu-delete").isEmpty());
        };
        const auto selected = [&]() {
            return item("chat-selection-count")->property("text").toString();
        };
        const auto modified = [&](int index, Qt::KeyboardModifier modifier) {
            const auto card = "card-" + QString::number(index);
            QTest::mouseClick(window, Qt::LeftButton, modifier, itemBounds(card).center().toPoint());
        };

        context(1);
        QCOMPARE(window->property("chatId"), opened);
        QVERIFY(item("chat-menu-read")->isVisible());
        QCOMPARE(item("chat-menu-detail")->property("text").toString(), "North · Sonnet 4.6");
        QVERIFY(item("chat-menu-select-hint")->isVisible());
        QVERIFY(!item("chat-menu-read-hint")->isVisible());
        snapshot("chat-context-menu", "chatListMenu");
        click("chat-menu-select");
        QTRY_COMPARE(selected(), "Выбрано 1");
        click("card-2");
        QTRY_COMPARE(selected(), "Выбрано 2");
        QCOMPARE(window->property("chatId"), opened);
        snapshot("chat-selection", "sidebar");
        context(2);
        QVERIFY(item("chat-menu-read")->isVisible());
        QVERIFY(item("chat-menu-unread")->isVisible());
        QCOMPARE(item("chat-menu-title")->property("text").toString(), "Выбрано 2");
        QCOMPARE(item("chat-menu-detail")->property("text").toString(), "North · Atlas");
        QVERIFY(!item("chat-menu-select-hint")->isVisible());
        QVERIFY(item("chat-menu-read-hint")->isVisible());
        QCOMPARE(item("chat-menu-read-hint")->property("text").toString(), "1");
        snapshot("chat-group-menu", "chatListMenu");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(selected(), "Выбрано 2");
        context(2);
        click("chat-menu-delete");
        QTRY_VERIFY(item("chat-delete-cancel"));
        snapshot("chat-delete-question");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(cardId(1), "north");
        QCOMPARE(cardId(2), "motion");
        QCOMPARE(selected(), "Выбрано 2");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("chat-selection-count")->isVisible());
        modified(1, Qt::ControlModifier);
        click("card-2");
        QTRY_COMPARE(selected(), "Выбрано 2");

        click("chat-selection-actions");
        click("chat-menu-pin");
        QTRY_VERIFY(item("card-2")->parentItem()->property("pinned").toBool());
        QVERIFY(item("card-1")->parentItem()->property("pinned").toBool());
        QCOMPARE(window->property("chatId"), opened);
        modified(1, Qt::ControlModifier);
        QTRY_COMPARE(selected(), "Выбрано 1");
        modified(3, Qt::ShiftModifier);
        QTRY_COMPARE(selected(), "Выбрано 3");
        click("chat-selection-all");
        QTRY_COMPARE(selected(), "Выбрано 8");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("chat-selection-count")->isVisible());

        context(0);
        click("chat-menu-unread");
        QTRY_VERIFY(window->property("selected").toMap().value("unread").toBool());
        QTest::qWait(400);
        QVERIFY(window->property("selected").toMap().value("unread").toBool());
        modified(1, Qt::ControlModifier);
        click("card-2");
        click("chat-selection-actions");
        click("chat-menu-archive");
        QTRY_COMPARE(cardId(1), "harbor");
        QCOMPARE(window->property("chatId"), opened);
        click("archive");
        QTRY_COMPARE(cardId(0), "north");
        QCOMPARE(cardId(1), "motion");
        context(1);
        QCOMPARE(item("chat-menu-archive")->property("text").toString(), "Восстановить");
        click("chat-menu-archive");
        QTRY_COMPARE(cardId(1), "colors");
        click("active");
        QTRY_COMPARE(cardId(1), "motion");
        click("card-1");
        QTRY_COMPARE(window->property("chatId").toString(), "motion");
        QTRY_VERIFY(window->property("ready").toBool());
        item("input")->setProperty("text", "Черновик");
        modified(1, Qt::ControlModifier);
        click("card-2");
        click("chat-selection-actions");
        click("chat-menu-delete");
        click("chat-delete-confirm");
        QTRY_VERIFY(window->property("chatId").toString().isEmpty());
        QTRY_COMPARE(cardId(1), "search");
        QVERIFY(!item("chat-selection-count")->isVisible());
        window->resize(320, 640);
        QTest::qWait(100);
        auto *cards = qobject_cast<QAbstractItemModel *>(
            item("sidebar")->property("pages").value<QObject *>());
        QVERIFY(cards);
        const auto title = cards->roleNames().key("title");
        const auto name = QStringLiteral("Проверка загрузки списка после подключения к другому компьютеру"
                                         " и восстановления связи");
        QVERIFY(cards->setData(cards->index(3, 0), name, title));
        context(3);
        QTRY_COMPARE(item("chat-menu-title")->property("lineCount").toInt(), 2);
        QVERIFY(item("chat-menu-title")->property("truncated").toBool());
        QVERIFY(window->contentItem()->boundingRect().contains(itemBounds("chatListMenu")));
        QVERIFY(itemBounds("chatListMenu").contains(itemBounds("chat-menu-delete")));
        snapshot("chat-menu-phone");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        const auto point = itemBounds("card-1").center().toPoint();
        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, point);
        QTRY_VERIFY_WITH_TIMEOUT(!itemBounds("chat-menu-select").isEmpty(), 2500);
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, point);
        QVERIFY(window->property("chatId").toString().isEmpty());
        click("chat-menu-select");
        click("card-2");
        QTRY_COMPARE(selected(), "Выбрано 2");
        snapshot("chat-selection-phone", "sidebar");
        click("chat-selection-actions");
        click("chat-menu-delete");
        click("chat-delete-cancel");
        click("chat-selection-cancel");
        QTRY_VERIFY(!item("chat-selection-count")->isVisible());
    }
};

QTEST_MAIN(HistoryTest)
#include "chatTest.moc"
