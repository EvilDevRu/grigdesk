#pragma once

#include <QDir>
#include <QFile>
#include <QFileInfo>
#include <QScopeGuard>
#include <QSettings>
#include <QStandardPaths>
#include <QUuid>
#include <QUrl>
#include <qt_windows.h>
#include <aclapi.h>

namespace WindowsDrafts {

/**
 * В Windows флаги группы в QFileInfo не показывают действительный доступ к тексту.
 * Системе и администраторам доверяем, остальным разрешаем только метаданные Qt.
 */
inline bool privateAccess(PACL acl, PSID user, bool directory) {
    if (!acl) {
        return false;
    }

    constexpr DWORD metadata = READ_CONTROL | FILE_READ_ATTRIBUTES | SYNCHRONIZE;
    bool writable = false;

    for (DWORD i = 0; i < acl->AceCount; ++i) {
        void *entry = nullptr;
        if (!GetAce(acl, i, &entry)) {
            return false;
        }

        const auto ace = static_cast<ACCESS_ALLOWED_ACE *>(entry);
        if (ace->Header.AceType != ACCESS_ALLOWED_ACE_TYPE) {
            return false;
        }

        const auto sid = &ace->SidStart;
        if (EqualSid(sid, user)) {
            const auto flags = ace->Header.AceFlags;
            if (!(flags & INHERIT_ONLY_ACE) && (!directory || (flags & OBJECT_INHERIT_ACE))
                && (ace->Mask & FILE_WRITE_DATA) && (ace->Mask & FILE_READ_DATA)) {
                writable = true;
            }
        } else if ((ace->Mask & ~metadata) && !IsWellKnownSid(sid, WinLocalSystemSid)
                   && !IsWellKnownSid(sid, WinBuiltinAdministratorsSid)) {
            return false;
        }
    }

    return writable;
}

/**
 * Проверяем тип, владельца и список доступа по одному дескриптору.
 * Точки перенаправления и дополнительные имена файла не подходят для черновиков.
 */
inline bool privateEntry(const QString &path, bool directory) {
    const auto name = QDir::toNativeSeparators(path).toStdWString();
    const auto flags = FILE_FLAG_OPEN_REPARSE_POINT | FILE_FLAG_BACKUP_SEMANTICS;
    const auto share = FILE_SHARE_READ | FILE_SHARE_WRITE | FILE_SHARE_DELETE;
    const auto file = CreateFileW(name.c_str(), READ_CONTROL | FILE_READ_ATTRIBUTES, share,
                                  nullptr, OPEN_EXISTING, flags, nullptr);

    if (file == INVALID_HANDLE_VALUE) {
        return false;
    }
    const auto close = qScopeGuard([&] {
        CloseHandle(file);
    });

    BY_HANDLE_FILE_INFORMATION info{};
    if (!GetFileInformationByHandle(file, &info) || (info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT)
        || bool(info.dwFileAttributes & FILE_ATTRIBUTE_DIRECTORY) != directory
        || (!directory && info.nNumberOfLinks != 1)) {
        return false;
    }

    alignas(TOKEN_USER) unsigned char token[sizeof(TOKEN_USER) + SECURITY_MAX_SID_SIZE];
    DWORD size = 0;
    if (!GetTokenInformation(GetCurrentProcessToken(), TokenUser, token, sizeof(token), &size)) {
        return false;
    }

    const auto user = reinterpret_cast<TOKEN_USER *>(token)->User.Sid;
    const auto fields = OWNER_SECURITY_INFORMATION | DACL_SECURITY_INFORMATION;
    PSID owner = nullptr;
    PACL acl = nullptr;
    PSECURITY_DESCRIPTOR descriptor = nullptr;

    if (GetSecurityInfo(file, SE_FILE_OBJECT, fields, &owner, nullptr, &acl, nullptr,
                        &descriptor) != ERROR_SUCCESS) {
        return false;
    }
    const auto release = qScopeGuard([&] {
        LocalFree(descriptor);
    });

    return owner && (EqualSid(owner, user) || IsWellKnownSid(owner, WinBuiltinAdministratorsSid))
        && privateAccess(acl, user, directory);
}

/**
 * QSettings с системным форматом возвращает путь реестра. Для текста нужен файл
 * в локальном профиле и закрытый каталог для временной копии при сохранении.
 */
inline QUrl location(const QString &root = QStandardPaths::writableLocation(
                         QStandardPaths::AppLocalDataLocation)) {
    if (root.isEmpty() || !QDir::isAbsolutePath(root) || !QDir().mkpath(root)) {
        return {};
    }

    const auto access = QFile::ReadOwner | QFile::WriteOwner;
    const auto folder = QDir(root).filePath("drafts");
    if (!QFileInfo::exists(folder) && !QDir().mkdir(folder, access | QFile::ExeOwner)) {
        return {};
    }

    if (!privateEntry(folder, true)) {
        return {};
    }

    const auto path = QDir(folder).filePath("chat.drafts");
    if (!QFileInfo::exists(path)) {
        QFile file(path);
        if (!file.open(QFile::WriteOnly | QFile::NewOnly, access)) {
            return {};
        }
    }

    if (!QFileInfo(path).isWritable() || !privateEntry(path, false)) {
        return {};
    }

    return QUrl::fromLocalFile(path);
}

/**
 * При синхронизации Qt заменяет файл целиком. В Wine копия иногда получает
 * общий доступ даже в закрытой папке. До загрузки черновиков проверяем такую
 * замену на служебной метке без пользовательского текста.
 */
inline bool canSave(const QUrl &location) {
    if (location.isEmpty()) {
        return false;
    }

    QFile probe(location.toLocalFile() + "." + QUuid::createUuid().toString(QUuid::Id128));
    if (!probe.open(QFile::WriteOnly | QFile::NewOnly, QFile::ReadOwner | QFile::WriteOwner)) {
        return false;
    }
    probe.close();
    const auto cleanup = qScopeGuard([&] {
        probe.remove();
    });

    QSettings settings(probe.fileName(), QSettings::IniFormat);
    settings.setValue("probe", true);
    settings.sync();

    return settings.status() == QSettings::NoError && privateEntry(probe.fileName(), false);
}

}
