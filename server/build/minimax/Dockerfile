# Для всех допущенных версий mcode набор зависимостей одинаковый.
# Сам npm-пакет поступает при запуске с хоста, данные входа в сборку не входят.
FROM node:24.21.0-bookworm@sha256:3d27e5c11e5786e309ec3e03f93ae536eb36e6e5eb3714d5eb3300a36157add0
WORKDIR /opt/grigdesk
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-fund --no-audit \
    && npm_config_nodedir=/usr/local npm_config_build_from_source=true npm rebuild better-sqlite3 \
    && node -e "require('better-sqlite3')(':memory:').close()" \
    && npm cache clean --force
LABEL io.grigdesk.minimax="1"
