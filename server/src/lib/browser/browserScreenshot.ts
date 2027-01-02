/**
 * Рамка рисуется в памяти изолированного мира на копии JPEG. Страница,
 * прокрутка, курсор и изображение в панели человека остаются без изменений.
 * Размеры CDP заданы в CSS-пикселях, а кадр мог быть уменьшен при захвате.
 */
export const MARK_SOURCE = String.raw`async function(frame, box, ref) {
  const bytes = Uint8Array.from(atob(frame.data), c => c.charCodeAt(0));
  const image = await createImageBitmap(new Blob([bytes], { type: 'image/jpeg' }));
  const canvas = new OffscreenCanvas(image.width, image.height);
  const ctx = canvas.getContext('2d');
  ctx.drawImage(image, 0, 0);
  image.close();
  const x = box.left * canvas.width / frame.width;
  const y = box.top * canvas.height / frame.height;
  const width = (box.right - box.left) * canvas.width / frame.width;
  const height = (box.bottom - box.top) * canvas.height / frame.height;
  ctx.strokeStyle = '#fff';
  ctx.lineWidth = 5;
  ctx.strokeRect(x, y, width, height);
  ctx.strokeStyle = '#b50050';
  ctx.lineWidth = 3;
  ctx.strokeRect(x, y, width, height);
  ctx.font = 'bold 15px sans-serif';
  const labelWidth = Math.ceil(ctx.measureText(ref).width) + 10;
  const left = Math.max(0, Math.min(x, canvas.width - labelWidth));
  const top = y >= 24 ? y - 24 : Math.min(y + height + 2, canvas.height - 22);
  ctx.fillStyle = '#b50050';
  ctx.fillRect(left, top, labelWidth, 22);
  ctx.fillStyle = '#fff';
  ctx.fillText(ref, left + 5, top + 16);
  const blob = await canvas.convertToBlob({ type: 'image/jpeg', quality: 0.85 });
  if (blob.size > 2 * 1024 * 1024) {
    return null;
  }
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result.split(',')[1]);
    reader.onerror = reject;
    reader.readAsDataURL(blob);
  });
}`;

export interface BrowserFrame {
  data: string;
  width: number;
  height: number;
}

export type TargetBox = {
  left: number;
  right: number;
  top: number;
  bottom: number;
};

/**
 * Между чтением DOM и захватом может смениться строка или положение страницы.
 * Показываем только рамку, которая описывала ту же видимую цель до и после кадра.
 */
export function stableBox(before: Partial<TargetBox>, after: Partial<TargetBox>, frame: BrowserFrame) {
  const { left, top, right, bottom } = before;

  if (left === undefined || top === undefined || right === undefined || bottom === undefined
    || left !== after.left || top !== after.top || right !== after.right || bottom !== after.bottom
    || ![left, top, right, bottom].every(Number.isFinite)
    || left < 0 || top < 0 || right <= left || bottom <= top
    || right > frame.width || bottom > frame.height) {
    throw new Error('stale_element');
  }

  return {
    left,
    top,
    right,
    bottom,
  };
}
