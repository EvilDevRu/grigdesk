import QtQuick
import QtCore

QtObject {
    id: history

    required property int port
    required property var profile

    property Settings storage: Settings {
        id: store
        category: "chatModels"
        property string index: ""
    }
    readonly property var records: profile.decode(store.index)
    readonly property var current: records[String(port)] || {}
    readonly property var favorites: keys(current.favorites)
    readonly property var recent: keys(current.recent)

    function keys(values) {
        return Array.isArray(values) ? values.filter(key => typeof key === "string" && key) : []
    }

    /**
     * В локальных настройках остаются только пары исполнитель/модель.
     * Разные подключения, включая демо, не делят избранное и историю.
     */
    function save(pins, last) {
        const updated = Object.assign({}, records)
        updated[String(port)] = {
            favorites: pins,
            recent: last
        }
        store.index = JSON.stringify(updated)
        store.sync()
    }

    function toggle(key) {
        const pins = favorites.includes(key) ? favorites.filter(id => id !== key) : favorites.concat(key)
        save(pins, recent)
    }

    function remember(key) {
        if (key && key !== recent[0]) {
            save(favorites, [key].concat(recent.filter(id => id !== key)).slice(0, 20))
        }
    }
}
