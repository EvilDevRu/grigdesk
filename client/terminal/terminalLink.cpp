#include "terminalLink.h"

#include <QPointer>
#include <QThreadPool>
#include <QtConcurrentRun>

#include "libgrigdesk_core.h"

// Рабочее чтение удерживает дескриптор, но не объект окна. Отмена
// прерывает чтение до освобождения последней копии ссылки на канал.
struct TerminalLink::Handle {
    uintptr_t value;

    Handle(int port, QByteArray id) : value(GrigdeskAttach(port, id.data())) {
    }

    ~Handle() {
        if (value) {
            GrigdeskRelease(value);
        }
    }
};

/**
 * После каждого фрагмента ждём, пока интерфейс разберёт его. Поток
 * вывода не может забить очередь событий Qt бесконечной серией сигналов.
 */
TerminalLink::TerminalLink(int port, const QString &id)
    : handle(std::make_shared<Handle>(port, id.toUtf8())) {
    connect(&job, &QFutureWatcher<Result>::finished, this, [this]() {
        const auto result = job.result();
        if (result.status == -1) {
            emit disconnected();
            return;
        }
        QPointer<TerminalLink> alive(this);
        if (result.status == -2) {
            emit sessionsChanged();
        } else if (result.status == 0) {
            emit connected();
        } else {
            emit output(result.bytes);
        }
        if (alive) {
            read();
        }
    });
}

TerminalLink::~TerminalLink() {
    if (handle->value) {
        GrigdeskDetach(handle->value);
    }
}

/**
 * Длительное ожидание байтов не занимает общий пул чатов. События
 * сервера проходят отдельно от байтов вывода эмулятора.
 */
void TerminalLink::read() {
    static QThreadPool workers;
    job.setFuture(QtConcurrent::run(&workers, [owner = handle]() -> Result {
        if (!owner->value) {
            return {};
        }
        QByteArray buffer(32 * 1024, Qt::Uninitialized);
        const int n = GrigdeskReceive(owner->value, buffer.data(), buffer.size());
        buffer.resize(qMax(0, n));
        return {n, buffer};
    }));
}

bool TerminalLink::input(QByteArray data) {
    return handle->value && GrigdeskInput(handle->value, data.data(), data.size());
}

bool TerminalLink::resize(QSize size) {
    return handle->value && GrigdeskResize(handle->value, size.width(), size.height());
}
