/**
 * Узнаёт thin Mach-O executable Apple Silicon по фиксированному заголовку.
 * Fat binaries, arm64 библиотеки и файлы с неполным заголовком не допускаются.
 */
export function isArm64MachOExecutable(bytes: Buffer): boolean {
  return isMachOExecutable(bytes, 'arm64');
}

/**
 * Установщик выбирает тонкий исполняемый файл именно для заданного процессора.
 * Архивы, универсальные контейнеры и библиотеки не допускаются.
 */
export function isMachOExecutable(bytes: Buffer, arch: string): boolean {
  return ['arm64', 'x64'].includes(arch) && bytes.length >= 32
    && bytes.readUInt32LE(0) === 0xfeedfacf
    && bytes.readUInt32LE(4) === (arch === 'arm64' ? 0x0100000c : 0x01000007)
    && bytes.readUInt32LE(12) === 2;
}
