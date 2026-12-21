import QtQuick

// Один черновик обслуживает вкладки паспорта и рабочих копий. В запрос
// не попадают результаты проверок каталогов, состояние Git и данные профиля.
QtObject {
    id: form
    property var original: null
    property bool creating: false
    property string title: ""
    property string identifier: ""
    property bool automatic: true
    property string description: ""
    property string icon: ""
    property var tags: []
    property string newTags: ""
    property var repos: []
    property string primary: ""
    property bool needsPrimary: false
    readonly property int fixed: original?.profile?.repos?.length || 0
    readonly property string project: creating && automatic ? suggestedId(title) : identifier
    readonly property var allTags: tags.concat(newTags.split(",").map(t => t.trim()).filter(Boolean))
    readonly property string preferred: primary || (!needsPrimary ? repos[0]?.key : "") || ""
    readonly property bool dirty: creating || (!!original && changed())
    readonly property string error: validate()

    /**
     * Переключение карточки создаёт независимый набор изменяемых полей.
     * Порядок папок сохраняем даже тогда, когда список отсортирован по Git.
     */
    function load(item, fresh = false) {
        original = item
        creating = fresh
        automatic = fresh
        identifier = item?.id || ""
        title = item?.title || ""
        description = item?.description || ""
        icon = item?.icon || ""
        tags = Array.from(item?.tags || [])
        newTags = ""
        repos = (item?.repos || []).map(r => ({
            key: r.key,
            dir: r.dir
        }))
        primary = item?.defaultRepoKey || ""
        needsPrimary = false
    }

    /**
     * Равенство проверяем по полям паспорта. После ручного возврата к
     * исходным значениям лишняя запись с повышением ревизии не нужна.
     */
    function changed() {
        const p = original

        return title !== p.title || description !== p.description || icon !== (p.icon || "")
            || primary !== (p.defaultRepoKey || "") || !!newTags.trim()
            || tags.length !== p.tags.length || tags.some((tag, i) => tag !== p.tags[i])
            || repos.length !== p.repos.length
            || repos.some((r, i) => r.key !== p.repos[i].key || r.dir !== p.repos[i].dir)
    }

    /**
     * Те же границы, что в projectsContracts.ts. Ключ существующего проекта
     * может начинаться с цифры, поэтому новое правило применяем только при создании.
     */
    function validate() {
        if (!title.trim() || title.length > 120) {
            return "projectTitleHint"
        }
        if (creating && !/^[a-z][a-z0-9_-]{0,40}$/.test(project)) {
            return "projectIdHint"
        }
        if (description.length > 2000) {
            return "projectDescriptionHint"
        }
        if (allTags.length > 20 || allTags.some(t => t.length > 32)) {
            return "projectTagsHint"
        }
        if (needsPrimary || (primary && !repos.some(r => r.key === primary))) {
            return "projectPickPrimary"
        }

        return ""
    }

    /**
     * Как в веб-форме, отбрасываем разделители и приводим кириллицу к
     * латинице. Ручной ввод идентификатора выключает автоподстановку.
     */
    function slug(text) {
        const letters = "абвгдеёжзийклмнопрстуфхцчшщъыьэюяєіїґў"
        const names = [
            "a", "b", "v", "g", "d", "e", "yo", "zh", "z", "i", "y", "k", "l",
            "m", "n", "o", "p", "r", "s", "t", "u", "f", "kh", "ts", "ch", "sh",
            "shch", "", "y", "", "e", "yu", "ya", "ye", "i", "yi", "g", "u"
        ]

        return text.normalize("NFC").toLowerCase()
            .replace(/[а-яёєіїґў]/g, c => names[letters.indexOf(c)])
            .normalize("NFKD").replace(/[\u0300-\u036f]/g, "")
            .replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "")
    }

    // Префикс обеспечивает букву в начале идентификатора. Для пустого
    // названия не подставляем искусственный ключ до первого ввода.
    function suggestedId(text) {
        const key = slug(text)
        const id = /^[a-z]/.test(key) ? key : ["project", key].filter(Boolean).join("-")

        return text.trim() ? id.slice(0, 41).replace(/-+$/g, "") : ""
    }

    /**
     * Для похожих путей оставляем отличительную часть в конце имени.
     * Номер конфликта должен поместиться в те же 16 символов метки.
     */
    function suggestedKey(dir, index = -1) {
        if (!dir.trim()) {
            return ""
        }
        const name = slug(dir.trim().replace(/\/+$/g, "").split("/").pop()) || "repo"
        const tail = name.slice(-17).match(/-(.+)$/)?.[1]
        const base = name.length <= 16 ? name : tail || name.slice(0, 16).replace(/-+$/g, "")
        let key = base
        for (let i = 2; repos.some((r, n) => n !== index && r.key === key); i++) {
            const suffix = "-" + i
            key = base.slice(0, 16 - suffix.length).replace(/-+$/g, "") + suffix
        }

        return key
    }

    function choose(key) {
        primary = key
        needsPrimary = false
    }

    /**
     * Редактирование метки сохраняет назначение основной папки. Префикс
     * профиля доступен только для чтения, добавления идут строго после него.
     */
    function put(index, key, dir) {
        const rows = repos.slice()

        if (index < 0 && rows.length < 32) {
            rows.push({
                key,
                dir
            })
        } else if (index >= fixed && index < rows.length) {
            if (rows[index].key === primary) {
                primary = key
            }
            rows[index] = {
                key,
                dir
            }
        }

        repos = rows
    }

    /**
     * Удаление ссылки не трогает файлы. Если удалена явно выбранная
     * папка, перед сохранением нужно указать другую из оставшихся.
     */
    function remove(index) {
        if (index < fixed || !repos[index]) {
            return
        }
        if (repos[index].key === primary) {
            primary = ""
            needsPrimary = true
        }

        repos = repos.filter((r, i) => i !== index)
        needsPrimary = needsPrimary && repos.length > 0
    }

    // Передаём только данные формы. Отсутствие поля icon сохраняет
    // изображение, явное значение null удаляет его из паспорта.
    function payload() {
        const body = {
            title: title.trim(),
            description: description.trim(),
            tags: allTags,
            repos,
            defaultRepoKey: primary || null
        }

        if (icon !== (original?.icon || "")) {
            body.icon = icon || null
        }

        return body
    }
}
