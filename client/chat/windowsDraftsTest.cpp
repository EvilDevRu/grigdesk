#include "windowsDrafts.h"

#include <QCoreApplication>
#include <QSettings>
#include <QTemporaryDir>
#include <cstdio>
#include <sddl.h>

/**
 * Дескриптор существует только в памяти. Даже при полном доступе владельца
 * нельзя сохранять текст, который сможет прочитать любой пользователь.
 */
static bool rejectShared() {
    PSECURITY_DESCRIPTOR descriptor = nullptr;
    const auto access = L"O:SYD:P(A;OICI;FA;;;SY)(A;;FR;;;WD)";

    if (!ConvertStringSecurityDescriptorToSecurityDescriptorW(
            access, SDDL_REVISION_1, &descriptor, nullptr)) {
        return false;
    }

    const auto release = qScopeGuard([&] {
        LocalFree(descriptor);
    });

    PSID owner = nullptr;
    PACL acl = nullptr;
    BOOL present = false;
    BOOL defaulted = false;

    return GetSecurityDescriptorOwner(descriptor, &owner, &defaulted) && owner
        && GetSecurityDescriptorDacl(descriptor, &present, &acl, &defaulted) && present && acl
        && !WindowsDrafts::privateAccess(acl, owner, false);
}

/**
 * Три отдельных объекта QSettings повторяют запись и очистку, как в окне.
 * После каждой замены файла заново проверяем каталог и права нового файла.
 */
static bool reopen(const QString &root) {
    const auto text = QStringLiteral("Первая строка\nВторая строка  ");
    const auto key = QStringLiteral("chatDrafts/local_1234_sample");

    for (int step = 0; step < 3; ++step) {
        const auto location = WindowsDrafts::location(root);
        const auto file = location.toLocalFile();

        if (file != root + "/drafts/chat.drafts") {
            std::fprintf(stderr, "draft path: step %d\n", step);
            return false;
        }

        QSettings settings(file, QSettings::IniFormat);
        if (settings.contains(key) != (step == 1)
            || settings.value(key).toString() != (step == 1 ? text : QString())) {
            std::fprintf(stderr, "draft value: step %d\n", step);
            return false;
        }

        if (step == 0) {
            settings.setValue(key, text);
        } else if (step == 1) {
            settings.remove(key);
        }
        settings.sync();

        if (settings.status() != QSettings::NoError) {
            return false;
        }
    }

    return true;
}

/**
 * Установщик выполняет тест до упаковки. Вместо каталога пользователя берём
 * временный профиль с пробелами и проверяем отказ при подмене файла папкой.
 */
int main(int argc, char **argv) {
    QCoreApplication app(argc, argv);
    QTemporaryDir profile(QDir::tempPath() + QStringLiteral("/GrigDesk черновик XXXXXX"));
    if (!profile.isValid() || !WindowsDrafts::canSave(WindowsDrafts::location(profile.path()))
        || !reopen(profile.path())) {
        return 1;
    }

    const auto file = profile.filePath("drafts/chat.drafts");
    if (!rejectShared() || WindowsDrafts::canSave({})) {
        return 2;
    }

    if (!QFile::remove(file) || !QDir().mkdir(file)
        || !WindowsDrafts::location(profile.path()).isEmpty()
        || !WindowsDrafts::location({}).isEmpty()) {
        return 3;
    }

    std::puts("Windows draft checks passed");
    return 0;
}
