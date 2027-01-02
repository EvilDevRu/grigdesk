#include <limits.h>
#include <stdio.h>
#include <stdlib.h>
#include <string.h>
#include <unistd.h>

/*
 * Android извлекает этот вход и Node рядом в системный каталог приложения.
 * Передаём JS как файл данных без shebang, поиска node в проекте и повторного
 * разбора пользовательских аргументов командной оболочкой.
 */
int main(int argc, char **argv)
{
    const char *home = getenv("HOME");
    char node[PATH_MAX];
    char cli[PATH_MAX];
    char prefix[PATH_MAX];
    ssize_t size = readlink("/proc/self/exe", node, sizeof(node));

    if (argc < 1 || !home || home[0] != '/' || size <= 0 || size >= (ssize_t)sizeof(node)) {
        return 126;
    }

    node[size] = '\0';
    char *file = strrchr(node, '/');
    if (!file || (size_t)(file - node) + sizeof("/libnode.so") > sizeof(node)) {
        return 126;
    }

    memcpy(file, "/libnode.so", sizeof("/libnode.so"));
    const char *name = strrchr(argv[0], '/');
    const char *tool = strcmp(name ? name + 1 : argv[0], "npx") == 0 ? "npx" : "npm";
    int length = snprintf(cli, sizeof(cli), "%s/runtime/npm/bin/%s-cli.js", home, tool);
    int count = snprintf(prefix, sizeof(prefix), "%s/.local", home);

    if (length < 0 || (size_t)length >= sizeof(cli) || count < 0 || (size_t)count >= sizeof(prefix)
        || access(cli, R_OK) != 0 || setenv("npm_config_script_shell", "/system/bin/sh", 0) != 0
        || (!getenv("NPM_CONFIG_PREFIX") && setenv("npm_config_prefix", prefix, 0) != 0)) {
        fputs("Не удалось подготовить npm в окружении GrigDesk.\n", stderr);
        return 126;
    }

    char **args = calloc((size_t)argc + 2, sizeof(*args));
    if (!args) {
        return 126;
    }

    args[0] = node;
    args[1] = cli;
    memcpy(args + 2, argv + 1, (size_t)argc * sizeof(*args));
    execv(node, args);
    perror("npm");
    free(args);
    return 126;
}
