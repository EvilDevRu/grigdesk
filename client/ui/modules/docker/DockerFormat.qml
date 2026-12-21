import QtQuick

// Подписи зависят от активного языка. Имена, команды и прочие данные
// сервера никогда не служат ключами общего каталога переводов.
QtObject {
    id: fmt
    required property var labels
    required property string language

    readonly property var categories: ({
        containers: labels.dockerContainers,
        images: labels.dockerImages,
        volumes: labels.dockerVolumes,
        networks: labels.dockerNetworks,
        cleanup: labels.dockerCleanup,
        buildCache: labels.dockerBuildCache
    })
    readonly property var icons: ({
        containers: "cube",
        images: "layers",
        volumes: "db",
        networks: "network",
        cleanup: "clean",
        buildCache: "layers"
    })
    readonly property var commands: ({
        start: labels.dockerStart,
        restart: labels.dockerRestart,
        stop: labels.stop,
        pause: labels.dockerPause,
        unpause: labels.dockerUnpause,
        kill: labels.dockerKill,
        remove: labels.dockerRemove,
        prune: labels.dockerPrune
    })
    readonly property var symbols: ({
        start: "play",
        restart: "restart",
        stop: "stop",
        pause: "pause",
        unpause: "play",
        kill: "close",
        remove: "archive",
        prune: "clean"
    })

    function clock(at) {
        return at ? Qt.formatDateTime(new Date(at), "hh:mm:ss") : "—"
    }

    function date(at) {
        return at && !at.startsWith("0001-") ? Qt.formatDateTime(new Date(at), "dd.MM.yyyy hh:mm:ss") : "—"
    }

    function number(value, digits = 1) {
        const text = value.toFixed(digits).replace(/\.0+$/, "")
        return language === "ru" ? text.replace(".", ",") : text
    }

    // Неизвестный объём отличается от нулевого. Используем те же
    // двоичные единицы, что и у индикаторов памяти в шапке окна.
    function bytes(value) {
        if (!Number.isFinite(value) || value < 0) {
            return "—"
        }
        const units = [labels.dockerBytes, labels.dockerKiB, labels.dockerMiB,
                       labels.dockerGiB, labels.dockerTiB]
        let i = 0
        while (value >= 1024 && i < units.length - 1) {
            i++
            value /= 1024
        }
        return number(value, i > 0 && value < 100 ? 1 : 0) + " " + units[i]
    }

    function group(rows, brief = false) {
        const live = rows.filter(c => c.state === "running").length
        const title = brief ? labels.dockerShortCount : labels.dockerProjectCount
        return title.replace("{current}", live).replace("{total}", rows.length)
    }

    function stopped(c) {
        return ["exited", "created", "dead"].includes(c.state)
    }

    // Неизвестное состояние показываем дословно. Проверка здоровья
    // важнее обычной зелёной подписи работающего контейнера.
    function status(c) {
        if (c.state === "running") {
            return c.health === "unhealthy" ? labels.dockerUnhealthy : labels.dockerRunning
        }
        switch (c.state) {
        case "exited":
            return labels.dockerStopped
        case "paused":
            return labels.dockerPaused
        case "restarting":
            return labels.dockerRestarting
        case "created":
            return labels.dockerCreated
        default:
            return c.state
        }
    }

    // Короткое время используется у автономного примера. Статус демона
    // сохраняем целиком, в том числе подробности последнего завершения.
    function uptime(c) {
        const match = /^Up (\d+)m$/.exec(c.status)
        if (!match) {
            return c.status
        }
        const minutes = Number(match[1])
        const hours = Math.floor(minutes / 60)
        const parts = []
        if (hours >= 24) {
            parts.push(Math.floor(hours / 24) + " " + labels.dockerDay)
        }
        if (hours % 24) {
            parts.push((hours % 24) + " " + labels.dockerHour)
        }
        if (minutes % 60) {
            parts.push((minutes % 60) + " " + labels.dockerMinute)
        }
        return parts.join(" ")
    }

    function port(entry) {
        return (entry.ports || []).find(p => p.published > 0)
    }

    function title(kind, item) {
        return kind === "images" ? item.tags?.[0] || labels.dockerNoTag : item.name || ""
    }

    function shortId(id) {
        return id.replace(/^sha256:/, "").slice(0, 12)
    }

    function removable(kind, item, settings) {
        if (kind === "networks") {
            return !item.builtin && !item.containers
        }
        return !item.inUse && (kind !== "volumes" || settings.allowVolumeRemoval)
    }

    function pruneName(key, allImages) {
        const names = {
            containers: labels.dockerPruneStopped,
            images: allImages ? labels.dockerPruneAll : labels.dockerPruneImages,
            volumes: labels.dockerPruneVolumes,
            networks: labels.dockerPruneNetworks,
            buildCache: labels.dockerPruneCache
        }
        return names[key]
    }
}
