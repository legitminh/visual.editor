export interface CropRect { x: number; y: number; width: number; height: number }

export function imageElement(blob: Blob) {
  return new Promise<{ image: HTMLImageElement; url: string }>((resolve, reject) => {
    const url = URL.createObjectURL(blob), image = new Image();
    image.onload = () => resolve({ image, url });
    image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('the image could not be decoded.')); };
    image.src = url;
  });
}

/** Crop to actual image pixels and encode a portable PNG reference asset. */
export async function cropReference(blob: Blob, crop: CropRect) {
  const { image, url } = await imageElement(blob);
  try {
    const x = Math.max(0, Math.min(image.naturalWidth - 1, Math.round(crop.x * image.naturalWidth)));
    const y = Math.max(0, Math.min(image.naturalHeight - 1, Math.round(crop.y * image.naturalHeight)));
    const width = Math.max(1, Math.min(image.naturalWidth - x, Math.round(crop.width * image.naturalWidth)));
    const height = Math.max(1, Math.min(image.naturalHeight - y, Math.round(crop.height * image.naturalHeight)));
    const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
    canvas.getContext('2d')!.drawImage(image, x, y, width, height, 0, 0, width, height);
    const output = await new Promise<Blob>((resolve, reject) => canvas.toBlob((value) => value ? resolve(value) : reject(new Error('the crop could not be encoded.')), 'image/png'));
    return { blob: output, width, height };
  } finally { URL.revokeObjectURL(url); }
}
