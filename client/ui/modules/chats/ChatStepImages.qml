pragma ComponentBehavior: Bound
import QtQuick

// Живой ход и его итог принадлежат разным частям ленты. Превью создаём
// в контексте разговора, чтобы передать сам кадр между двумя строками.
Item {
    id: images
    required property var desk
    required property Pages pages

    readonly property var pending: new Map()
    visible: false

    /**
     * Итог может прийти как до исчезновения индикатора, так и после.
     * Забрать превью можно один раз и только у того же вызова с тем же путём.
     */
    function attach(slot, run, key, live) {
        const token = run && key ? JSON.stringify([desk.port, desk.chatId, run, key]) : ""
        const previous = pending.get(token)

        if (!live && previous && previous.sourcePath === slot.path) {
            pending.delete(token)
            previous.parent = slot

            return previous
        }

        const picture = factory.createObject(images, {
            parent: slot,
            part: {path: slot.path},
            runId: run,
            token: live ? token : ""
        })

        if (live && token && picture) {
            pending.set(token, picture)
        }

        return picture
    }

    /**
     * Скрытие шага освобождает его сразу. После завершения хода даём
     * фоновой сверке время принести итог, даже если сеть на время пропала.
     */
    function release(slot) {
        const picture = slot.picture

        if (!picture || picture.parent !== slot) {
            return
        }

        picture.parent = null

        if (pending.get(picture.token) !== picture || desk.session.progress?.turn?.runId === picture.runId) {
            discard(picture)
        }
    }

    function discard(picture) {
        if (pending.get(picture.token) === picture) {
            pending.delete(picture.token)
        }

        picture.destroy()
    }

    Connections {
        target: images.pages

        /**
         * При сбросе истории сразу снимаем кадры, ожидающие итога.
         * Остальные ещё показаны в ленте и освободятся вместе со своими строками.
         */
        function onBeforeChange(change) {
            if (change !== "reset") {
                return
            }

            for (const picture of images.pending.values()) {
                if (!picture.parent) {
                    picture.destroy()
                }
            }

            images.pending.clear()
        }
    }

    Component {
        id: factory
        MessageImage {
            id: picture
            required property string token
            required property string runId
            desk: images.desk
            width: parent ? parent.width : 0
            Timer {
                interval: 5000
                running: !picture.parent
                onTriggered: images.discard(picture)
            }
        }
    }
}
