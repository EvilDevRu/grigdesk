#include "bridge.h"

#include <QCommandLineParser>
#include <QGuiApplication>
#include <QIcon>
#include <QLocale>

/**
 * Обычный запуск возвращает последнюю машину или обнаруживает установку.
 * Неверный аргумент завершает запуск до первого обращения к локальному ключу.
 */
int main(int argc, char **argv) {
    QGuiApplication app(argc, argv);
    app.setApplicationVersion(QStringLiteral(GRIGDESK_CLIENT_VERSION));
    app.setWindowIcon(QIcon(":/icon.png"));

    const bool russian = QLocale::system().language() == QLocale::Russian;
    QString language = russian ? "ru" : "en";
    int port = 0;
    bool forceLanguage = false;
    bool demo = false;
#ifndef Q_OS_ANDROID
    // Для --version парсер читает applicationName, а не подпись окна.
    app.setApplicationName(QStringLiteral(GRIGDESK_APP_NAME));
    QCommandLineParser parser;
    parser.addOption({QStringLiteral("demo"), QStringLiteral("Offline example")});
    parser.addOption({QStringLiteral("local"), QStringLiteral("127.0.0.1"), QStringLiteral("port")});
    parser.addOption({QStringLiteral("lang"), QStringLiteral("ru | en"), QStringLiteral("language")});
    parser.addHelpOption();
    parser.addVersionOption();
    parser.process(app);
    demo = parser.isSet("demo");
    if (parser.isSet("local")) {
        port = parser.value("local").toInt();
        if (demo || port < 1 || port > 65535) {
            parser.showHelp(2);
        }
    }
    if (parser.isSet("lang")) {
        forceLanguage = true;
        language = parser.value("lang");
        if (language != "ru" && language != "en") {
            parser.showHelp(2);
        }
    }
#endif

    // Это имя определяет пути QSettings, черновиков и сохранённых машин.
    // Для окна задаём отдельное видимое имя при загрузке клиента.
    app.setApplicationName("GrigDesk Qt");
    QQmlApplicationEngine engine;
    loadClient(engine, port, language, forceLanguage, demo);
    if (engine.rootObjects().isEmpty()) {
        return 1;
    }
    return app.exec();
}
