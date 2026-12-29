#include "bridge.h"

#include <QByteArray>
#include <cstring>

#ifdef Q_OS_ANDROID
#include <QJniObject>
#include <QCoreApplication>

/**
 * У Android закрытая часть лежит под ключом AndroidKeyStore.
 * Ошибка Java возвращает отказ, без запасного хранения в открытом виде.
 */
static QByteArray accessVault(const char *input) {
    auto context = QNativeInterface::QAndroidApplication::context();
    auto text = QJniObject::fromString(QString::fromLatin1(input));
    auto result = QJniObject::callStaticObjectMethod("local/grigdesk/qtpreview/DeviceVault", "access",
        "(Landroid/content/Context;Ljava/lang/String;)Ljava/lang/String;",
        context.object(), text.object());
    if (!result.isValid()) {
        return {};
    }
    const auto value = result.toString();
    return value.isEmpty() ? QByteArray("") : value.toLatin1();
}
#elif defined(Q_OS_WIN)
#include <qt_windows.h>
#include <wincred.h>

/**
 * Пара ключа и сертификата принадлежит текущему пользователю Credential Manager.
 * Отличаем отсутствие записи от отказа Windows, чтобы сохранить прежнюю привязку.
 */
static QByteArray accessVault(const char *input) {
    wchar_t target[] = L"com.grigdesk.desktop/device";
    if (*input) {
        const auto size = std::strlen(input);
        if (size > CRED_MAX_CREDENTIAL_BLOB_SIZE) {
            return {};
        }
        CREDENTIALW item{};
        item.Type = CRED_TYPE_GENERIC;
        item.TargetName = target;
        item.Persist = CRED_PERSIST_LOCAL_MACHINE;
        item.CredentialBlob = reinterpret_cast<LPBYTE>(const_cast<char *>(input));
        item.CredentialBlobSize = DWORD(size);
        return CredWriteW(&item, 0) ? QByteArray(input) : QByteArray();
    }
    PCREDENTIALW item = nullptr;
    if (!CredReadW(target, CRED_TYPE_GENERIC, 0, &item)) {
        return GetLastError() == ERROR_NOT_FOUND ? QByteArray("") : QByteArray();
    }
    QByteArray value(reinterpret_cast<const char *>(item->CredentialBlob), item->CredentialBlobSize);
    CredFree(item);
    return value;
}
#elif defined(Q_OS_MACOS)
#include <Security/Security.h>

/**
 * Не заменяем ключ при гонке двух окон. Новая запись появляется только
 * после успешной проверки Keychain, отказ и отсутствие различимы для Go.
 */
static QByteArray accessVault(const char *input) {
    const void *keys[] = {kSecClass, kSecAttrService, kSecAttrAccount,
                          *input ? kSecValueData : kSecReturnData};
    CFDataRef data = *input ? CFDataCreate(nullptr, reinterpret_cast<const UInt8 *>(input),
                                           std::strlen(input)) : nullptr;
    const void *values[] = {kSecClassGenericPassword, CFSTR("com.grigdesk.desktop"), CFSTR("device"),
                            data ? CFTypeRef(data) : CFTypeRef(kCFBooleanTrue)};
    auto query = CFDictionaryCreate(nullptr, keys, values, 4,
                                    &kCFTypeDictionaryKeyCallBacks, &kCFTypeDictionaryValueCallBacks);
    CFTypeRef result = nullptr;
    const auto status = *input ? SecItemAdd(query, nullptr) : SecItemCopyMatching(query, &result);
    CFRelease(query);
    if (data) {
        CFRelease(data);
    }
    if (status != errSecSuccess) {
        return !*input && status == errSecItemNotFound ? QByteArray("") : QByteArray();
    }
    if (*input) {
        return QByteArray(input);
    }
    const auto stored = static_cast<CFDataRef>(result);
    QByteArray value(reinterpret_cast<const char *>(CFDataGetBytePtr(stored)), CFDataGetLength(stored));
    CFRelease(stored);
    return value;
}
#else
#include <QLibrary>

/**
 * Необязательный Secret Service нужен только для удалённой машины. В его отсутствие
 * клиент сохраняет локальный вход, а привязка останавливается до отправки кода.
 */
static QByteArray accessVault(const char *input) {
    using Schema = void *(*)(const char *, int, ...);
    using Lookup = char *(*)(void *, void *, void **, ...);
    using Store = int (*)(void *, const char *, const char *, const char *, void *, void **, ...);
    using Release = void (*)(void *);

    static QLibrary library("libsecret-1.so.0");
    const auto schemaNew = reinterpret_cast<Schema>(library.resolve("secret_schema_new"));
    const auto unref = reinterpret_cast<Release>(library.resolve("secret_schema_unref"));
    const auto lookup = reinterpret_cast<Lookup>(library.resolve("secret_password_lookup_sync"));
    const auto save = reinterpret_cast<Store>(library.resolve("secret_password_store_sync"));
    const auto release = reinterpret_cast<Release>(library.resolve("secret_password_free"));
    const auto errorFree = reinterpret_cast<Release>(library.resolve("g_error_free"));
    if (!schemaNew || !unref || !lookup || !save || !release || !errorFree) {
        return {};
    }

    constexpr auto attribute = "application";
    constexpr auto application = "local.grigdesk.qt";
    constexpr int stringType = 0;
    auto schema = schemaNew("local.grigdesk.qt.Device", 0, attribute, stringType, nullptr);
    if (!schema) {
        return {};
    }

    void *error = nullptr;
    QByteArray value;
    if (*input) {
        if (save(schema, nullptr, GRIGDESK_APP_NAME, input, nullptr, &error,
                 attribute, application, nullptr)) {
            value = input;
        }
    } else {
        char *stored = lookup(schema, nullptr, &error, attribute, application, nullptr);
        value = stored ? stored : "";
        if (stored) {
            release(stored);
        }
    }
    unref(schema);
    if (error) {
        errorFree(error);
        return {};
    }
    return value;
}
#endif

/**
 * Для C ABI различаем недоступную связку и первое обращение без ключа.
 * Буфер принадлежит Go и очищается после разбора пары сертификата с ключом.
 */
int deviceVault(const char *input, char *output, int capacity) {
    auto bytes = accessVault(input);
    if (bytes.isNull() || bytes.size() > capacity) {
        return -1;
    }
    const int size = int(bytes.size());
    std::memcpy(output, bytes.constData(), size);
    bytes.fill(0);
    return size;
}
