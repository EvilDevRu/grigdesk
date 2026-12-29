# Одна кнопка очистки поиска

> **История.** Здесь описана прежняя реализация интерфейса. Пути и команды относятся
> к снятой версии. См. [текущий контракт Qt](../overview/qt-client.md) и
> [проверки клиента](../testing/unified-client-checks.md).

`UiSearchInput` содержит `UiInput` с `type="search"` и собственную кнопку очистки
с доступным именем. В `web/src/styles/components/fields.css` браузерный
`::-webkit-search-cancel-button` скрыт через `appearance: none` внутри `.ui-search-input`,
чтобы Chromium и WebKit не показывали второй крестик.

Отдельный `UiInput` с `type="search"` сохраняет встроенную кнопку браузера.
Кнопка `UiSearchInput` очищает модель и после обновления DOM возвращает фокус полю.
