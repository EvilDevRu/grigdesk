/**
 * Округляем шкалу и число вниз, используя один процент для обеих частей.
 * Ширину передаёт вызывающий экран с учётом размера своего терминала.
 */
export function buildProgressBar(percent: number, width: number): string {
  const filled = Math.floor(width * percent / 100);

  return `${'█'.repeat(filled)}${'░'.repeat(width - filled)} ${Math.floor(percent)}%`;
}
