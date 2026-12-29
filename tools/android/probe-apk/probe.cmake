# Подключается только в отладочной конфигурации с готовой частной средой.
# Стандартная цель APK не получает ресурсов и разрешений локальной службы.
set(apk_mode Probe)
set(qt_activity local.grigdesk.client.ProbeLauncherActivity)
set(probe_permissions [=[<uses-permission android:name="android.permission.WAKE_LOCK"/>
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE"/>
    <uses-permission android:name="android.permission.FOREGROUND_SERVICE_SPECIAL_USE"/>]=])
set(probe_service [=[<service android:name="local.grigdesk.client.LocalServerService"
            android:exported="false"
            android:foregroundServiceType="specialUse">
            <property android:name="android.app.PROPERTY_SPECIAL_USE_FGS_SUBTYPE"
                android:value="Local GrigDesk server running user-started tasks while minimized"/>
        </service>]=])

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
foreach(name LocalServerService ProbeLauncherActivity)
    configure_file("${CMAKE_CURRENT_LIST_DIR}/src/${name}.java"
        "${android_package}/src/local/grigdesk/client/${name}.java" COPYONLY)
endforeach()

# Gradle читает двоичные файлы напрямую из подготовленной папки.
# Путь передаём отдельным файлом, чтобы не вставлять его в исполняемый код.
file(CONFIGURE OUTPUT "${android_package}/probe-root" CONTENT "@probe_root@" @ONLY)
set_property(DIRECTORY APPEND PROPERTY CMAKE_CONFIGURE_DEPENDS "${CMAKE_CURRENT_LIST_DIR}/probe.gradle")
file(READ "${CMAKE_CURRENT_LIST_DIR}/probe.gradle" probe_gradle)
string(APPEND gradle "\n${probe_gradle}\n")
