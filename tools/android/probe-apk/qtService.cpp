#include <QJniObject>
#include <cstring>

#include "libgrigdesk_core.h"

static constexpr auto service = "local/grigdesk/client/LocalServerService";

/**
 * На запрос состояния не читаем ключ. Служба ещё раз проверяет принадлежность
 * процесса непосредственно перед чтением ключа для локальной сессии.
 */
static int accessService(char *output, int capacity) {
    if (!output) {
        return QJniObject::callStaticMethod<jint>(service, "status", "()I");
    }

    auto key = QJniObject::callStaticObjectMethod(service, "windowKey", "()Ljava/lang/String;");
    if (!key.isValid()) {
        return -1;
    }

    auto bytes = key.toString().toLatin1();
    if (bytes.size() != capacity) {
        return -1;
    }

    std::memcpy(output, bytes.constData(), bytes.size());
    bytes.fill(0);
    return capacity;
}

void configureProbeService() {
    GrigdeskProbe(QJniObject::getStaticField<jint>(service, "SERVER_PORT"), accessService);
}
