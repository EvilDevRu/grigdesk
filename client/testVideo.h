#pragma once

#include <QProcess>
#include <QStandardPaths>

/**
 * Короткая синтетическая запись с движением. Ограничиваем число потоков,
 * не читаем файлы, микрофон и камеру пользователя.
 */
inline bool sampleVideo(const QString &path) {
    const auto ffmpeg = QStandardPaths::findExecutable("ffmpeg");
    if (ffmpeg.isEmpty()) {
        return false;
    }
    const QStringList args = {
        "-hide_banner", "-loglevel", "error", "-f", "lavfi", "-i", "testsrc2=size=480x270:rate=12",
        "-f", "lavfi", "-i", "anullsrc=r=44100:cl=mono",
        "-t", "4", "-c:v", "mpeg4", "-threads", "1", "-q:v", "6", "-c:a", "aac", path
    };
    return QProcess::execute(ffmpeg, args) == 0;
}
