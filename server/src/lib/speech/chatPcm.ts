/**
 * Qt присылает завершённый WAV с монофоническим PCM16, 16 кГц.
 * Проба загрузки весов использует такой же заголовок и секунду тишины.
 */
export function wavHeader(bytes: number): Buffer {
  const header = Buffer.alloc(44);

  header.write('RIFF');
  header.writeUInt32LE(36 + bytes, 4);
  header.write('WAVEfmt ', 8);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20);
  header.writeUInt16LE(1, 22);
  header.writeUInt32LE(16_000, 24);
  header.writeUInt32LE(32_000, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write('data', 36);
  header.writeUInt32LE(bytes, 40);

  return header;
}

/**
 * Готовый WAV Qt можно передать декодеру напрямую без Python и FFmpeg.
 * Заголовок сверяется со всем файлом, скрытые секции не принимаются.
 */
export function isChatWave(header: Buffer, length: number): boolean {
  const size = length - 44;

  return size >= 3200 && size <= (2 << 20) && size % 2 === 0 && header.equals(wavHeader(size));
}
