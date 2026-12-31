import QtQuick

// Метаданные встроенных модулей приходят с сервера вместе с формой.
// Новые поля незнакомой версии сервера показываем с его пояснениями.
QtObject {
    required property var catalogs
    required property string language
    readonly property var original: catalogs?.ru
    readonly property var target: catalogs?.[language]

    // Имена ключей берём из схемы, никогда из значений контролов.
    // При изменении исходной фразы старый перевод мог бы скрыть важное условие.
    function translated(text, source, replacement) {
        return text && text === source && typeof replacement === "string" && replacement
            ? replacement : text
    }

    // Для внешних плагинов показываем манифест без замен, даже если
    // их имена и поля полностью совпали с одним из встроенных модулей.
    function plugin(card) {
        const source = card.system && original?.builtinPlugins?.[card.id]
        const local = target?.builtinPlugins?.[card.id]
        if (!source || !local) {
            return card
        }

        return Object.assign({}, card, {
            name: translated(card.name, source.name, local.name),
            description: translated(card.description, source.description, local.description)
        })
    }

    // Имя места в окне записано в манифесте через точки. В каталоге
    // этому имени соответствует путь от pluginSlots до строковой подписи.
    function slotLabel(catalog, id) {
        let label = catalog?.pluginSlots

        for (const part of id.split(".")) {
            if (!label || typeof label !== "object" || !Object.prototype.hasOwnProperty.call(label, part)) {
                return null
            }
            label = label[part]
        }

        return typeof label === "string" ? {label} : null
    }

    // Ключи слотов, включения плагина и его полей различаются.
    // У нескольких исполнителей есть общий переключатель с общей подписью.
    function entry(catalog, card, key, plugin) {
        if (plugin) {
            if (!card.system) {
                return null
            }

            const slot = card.id + "/slot/"
            if (key.startsWith(slot)) {
                return slotLabel(catalog, key.slice(slot.length))
            }

            const prefix = card.id + "/field/"
            return key.startsWith(prefix)
                ? catalog?.builtinPlugins?.[card.id]?.fields?.[key.slice(prefix.length)] : null
        }
        const adapter = catalog?.builtinProviders?.[card.id]
        if (!adapter || !key.startsWith(card.id + "/")) {
            return null
        }

        const id = key.slice(card.id.length + 1)
        if (id === "blockDirectSsh") {
            return {
                label: catalog.blockDirectSsh,
                hint: catalog.blockDirectSshHint
            }
        }
        return adapter.settings?.[id]
    }

    // Обзор, поиск и сверка изменений используют одни и те же подписи.
    // Серверная схема и текст подтверждения для записи остаются неизменными.
    function field(card, item, plugin) {
        const source = entry(original, card, item.key, plugin)
        const local = entry(target, card, item.key, plugin)
        if (!source || !local) {
            return item
        }

        return Object.assign({}, item, {
            label: translated(item.label, source.label, local.label),
            hint: translated(item.hint, source.hint, local.hint)
        })
    }

    // Сравниваем всё предупреждение, в том числе дополнение для текущего режима.
    // Перед записью Go сверяет исходный текст с актуальным ответом сервера.
    function confirmation(field, on) {
        const message = on ? field.confirmOn : field.confirmOff
        if (!message || field.resource !== "providers" || !original?.builtinProviders?.[field.entity]) {
            return message
        }

        if (!on && field.key === field.entity + "/blockDirectSsh") {
            const key = message === original.kimiAllowDirectSshConfirm
                ? "kimiAllowDirectSshConfirm" : "allowDirectSshConfirm"
            return translated(message, original[key], target?.[key])
        }
        if (on && field.key === field.entity + "/allowDirectDb") {
            return translated(message, original.builtinProviderText?.[field.entity]?.directDbConfirm,
                target?.builtinProviderText?.[field.entity]?.directDbConfirm)
        }
        return message
    }
}
