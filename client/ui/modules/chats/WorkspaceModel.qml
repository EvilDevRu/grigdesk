import QtQuick

/**
 * Чистые правила выбора рабочей области разговора. Компонент не обращается
 * к окну и серверу: по сохранённому workdir, каталогу и строке списка он
 * строит конечное назначение и проверяет, совпадает ли оно с текущим.
 */
QtObject {
    id: model

    /**
     * Приводим поля workdir к одному виду для сравнения. У проекта пустой
     * repoKey означает следование настройке проекта, а worktreePath без ключа
     * запрещён сервером, поэтому такие данные не превращаются в другое назначение.
     */
    function normalized(workdir) {
        const source = workdir || {}
        if (source.kind === "path") {
            return {kind: "path", path: String(source.path || "")}
        }
        if (source.kind === "project") {
            return {
                kind: "project",
                projectId: String(source.projectId || ""),
                repoKey: source.repoKey == null ? "" : String(source.repoKey),
                worktreePath: source.worktreePath == null ? "" : String(source.worktreePath)
            }
        }
        return {kind: "grigdesk"}
    }

    /**
     * Полный ключ конечного назначения. Совпадение имён репозиториев, веток
     * или пустых путей не делает два разных выбора одним и тем же действием.
     */
    function key(workdir) {
        const value = normalized(workdir)
        if (value.kind === "path") {
            return "path:" + value.path
        }
        if (value.kind === "project") {
            return "project:" + value.projectId + "|" + value.repoKey + "|" + value.worktreePath
        }
        return "grigdesk"
    }

    function same(left, right) {
        return key(left) === key(right)
    }

    /**
     * Копия сохранённого назначения для отправки команды. Явный repoKey,
     * worktreePath и произвольный путь сохраняются без потерь.
     */
    function copy(workdir) {
        const value = normalized(workdir)
        if (value.kind === "path") {
            return {kind: "path", path: value.path}
        }
        if (value.kind === "project") {
            const result = {
                kind: "project",
                projectId: value.projectId,
                repoKey: value.repoKey || null
            }
            if (value.worktreePath) {
                result.worktreePath = value.worktreePath
            }
            return result
        }
        return {kind: "grigdesk"}
    }

    /**
     * Итоговый запрос смены рабочей области или задачи. Меняется только
     * taskId, а сохранённый workdir остаётся прежним, включая kind:"path".
     */
    function options(taskId, workdir) {
        const id = taskId == null || taskId === "" ? null : String(taskId)
        return {taskId: id, workdir: copy(workdir)}
    }

    function projectId(workdir) {
        const value = normalized(workdir)
        return value.kind === "project" ? value.projectId : ""
    }

    function effectiveRepo(workdir, primary) {
        const value = normalized(workdir)
        if (value.kind !== "project") {
            return ""
        }
        return value.repoKey || primary || ""
    }

    function hasWorktree(workdir) {
        const value = normalized(workdir)
        return value.kind === "project" && !!value.worktreePath
    }

    function taskId(chat) {
        const source = chat?.taskId
        return source == null || source === "" ? "" : String(source)
    }

    /**
     * Основная строка папки проекта выбрана и при пустом repoKey (следует
     * за настройкой проекта), и при явно закреплённом основном репозитории.
     */
    function defaultRepoCurrent(workdir, projectId, primary) {
        const value = normalized(workdir)
        if (value.kind !== "project" || value.projectId !== projectId || value.worktreePath) {
            return false
        }
        return (value.repoKey || primary) === primary
    }

    /**
     * Дополнительный репозиторий отмечается только явной привязкой.
     * Пустой repoKey никогда не подсвечивает чужой репозиторий.
     */
    function repoCurrent(workdir, projectId, key, primary) {
        if (key === primary) {
            return defaultRepoCurrent(workdir, projectId, primary)
        }
        const value = normalized(workdir)
        return value.kind === "project" && value.projectId === projectId
            && !value.worktreePath && value.repoKey === key
    }

    function treeCurrent(workdir, projectId, repoKey, path) {
        const value = normalized(workdir)
        return value.kind === "project" && value.projectId === projectId
            && value.worktreePath === path && value.repoKey === repoKey
    }

    function destinationProject(projectId) {
        return {kind: "project", projectId: projectId, repoKey: ""}
    }

    function destinationRepo(projectId, repoKey, explicit) {
        return {kind: "project", projectId: projectId, repoKey: explicit ? repoKey : ""}
    }

    function destinationTree(projectId, repoKey, path) {
        return {kind: "project", projectId: projectId, repoKey: repoKey, worktreePath: path}
    }

    function destinationGrigdesk() {
        return {kind: "grigdesk"}
    }

    function baseName(path) {
        const parts = String(path || "").split("/").filter(Boolean)
        return parts.length ? parts[parts.length - 1] : String(path || "")
    }

    /**
     * Короткая подпись папки для шапки и подтверждений: ключ репозитория
     * и известная ветка, а без ветки — имя каталога копии или ключ репозитория.
     */
    function folderLabel(workdir, catalog, branch, labels) {
        const value = normalized(workdir)
        if (value.kind !== "project") {
            return value.kind === "path" ? baseName(value.path) : labels.noProject
        }
        const project = catalog.project(value.projectId)
        const repos = project?.repos || []
        const repo = value.repoKey || catalog.primaryRepo(value.projectId)
        const known = branch || ""
        if (value.worktreePath) {
            const name = known || baseName(value.worktreePath)
            return repos.length > 1 && repo ? repo + " · " + name : name
        }
        if (known) {
            return repos.length > 1 && repo ? repo + " · " + known : known
        }
        return repo || project?.title || value.projectId
    }

    /**
     * Подпись конечного назначения целиком: проект и папка либо путь.
     * Она показывается в строке «Без проекта» и в подтверждении перехода.
     */
    function destinationLabel(workdir, catalog, labels) {
        const value = normalized(workdir)
        if (value.kind === "grigdesk") {
            return labels.noProject + " · " + labels.workspaceHomeFolder
        }
        if (value.kind === "path") {
            return value.path
        }
        const title = catalog.project(value.projectId)?.title || value.projectId
        return title + " · " + folderLabel(value, catalog, "", labels)
    }

    function matchText(query, values) {
        const needle = String(query || "").trim().toLowerCase()
        if (!needle) {
            return true
        }
        return values.some(value => String(value || "").toLowerCase().includes(needle))
    }

    function matchProject(project, query) {
        return matchText(query, [project?.title, project?.id])
    }

    function matchRepo(key, defaultLabel, query) {
        return matchText(query, [key, defaultLabel])
    }

    /**
     * Номер задачи ищется и с решёткой, и без неё. ID остаётся строкой:
     * девятнадцать цифр не теряют точность при сравнении и подписи.
     */
    function matchTask(task, query) {
        const needle = String(query || "").trim().toLowerCase()
        if (!needle) {
            return true
        }
        const id = String(task?.id ?? "")
        const withoutHash = needle.startsWith("#") ? needle.slice(1) : needle
        return (!!withoutHash && id.toLowerCase().includes(withoutHash))
            || ("#" + id).toLowerCase().includes(needle)
            || matchText(needle, [task?.title, task?.profile])
    }

    function matchTree(tree, query) {
        return matchText(query, [tree?.repoKey, tree?.branch, tree?.name, tree?.path])
    }

    function taskLabel(task) {
        const id = String(task?.id ?? "")
        return "#" + id + "  " + String(task?.title || "")
    }
}
