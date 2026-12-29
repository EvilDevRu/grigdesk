# Gradle Wrapper комплекта Qt

Шаблон и jar берутся из установленного комплекта Qt для Android.
`tools/mobile doctor` проверяет SHA256 файла
`src/3rdparty/gradle/gradle/wrapper/gradle-wrapper.jar` относительно каталога комплекта.
Эталон задан в `client/android/toolchain.lock.json`. Команды `check`, `build`, `release`
и `probe` вызывают эту проверку до сборки.

`client/android/gradle-wrapper.properties.in` задаёт URL и `distributionSha256Sum`
по версии и контрольной сумме архива Gradle из того же файла. После смены Qt проверьте
обе суммы, совместимость Android Gradle Plugin и чистую сборку на обеих ABI.
Ни ключи подписи, ни сгенерированные каталоги Android не относятся к исходникам.
