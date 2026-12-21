import QtQuick

QtObject {
    id: evidence

    required property var readers
    required property var queue
    required property bool demo
    property var draft: null
    property var cutting: null
    property string image: ""
    property string error: ""
    property bool loading: false
    property int requested: 0

    // Для открытого черновика сохраняем кадр и запрос в работе.
    // Повторный выбор после ошибки запускает загрузку заново.
    function show(item) {
        if (item === draft && (loading || image)) {
            return
        }

        readers.videoFrame.reset()
        draft = item
        image = ""
        error = ""
        loading = false
        if (!item?.frame || demo) {
            return
        }
        loading = true
        readers.videoFrame.fetch({
            module: "video",
            kind: "frame",
            name: item.frame.name
        })
    }

    function clear() {
        show(null)
        readers.videoClip.reset()
        cutting = null
    }

    // Не тратим ресурсы на нарезку невыбранных задач. При расширении
    // сохраняем предыдущий фрагмент до успешного ответа сервера.
    function cut(item, seconds) {
        if (cutting || !item || item.locked || item.at < 0 || !queue.ready) {
            return
        }
        requested = seconds
        cutting = item
        item.clipError = ""
        readers.videoClip.fetch({
            module: "video",
            kind: "clip",
            jobIds: queue.ids,
            at: item.at,
            window: seconds
        })
    }

    property Connections frameListener: Connections {
        target: evidence.readers.videoFrame
        function onReceived(page) {
            evidence.loading = false
            evidence.image = page.image || ""
            evidence.error = page.error || ""
        }
    }

    property Connections clipListener: Connections {
        target: evidence.readers.videoClip
        function onReceived(page) {
            const item = evidence.cutting
            evidence.cutting = null
            if (!item || item.locked) {
                return
            }
            if (!page.clip) {
                item.clipError = page.error || "videoNoClip"
                return
            }
            item.window = evidence.requested
            item.clip = page.clip
            item.includeClip = true
        }
    }
}
