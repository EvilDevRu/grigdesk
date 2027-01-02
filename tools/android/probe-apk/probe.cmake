# Подключается только в отладочной конфигурации с готовой частной средой.
# Стандартная цель APK не получает ресурсов и разрешений локальной службы.
set(apk_mode Probe)
set(qt_activity local.grigdesk.client.ProbeLauncherActivity)
set(probe_permissions [=[<uses-permission android:name="android.permission.WAKE_LOCK"/>
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE"/>
    <uses-permission android:name="android.permission.REQUEST_INSTALL_PACKAGES"/>
    <uses-permission android:name="android.permission.REQUEST_DELETE_PACKAGES"/>
    <queries>
        <package android:name="local.grigdesk.mobile.probe.codex"/>
        <package android:name="local.grigdesk.mobile.probe.dsh"/>
    </queries>]=])
set(probe_service [=[<service android:name="local.grigdesk.client.LocalServerService"
            android:exported="false"
            android:foregroundServiceType="specialUse">
            <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="Local GrigDesk server running user-started tasks while minimized"/>
        </service>
        <receiver android:name="local.grigdesk.client.ProviderInstaller$Result"
            android:exported="false"/>]=])

set(probe_root "${GRIGDESK_ANDROID_PROBE_DIR}")
set(probe_libs "${probe_root}/jniLibs/${ANDROID_ABI}")
foreach(name node factory bash flock git nohup timeout)
    if(NOT EXISTS "${probe_libs}/lib${name}.so")
        message(FATAL_ERROR "Нет lib${name}.so для службы ${ANDROID_ABI}")
    endif()
endforeach()
if(NOT EXISTS "${probe_root}/assets/runtime.zip")
    message(FATAL_ERROR "Подготовьте assets/runtime.zip командой build-server-bundle.sh")
endif()

target_compile_definitions(client_bridge PRIVATE GRIGDESK_ANDROID_PROBE=1)
target_sources(client_bridge PRIVATE "${CMAKE_CURRENT_LIST_DIR}/qtService.cpp")
# Отдельный вход для npm и npx в PATH локальной службы. Gradle собирает
# исполняемый PIE вместе с остальными библиотеками выбранной архитектуры.
add_executable(probe_npm "${CMAKE_CURRENT_LIST_DIR}/src/npm.c")
set_target_properties(probe_npm PROPERTIES
    OUTPUT_NAME "libnpm.so"
    AUTOMOC OFF
    AUTOUIC OFF
    RUNTIME_OUTPUT_DIRECTORY "${android_package}/libs/${ANDROID_ABI}")
target_link_options(probe_npm PRIVATE "-Wl,-z,max-page-size=16384")
add_dependencies(grigdesk-qt probe_npm)

foreach(name LocalServerService ProbeLauncherActivity ProviderInstaller)
    configure_file("${CMAKE_CURRENT_LIST_DIR}/src/${name}.java"
        "${android_package}/src/local/grigdesk/client/${name}.java" COPYONLY)
endforeach()

# Gradle читает двоичные файлы напрямую из подготовленной папки.
# Путь передаём отдельным файлом, чтобы не вставлять его в исполняемый код.
file(CONFIGURE OUTPUT "${android_package}/probe-root" CONTENT "@probe_root@" @ONLY)
# Внешние файлы Gradle не входят в depfile androiddeployqt. Отпечаток в каталоге
# пакета заставляет Ninja заново вызвать упаковку и при смене одного runtime.zip.
file(GLOB probe_inputs CONFIGURE_DEPENDS
    "${probe_root}/assets/runtime.zip"
    "${probe_root}/assets/python-${ANDROID_ABI}.zip"
    "${probe_libs}/lib*.so")
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS ${probe_inputs})
set(probe_checksums "")
foreach(input IN LISTS probe_inputs)
    file(SHA256 "${input}" digest)
    file(RELATIVE_PATH relative "${probe_root}" "${input}")
    string(APPEND probe_checksums "${digest}  ${relative}\n")
endforeach()
file(CONFIGURE OUTPUT "${android_package}/probe-inputs.sha256" CONTENT "@probe_checksums@" @ONLY)

set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_CURRENT_LIST_DIR}/probe.gradle")
file(READ "${CMAKE_CURRENT_LIST_DIR}/probe.gradle" probe_gradle)
string(APPEND gradle "\n${probe_gradle}\n")
