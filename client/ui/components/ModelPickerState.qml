import QtQuick
import "../state"

QtObject {
    id: picker

    required property Catalog catalog
    required property var labels
    required property var favorites
    required property var recent
    required property string currentKey

    property string query: ""
    property string group: "all"
    property bool untrustedOnly: false

    // Ограничение относится ко всему списку, в том числе к поиску,
    // закреплённым и недавним моделям из обычного чата.
    readonly property var models: untrustedOnly
        ? catalog.selectable.filter(entry => entry.untrustedText) : catalog.selectable
    readonly property var providers: groups()
    readonly property bool multiple: providers.length > 1
    readonly property bool searching: !!query.trim()
    readonly property string active: searching || !hasGroup ? "all" : group
    readonly property bool hasGroup: group === "quick" || providers.some(p => p.key === group)
    readonly property var pins: known(favorites)
    readonly property var last: known([currentKey].concat(recent.filter(key => key !== currentKey)))
        .filter(m => !favorites.includes(catalog.key(m))).slice(0, 3)
    readonly property var rows: results()

    /**
     * Исполнитель без доступных моделей не занимает места в навигации.
     * Группы и счётчики учитывают настройку показа предыдущих версий.
     */
    function groups() {
        const byId = new Map()
        for (const model of models) {
            if (!byId.has(model.provider)) {
                byId.set(model.provider, {
                    key: "provider:" + model.provider,
                    id: model.provider,
                    label: model.providerName || model.provider,
                    color: model.providerColor || "",
                    entries: []
                })
            }
            byId.get(model.provider).entries.push(model)
        }
        return Array.from(byId.values())
    }

    function known(keys) {
        return keys.map(key => models.find(model => catalog.key(model) === key)).filter(Boolean)
    }

    function reset() {
        query = ""
        group = multiple && (pins.length || last.length > 1) ? "quick" : "all"
    }

    function normalize(value) {
        return value.toLowerCase().replace(/[\s._/:+\-]+/g, "")
    }

    /**
     * Поиск временно охватывает весь каталог. Человек может ввести часть имени
     * исполнителя, идентификатор или прежнее имя модели в любом порядке.
     */
    function matches() {
        const terms = query.trim().split(/\s+/).map(term => normalize(term)).filter(Boolean)
        return models.filter(model => {
            const names = [model.provider, model.providerName, model.name, model.id]
                .concat(model.aliases || []).filter(Boolean).map(name => normalize(name))
            return terms.every(term => names.some(name => name.includes(term)))
        })
    }

    /**
     * Заголовок принадлежит первой строке группы, поэтому стрелки всегда ведут
     * к выбираемой модели, в том числе через границу разделов.
     */
    function block(title, entries, mixed = false) {
        return entries.map((entry, index) => ({
            heading: index === 0 ? title : "",
            key: catalog.key(entry),
            entry: entry,
            mixed: mixed
        }))
    }

    /**
     * Быстрый выбор исключает повтор закреплённой модели среди недавних.
     * При одном исполнителе все варианты помещаются в один список со звёздами сверху.
     */
    function results() {
        if (searching) {
            const found = matches()
            return block(labels.modelResults + " · " + found.length, found, multiple)
        }
        if (!multiple) {
            const rest = models.filter(m => !favorites.includes(catalog.key(m)))
            return block(providers[0]?.label || "", pins.concat(rest))
        }
        if (active === "quick") {
            return block(labels.modelFavorites, pins, true).concat(block(labels.modelRecent, last, true))
        }

        let result = []
        for (const provider of providers) {
            if (active === "all" || provider.key === active) {
                result = result.concat(block(provider.label, provider.entries))
            }
        }
        return result
    }
}
