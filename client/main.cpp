#include "bridge.h"

#include <QCommandLineParser>
#include <QGuiApplication>
#include <QIcon>
#include <QLocale>
#ifdef Q_OS_WIN
#include <qt_windows.h>

/**
 * Под Wine цикл отрисовки D3D может замереть на первом кадре заставки.
 * Выбираем растровый Qt Quick до создания приложения, сохраняя явный выбор пользователя.
 */
static void configureWineRendering() {
    if (!qEnvironmentVariableIsEmpty("QT_QUICK_BACKEND") || !qEnvironmentVariableIsEmpty("QSG_RHI_BACKEND")) {
        return;
    }
    const auto ntdll = GetModuleHandleW(L"ntdll.dll");
    if (ntdll && GetProcAddress(ntdll, "wine_get_version")) {
        qputenv("QT_QUICK_BACKEND", "software");
    }
}
#endif
#ifdef GRIGDESK_DESKTOP
#include <QApplication>
using DesktopApplication = QApplication;
#else
using DesktopApplication = QGuiApplication;
#endif

#if defined(GRIGDESK_RELEASE_ID) || defined(GRIGDESK_DESKTOP)
#include "libgrigdesk_core.h"

#include <QDir>
#include <QQmlComponent>
#include <QSettings>
#include <cstdio>
#include <cstring>

/**
 * Проба проверяет загрузку платформы и модулей из комплекта до обращения к профилю.
 * Установщик сверяет версию продукта и выпуск, у самого Qt-клиента своя нумерация.
 */
static int releaseProbe(int argc, char **argv) {
    qputenv("QT_QPA_PLATFORM", "offscreen");
    DesktopApplication app(argc, argv);
    registerClientTypes();
    QQmlEngine engine;
    QQmlComponent component(&engine);
    component.setData("import QtQuick\nimport QtQuick.Controls\nControl {}", QUrl());
    if (!component.isReady()) {
        qWarning() << component.errors();
        return 1;
    }

#ifdef GRIGDESK_DESKTOP
    for (const auto *url : {"qrc:/ui/Startup.qml", "qrc:/ui/Main.qml"}) {
        QQmlComponent page(&engine, QUrl(QString::fromLatin1(url)), QQmlComponent::PreferSynchronous);
        if (!page.isReady()) {
            qWarning() << page.errors();
            return 1;
        }
    }
    if (std::strcmp(argv[1], "--grigdesk-local-probe") == 0) {
        return GrigdeskProbeNative();
    }
    std::printf("{\"version\":\"%s\"}\n", GRIGDESK_DESKTOP);
#else
    std::printf("{\"version\":\"%s\",\"releaseId\":\"%s\"}\n", GRIGDESK_RELEASE_VERSION, GRIGDESK_RELEASE_ID);
#endif
    return 0;
}
#endif

/**
 * Обычный запуск возвращает последнюю машину или обнаруживает установку.
 * Неверный аргумент завершает запуск до первого обращения к локальному ключу.
 */
int main(int argc, char **argv) {
#ifdef GRIGDESK_DESKTOP
    if (argc == 2 && std::strcmp(argv[1], "--grigdesk-local-probe") == 0) {
        return releaseProbe(argc, argv);
    }
#endif
#if defined(GRIGDESK_RELEASE_ID) || defined(GRIGDESK_DESKTOP)
    if (argc == 2 && std::strcmp(argv[1], "--grigdesk-release-probe") == 0) {
        return releaseProbe(argc, argv);
    }
#endif
#ifdef Q_OS_WIN
    configureWineRendering();
#endif
    DesktopApplication app(argc, argv);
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
#ifdef GRIGDESK_RELEASE_ID
    const auto texts = clientCatalogs().value(language).toMap();
    parser.addOption({QStringLiteral("apply-update"), texts.value("applyLocalUpdate").toString()});
#endif
    parser.addHelpOption();
    parser.addVersionOption();
    parser.process(app);
#ifdef GRIGDESK_RELEASE_ID
    if (parser.isSet("apply-update")) {
        if (argc != 2) {
            parser.showHelp(2);
        }
        // Клиент Remote проверит API выбранной машины через штатный профиль.
        // Владельца установки и соответствие пути подтвердит ядро перед запросом.
        const auto data = qEnvironmentVariable("GRIGDESK_DESKTOP_DATA_DIR");
        auto dir = QDir(data).filePath("qt").toUtf8();
        GrigdeskConfigure(dir.data(), 0, deviceVault);
        return GrigdeskApplyReady();
    }
#endif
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
    QString profile;
#ifdef GRIGDESK_RELEASE_ID
    // Установщик выбирает профиль через --user-data. Подкаталог qt сохраняет
    // данные старого окна и отделяет установки друг от друга и от клиента из исходников.
    const auto userData = qEnvironmentVariable("GRIGDESK_DESKTOP_DATA_DIR");
    if (!demo && QDir::isAbsolutePath(userData)) {
        profile = QDir(userData).filePath("qt");
        QSettings::setPath(QSettings::NativeFormat, QSettings::UserScope, profile);
        QSettings::setPath(QSettings::IniFormat, QSettings::UserScope, profile);
    }
#endif
    QQmlApplicationEngine engine;
    loadClient(engine, port, language, forceLanguage, demo, profile);
    if (engine.rootObjects().isEmpty()) {
        return 1;
    }
#ifdef GRIGDESK_RELEASE_ID
    if (!demo) {
        QByteArray version(GRIGDESK_RELEASE_VERSION);
        QByteArray identity(GRIGDESK_RELEASE_ID);
        GrigdeskWindowReady(version.data(), identity.data());
    }
#endif
    return app.exec();
}
