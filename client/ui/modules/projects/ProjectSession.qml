import QtQuick
import "../../state"

QtObject {
    id: session
    required property var desk
    required property var nav
    required property var events
    required property var prompt
    readonly property var labels: desk.labels
    readonly property ProjectForm form: ProjectForm {}
    readonly property Channel directory: Channel { reader: session.desk.readers.projectsList }
    readonly property Channel detail: Channel { reader: session.desk.readers.projectDetail }
    readonly property Channel status: Channel { reader: session.desk.readers.projectStatus }
    readonly property Channel checking: Channel { reader: session.desk.readers.projectCheck }
    readonly property Channel links: Channel { reader: session.desk.readers.projectLinks }
    readonly property Channel config: Channel { reader: session.desk.readers.projectConfig }
    readonly property Channel writer: Channel { reader: session.desk.readers.projectWrite }
    readonly property Operation operation: Operation {
        registry: session.desk.operations
        running: session.writing
        label: session.labels.projectSaving
        description: session.form.title
        symbol: "folder"
        onActivate: session.nav.section = "projects"
    }

    property bool mounted: false
    property bool archive: false
    property bool opened: false
    property bool split: false
    property int tab: 0
    property string selected: ""
    property var projects: []
    property string search: ""
    property bool byName: false
    property var statuses: []
    property var dependencies: null
    property var groups: null
    property string failure: ""
    property string listFailure: ""
    property string gitFailure: ""
    property string linkFailure: ""
    property string configFailure: ""
    readonly property var item: form.original
    readonly property bool dirty: form.dirty
    readonly property bool writing: writer.busy
    readonly property bool writable: !archive && !writing && !directory.busy && ready
    readonly property bool ready: !!item || form.creating
    readonly property var scoped: projects.filter(p => !!p.archivedAt === archive)
    readonly property var copies: form.repos.map((r, i) => copy(r, i))
    readonly property var primary: copies.find(r => r.key === form.preferred)
    signal configured()

    /**
     * В строке черновика не показываем ветку от другого пути или метки.
     * Порядок индексов здесь всегда соответствует паспорту, а не сортировке списка.
     */
    function copy(repo, index) {
        const saved = item?.repos?.find(r => repo.key === r.key && repo.dir === r.dir)
        const state = saved && statuses.find(s => s.key === repo.key && s.dir === repo.dir)

        return Object.assign({
            index,
            key: repo.key,
            dir: repo.dir,
            fixed: index < form.fixed,
            primary: form.preferred === repo.key,
            saved: !!saved,
            state: !saved ? "draft" : saved.exists ? "" : "missing"
        }, state || {})
    }

    /**
     * Вся навигация использует исходный контекст каталога. Пока окно
     * сохраняет изменения, ни читающая очередь, ни новый выбор не заменяют его.
     */
    function request(channel, kind, done, failed, args = {}) {
        const query = {
            module: "projects",
            kind,
            project: selected
        }

        channel.start(Object.assign(query, args), done, failed)
    }

    function stopReads() {
        for (const channel of [detail, status, checking, links, config]) {
            channel.reset()
        }
    }

    // При выгрузке страницы снимаем только чтения. Черновик и канал
    // записи принадлежат окну и остаются доступны из других разделов.
    function leave() {
        mounted = false
        directory.reset()
        stopReads()
    }

    /**
     * Изменение порта отзывает и скрытые данные. Оболочка не разрешает
     * смену подключения с несохранённым черновиком или выполняющейся записью.
     */
    function clear() {
        directory.reset()
        stopReads()
        projects = []
        selected = ""
        search = ""
        archive = false
        opened = false
        listFailure = ""
        reset(null)
        if (mounted) {
            load()
        }
    }

    /**
     * При возврате из редактора запрашиваем свежий Git. Черновик и его
     * исходную ревизию сохраняем до явного принятия или отмены изменений.
     */
    function enter() {
        mounted = true
        if (writing) {
            return
        }
        if (dirty) {
            readTab()
        } else {
            load()
        }
    }

    /**
     * Сначала выбираем прежнюю карточку, затем проект текущего чата.
     * На узком экране чтение паспорта начинается только по выбору строки.
     */
    function load() {
        if (dirty || writing) {
            return
        }

        reset(null, false, true)
        listFailure = ""
        request(directory, "list", rows => {
            projects = rows
            if (desk.localMode) {
                publish()
            }
            const preferred = selected || desk.selected?.workdir?.projectId
            const row = scoped.find(r => r.id === preferred) || scoped[0]

            if ((opened || split) && row) {
                select(row.id, opened, row.id === selected)
            } else {
                reset(null)
                opened = false
            }
        }, error => listFailure = error)
    }

    // В выпадающие списки попадают только активные проекты и ключи.
    // Состояние диска и профиль фабрики остаются внутри текущего раздела.
    function publish() {
        desk.catalog.projects = projects.filter(p => !p.archivedAt).map(p => ({
            id: p.id,
            title: p.title,
            icon: p.icon || "",
            repos: p.repos.map(r => ({key: r.key}))
        }))
    }

    /**
     * Сбрасываем результаты до загрузки следующего паспорта. PageReader
     * отклонит поздние ответы даже при совпадающем идентификаторе проекта.
     */
    function reset(entry, creating = false, keepTab = false) {
        stopReads()
        statuses = []
        groups = null
        dependencies = null
        failure = ""
        configFailure = ""
        gitFailure = ""
        linkFailure = ""
        form.load(entry, creating)
        if (!keepTab) {
            tab = creating ? 1 : 0
        }
    }

    /**
     * Если проект успели архивировать или вернуть, показываем его уже
     * в верной группе и сразу меняем набор разрешённых действий.
     */
    function select(id, show = true, keepTab = false) {
        reset(null, false, keepTab)
        selected = id
        opened = show
        request(detail, "detail", entry => {
            archive = !!entry.archivedAt
            projects = projects.map(p => p.id === id ? entry : p)
            form.load(entry)
            readTab()
        }, error => failure = error)
    }

    // Повторный выбор той же карточки не затирает введённые данные.
    // После возврата с узкого экрана обновляем данные выбранной вкладки.
    function pick(id) {
        if (selected === id && item) {
            if (!opened && !split) {
                readTab()
            }

            opened = true
        } else {
            guard(() => select(id))
        }
    }

    /**
     * Пустое состояние — самостоятельный сценарий создания. Существующую
     * карточку оставляем в списке, но убираем её поля, профиль и связи.
     */
    function create() {
        guard(() => {
            reset(null, true)
            archive = false
            opened = true
        })
    }

    // Выбор архива отделён от выбора карточки. На телефоне показываем
    // список, на широком экране сразу загружаем его первую запись.
    function setScope(value) {
        if (archive === value) {
            return
        }

        guard(() => {
            archive = value
            opened = false
            selected = ""
            reset(null)
            if (split && scoped.length) {
                select(scoped[0].id, false)
            }
        })
    }

    /**
     * Только явное подтверждение заменяет изменённый паспорт. Переход
     * в другие разделы не требует решения: черновик остаётся в этом окне.
     */
    function guard(next) {
        if (writing || directory.busy) {
            return
        }
        if (!dirty) {
            next()
            return
        }

        prompt.show(labels.editorUnsaved, labels.projectDiscardHint, labels.editorDiscard, () => {
            reset(item, false, true)
            next()
        })
    }

    // После отмены перечитываем сохранённую версию, в том числе после
    // конфликта. При создании нового проекта возвращаемся в каталог.
    function revert() {
        const creating = form.creating
        guard(() => {
            if (creating) {
                opened = false
                load()
            } else if (selected) {
                select(selected, opened, true)
            }
        })
    }

    /**
     * Не закрываем окно поверх записи. После подтверждения запускаем штатное
     * закрытие повторно, чтобы оно также проверило файлы редактора.
     */
    function allowClose() {
        if (writing) {
            events.problem("projectSaving", false)
            return false
        }
        if (dirty) {
            guard(() => desk.close())
            return false
        }

        return true
    }

    /**
     * Проверку связей и конфигурацию запрашиваем только на их вкладках.
     * Профиль проекта в архиве не меняется и в форме недоступен.
     */
    function readTab() {
        if (!item || !mounted || writing) {
            return
        }
        if (tab === 0 && !archive && item.repos.length) {
            statuses = []
            gitFailure = ""
            const repos = item.repos.map(r => ({
                key: r.key,
                dir: r.dir
            }))

            request(status, "status", rows => statuses = rows, error => gitFailure = error, {repos})
        } else if (tab === 2) {
            linkFailure = ""
            dependencies = null
            request(links, "dependencies", data => dependencies = data, error => linkFailure = error)
        } else if (tab === 3 && !archive && item.profile.present) {
            configFailure = ""
            request(config, "config", data => groups = data, error => configFailure = error)
        }
    }

    // Вкладки разделяют один черновик. Данные профиля и связей запрашиваем
    // только при фактической смене вкладки или явном обновлении.
    function showTab(index) {
        if (tab !== index) {
            tab = index
            readTab()
        }
    }

    /**
     * Ответ принадлежит окну даже после ухода со страницы. При ошибке
     * сохраняем все поля формы, не меняя базовую ревизию для следующей сверки.
     */
    function submit(kind, args, done) {
        if (writing || directory.busy) {
            return
        }

        failure = ""
        request(writer, kind, done, error => {
            failure = error
            if (error === "projectBlocked" && tab === 2 && (kind === "archive" || kind === "delete")) {
                readTab()
            }
            if (!mounted) {
                events.problem(error, false)
            }
        }, args)
    }

    // Версию берём только из загруженного паспорта. Создание не передаёт
    // номер предыдущего проекта даже при сохранённом выделении в каталоге.
    function save() {
        if (!writable || !dirty || form.error) {
            return
        }
        const args = {
            project: form.project,
            passport: form.payload()
        }

        if (!form.creating) {
            args.revision = item.revision
        }

        submit(form.creating ? "create" : "save", args, entry => apply(entry, false))
    }

    /**
     * Удаление доступно только из проверенной карточки архива. Подтверждение
     * привязано к её версии и не переносится на новый выбор при обновлении.
     */
    function lifecycle(kind) {
        if (!item || dirty || writing || (kind === "archive" && !dependencies?.archivable)
                || (kind === "delete" && (!archive || !dependencies?.deletable))) {
            return
        }
        const action = kind === "restore" ? labels.restore
            : kind === "archive" ? labels.toArchive : labels.projectDelete
        const body = kind === "restore" ? labels.projectRestoreHint
            : kind === "archive" ? labels.projectArchiveHint : labels.projectDeleteHint
        const card = item
        prompt.show(action + " · " + card.title, body, action, () => {
            if (card === item) {
                const args = {
                    revision: card.revision,
                    confirmed: true
                }

                submit(kind, args, result => apply(kind === "delete" ? null : result, true))
            }
        })
    }

    /**
     * Публикуем новый паспорт сразу, чтобы чат и редактор получили нужные
     * метки до следующего ручного обновления общего каталога.
     */
    function apply(entry, moved) {
        const fresh = form.creating
        const id = entry?.id || selected
        projects = fresh ? [entry].concat(projects)
            : projects.map(p => p.id === id ? entry : p).filter(Boolean)
        if (entry) {
            archive = !!entry.archivedAt
        }

        selected = entry?.id || ""
        if (fresh || moved) {
            search = ""
        }

        reset(entry, false, !fresh && !moved)
        publish()
        desk.catalog.refreshWorkspace()
        if (!entry) {
            opened = false
            if (mounted && split && scoped.length) {
                select(scoped[0].id, false)
            }
        } else {
            readTab()
        }
    }

    // Изменение путей профиля меняет и состав паспорта. После такой записи
    // обновляем списки в чатах и редакторе и перечитываем текущий проект.
    function configure(edit) {
        if (writable && item && !dirty) {
            const args = {
                edit,
                confirmed: true
            }

            submit("configure", args, result => {
                groups = result
                configured()

                if ("PROFILE_TRIAGE_REPOS" in edit.to) {
                    desk.catalog.refreshWorkspace()
                    if (mounted) {
                        load()
                    }
                }
            })
        }
    }
}
