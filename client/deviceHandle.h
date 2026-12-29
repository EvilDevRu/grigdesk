#pragma once

#include <QFileDevice>
#ifdef Q_OS_WIN
#include <io.h>
#endif

/**
 * QFileDevice на Windows отдаёт индекс CRT. На границу с Go
 * передаём сам HANDLE полной ширины, на Unix сохраняем номер файла.
 */
inline qintptr deviceHandle(const QFileDevice &file) {
#ifdef Q_OS_WIN
    return file.handle() < 0 ? -1 : _get_osfhandle(file.handle());
#else
    return file.handle();
#endif
}
