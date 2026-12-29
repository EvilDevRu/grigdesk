# Публичная сборка Linux → Android включает сами тексты, чтобы их можно было
# прочесть в самолёте. Из окружения сборщика берём только явный список файлов.
set(license_dir "${android_package}/assets/grigdesk/licenses")
set(GRIGDESK_LICENSE_DIR "/usr/share/common-licenses" CACHE PATH "Тексты GNU и Apache для Android")
execute_process(COMMAND "${GO_EXECUTABLE}" env GOROOT
    OUTPUT_VARIABLE go_root OUTPUT_STRIP_TRAILING_WHITESPACE COMMAND_ERROR_IS_FATAL ANY)

configure_file("${CMAKE_CURRENT_SOURCE_DIR}/../LICENSE" "${license_dir}/GrigDesk.txt" COPYONLY)
configure_file("${go_root}/LICENSE" "${license_dir}/Go.txt" COPYONLY)
configure_file("${libvterm_SOURCE_DIR}/LICENSE" "${license_dir}/libvterm.txt" COPYONLY)
foreach(name IN ITEMS LGPL-3 GPL-3 LGPL-2.1 Apache-2.0)
    configure_file("${GRIGDESK_LICENSE_DIR}/${name}" "${license_dir}/${name}.txt" COPYONLY)
endforeach()
foreach(name IN ITEMS NOTICE NOTICE.toolchain)
    configure_file("${ANDROID_NDK}/${name}" "${license_dir}/Android-${name}" COPYONLY)
endforeach()
