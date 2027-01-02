#include "windowTest.h"
#include "editor/diffLines.h"
#include "editor/languageClient.h"
#include "editor/sourceDocument.h"

#include <QClipboard>
#include <QPointer>
#include <QSignalBlocker>
#include <QSignalSpy>

class EditorTest final : public WindowTest {
    Q_OBJECT
    const QString file = "app/Pricing/Discount.php";
    const QString source = "editor-input-" + file;

    /**
     * Каждый сценарий использует отдельный профиль. Первая вкладка
     * открывается после чтения каталога и списка рабочих копий.
     */
    void start(QQmlApplicationEngine &engine, const QString &language = "ru") {
        loadClient(engine, 0, language, true, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        window->resize(1500, 900);
        click("rail-editor");
        QTRY_VERIFY(item(source) && item(source)->isVisible());
        QTRY_VERIFY(item("editor-node-" + file));
        QTest::qWait(60);
    }

    /**
     * Сверяем подписи в самом заголовке, в том числе у свёрнутой группы.
     * Оба числа должны помещаться в строку независимо от видимых файлов.
     */
    void verifyLineTotals(const QString &group, int added, int removed) {
        const auto header = "editor-group-" + group;
        const auto plus = header + "-add";
        const auto minus = header + "-del";

        QTRY_VERIFY(item(plus) && item(minus));
        QCOMPARE(item(plus)->property("text").toString(), QString("+%1").arg(added));
        QCOMPARE(item(minus)->property("text").toString(), QString("−%1").arg(removed));
        QVERIFY(itemBounds(header).contains(itemBounds(plus)));
        QVERIFY(itemBounds(header).contains(itemBounds(minus)));
        QVERIFY(itemBounds(plus).right() < itemBounds(minus).left());
    }

    /**
     * В разделённом редакторе обе панели содержат одинаковые команды.
     * Ищем кнопку внутри конкретного документа и нажимаем по координатам.
     */
    void clickVisible(const QString &name, const QString &path) {
        auto *control = findItem(item("editor-pane-" + path), name);
        QVERIFY(control && control->isVisible() && control->isEnabled());
        QTest::qWait(45);
        const auto center = control->mapToScene(control->boundingRect().center()).toPoint();
        QTest::mouseClick(window, Qt::LeftButton, Qt::NoModifier, center);
    }

    /**
     * Проверяем автоматическое имя соседней папки ещё до подтверждения.
     * Режим «Остаться» не должен закрыть ни одну открытую вкладку.
     */
    void addTree(const QString &branch, bool stay) {
        click("trees-create");
        QTRY_VERIFY(item("worktree-name") && item("worktree-name")->isVisible());
        item("worktree-name")->setProperty("text", branch);
        QString suffix = branch;
        suffix.replace('/', '-');
        QTRY_VERIFY(item("worktree-folder")->property("text").toString().endsWith("-" + suffix));
        if (stay) {
            choose("worktree-next", Qt::Key_End);
            QTRY_COMPARE(item("worktree-next")->property("value").toString(), "stay");
        }
        QTRY_VERIFY(item("worktree-submit")->isEnabled());
        snapshot("worktree-create");
        click("worktree-submit");
        QTRY_VERIFY(!item("worktree-submit") || !item("worktree-submit")->isVisible());
    }

    /**
     * Удаляем дополнительную чистую копию после получения версии с сервера.
     * Для занятой папки меню остаётся доступным, но удалить её нельзя.
     */
    void removeTree(const QString &index) {
        click("trees-more-" + index);
        QTRY_VERIFY(item("trees-remove") && item("trees-remove")->isEnabled());
        click("trees-remove");
        click("editor-confirm");
        QTRY_VERIFY(!item("trees-row-" + index));
    }

    /**
     * Буквальный путь в связанном дереве проходит через настоящий индекс.
     * Сначала удаляем папку с подкаталогом, затем возвращаем и скрываем локально.
     */
    void worktreeFolder() {
        const auto folder = "editor-more-folder-untracked-scripts";

        QTRY_VERIFY(item(folder));
        click(folder);
        click("editor-menu-review");
        click("editor-patch-copy");
        const auto patch = QGuiApplication::clipboard()->text();
        QVERIFY(patch.contains("+assert 1 + 1 == 2"));
        QVERIFY(patch.contains("+print("));
        QVERIFY(!patch.contains("demo.py"));
        snapshot("editor-git-folder-patch");
        click("editor-patch-close");
        click("editor-index-folder-untracked-scripts");
        click("editor-confirm");
        QTRY_VERIFY(item("editor-change-staged-scripts/checks/test.py"));
        QVERIFY(item("editor-change-staged-scripts/report.py"));
        QVERIFY(item("editor-change-work-demo.py"));
        click("editor-index-group-staged");
        click("editor-confirm");
        QTRY_VERIFY(item(folder));
        click(folder);
        click("editor-menu-delete-folder");
        click("editor-confirm");
        QTRY_VERIFY(!item(folder));
        QTRY_VERIFY(item("editor-restore")->isVisible());
        click("editor-restore");
        click("editor-confirm");
        QTRY_VERIFY(item(folder));
        QVERIFY(item("editor-change-untracked-scripts/checks/test.py"));
        click(folder);
        snapshot("editor-git-folder-menu");
        click("editor-menu-local");
        click("editor-confirm");
        QTRY_VERIFY(!item(folder));
        QVERIFY(item("editor-change-work-demo.py"));
    }

    /**
     * Внешний сценарий получает отдельный ключ и временный порт от Node.
     * Файлы, подмена версии и проверка байтов принадлежат только фикстуре.
     */
    void worktree(int port) {
        QQmlApplicationEngine engine;
        loadClient(engine, port, "ru");
        auto *root = engine.rootObjects().value(0);
        QVERIFY(root);
        QTRY_VERIFY(root->property("workspace").value<QObject *>());
        window = root->property("workspace").value<QQuickWindow *>();
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        window->resize(1520, 1000);
        click("rail-editor");
        QTRY_VERIFY(item("editor-node-demo.py"));
        click("editor-scope");
        QTRY_VERIFY(item("editor-scope-query") && item("editor-scope-query")->hasActiveFocus());
        item("editor-scope-query")->setProperty("text", "editor tree");
        QTRY_COMPARE(item("editor-scope-list")->property("count").toInt(), 1);
        QTRY_VERIFY(item("editor-scope-path")->property("text").toString().endsWith("/editor tree"));
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("editor-branch")->property("text").toString(), "editor");
        click("editor-node-demo.py");
        QTRY_VERIFY(item("editor-input-demo.py"));
        auto *input = item("editor-input-demo.py");
        QVERIFY(!input->property("readOnly").toBool());
        QTRY_COMPARE(input->property("text").toString(), "value = 1\n");
        click("editor-refresh");
        QTRY_COMPARE(input->property("text").toString(), "value = 2\n");
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_X);
        QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
        click("editor-save");
        QTRY_VERIFY(item("editor-compare") && item("editor-compare")->isVisible());
        QCOMPARE(input->property("text").toString(), "value = 2\nx");
        click("editor-compare");
        QTRY_VERIFY(item("editor-diff")->isVisible());
        snapshot("editor-external");
        click("editor-diff-close");
        click("editor-overwrite");
        click("editor-confirm");
        QTRY_VERIFY(!item("editor-page")->property("dirty").toBool());
        click("editor-panel-git");
        click("editor-git-view");
        QTRY_VERIFY(item("editor-change-work-demo.py"));
        QVERIFY(item("editor-change-work-demo.py")->property("tree").toBool());
        worktreeFolder();
        click("editor-more-work-demo.py");
        click("editor-menu-discard");
        click("editor-confirm");
        QTRY_VERIFY(item("editor-restore")->isVisible());
        QTRY_COMPARE(input->property("text").toString(), "value = 1\n");
        click("editor-restore");
        click("editor-confirm");
        QTRY_VERIFY(!item("editor-restore")->isVisible());
        QTRY_COMPARE(input->property("text").toString(), "value = 2\nx");
        click("editor-change-work-demo.py");
        QTRY_VERIFY(item("editor-partial")->isEnabled());
        snapshot("editor-tree-git");
        click("editor-partial");
        QTRY_VERIFY(item("editor-change-staged-demo.py"));
        item("editor-message")->setProperty("text", "Editor fixture");
        click("editor-commit");
        click("editor-confirm");
        QTRY_VERIFY(!item("editor-change-staged-demo.py"));
        QVERIFY(!item("editor-change-work-demo.py"));
        click("editor-log");
        QTRY_COMPARE(item("editor-git-files")->property("count").toInt(), 2);
        item("editor-filter-log")->setProperty("text", "Editor fixture");
        QTRY_COMPARE(item("editor-git-files")->property("count").toInt(), 1);
        click("editor-log-branches");
        QTRY_VERIFY(item("editor-branch-row-0"));
        snapshot("editor-branches");
        click("editor-branch-diff");
        QTRY_VERIFY(item("editor-change-commits-demo.py"));
        QVERIFY(item("editor-change-commits-demo.py")->property("tree").toBool());
        click("editor-change-commits-demo.py");
        QTRY_VERIFY(item("editor-diff")->isVisible());
        QVERIFY(!item("editor-partial")->isVisible());
        click("editor-diff-close");
        if (qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_QMLLS")) {
            runDiagnostics();
        }

        addTree("feat/client-check", true);
        QTRY_VERIFY(item("trees-row-2") && item("trees-row-2")->isVisible());
        QCOMPARE(item("trees-row-2")->property("title").toString(), "feat/client-check");
        QCOMPARE(item("editor-branch")->property("text").toString(), "editor");
        removeTree("2");
        QCOMPARE(item("editor-branch")->property("text").toString(), "editor");
        QCOMPARE(input->property("text").toString(), "value = 2\nx");
    }

    /**
     * Даже при наличии программы выбор файла не запускает её. Разрешение
     * пользователя запрашивается для конкретного пути и конкретного дерева.
     */
    void runDiagnostics() {
        window->resize(1360, 800);
        click("editor-panel-files");
        click("editor-node-Demo.qml");
        QTRY_VERIFY(item("editor-input-Demo.qml"));
        QTRY_VERIFY(item("editor-lsp")->isVisible());
        QCOMPARE(item("editor-lsp")->property("text").toString(), "LSP");
        click("editor-lsp");
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        click("editor-confirm");
        QTRY_COMPARE_WITH_TIMEOUT(item("editor-lsp")->property("text").toString(), "qmlls", 12000);
        QTRY_VERIFY_WITH_TIMEOUT(item("editor-problems")->isVisible(), 12000);
        click("editor-problems");
        auto *pane = item("editor-pane-Demo.qml");
        QTRY_COMPARE(pane->property("line").toInt(), 3);
        snapshot("editor-diagnostics");

        // Эмулируем смену компьютера при том же абсолютном пути проекта.
        // Местный языковой сервер должен отключиться до сброса самой вкладки.
        const auto localPort = window->property("port");
        QVERIFY(window->setProperty("port", -1));
        QTRY_VERIFY(!item("editor-problems")->isVisible());
        QTRY_VERIFY(!item("editor-lsp")->isVisible());
        QVERIFY(window->setProperty("port", localPort));
        QTRY_VERIFY(item("editor-lsp")->isVisible());
        QCOMPARE(item("editor-lsp")->property("text").toString(), "LSP");
    }

private slots:
    /**
     * Удерживаем ответы демо, чтобы проверить ожидание без гонки с быстрым чтением.
     * После выбора файла запоздавшая ошибка сравнения не должна погасить индикатор.
     */
    void openingProgress() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        const auto readers = window->property("readers").toMap();
        auto *diff = readers.value("editorDiff").value<PageReader *>();
        auto *code = readers.value("editorFile").value<PageReader *>();
        auto *progress = item("editor-opening");
        auto *caption = item("editor-opening-text");
        QVERIFY(diff && code && progress && caption);
        QVERIFY(!progress->isVisible());

        click("editor-close-" + file);
        click("editor-panel-git");
        click("editor-git-view");
        QSignalBlocker holdDiff(diff);
        click("editor-change-work-" + file);
        QTRY_VERIFY(progress->isVisible());
        QCOMPARE(caption->property("text").toString(), "Загружаем изменения в Discount.php…");
        snapshot("editor-opening-diff");

        click("editor-panel-files");
        QSignalBlocker holdFile(code);
        click("editor-node-" + file);
        holdDiff.unblock();
        diff->received({{"error", "invalid"}});
        QVERIFY(progress->isVisible());
        QCOMPARE(caption->property("text").toString(), "Открываем Discount.php…");
        window->resize(390, 844);
        QTRY_VERIFY(itemBounds("editor-tree").width() > 0);
        QTRY_VERIFY(window->contentItem()->boundingRect().contains(itemBounds("editor-opening")));
        snapshot("editor-opening-file");

        holdFile.unblock();
        code->received({{"error", "invalid"}});
        QVERIFY(!progress->isVisible());
        click("editor-node-" + file);
        QTRY_VERIFY(item(source) && item(source)->isVisible());
        QVERIFY(!progress->isVisible());
    }

    /**
     * Обычный прогон использует демо. Вторая строка данных появляется
     * только у процесса, которому фикстура передала порт и ключ.
     */
    void editor_data() {
        QTest::addColumn<int>("port");
        QTest::newRow("demo") << 0;
        const int port = qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_PORT");
        if (port > 0 && qEnvironmentVariableIsSet("GRIGDESK_WINDOW_KEY_PATH")) {
            QTest::newRow("worktree") << port;
        }
    }

    /**
     * Редактор открывается из левой панели и сохраняет документ при
     * возврате из чата. Работаем только на встроенной копии в памяти.
     */
    void editor() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QFETCH(int, port);
        if (port) {
            worktree(port);
            return;
        }
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_VERIFY(item("rail-editor"));
        QVERIFY(!item("rail-code"));
        window->resize(1500, 900);
        click("rail-editor");
        QTRY_VERIFY(item("editor-page"));
        const QString path = "app/Pricing/Discount.php";
        const QString input = "editor-input-" + path;
        QTRY_VERIFY(item(input));
        QTRY_VERIFY(item(input)->isVisible());
        QTRY_VERIFY(item("editor-node-" + path));
        QTRY_VERIFY(item(input)->property("text").toString().contains("class Discount"));
        click("editor-node-app/Models");
        click("editor-node-app/Models/Cart.php");
        QTRY_VERIFY(item("editor-input-app/Models/Cart.php"));
        click("editor-node-tests");
        click("editor-node-tests/Unit");
        click("editor-node-tests/Unit/DiscountTest.php");
        QTRY_VERIFY(item("editor-input-tests/Unit/DiscountTest.php"));
        click("editor-tab-" + path);
        QTRY_VERIFY(item(input)->isVisible());
        snapshot("editor");
        click("editor-showChat");
        QTRY_VERIFY(item("conversation")->isVisible());
        snapshot("editor-chat");
        click("editor-hideAgent");
        const auto previous = window->property("chatId");
        click("editor-newChat");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(window->property("chatId") != previous);
        QTRY_COMPARE(window->property("selected").toMap().value("workdir").toMap()
            .value("repoKey").toString(), "mobile");
        click("editor-hideAgent");
        click("editor-panel-git");
        QTRY_VERIFY(item("editor-change-work-" + path));
        click("editor-change-work-" + path);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        QTRY_VERIFY(item("editor-partial")->isEnabled());
        QTRY_VERIFY(item("editor-preview-0-18"));
        const auto width = item("editor-preview-0-18")->implicitWidth();
        const auto character = item("editor-diff")->property("character").toDouble();
        QVERIFY2(qAbs(width - character * 36) < 2,
                 qPrintable(QString("Строка %1, символ %2").arg(width).arg(character)));
        snapshot("editor-git");
        click("editor-diff-close");
        click("rail-chats");
        QTRY_VERIFY(!item(input)->isVisible());
        QTest::keyClick(window, Qt::Key_1, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(item(input)->isVisible());
    }

    /**
     * Вставка вместе с интервалом должна дать одно изменение всего документа.
     * Проверяем последнюю пустую строку, сохранность пробелов и чистую историю.
     */
    void loadDocument() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        auto *input = item(source);
        auto *pane = item("editor-pane-" + file);
        QVERIFY(input && pane);
        auto *quick = input->property("textDocument").value<QQuickTextDocument *>();
        QVERIFY(quick && quick->textDocument());
        auto *doc = quick->textDocument();
        QSignalSpy changes(doc, &QTextDocument::contentsChange);
        const auto text = QString("  if (ready) {\n    run(); // a\u00a0b\n}\n").repeated(100);
        const QVariantMap data{
            {"content", QChar(QChar::ByteOrderMark) + QString(text).replace("\n", "\r\n")},
            {"version", "demo"}
        };

        QVERIFY(QMetaObject::invokeMethod(pane, "load", Q_ARG(QVariant, data)));
        QCOMPARE(changes.count(), 1);
        QCOMPARE(doc->blockCount(), 301);
        QCOMPARE(doc->lastBlock().blockFormat().lineHeight(), 136);
        QVERIFY(!doc->isUndoAvailable());
        QVERIFY(!pane->property("dirty").toBool());
        QVERIFY(pane->property("writable").toBool());
        QVariant saved;
        QVERIFY(QMetaObject::invokeMethod(pane, "value", Q_RETURN_ARG(QVariant, saved)));
        QCOMPARE(saved, data.value("content"));
    }

    /**
     * Проверяем ввод через клавиатуру. Уход из раздела и отмена
     * закрытия окна не должны менять текущий текст и историю отмены.
     */
    void typing() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        auto *input = item(source);
        QVERIFY(input);
        const auto initial = input->property("text").toString();
        QVERIFY(!input->property("readOnly").toBool());
        QVERIFY(!item("editor-page")->property("dirty").toBool());

        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_A);
        QTRY_COMPARE(input->property("text").toString(), initial + "a");
        QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
        QTRY_VERIFY(item("editor-save")->isEnabled());
        click("rail-chats");
        QTRY_VERIFY(!input->isVisible());
        QVERIFY(!window->close());
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        click("editor-cancel");
        click("rail-editor");
        QTRY_VERIFY(input->isVisible());
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QTRY_COMPARE(input->property("text").toString(), initial);
        QTRY_VERIFY(!item("editor-page")->property("dirty").toBool());
        QTest::keyClick(window, Qt::Key_Y, Qt::ControlModifier);
        QTRY_COMPARE(input->property("text").toString(), initial + "a");

        QTest::keyClick(window, Qt::Key_S, Qt::ControlModifier);
        QTRY_VERIFY(!item("editor-page")->property("dirty").toBool());
        QTest::keyClick(window, Qt::Key_W, Qt::ControlModifier);
        QTRY_VERIFY(!item(source));
        click("editor-node-" + file);
        QTRY_VERIFY(item(source));
        QCOMPARE(item(source)->property("text").toString(), initial + "a");
        item(source)->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Backspace);
        QTest::keyClick(window, Qt::Key_S, Qt::ControlModifier);
        QTRY_COMPARE(item(source)->property("text").toString(), initial);
        QTRY_VERIFY(!item("editor-page")->property("dirty").toBool());
    }

    /**
     * Собственный источник истории нужен каждой вкладке. Разделитель
     * меняет размер панелей, скрытый документ не теряет несохранённый текст.
     */
    void tabsAndSearch() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        const QString second = "resources/js/price.ts";
        const QString pane = "editor-input-" + second;
        QTest::keyClick(window, Qt::Key_P, Qt::ControlModifier);
        QTRY_VERIFY(item("editor-picker-input") && item("editor-picker-input")->hasActiveFocus());
        item("editor-picker-input")->setProperty("text", "price.ts");
        QTRY_VERIFY(item("editor-quick-" + second));
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(item(pane) && item(pane)->isVisible());
        QTRY_COMPARE(item("editor-tabs")->property("count").toInt(), 2);
        QTRY_VERIFY(!item(source)->isVisible());

        const auto firstTab = itemBounds("editor-tab-" + file);
        const auto nextTab = itemBounds("editor-tab-" + second);

        QVERIFY(!firstTab.isEmpty() && !nextTab.isEmpty());
        click("editor-tab-" + file);
        QTRY_VERIFY(item(source)->isVisible());
        QTest::qWait(50);
        QCOMPARE(itemBounds("editor-tab-" + file), firstTab);
        QCOMPARE(itemBounds("editor-tab-" + second), nextTab);
        click("editor-tab-" + second);

        click("editor-split");
        QTRY_VERIFY(item(source)->isVisible() && item(pane)->isVisible());
        snapshot("editor-split");
        item(pane)->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_H, Qt::ControlModifier);
        QTRY_VERIFY(findItem(item("editor-pane-" + second), "editor-find-input")->hasActiveFocus());
        auto *field = findItem(item("editor-pane-" + second), "editor-find-input");
        auto *replacement = findItem(item("editor-pane-" + second), "editor-replacement");
        QVERIFY(field && replacement);
        field->setProperty("text", "amount");
        replacement->setProperty("text", "total");
        QTest::keyClick(window, Qt::Key_Return);
        QCOMPARE(item(pane)->property("selectedText").toString(), "amount");
        clickVisible("editor-replace-all", second);
        QTRY_VERIFY(!item(pane)->property("text").toString().contains("amount"));
        QVERIFY(item(pane)->property("text").toString().count("total") == 2);
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!field->isVisible());
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QTRY_VERIFY(item(pane)->property("text").toString().count("amount") == 2);
        click("editor-split");
        QTest::keyClick(window, Qt::Key_F, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(item("editor-project-search")->hasActiveFocus());
        item("editor-project-search")->setProperty("text", "intdiv");
        QTRY_COMPARE(item("editor-results")->property("count").toInt(), 1);
        click("editor-result-0");
        QTRY_VERIFY(item(source)->isVisible());
        QTRY_COMPARE(item("editor-pane-" + file)->property("line").toInt(), 22);
        QTest::keyClick(window, Qt::Key_G, Qt::ControlModifier);
        QTRY_VERIFY(item("editor-find-input")->hasActiveFocus());
        item("editor-find-input")->setProperty("text", "18:9");
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(item("editor-pane-" + file)->property("line").toInt(), 18);
        QTRY_COMPARE(item("editor-pane-" + file)->property("column").toInt(), 9);
    }

    /**
     * Прокрутка не должна пересоздавать кнопки всех строк при каждом шаге.
     * Проверяем их привязку к тексту в середине файла и у нижней границы.
     */
    void gutterScroll() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);

        auto *pane = item("editor-pane-" + file);
        auto *view = item("editor-viewport-" + file);
        auto *input = item(source);
        QVERIFY(pane && view && input);

        auto *tools = pane->property("tools").value<SourceDocument *>();
        auto *gutter = pane->property("gutter").value<QQuickItem *>();
        QVERIFY(tools && gutter);

        const QString fold = "editor-fold-" + file + "-";
        const auto text = QString("if (ready) {\n    run();\n}\n").repeated(75);
        const QVariantMap data{
            {"content", text},
            {"version", "demo"}
        };

        QVERIFY(QMetaObject::invokeMethod(pane, "load", Q_ARG(QVariant, data)));
        input->setProperty("cursorPosition", 0);

        // Даём отложенному ensureVisible завершить переход к началу до прокрутки.
        QCoreApplication::processEvents();
        QTRY_COMPARE(view->property("contentY").toReal(), 0);
        QTRY_VERIFY(item(fold + "1"));

        QPointer<QQuickItem> button = item(fold + "1");
        QSignalSpy updates(gutter, SIGNAL(rowsChanged()));
        QVERIFY(updates.isValid());

        view->setProperty("contentY", 1);
        QCOMPARE(updates.count(), 0);

        QRectF area;
        QVERIFY(QMetaObject::invokeMethod(input, "positionToRectangle", Q_RETURN_ARG(QRectF, area),
                                          Q_ARG(int, tools->offset(103))));

        view->setProperty("contentY", area.top() - area.height() * 2);
        QTRY_VERIFY(item(fold + "103") && item(fold + "103")->isVisible());
        QVERIFY(qAbs(itemBounds(fold + "103").top() - input->mapToScene(area.topLeft()).y()) < 1);
        QVERIFY(!item(fold + "1"));
        QCOMPARE(input->property("cursorPosition").toInt(), 0);

        view->setProperty("contentY", input->height() - view->height());
        QTRY_VERIFY(item(fold + "223") && item(fold + "223")->isVisible());
        QVERIFY(!item(fold + "103"));
        QVERIFY(button && button->parentItem());

        click(fold + "223");
        QTRY_VERIFY(tools->folded());
        QCOMPARE(pane->property("line").toInt(), 223);
        QCOMPARE(tools->source(), text);
    }

    /**
     * Сворачивание изменяет только геометрию, предпросмотр светлой темы
     * сохраняет текст и стек отмены. Привязка цветов проходит через общий профиль.
     */
    void foldsAndTheme() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        auto *input = item(source);
        auto *pane = item("editor-pane-" + file);
        QVERIFY(pane && input);
        auto *tools = pane->property("tools").value<SourceDocument *>();
        QVERIFY(tools);
        QCOMPARE(tools->language(), "PHP");
        const auto original = tools->source();
        const auto height = input->property("contentHeight").toDouble();
        click("editor-fold-" + file + "-15");
        QTRY_VERIFY(tools->folded());
        snapshot("editor-fold");
        QTRY_VERIFY_WITH_TIMEOUT(input->property("contentHeight").toDouble() < height, 500);
        QCOMPARE(tools->source(), original);
        QVERIFY(!tools->modified());
        click("editor-fold-" + file + "-15");
        QTRY_VERIFY(!tools->folded());
        QTRY_COMPARE(input->property("contentHeight").toDouble(), height);
        click("editor-fold-" + file + "-15");
        QTRY_VERIFY(tools->folded());
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_Space);
        QTRY_VERIFY(!tools->folded());
        QTRY_VERIFY(tools->modified());
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QCOMPARE(tools->source(), original);
        QTRY_VERIFY(!tools->modified());
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_ParenLeft);
        QTRY_COMPARE(tools->source(), original + "()");
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(tools->source(), original + "(\n    \n)");
        click("settings");
        click("theme-1");
        click("applySettings");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(window->property("prefs").toMap().value("theme").toInt(), 1);
        QTRY_VERIFY(tools->modified());
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QTRY_COMPARE(tools->source(), original + "()");
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QTRY_COMPARE(tools->source(), original);
        QTRY_VERIFY(!tools->modified());
        snapshot("editor-light");
    }

    /**
     * Выделение уходит в существующий черновик именно открытого разговора.
     * Редактор не вызывает отправку и не подменяет предыдущий текст сообщения.
     */
    void fragment() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        auto *input = item(source);
        QVERIFY(input);
        item("input")->setProperty("text", "Вопрос");
        const auto chat = window->property("chatId");
        const auto text = input->property("text").toString();
        const int start = text.indexOf("if ($total");
        const int end = text.indexOf('\n', start);
        QVERIFY(start > 0 && end > start);
        QVERIFY(QMetaObject::invokeMethod(input, "select", Q_ARG(int, start), Q_ARG(int, end)));
        click("editor-menu-" + file);
        QTRY_VERIFY(window->property("dialogOpen").toBool());
        snapshot("editor-actions");
        click("editor-action-editorExplain");
        QTRY_VERIFY(item("conversation")->isVisible());
        const auto draft = item("input")->property("text").toString();
        QVERIFY(draft.startsWith("Вопрос"));
        QVERIFY(draft.contains("Discount.php:18"));
        QVERIFY(draft.contains(text.mid(start, end - start)));
        QVERIFY(!draft.contains("class Discount"));
        QCOMPARE(window->property("chatId"), chat);
        snapshot("editor-draft");
        item("input")->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_F, Qt::ControlModifier);
        QTRY_VERIFY(item("searchMessages")->isVisible());
        QVERIFY(!item("editor-find-input")->isVisible());
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_F, Qt::ControlModifier);
        QTRY_VERIFY(item("editor-find-input")->isVisible());
        QCOMPARE(window->property("chatId"), chat);
    }

    /**
     * Переносим единственный блок в индекс и обратно. История коммита
     * должна остаться доступной, не изменяя открытую версию документа.
     */
    void gitIndex() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        const auto text = item(source)->property("text").toString();
        click("editor-panel-git");
        click("editor-change-work-" + file);
        QTRY_VERIFY(item("editor-partial")->isEnabled());
        click("editor-unified");
        snapshot("editor-unified");
        click("editor-partial");
        QTRY_VERIFY(item("editor-change-staged-" + file));
        QTRY_VERIFY(!item("editor-change-work-" + file));
        verifyLineTotals("work", 0, 0);
        verifyLineTotals("staged", 18, 1);
        click("editor-change-staged-" + file);
        QTRY_VERIFY(item("editor-partial")->isEnabled());
        click("editor-partial");
        QTRY_VERIFY(item("editor-change-work-" + file));
        verifyLineTotals("work", 1, 1);
        verifyLineTotals("staged", 17, 0);
        click("editor-log");
        click("editor-commit-b23af85");
        QTRY_VERIFY(item("editor-change-commits-" + file));
        click("editor-change-commits-" + file);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        QVERIFY(!item("editor-partial")->isVisible());
        snapshot("editor-history");
        click("editor-diff-close");
        QTRY_COMPARE(item(source)->property("text").toString(), text);
        QVERIFY(!item("editor-page")->property("dirty").toBool());
    }

    /**
     * Смена вида и сворачивание папок не должны закрывать сравнение,
     * терять черновик коммита или менять назначение кнопок индекса.
     */
    void gitTree() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        click("editor-panel-git");

        const auto toggle = "editor-git-view";
        const auto folder = "editor-folder-work-app/Pricing";
        const auto staged = "editor-change-staged-tests/Unit/DiscountTest.php";
        const auto change = "editor-change-work-" + file;
        auto *message = item("editor-message");

        QVERIFY(message);
        message->setProperty("text", "Проверка дерева");
        QTRY_VERIFY(item(change));
        QVERIFY(!item(folder));
        click(change);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        snapshot("editor-git-list", "editor-git-panel");
        click(toggle);
        QTRY_VERIFY(item(folder));
        QTRY_VERIFY(item(change));
        QVERIFY(item(change)->property("active").toBool());
        snapshot("editor-git-tree", "editor-git-panel");
        QTRY_VERIFY(QSettings().value("client/gitTree").toBool());

        click(folder);
        QTRY_VERIFY(!item(change));
        QVERIFY(item(staged));
        click("editor-folder-work-app");
        QTRY_VERIFY(!item(folder));
        click("editor-folder-work-app");
        QTRY_VERIFY(item(folder));
        QVERIFY(!item(change));
        click("editor-group-work");
        QTRY_VERIFY(!item(folder));
        QVERIFY(item(staged));
        verifyLineTotals("work", 1, 1);
        verifyLineTotals("staged", 17, 0);
        click("editor-group-work");
        QTRY_VERIFY(item(folder));
        QVERIFY(!item(change));

        click(toggle);
        QTRY_VERIFY(item(change));
        QVERIFY(!item(folder));
        QVERIFY(item("editor-diff")->isVisible());
        click(toggle);
        QTRY_VERIFY(item(folder));
        QVERIFY(!item(change));
        click(folder);
        click("editor-index-work-" + file);
        QTRY_VERIFY(item("editor-change-staged-" + file));
        QVERIFY(!item(folder));
        click("editor-index-staged-" + file);
        QTRY_VERIFY(item(change));
        QCOMPARE(item("editor-message"), message);
        QCOMPARE(message->property("text").toString(), "Проверка дерева");

        click("editor-log");
        QTRY_VERIFY(!item(toggle)->isVisible());
        click("editor-commit-b23af85");
        QTRY_VERIFY(item("editor-folder-commits-app/Pricing"));
        QVERIFY(item(toggle)->isVisible());
        click("editor-change-commits-" + file);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        QVERIFY(!item("editor-partial")->isVisible());
        click("editor-changes");
        QTRY_VERIFY(item(folder));
        QCOMPARE(message->property("text").toString(), "Проверка дерева");
    }

    /**
     * У одного пути есть правки и в рабочей копии, и в индексе. Скрытие
     * одной папки не должно скрывать другую или уводить список к началу.
     */
    void gitTreeScroll() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/gitTree", true);
        prefs.sync();
        QQmlApplicationEngine engine;
        start(engine, "en");
        click("editor-panel-git");
        QTRY_VERIFY(item("editor-folder-work-app"));

        auto *page = item("editor-page");
        QVERIFY(page);
        auto *git = page->property("git").value<QObject *>();
        auto *list = item("editor-git-files");
        QVERIFY(git && list);
        const auto change = [](const QString &path) {
            return QVariantMap{
                {"path", path},
                {"status", "M"},
                {"add", 12},
                {"del", 5}
            };
        };
        QVariantList files{change(file), change("README.md")};
        for (int i = 0; i < 145; ++i) {
            files.append(change(QString("src/Example%1.php").arg(i)));
        }
        QVERIFY(git->setProperty("snapshot", QVariantMap{
            {"files", QVariantList{change(file)}},
            {"staged", files}
        }));
        QTRY_COMPARE(list->property("count").toInt(), 155);
        QTRY_VERIFY(item("editor-folder-staged-src"));
        verifyLineTotals("staged", 147 * 12, 147 * 5);
        QCOMPARE(item("editor-folder-staged-src")->property("mark").toString(), "145");
        click("editor-folder-staged-app");
        QTRY_COMPARE(list->property("count").toInt(), 153);
        verifyLineTotals("staged", 147 * 12, 147 * 5);

        // Пока человек читает середину списка, сверху появились другие файлы.
        // При следующем обновлении они исчезли. Ориентир в окне не смещается.
        const auto middle = "editor-change-staged-src/Example70.php";
        QVERIFY(QMetaObject::invokeMethod(list, "positionViewAtIndex", Q_ARG(int, 73), Q_ARG(int, 1)));
        QTRY_VERIFY(item(middle) && itemBounds("editor-git-files").contains(itemBounds(middle)));
        const auto offset = itemBounds(middle).top();
        QVariantList grown = files;
        for (int i = 0; i < 40; ++i) {
            grown.prepend(change(QString("src/Extra%1.php").arg(i)));
        }
        for (const auto &version : {grown, files}) {
            QVERIFY(QMetaObject::invokeMethod(git, "beforeReload"));
            QVERIFY(git->setProperty("snapshot", QVariantMap{
                {"files", QVariantList{change(file)}},
                {"staged", version}
            }));
            QTRY_COMPARE(list->property("count").toInt(), version.size() + 6);
            QTRY_VERIFY(item(middle) && qAbs(itemBounds(middle).top() - offset) <= 1);
        }

        QVERIFY(QMetaObject::invokeMethod(list, "positionViewAtEnd"));
        const auto working = "editor-folder-work-app";
        QTRY_VERIFY(itemBounds("editor-git-files").contains(itemBounds(working)));
        verifyLineTotals("work", 12, 5);
        QVERIFY(item("editor-change-work-" + file));
        QVERIFY(item("editor-change-staged-README.md"));
        click(working);
        QTRY_COMPARE(list->property("count").toInt(), 151);
        QTRY_VERIFY(itemBounds("editor-git-files").contains(itemBounds(working)));
        click(working);
        const auto selected = "editor-change-work-" + file;
        QVERIFY(QMetaObject::invokeMethod(list, "positionViewAtEnd"));
        QTRY_VERIFY(itemBounds("editor-git-files").contains(itemBounds(selected)));
        click(selected);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        QVERIFY(item(selected) && item(selected)->property("active").toBool());
        click("editor-git-view");
        QTRY_COMPARE(list->property("count").toInt(), 150);
        snapshot("editor-git-selected", "editor-git-panel");
        QTRY_VERIFY(itemBounds("editor-git-files").contains(itemBounds(selected)));
        QVERIFY(item(selected)->property("active").toBool());
        QTRY_VERIFY(!QSettings().value("client/gitTree").toBool());

        click("editor-git-view");
        QTRY_COMPARE(list->property("count").toInt(), 153);
        QTRY_VERIFY(itemBounds("editor-git-files").contains(itemBounds(selected)));
        QVERIFY(item(selected)->property("active").toBool());
    }

    /**
     * Конфликт не входит в обычные правки. Намерение добавить файл в индекс
     * не даёт прав удалить его как новый, даже если статус у обоих A.
     */
    void gitSections() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        click("editor-panel-git");
        QTRY_VERIFY(item("editor-change-work-" + file));
        auto *git = item("editor-page")->property("git").value<QObject *>();
        const QVariantList rows{
            QVariantMap{{"path", "README.md"}, {"status", "U"}},
            QVariantMap{{"path", "intent.php"}, {"status", "A"}, {"untracked", false}},
            QVariantMap{{"path", "new.php"}, {"status", "A"}, {"untracked", true}}
        };
        QVERIFY(git->setProperty("snapshot", QVariantMap{
            {"files", rows},
            {"staged", QVariantList{}}
        }));
        QTRY_VERIFY(item("editor-change-work-intent.php"));
        QVERIFY(item("editor-change-untracked-new.php"));
        QVERIFY(item("editor-change-conflicts-README.md"));
        QVERIFY(!item("editor-change-work-README.md"));
        click("editor-more-work-intent.php");
        QVERIFY(!item("editor-menu-clean")->isVisible());
        QVERIFY(!item("editor-menu-discard")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        click("editor-more-conflicts-README.md");
        QVERIFY(!item("editor-menu-clean")->isVisible());
        QVERIFY(!item("editor-menu-discard")->isVisible());
        QVERIFY(!item("editor-menu-shared")->isVisible());
        QCOMPARE(item("editor-menu-index")->property("text").toString(), "Отметить решённым");
        QTest::keyClick(window, Qt::Key_Escape);
    }

    /**
     * Папка работает даже свёрнутой. Меню открываем правой кнопкой,
     * затем проверяем отмену подтверждения, откат и возврат рабочей версии.
     */
    void gitActions() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        const auto text = item(source)->property("text").toString();
        const auto change = "editor-change-work-" + file;
        const auto folder = "editor-folder-work-app/Pricing";

        click("editor-panel-git");
        click("editor-git-view");
        QTRY_VERIFY(item(change));
        QVERIFY(itemBounds("editor-group-staged").top() < itemBounds("editor-group-work").top());
        item("editor-message")->setProperty("text", "Проверка действий");
        click(folder);
        QTRY_VERIFY(!item(change));
        click("editor-index-folder-work-app/Pricing");
        click("editor-confirm");
        QTRY_VERIFY(item("editor-change-staged-" + file));
        QVERIFY(!item(folder));
        click("editor-index-folder-staged-app");
        click("editor-confirm");
        QTRY_VERIFY(item(folder));
        click(folder);
        QTRY_VERIFY(item(change));

        const auto point = itemBounds(change).center().toPoint();
        QTest::mousePress(window, Qt::LeftButton, Qt::NoModifier, point);
        QTRY_VERIFY(item("editor-menu-discard") && item("editor-menu-discard")->isVisible());
        QTest::mouseRelease(window, Qt::LeftButton, Qt::NoModifier, point);
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QVERIFY(!item("editor-diff")->isVisible());

        QTest::mouseClick(window, Qt::RightButton, Qt::NoModifier, itemBounds(change).center().toPoint());
        QTRY_VERIFY(item("editor-menu-discard") && item("editor-menu-discard")->isVisible());
        snapshot("editor-git-menu");
        click("editor-menu-discard");
        click("editor-cancel");
        QVERIFY(item(change));
        click("editor-more-group-work");
        click("editor-menu-discard");
        QTRY_VERIFY(item("editor-confirm") && item("editor-confirm")->isVisible());
        snapshot("editor-git-discard");
        click("editor-confirm");
        QTRY_VERIFY(!item(change));
        QTRY_VERIFY(item("editor-restore")->isVisible());
        QTRY_VERIFY(item(source)->property("text").toString() != text);
        click("editor-restore");
        click("editor-confirm");
        QTRY_VERIFY(item(change));
        QTRY_COMPARE(item(source)->property("text").toString(), text);
        QCOMPARE(item("editor-message")->property("text").toString(), "Проверка действий");
        QVERIFY(!item("editor-restore")->isVisible());

        item(source)->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_A);
        QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
        click("editor-more-work-" + file);
        click("editor-menu-discard");
        QVERIFY(!window->property("dialogOpen").toBool());
        QVERIFY(item(change));
        QVERIFY(item("editor-page")->property("dirty").toBool());
    }

    /**
     * Нажатия с модификаторами выбирают файлы без открытия сравнения.
     * Фильтр ограничивает состав команды для папки и всей группы.
     */
    void gitSelection() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        window->resize(1540, 1100);
        drag("editor-divider", 124);
        const auto prefix = QString("editor-change-untracked-app/");
        const QStringList names{"Coupon.php", "Invoice.php", "Receipt.php"};

        for (const auto &name : names) {
            click("editor-create");
            QTRY_VERIFY(item("editor-picker-input")->hasActiveFocus());
            item("editor-picker-input")->setProperty("text", "app/" + name);
            click("editor-create-confirm");
            const auto input = "editor-input-app/" + name;
            const auto content = "<?php\n\nfinal class " + name.section('.', 0, 0) + "\n{\n}\n";
            QTRY_VERIFY(item(input));
            item(input)->forceActiveFocus();
            QGuiApplication::clipboard()->setText(content);
            QTest::keyClick(window, Qt::Key_V, Qt::ControlModifier);
            QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
            click("editor-save");
            QTRY_VERIFY(!item("editor-page")->property("dirty").toBool());
        }

        click("editor-node-" + file);
        click("editor-panel-git");
        click("editor-git-view");
        QTRY_VERIFY(item(prefix + names.last()));
        QTRY_VERIFY(itemBounds("editor-git-files").contains(itemBounds(prefix + names.last())));
        snapshot("editor-git-groups", "editor-git-panel");

        const auto select = [this](const QString &id, Qt::KeyboardModifiers modifiers) {
            QTest::mouseClick(window, Qt::LeftButton, modifiers, itemBounds(id).center().toPoint());
        };
        const auto count = [this] {
            return item("editor-selected-count")->property("text").toString();
        };

        select(prefix + names.first(), Qt::ControlModifier);
        QTRY_VERIFY(item("editor-selected-count")->isVisible());
        QTRY_VERIFY(count().endsWith("1"));
        QTest::keyClick(window, Qt::Key_F10, Qt::ShiftModifier);
        QTRY_VERIFY(item("editor-menu-clean") && item("editor-menu-clean")->isVisible());
        QVERIFY(item("editor-menu-open")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        select(prefix + names.last(), Qt::ShiftModifier);
        QTRY_VERIFY(count().endsWith("3"));
        select(prefix + names[1], Qt::ControlModifier);
        QTRY_VERIFY(count().endsWith("2"));
        QTRY_COMPARE(item("editor-folder-untracked-app")->property("mark").toString(), "2/3");
        QVERIFY(!item("editor-diff")->isVisible());
        snapshot("editor-git-selection", "editor-git-panel");
        QTest::keyClick(window, Qt::Key_A, Qt::ControlModifier);
        QTRY_VERIFY(count().endsWith("3"));
        select("editor-folder-untracked-app", Qt::ControlModifier);
        QTRY_VERIFY(!item("editor-selected-count")->isVisible());
        select(prefix + names.last(), Qt::ControlModifier);
        select("editor-folder-untracked-app", Qt::ControlModifier);
        QTRY_VERIFY(count().endsWith("3"));
        click("editor-selected-more");
        click("editor-menu-review");
        QTRY_VERIFY(item("editor-patch") && item("editor-patch")->isVisible());
        click("editor-patch-copy");
        QVERIFY(QGuiApplication::clipboard()->text().contains("app/Coupon.php"));
        QVERIFY(!QGuiApplication::clipboard()->text().contains("Discount.php"));
        click("editor-patch-close");
        click("editor-selected-clear");
        click("editor-filter-changes");
        click("editor-collapse-all");
        QTRY_VERIFY(!item(prefix + names.first()));
        click("editor-expand-all");
        QTRY_VERIFY(item(prefix + names.first()));
        item("editor-change-filter")->setProperty("text", "APP/INVOICE.");
        QTRY_VERIFY(!item(prefix + names.first()));
        QVERIFY(item(prefix + names[1]));
        click("editor-more-folder-untracked-app");
        QVERIFY(!item("editor-menu-delete-folder")->isVisible());
        click("editor-menu-index");
        click("editor-confirm");
        QTRY_VERIFY(item("editor-change-staged-app/Invoice.php"));
        click("editor-filter-changes");
        QTRY_VERIFY(item(prefix + names.last()));
        QVERIFY(item(prefix + names.first()));
        click("editor-index-staged-app/Invoice.php");
        QTRY_VERIFY(item(prefix + names[1]));
        click("editor-more-group-untracked");
        click("editor-menu-clean");
        click("editor-confirm");
        QTRY_VERIFY(!item("editor-group-untracked"));
        QVERIFY(item("editor-restore")->isVisible());
        for (const auto &name : names) {
            const auto tab = "editor-pane-app/" + name;
            QTRY_VERIFY(!item(tab)->property("missing").toString().isEmpty());
        }
        window->resize(320, 568);
        QTRY_VERIFY(itemBounds("editor-git-panel").contains(itemBounds("editor-restore")));
        QVERIFY(itemBounds("editor-git-files").height() > itemBounds("editor-restore").height());
        snapshot("editor-git-restore-phone");
        click("editor-restore");
        click("editor-confirm");
        window->resize(1540, 1100);
        QTRY_VERIFY(item(prefix + names.last()));
        for (const auto &name : names) {
            const auto tab = "editor-pane-app/" + name;
            QTRY_VERIFY(item(tab)->property("missing").toString().isEmpty());
        }
        click("editor-more-untracked-app/Coupon.php");
        click("editor-menu-local");
        click("editor-confirm");
        QTRY_VERIFY(!item(prefix + names.first()));
        QVERIFY(item("editor-input-app/Coupon.php"));
        click("editor-more-group-untracked");
        click("editor-menu-local");
        click("editor-confirm");
        QTRY_VERIFY(!item("editor-group-untracked"));
        QVERIFY(!item("editor-restore")->isVisible());
    }

    /**
     * При смене репозитория запрашивается решение по несохранённой вкладке.
     * Отмена оставляет и адрес, и буфер нетронутыми, подтверждение очищает оба.
     */
    void switchRepo() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        item(source)->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_A);
        QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
        const auto draft = item(source)->property("text");
        const auto original = item("editor-scope")->property("text");
        click("editor-scope");
        click("editor-scope-row-mobile-/demo/atlas/mobile");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(item(source)->property("text"), draft);

        click("editor-scope");
        click("editor-scope-row-api-/demo/atlas/api");
        QTRY_VERIFY(item("editor-cancel") && item("editor-cancel")->isVisible());
        click("editor-cancel");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(item("editor-scope")->property("text"), original);
        QCOMPARE(item(source)->property("text"), draft);
        QVERIFY(item("editor-page")->property("dirty").toBool());

        click("editor-scope");
        click("editor-scope-row-api-/demo/atlas/api");
        click("editor-confirm");
        QTRY_VERIFY(item("editor-scope")->property("text").toString().endsWith("api"));
        QTRY_VERIFY(!item(source));
        QTRY_VERIFY(!item("editor-page")->property("dirty").toBool());
        click("editor-create");
        QTRY_VERIFY(item("editor-picker-input")->hasActiveFocus());
        item("editor-picker-input")->setProperty("text", "new.py");
        click("editor-create-confirm");
        QTRY_VERIFY(item("editor-input-new.py"));
        QTRY_VERIFY(item("editor-node-new.py"));
        const auto previous = window->property("chatId");
        click("editor-newChat");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(window->property("chatId") != previous);
        QTRY_COMPARE(window->property("selected").toMap().value("workdir").toMap()
            .value("repoKey").toString(), "api");
    }

    /**
     * Стрелки управляют только предпросмотром. Проверяем, что путь и буфер
     * обмена следуют за выделением, а поиск видит даже свёрнутую копию.
     */
    void scopeWorktrees() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        // Демо хранит ветки и после удаления папки. Отделяем их от worktreeControls.
        click("editor-scope");
        click("editor-scope-row-api-/demo/atlas/api");
        QTRY_VERIFY(item("editor-scope")->property("text").toString().endsWith("api"));
        QTRY_VERIFY(item("trees-create") && item("trees-create")->isEnabled());

        const auto chat = window->property("chatId");
        const auto original = item("editor-branch")->property("text");
        const QString path = "/demo/atlas/api-feat-editor-tabs";
        addTree("feat/editor-tabs", true);
        QTRY_VERIFY(item("trees-row-1"));

        click("editor-project-icon");
        QTRY_VERIFY(item("editor-scope-query") && item("editor-scope-query")->hasActiveFocus());
        const auto searchTop = itemBounds("editor-scope-query").top();
        const auto preview = [this] {
            return item("editor-scope-path")->property("text").toString();
        };
        const auto count = [this] {
            return item("editor-scope-list")->property("count").toInt();
        };
        QTRY_COMPARE(preview(), "/demo/atlas/api");
        QTRY_COMPARE(count(), 3);
        QTest::keyClick(window, Qt::Key_Down);
        QTRY_COMPARE(preview(), path);
        QCOMPARE(item("editor-branch")->property("text"), original);
        snapshot("editor-scope", "editor-scope-picker");
        click("editor-scope-copy");
        QCOMPARE(QGuiApplication::clipboard()->text(), path);
        click("editor-trees-refresh");
        QTRY_VERIFY(item("editor-trees-refresh")->isEnabled());
        QTRY_COMPARE(preview(), path);
        click("editor-scope-toggle-api");
        QTRY_COMPARE(count(), 2);
        auto *query = item("editor-scope-query");
        query->setProperty("text", "NO-MATCH");
        QTRY_COMPARE(count(), 0);
        QTest::keyClick(window, Qt::Key_Return);
        QVERIFY(item("editor-scope-query")->isVisible());
        click("editor-scope-recover");
        QTRY_COMPARE(count(), 2);
        query->setProperty("text", "API feat/EDIT");
        QTRY_COMPARE(count(), 1);
        QTRY_COMPARE(preview(), path);
        QCOMPARE(itemBounds("editor-scope-query").top(), searchTop);
        snapshot("editor-scope-filter", "editor-scope-picker");
        click("editor-trees-refresh");
        QTRY_VERIFY(item("editor-trees-refresh")->isEnabled());
        QTRY_COMPARE(preview(), path);
        QTRY_VERIFY(query->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(item("editor-branch")->property("text").toString(), "feat/editor-tabs");
        QCOMPARE(window->property("chatId"), chat);

        click("editor-scope");
        QTRY_COMPARE(preview(), path);
        QTest::keyClick(window, Qt::Key_Up);
        QTRY_COMPARE(preview(), "/demo/atlas/api");
        QTest::keyClick(window, Qt::Key_Escape);
        QCOMPARE(item("editor-branch")->property("text").toString(), "feat/editor-tabs");

        click("editor-scope");
        click("editor-scope-row-api-/demo/atlas/api");
        QTRY_COMPARE(item("editor-branch")->property("text"), original);
        removeTree("1");
    }

    /**
     * Имитируем большой каталог без создания папок на диске. Зарегистрированная
     * папка стоит второй у Git, но открывает группу. Проверяем прокрутку как
     * по стрелкам, так и при открытии списка с текущей копией в конце.
     */
    void scopeLongList() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"tint":1,"motion":0})"));
        prefs.sync();
        QQmlApplicationEngine engine;
        start(engine);
        auto *session = item("editor-page")->property("session").value<QObject *>();
        QVERIFY(session);

        const auto tree = [](const QString &name, const QString &branch, bool registered = true) {
            return QVariantMap{
                {"name", name},
                {"path", "/demo/atlas/" + name},
                {"branch", branch},
                {"registered", registered},
                {"main", name != "api"}
            };
        };
        const QStringList keys{
            "mobile", "api", "atlas-web", "billing", "notifications", "analytics",
            "infrastructure", "catalog", "import", "tools", "documentation"
        };
        QVariantList repos;
        for (const auto &key : keys) {
            QVariantList trees{tree(key, key == "mobile" ? "feature/discount" : "main")};
            if (key == "api") {
                trees.prepend(tree("editor-tabs", "feat/editor-tabs", false));
            }
            repos.append(QVariantMap{
                {"key", key},
                {"trees", trees}
            });
        }
        QVERIFY(session->setProperty("repos", repos));
        window->resize(800, 616);
        click("editor-scope");
        auto *list = item("editor-scope-list");
        QVERIFY(list);
        QTRY_COMPARE(list->property("count").toInt(), 12);
        QTest::keyClick(window, Qt::Key_Down);
        auto *path = item("editor-scope-path");
        QVERIFY(path);
        QTRY_COMPARE(path->property("text").toString(), "/demo/atlas/api");
        QTest::keyClick(window, Qt::Key_Down);
        QTRY_COMPARE(path->property("text").toString(), "/demo/atlas/editor-tabs");
        QTRY_VERIFY(item("editor-scope-branch") && item("editor-scope-branch-title"));
        QTRY_COMPARE(itemBounds("editor-scope-branch").left(),
            itemBounds("editor-scope-branch-title").left());
        snapshot("editor-scope-many", "editor-scope-picker");

        const auto billing = "editor-scope-row-billing-/demo/atlas/billing";
        QTRY_VERIFY(item(billing));
        QTest::mouseMove(window, itemBounds(billing).center().toPoint());
        QTRY_COMPARE(path->property("text").toString(), "/demo/atlas/billing");
        QTest::mouseMove(window, itemBounds("editor-scope-row-api-/demo/atlas/api").center().toPoint());
        QTest::keyClick(window, Qt::Key_Down);
        QTest::qWait(180);
        QCOMPARE(path->property("text").toString(), "/demo/atlas/notifications");
        QTest::mouseMove(window, itemBounds("editor-scope-query").center().toPoint());

        for (int i = 0; i < keys.size(); ++i) {
            QTest::keyClick(window, Qt::Key_Down);
        }
        const auto last = "editor-scope-row-documentation-/demo/atlas/documentation";
        QTRY_VERIFY(item(last) && itemBounds("editor-scope-list").contains(itemBounds(last)));
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());

        repos.move(0, repos.size() - 1);
        QVERIFY(session->setProperty("repos", repos));
        click("editor-scope");
        const auto current = "editor-scope-row-mobile-/demo/atlas/mobile";
        QTRY_VERIFY(item(current) && itemBounds("editor-scope-list").contains(itemBounds(current)));
        QTRY_COMPARE(path->property("text").toString(), "/demo/atlas/mobile");
        auto *query = item("editor-scope-query");
        query->setProperty("text", "api");
        QTRY_COMPARE(list->property("count").toInt(), 2);
        QTRY_COMPARE(path->property("text").toString(), "/demo/atlas/api");
        query->setProperty("text", "");
        QTRY_VERIFY(item(current) && itemBounds("editor-scope-list").contains(itemBounds(current)));
        const auto rowHeight = itemBounds(current).height();
        window->resize(390, 844);
        QTRY_VERIFY(itemBounds(current).height() > rowHeight);
        snapshot("editor-scope-phone");
        QTRY_VERIFY(item(current) && itemBounds("editor-scope-list").contains(itemBounds(current)));
        QTest::keyClick(window, Qt::Key_Escape);
    }

    /**
     * Просмотр другого проекта и отмена оставляют вкладки открытыми.
     * В узком окне проверяем обе ступени выбора с настоящими нажатиями.
     */
    void scopeProject() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QSettings prefs("GrigDesk", QCoreApplication::applicationName());
        prefs.setValue("client/preferences", QStringLiteral(R"({"theme":1,"scale":125,"density":2})"));
        prefs.sync();
        QQmlApplicationEngine engine;
        start(engine, "en");
        const auto original = item("editor-scope")->property("text");
        auto *first = item(source);
        click("editor-scope");
        const auto center = itemBounds("editor-scope-picker").center();
        QVERIFY(qAbs(center.x() - window->width() / 2) <= 1);
        QVERIFY(qAbs(center.y() - window->height() / 2) <= 1);
        click("editor-scope-project");
        QTRY_VERIFY(item("editor-scope-project-query")
            && item("editor-scope-project-query")->hasActiveFocus());
        snapshot("editor-scope-projects");
        item("editor-scope-project-query")->setProperty("text", "NO-MATCH");
        QTest::keyClick(window, Qt::Key_Return);
        QVERIFY(item("editor-scope-project-query")->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("editor-scope-query") && item("editor-scope-query")->hasActiveFocus());
        click("editor-scope-project");
        item("editor-scope-project-query")->setProperty("text", "HARB");
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_VERIFY(item("editor-scope-row-web-/demo/harbor/web"));
        QCOMPARE(item("editor-scope")->property("text"), original);
        QCOMPARE(item(source), first);
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QCOMPARE(item("editor-scope")->property("text"), original);
        QCOMPARE(item(source), first);

        window->resize(390, 844);
        click("editor-scope");
        QTRY_VERIFY(item("editor-scope-row-mobile-/demo/atlas/mobile"));
        snapshot("editor-scope-compact");
        window->resize(320, 340);
        QTRY_VERIFY(itemBounds("editor-scope-path").bottom() <= window->height());
        QTRY_VERIFY(itemBounds("editor-scope-list").height() >=
            itemBounds("editor-scope-row-mobile-/demo/atlas/mobile").height());
        click("editor-scope-project");
        click("editor-scope-project-north");
        QTRY_VERIFY(item("editor-scope-row-catalog-/demo/north/catalog"));
        snapshot("editor-scope-small");
        click("editor-scope-row-catalog-/demo/north/catalog");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_COMPARE(item("editor-scope")->property("text").toString(), "catalog");
        QTRY_VERIFY(!item(source));
    }

    /**
     * На коротком экране панель файлов и документ сменяют друг друга.
     * Открытие агента поверх документа не меняет выбранный раздел.
     */
    void compactEditor() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        window->resize(320, 340);

        const auto viewport = "editor-viewport-" + file;

        QTRY_VERIFY(itemBounds(viewport).width() > 0 && itemBounds(viewport).width() < window->width());
        QTRY_VERIFY(item(viewport)->property("contentY").toReal() > 0);
        QCOMPARE(itemBounds(source).left(), itemBounds(viewport).left());

        const auto cursor = item(source)->property("cursorRectangle").toRectF();

        QVERIFY(itemBounds(viewport).contains(cursor.translated(itemBounds(source).topLeft())));
        window->resize(390, 844);
        QTRY_VERIFY(!item("leftRail")->isVisible());
        QTRY_VERIFY(item(source)->isVisible());
        QTRY_VERIFY(itemBounds(viewport).width() > 320);
        QCOMPARE(itemBounds(source).left(), itemBounds(viewport).left());
        snapshot("editor-phone");
        click("editor-panel");
        QTRY_VERIFY(item("editor-tree")->isVisible());
        QVERIFY(!item(source)->isVisible());
        click("editor-node-" + file);
        QTRY_VERIFY(item(source)->isVisible());
        click("editor-showChat");
        QTRY_VERIFY(item("conversation")->isVisible());
        QVERIFY(!item(source)->isVisible());
        QTest::keyClick(window, Qt::Key_Back);
        QTRY_VERIFY(item(source)->isVisible());
        window->resize(320, 568);
        click("editor-panel");
        click("editor-panel-git");
        click("editor-git-view");
        QTRY_VERIFY(item("editor-folder-work-app/Pricing"));
        QTRY_VERIFY(itemBounds("editor-git-files").contains(itemBounds("editor-change-work-" + file)));
        snapshot("editor-phone-tree", "editor-git-panel");
        click("editor-change-work-" + file);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        snapshot("editor-phone-git");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("editor-git-files")->isVisible());
        click("editor-git-view");
        QTRY_VERIFY(itemBounds("editor-commit").bottom() <= itemBounds("editor-page").bottom());
        QVERIFY(item("editor-commit")->isVisible());

        auto *message = item("editor-message");
        auto *changes = item("editor-git-files");

        message->setProperty("text", "Проверка формы");
        message->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        window->resize(320, 340);
        QTRY_VERIFY(findItem(changes, "editor-commit"));
        QVERIFY(message->hasActiveFocus());
        QTest::keyClick(window, '1');
        QTRY_VERIFY(itemBounds("editor-git-files").contains(itemBounds("editor-commit")));
        window->resize(390, 844);
        QTRY_VERIFY(!findItem(changes, "editor-commit"));
        QCOMPARE(item("editor-message"), message);
        QVERIFY(message->hasActiveFocus());
        QTest::keyClick(window, '2');
        QCOMPARE(message->property("text").toString(), "Проверка формы12");
    }

    /**
     * Переход из ответа в фильтр получает пути структурированных шагов.
     * Путь с рабочими изменениями открывает сравнение, кнопка имени возвращает код.
     */
    void fromConversation() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        window->resize(1500, 900);
        QTRY_VERIFY(item("thread")->property("atYEnd").toBool());
        QTRY_VERIFY(item("editor-turn-4") && item("editor-turn-4")->isVisible());
        QCOMPARE(item("editor-turn-4")->property("text").toString(), "Открыть в редакторе · 2 файла");
        snapshot("chat-agent-files", "message-4");
        click("editor-turn-4");
        QTRY_VERIFY(window->property("editing").toBool());
        QTRY_VERIFY(item("editor-page") && item("editor-page")->isVisible());
        QTRY_VERIFY(item("editor-turn-files") && item("editor-turn-files")->isVisible());
        QVERIFY(!item("editor-git-view")->isVisible());
        QTRY_COMPARE(item("editor-turn-files")->property("count").toInt(), 2);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        snapshot("editor-turn");
        click("editor-open-turn-" + file);
        QTRY_VERIFY(item(source) && item(source)->isVisible());
        click("editor-turn-diff-" + file);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        click("editor-turn-all");
        QTRY_VERIFY(item("editor-commit")->isVisible());
    }

    /**
     * Первый путь принадлежит другой копии, хотя чат открыт для mobile.
     * Обе группы остаются в списке при переходе из кода в сравнение и обратно.
     */
    void turnWorkspaces() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "ru", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        window->resize(1580, 1050);
        QTRY_VERIFY(item("editor-turn-4") && item("editor-turn-4")->isVisible());

        auto *message = item("message-4");

        QVERIFY(message);
        QVERIFY(message->setProperty("changed", "README.md"));
        QCOMPARE(item("editor-turn-4")->property("text").toString(), "Открыть в редакторе · 1 файл");

        const QString paths = "/demo/atlas/api/README.md\n/demo/atlas/api/app/Models/Cart.php\n"
            "/demo/atlas/api/resources/js/price.ts\n/demo/atlas/api/scripts/run.sh\n"
            "/demo/atlas/api/composer.json\n/demo/atlas/mobile/" + file;

        QVERIFY(message->setProperty("changed", paths));
        QCOMPARE(item("editor-turn-4")->property("text").toString(), "Открыть в редакторе · 6 файлов");
        click("editor-turn-4");
        QTRY_VERIFY(item("editor-input-README.md") && item("editor-input-README.md")->isVisible());
        QTRY_COMPARE(item("editor-turn-files")->property("count").toInt(), 6);
        QTRY_COMPARE(item("editor-turn-files")->property("currentIndex").toInt(), 0);

        auto *session = item("editor-page")->property("session").value<QObject *>();

        QVERIFY(session);
        QCOMPARE(session->property("repo").toString(), "api");
        click("editor-turn-preview-" + file);
        QTRY_VERIFY(item("editor-diff")->isVisible());
        QCOMPARE(session->property("repo").toString(), "mobile");
        QCOMPARE(item("editor-turn-files")->property("count").toInt(), 6);
        QTRY_COMPARE(item("editor-turn-files")->property("currentIndex").toInt(), 5);
        snapshot("editor-turn-groups");

        click("editor-open-turn-" + file);
        QTRY_VERIFY(item(source) && item(source)->isVisible());
        item(source)->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_A);
        QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
        click("editor-open-turn-README.md");
        click("editor-cancel");
        QCOMPARE(session->property("repo").toString(), "mobile");
        QVERIFY(item("editor-page")->property("dirty").toBool());
        click("editor-open-turn-README.md");
        click("editor-confirm");
        QTRY_VERIFY(item("editor-input-README.md") && item("editor-input-README.md")->isVisible());
        QCOMPARE(session->property("repo").toString(), "api");
    }

    /**
     * Единственный путь с изменением в индексе сразу открывает сравнение.
     * На узком экране возврат из него должен показать список файлов ответа.
     */
    void singleTurnFile() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        loadClient(engine, 0, "en", false, true);
        window = qobject_cast<QQuickWindow *>(engine.rootObjects().value(0));
        QVERIFY(window && QTest::qWaitForWindowExposed(window));
        QTRY_VERIFY(window->property("ready").toBool());
        window->resize(390, 844);
        QTRY_VERIFY(item("editor-turn-4") && item("editor-turn-4")->isVisible());

        // Сразу после resize лента ещё может иметь ширину настольного окна.
        // Ждём новую область и позиционирование последней реплики до клика.
        const QRectF screen(QPointF(), window->size());
        QTRY_VERIFY(screen.contains(itemBounds("thread")));
        QTRY_VERIFY(item("thread")->property("atYEnd").toBool());
        const QString path = "tests/Unit/DiscountTest.php";

        QVERIFY(item("message-4")->setProperty("changed", path));
        QCOMPARE(item("editor-turn-4")->property("text").toString(), "Open in editor · 1 file");
        QTRY_VERIFY(itemBounds("thread").contains(itemBounds("editor-turn-4")));
        click("editor-turn-4");
        QTRY_VERIFY(window->property("editing").toBool());
        QTRY_VERIFY(item("editor-diff") && item("editor-diff")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(item("editor-turn-files")->isVisible());
        QCOMPARE(item("editor-turn-files")->property("count").toInt(), 1);
        click("editor-open-turn-" + path);
        QTRY_VERIFY(item("editor-input-" + path) && item("editor-input-" + path)->isVisible());
    }

    /**
     * Проверка без запуска программ доступна и на машинах без SDK. Вторая
     * часть по явному флагу подключает настоящий qmlls к временной папке.
     */
    void languageService() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QTemporaryDir directory;
        QVERIFY(directory.isValid());
        const auto root = QFileInfo(directory.path()).canonicalFilePath();
        LanguageClient service;
        QVERIFY(service.inspect(root, "notes.txt").isEmpty());
        QVERIFY(service.inspect(root + "/../", "Demo.qml").isEmpty());
        const auto info = service.inspect(root, "Demo.qml");
        QCOMPARE(info.value("name").toString(), "qmlls");
        QSignalSpy failure(&service, &LanguageClient::failure);
        service.start(root, "Demo.qml", "/not-allowed");
        QCOMPARE(failure.size(), 1);
        QVERIFY(!service.ready());
        if (!qEnvironmentVariableIntValue("GRIGDESK_QT_TEST_QMLLS")) {
            return;
        }

        const auto exe = info.value("executable").toString();
        QVERIFY(!exe.isEmpty());
        const QString invalid = "import QtQuick\nItem {\n    xyzUnknown: true\n}\n";
        QFile file(directory.filePath("Demo.qml"));
        QVERIFY(file.open(QFile::WriteOnly));
        QCOMPARE(file.write(invalid.toUtf8()), invalid.size());
        file.close();
        service.start(root, "Demo.qml", exe);
        QTRY_VERIFY_WITH_TIMEOUT(service.ready(), 10000);
        service.sync("Demo.qml", invalid);
        QTRY_VERIFY_WITH_TIMEOUT(!service.problems().isEmpty(), 10000);
        QCOMPARE(service.problems().first().toMap().value("line").toInt(), 3);
        QSignalSpy diagnostics(&service, &LanguageClient::diagnostics);
        service.sync("Demo.qml", "import QtQuick\nItem {\n    width: 3\n}\n");
        QTRY_VERIFY_WITH_TIMEOUT(diagnostics.size() >= 2, 10000);
        QVERIFY(service.problems().isEmpty());
        QSignalSpy suggestions(&service, &LanguageClient::suggestions);
        service.query("completion", 3, 5);
        QTRY_VERIFY_WITH_TIMEOUT(!suggestions.isEmpty(), 10000);
        const auto words = suggestions.takeFirst().first().toStringList();
        QVERIFY2(words.contains("height"), qPrintable(words.join(", ")));
        service.sync("../Demo.qml", invalid);
        QVERIFY(service.path().isEmpty());
        service.stop();
        QCOMPARE(failure.size(), 1);
        QVERIFY(!service.ready());
    }

    /**
     * Повтор Ctrl+D и ввод меняют три вхождения одной операцией.
     * Локальные подсказки работают в демо при выключенном языковом сервере.
     */
    void multiEdit() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        auto *input = item(source);
        auto *pane = item("editor-pane-" + file);
        const auto initial = input->property("text").toString();
        const int from = initial.indexOf("$total");
        input->forceActiveFocus();
        QVERIFY(QMetaObject::invokeMethod(input, "select", Q_ARG(int, from), Q_ARG(int, from + 6)));
        QTest::keyClick(window, Qt::Key_D, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_D, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_X);
        QTest::keyClick(window, Qt::Key_Y);
        const auto edited = input->property("text").toString();
        QCOMPARE(edited.count("xy"), 3);
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QTRY_COMPARE(input->property("text").toString(), initial);
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_S);
        QTest::keyClick(window, Qt::Key_U);
        QTest::keyClick(window, Qt::Key_Space, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Return);
        QTRY_COMPARE(input->property("text").toString(), initial + "subtotal");
        QTest::keyClick(window, Qt::Key_Slash, Qt::ControlModifier);
        QTRY_COMPARE(input->property("text").toString(), initial + "// subtotal");
        QTest::keyClick(window, Qt::Key_Slash, Qt::ControlModifier);
        QTRY_COMPARE(input->property("text").toString(), initial + "subtotal");
        const auto version = pane->property("version");
        QTest::keyClick(window, Qt::Key_ParenLeft);
        QVERIFY(QMetaObject::invokeMethod(pane, "acknowledge", Q_ARG(QVariant, version),
                                          Q_ARG(QVariant, initial + "subtotal")));
        QVERIFY(pane->property("dirty").toBool());
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QTRY_COMPARE(input->property("text").toString(), initial + "subtotal");
        QTRY_VERIFY(!pane->property("dirty").toBool());
        QTest::keyClick(window, Qt::Key_Y, Qt::ControlModifier);
        QTRY_VERIFY(pane->property("dirty").toBool());
    }

    /**
     * В сравнении не исполняется даже разметка из файлов HTML. Отступы
     * сохраняются, а координаты изменения учитывают визуальную ширину табуляции.
     */
    void diffText() {
        QTest::failOnWarning(QRegularExpression(".*"));
        DiffLines before;
        DiffLines after;
        const auto size = before.setup("\t  if (x <= 2)\r\n<img src=\"test\">", "item.ts", false);
        after.setup("\t  if (x < 2)\n", "item.ts", false);
        QCOMPARE(size.value("count").toInt(), 2);
        const auto changed = before.line(1, 1, &after);
        const auto removed = before.line(2, 0, &after);
        QVERIFY(changed.value("text").toString().contains("&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;&nbsp;"));
        QVERIFY(changed.value("text").toString().contains("<font color="));
        QVERIFY(!removed.value("text").toString().contains("<img"));
        QVERIFY(removed.value("text").toString().contains("&lt;"));
        QVERIFY(removed.value("noEnd").toBool());
        QCOMPARE(changed.value("start").toInt(), 13);
        QCOMPARE(changed.value("length").toInt(), 1);
        QCOMPARE(after.line(1, 1, &before).value("length").toInt(), 0);
    }

    /**
     * Начало комментария и его конец находятся в разных порциях подсветки.
     * Возврат вверх, повтор последней строки без LF и смена файла не теряют контекст.
     */
    void diffHighlight() {
        DiffLines lines;
        const auto text = QString("/*\r\n") + QString("return 1;\r\n").repeated(150) + "*/\r\nreturn 1;";
        lines.setup(text, "item.ts", false);

        const auto styled = [&lines](int row) {
            return lines.line(row, 0, nullptr).value("text").toString();
        };
        const auto comment = styled(2);
        QVERIFY(comment.contains("<font color="));
        QCOMPARE(styled(140), comment);
        const auto code = styled(153);
        QVERIFY(code.contains("<font color="));
        QVERIFY(code != comment);
        QCOMPARE(styled(153), code);
        QCOMPARE(styled(2), comment);
        lines.setup("return 1;", "item.ts", false);
        QCOMPARE(styled(1), code);
    }

    void shiftTyping_data() {
        QTest::addColumn<QString>("field");
        QTest::newRow("document") << source;
        QTest::newRow("commit") << QStringLiteral("editor-message");
    }

    /**
     * Обе области ввода забирают события букв. Быстрый ввод заглавных
     * не должен передавать фокус поиску, в отличие от двух отдельных Shift.
     */
    void shiftTyping() {
        QFETCH(QString, field);
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        if (field != source) {
            click("editor-panel-git");
        }

        QTRY_VERIFY(item(field) && item(field)->isVisible());
        auto *input = item(field);
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        const auto initial = input->property("text").toString();
        QTest::keyClick(window, 'A', Qt::ShiftModifier);
        QTest::keyClick(window, 'B', Qt::ShiftModifier);
        QTest::keyClick(window, 'c');
        QCOMPARE(input->property("text").toString(), initial + "ABc");
        if (field != source) {
            QTRY_VERIFY(!findItem(item("editor-git-files"), "editor-commit"));
        }
        QVERIFY(input->hasActiveFocus());
        QVERIFY(!window->property("dialogOpen").toBool());
        snapshot(field == source ? "editor-shift-file" : "editor-shift-commit");

        QTest::keyClick(window, Qt::Key_Shift);
        QTest::keyClick(window, 'd');
        QTest::keyClick(window, Qt::Key_Shift);
        QVERIFY(input->hasActiveFocus());
        QCOMPARE(input->property("text").toString(), initial + "ABcd");

        QTest::keyPress(window, 'E', Qt::ShiftModifier);
        QTest::keyRelease(window, Qt::Key_Shift);
        QTest::keyRelease(window, 'E');
        QTest::keyClick(window, 'f');
        QCOMPARE(input->property("text").toString(), initial + "ABcdEf");
        QVERIFY(input->hasActiveFocus());

        QTest::keyClick(window, Qt::Key_Shift);
        QTest::keyClick(window, Qt::Key_Shift);
        QTRY_VERIFY(item("editor-picker-input") && item("editor-picker-input")->hasActiveFocus());
    }

    /**
     * Без сервера языка переход ищет объявление в проекте. Открытая
     * по ссылке вкладка участвует в общем обходе и сохранении всех файлов.
     */
    void navigation() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine, "en");
        QCOMPARE(window->property("language").toString(), "en");
        auto *input = item(source);
        const auto initial = input->property("text").toString();
        input->forceActiveFocus();
        input->setProperty("cursorPosition", initial.indexOf("Cart") + 2);
        QTest::keyClick(window, Qt::Key_F12);
        const QString second = "app/Models/Cart.php";
        QTRY_VERIFY(item("editor-input-" + second));
        auto *cart = item("editor-input-" + second);
        QTRY_VERIFY(cart->isVisible());
        QTRY_COMPARE(item("editor-pane-" + second)->property("line").toInt(), 5);
        snapshot("editor-navigation-en");
        cart->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_X);
        QTest::keyClick(window, Qt::Key_Tab, Qt::ControlModifier);
        QTRY_VERIFY(input->isVisible() && input->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_F12, Qt::ShiftModifier);
        QTRY_VERIFY(item("editor-results")->property("count").toInt() > 2);
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_A);
        QTest::keyClick(window, Qt::Key_S, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(!window->property("switchingBlocked").toBool());
        QCOMPARE(input->property("text").toString(), initial + "a");
        QTest::keyClick(window, Qt::Key_Shift);
        QTest::keyClick(window, Qt::Key_Shift);
        QTRY_VERIFY(item("editor-picker-input") && item("editor-picker-input")->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Backspace);
        QTest::keyClick(window, Qt::Key_Tab, Qt::ControlModifier);
        QTRY_VERIFY(cart->hasActiveFocus());
        QTest::keyClick(window, Qt::Key_End, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Backspace);
        QTest::keyClick(window, Qt::Key_S, Qt::ControlModifier | Qt::ShiftModifier);
        QTRY_VERIFY(!window->property("switchingBlocked").toBool());
        click("editor-tab-" + file);
        click("editor-menu-" + file);
        click("editor-action-editorBlame");
        const auto author = "editor-author-" + file + "-18";
        QTRY_VERIFY(item(author) && item(author)->isVisible());
        snapshot("editor-blame-en");
    }

    /**
     * Для другой папки выбранный код сразу попадает в черновик нового чата.
     * Публикации сообщения не происходит, исходный черновик остаётся в своём чате.
     */
    void otherChat() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        auto *message = item("input");
        message->setProperty("text", "Первый черновик");
        const auto previous = window->property("chatId");
        click("editor-scope");
        click("editor-scope-row-api-/demo/atlas/api");
        QTRY_VERIFY(item("editor-scope")->property("text").toString().endsWith("api"));
        click("editor-node-README.md");
        QTRY_VERIFY(item("editor-input-README.md"));
        click("editor-menu-README.md");
        click("editor-action-editorTest");
        QTRY_VERIFY(window->property("chatId") != previous);
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(item("input")->property("text").toString().contains("README.md:1"));
        QVERIFY(!item("input")->property("text").toString().contains("Первый черновик"));
    }

    /**
     * Составные символы должны удаляться целиком у каждого курсора.
     * Симметричные комментарии CSS снимаются без изменения исходных отступов.
     */
    void languageEditing() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        click("editor-node-resources");
        click("editor-node-resources/css");
        click("editor-node-resources/css/main.css");
        const QString path = "resources/css/main.css";
        QTRY_VERIFY(item("editor-pane-" + path));
        auto *pane = item("editor-pane-" + path);
        auto *input = item("editor-input-" + path);
        auto *tools = pane->property("tools").value<SourceDocument *>();
        QVERIFY(tools);
        const auto initial = tools->source();
        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_Home, Qt::ControlModifier);
        QTest::keyClick(window, Qt::Key_Slash, Qt::ControlModifier);
        QTRY_VERIFY(tools->source().startsWith("/* .price { */\n"));
        QTest::keyClick(window, Qt::Key_Slash, Qt::ControlModifier);
        QTRY_COMPARE(tools->source(), initial);
        const QString text = QStringLiteral("🌎 e\u0301!");
        const QVariantMap where{{"start", 0}, {"end", 0}};
        QVERIFY(!tools->edit({where}, text).isEmpty());
        const QVariantMap emoji{{"start", 2}, {"end", 2}};
        const QVariantMap accent{{"start", 5}, {"end", 5}};
        QCOMPARE(tools->edit({emoji, accent}, "", -1).size(), 2);
        QCOMPARE(tools->source(), " !" + initial);
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QCOMPARE(tools->source(), text + initial);
        QTest::keyClick(window, Qt::Key_Z, Qt::ControlModifier);
        QCOMPARE(tools->source(), initial);
    }

    /**
     * Ворктри редактирования и папка агента меняются независимо.
     * Проверяем отмену потери текста, поиск, запреты и повторное открытие ветки.
     */
    void worktreeControls() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine);
        auto *input = item(source);
        const auto chat = window->property("chatId");
        const auto branch = item("editor-branch")->property("text");
        addTree("feat/chat-search", true);
        QTRY_VERIFY(item("trees-row-1") && item("trees-row-1")->isVisible());
        QCOMPARE(item("editor-branch")->property("text"), branch);
        QCOMPARE(item(source), input);
        click("trees-more-0");
        QTRY_VERIFY(item("trees-remove") && !item("trees-remove")->isEnabled());
        QTest::keyClick(window, Qt::Key_Escape);

        input->forceActiveFocus();
        QTest::keyClick(window, Qt::Key_X);
        QTRY_VERIFY(item("editor-page")->property("dirty").toBool());
        const auto draft = input->property("text");
        click("trees-row-1");
        click("editor-cancel");
        QCOMPARE(item(source)->property("text"), draft);
        QCOMPARE(item("editor-branch")->property("text"), branch);
        click("trees-row-1");
        click("editor-confirm");
        QTRY_COMPARE(item("editor-branch")->property("text").toString(), "feat/chat-search");
        QVERIFY(!item("editor-page")->property("dirty").toBool());
        addTree("fix/qt-scale", false);
        QTRY_COMPARE(item("editor-branch")->property("text").toString(), "fix/qt-scale");
        QTRY_VERIFY(item("trees-row-2") && item("trees-row-2")->isVisible());
        window->resize(1160, 530);
        QTRY_VERIFY(item("trees-search")->isVisible());
        click("trees-search");
        QTRY_VERIFY(item("trees-query")->isVisible());
        item("trees-query")->setProperty("text", "mobile-feat");
        QTRY_VERIFY(item("trees-row-0") && !item("trees-row-1"));
        QCOMPARE(item("trees-row-0")->property("title").toString(), "feat/chat-search");
        item("trees-query")->setProperty("text", "fix/qt");
        QTRY_VERIFY(item("trees-row-0") && item("trees-row-0")->property("active").toBool());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("trees-query")->isVisible());
        window->resize(1500, 900);
        QTRY_VERIFY(item("trees-row-2") && item("trees-row-2")->isVisible());
        click("editor-node-app");
        click("editor-node-app/Pricing");
        click("editor-node-" + file);
        QTRY_VERIFY(item(source));
        click("editor-showChat");
        QTRY_VERIFY(item("chat-root-compact") && item("chat-root-compact")->isEnabled());
        QCOMPARE(window->property("chatId"), chat);
        click("chat-root-compact");
        QTRY_VERIFY(item("workspace-content") && item("workspace-content")->isVisible());
        QTRY_VERIFY(item("workspace-tree-mobile-/demo/atlas/mobile-feat-chat-search"));
        QTRY_VERIFY(item("workspace-tree-mobile-/demo/atlas/mobile-fix-qt-scale"));
        item("workspace-search")->setProperty("text", "chat-search");
        QTRY_VERIFY(item("workspace-tree-mobile-/demo/atlas/mobile-feat-chat-search"));
        QTRY_VERIFY(!item("workspace-tree-mobile-/demo/atlas/mobile-fix-qt-scale"));
        click("workspace-tree-mobile-/demo/atlas/mobile-feat-chat-search");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("workspace-content") || !item("workspace-content")->isVisible());
        QCOMPARE(item("chat-root-compact")->property("currentBranch"), branch);
        click("chat-root-compact");
        QTRY_VERIFY(item("workspace-content") && item("workspace-content")->isVisible());
        item("workspace-search")->setProperty("text", "");
        QTRY_VERIFY(item("workspace-tree-mobile-/demo/atlas/mobile-feat-chat-search"));
        click("workspace-tree-mobile-/demo/atlas/mobile-feat-chat-search");
        snapshot("worktree-chat");
        click("workspace-confirm");
        QTRY_COMPARE(item("chat-root-compact")->property("currentBranch").toString(), "feat/chat-search");
        QCOMPARE(window->property("chatId"), chat);
        QCOMPARE(item("editor-branch")->property("text").toString(), "fix/qt-scale");
        QVERIFY(item(source)->isVisible());
        snapshot("worktree-editor");
        click("trees-more-1");
        QTRY_VERIFY(item("trees-remove") && !item("trees-remove")->isEnabled());
        snapshot("worktree-protected");
        QTest::keyClick(window, Qt::Key_Escape);
        click("trees-more-2");
        QTRY_VERIFY(item("trees-remove") && !item("trees-remove")->isEnabled());
        click("trees-chat");
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(window->property("chatId") != chat);
        QTRY_VERIFY(window->property("ready").toBool());
        QTRY_COMPARE(item("chat-root-compact")->property("currentBranch").toString(), "fix/qt-scale");

        click("chat-root-compact");
        QTRY_VERIFY(item("workspace-content") && item("workspace-content")->isVisible());
        QTRY_VERIFY(item("workspace-repo-mobile"));
        click("workspace-repo-mobile");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        click("workspace-confirm");
        QTRY_COMPARE(item("chat-root-compact")->property("currentBranch"), branch);
        click("trees-more-0");
        click("trees-git");
        QTRY_COMPARE(item("editor-branch")->property("text"), branch);
        QTRY_VERIFY(item("editor-panel-git")->property("selected").toBool());
        removeTree("2");
        click("trees-create");
        click("worktree-mode-1");
        QTRY_COMPARE(item("worktree-ref")->property("value").toString(), "refs/heads/fix/qt-scale");
        click("worktree-submit");
        QTRY_COMPARE(item("editor-branch")->property("text").toString(), "fix/qt-scale");
    }
    /**
     * Новый чат из редактора создаётся сразу в открытой папке. Отдельную ветку
     * для него выбирают в шапке чата: создание папки и смена области разделены
     * подтверждением, как у существующего разговора.
     */
    void worktreeChat() {
        QTest::failOnWarning(QRegularExpression(".*"));
        QQmlApplicationEngine engine;
        start(engine, "en");
        QVERIFY(window && item("sidebar"));
        const auto initial = window->property("chatId");
        auto *desk = item("sidebar")->property("desk").value<QObject *>();
        QVERIFY(desk);
        auto *session = desk->property("session").value<QObject *>();
        QVERIFY(session);
        QVERIFY(session->setProperty("action", QVariantMap{{"kind", "send"}, {"chatId", initial}}));
        QVERIFY(item("editor-newChat")->isEnabled());
        click("editor-newChat");
        QCOMPARE(item("editor-newChat")->property("symbol").toString(), "clock");
        QVERIFY(!item("editor-newChat")->isEnabled());
        QCOMPARE(window->property("chatId"), initial);
        QVERIFY(session->setProperty("action", QVariant{}));
        QTRY_VERIFY(!window->property("dialogOpen").toBool());
        QTRY_VERIFY(window->property("chatId") != initial);
        QTRY_VERIFY(window->property("ready").toBool());
        click("rail-chats");
        QTRY_VERIFY(item("chat-worktree") && item("chat-worktree")->isVisible());
        click("chat-worktree");
        QTRY_VERIFY(item("workspace-content") && item("workspace-content")->isVisible());
        click("workspace-create");
        QTRY_VERIFY(item("worktree-name") && item("worktree-name")->isVisible());
        QVERIFY(item("worktree-ref")->property("value").toString().startsWith("refs/heads/"));
        item("worktree-name")->setProperty("text", "test/chat-tree");
        click("worktree-submit");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        click("workspace-confirm");
        QTRY_VERIFY(item("chat-worktree")->property("text").toString().contains("test/chat-tree"));
        snapshot("worktree-thread");
        window->resize(320, 568);
        QTest::qWait(60);
        click("chat-root-compact");
        QTRY_VERIFY(item("workspace-content") && item("workspace-content")->isVisible());
        QTRY_VERIFY(item("workspace-repo-api"));
        click("workspace-repo-api");
        QTRY_VERIFY(item("workspace-confirm") && item("workspace-confirm")->isVisible());
        // Кнопка появляется до перерасчёта размеров всплывающего окна. Проверяем
        // всю её область после раскладки независимо от включения снимков.
        const QRectF screen(QPointF(), window->size());
        QTRY_VERIFY(screen.contains(itemBounds("workspace-confirm")));
        snapshot("worktree-mobile");
        QTest::keyClick(window, Qt::Key_Escape);
        QTRY_VERIFY(!item("workspace-content") || !item("workspace-content")->isVisible());
        QCOMPARE(item("chat-root-compact")->property("currentBranch").toString(), "test/chat-tree");
    }
};

QTEST_MAIN(EditorTest)
#include "editorTest.moc"
