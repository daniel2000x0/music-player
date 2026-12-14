/**
 * Artwork validation and optimization.
 *
 * This module only works on generated cache files. It never reads/writes
 * original audio files and never mutates embedded metadata.
 */

import {
  ImageManipulator,
  SaveFormat,
  type ImageManipulatorContext,
  type ImageRef,
} from 'expo-image-manipulator';

import { sniffArtworkMime, type ArtworkMime } from '@/domain/artwork/bytes';
import { isExtremeAspectRatio, readImageDimensions } from '@/domain/artwork/image-dimensions';
import { logError } from '@/services/error-log.service';

export type ArtworkVariant = 'thumbnail' | 'player';

export type ArtworkValidation = {
  ok: boolean;
  reason?:
    | 'empty'
    | 'too_large_bytes'
    | 'invalid_signature'
    | 'undecodable_dimensions'
    | 'too_small'
    | 'extreme_aspect_ratio';
  width?: number;
  height?: number;
  mime?: ArtworkMime;
};

export type ArtworkProcessOptions = {
  /** Max source bytes accepted for embedded artwork decode/optimize. */
  maxEmbeddedBytes?: number;
  /** Minimum dimension accepted (smallest side). */
  minDimension?: number;
  /** Maximum dimension accepted as "sane" for metadata; larger is still allowed but downscaled. */
  maxDimension?: number;
};

export const ARTWORK_LIMITS = {
  maxEmbeddedBytes: 10 * 1024 * 1024,
  minDimension: 50,
} as const;

export const ARTWORK_TARGETS: Record<ArtworkVariant, { size: number; compress: number }> = {
  thumbnail: { size: 256, compress: 0.76 },
  player: { size: 1000, compress: 0.84 },
};

export function validateArtworkBytes(
  data: Uint8Array,
  options: ArtworkProcessOptions = {}
): ArtworkValidation {
  const maxEmbeddedBytes = options.maxEmbeddedBytes ?? ARTWORK_LIMITS.maxEmbeddedBytes;
  const minDimension = options.minDimension ?? ARTWORK_LIMITS.minDimension;

  if (!data || data.length === 0) {
    return { ok: false, reason: 'empty' };
  }
  if (data.length > maxEmbeddedBytes) {
    return { ok: false, reason: 'too_large_bytes' };
  }

  const mime = sniffArtworkMime(data);
  if (!mime) {
    return { ok: false, reason: 'invalid_signature' };
  }

  const dimensions = readImageDimensions(data);
  // If dimensions can't be parsed from header, keep signature-validated images.
  // Many valid images have complex headers; decode/render will still fail safely later.
  if (!dimensions || dimensions.width <= 0 || dimensions.height <= 0) {
    return { ok: true, mime };
  }

  const smallest = Math.min(dimensions.width, dimensions.height);
  if (smallest < minDimension) {
    return {
      ok: false,
      reason: 'too_small',
      width: dimensions.width,
      height: dimensions.height,
      mime,
    };
  }

  // Extreme aspect ratios are suspicious (often banners/video thumbs), but we do
  // not reject merely rectangular covers. Only reject truly extreme shapes.
  if (isExtremeAspectRatio(dimensions.width, dimensions.height)) {
    return {
      ok: false,
      reason: 'extreme_aspect_ratio',
      width: dimensions.width,
      height: dimensions.height,
      mime,
    };
  }

  return { ok: true, width: dimensions.width, height: dimensions.height, mime };
}

export function targetSaveFormat(mime: ArtworkMime | null | undefined): SaveFormat {
  // PNG/WebP can contain transparency; keep PNG to avoid black backgrounds.
  if (mime === 'image/png' || mime === 'image/webp' || mime === 'image/gif') {
    return SaveFormat.PNG;
  }
  return SaveFormat.JPEG;
}

export function targetExtension(format: SaveFormat): 'jpg' | 'png' {
  return format === SaveFormat.PNG ? 'png' : 'jpg';
}

export type OptimizeResult = {
  uri: string;
  width: number;
  height: number;
  format: SaveFormat;
};

/**
 * Renders an optimized copy of an image file. The source file is never modified.
 *
 * The native decoder downsamples while loading (`maxWidth`/`maxHeight`), so a
 * huge cover never inflates to its full resolution in memory. Images smaller
 * than the target are kept as-is: the long side is capped, never upscaled, and
 * the aspect ratio is always preserved.
 */
export async function renderOptimizedVariant(params: {
  sourceUri: string;
  outputVariant: ArtworkVariant;
  sourceMime?: ArtworkMime | null;
}): Promise<OptimizeResult | null> {
  const { sourceUri, outputVariant, sourceMime } = params;
  const target = ARTWORK_TARGETS[outputVariant];
  const format = targetSaveFormat(sourceMime);

  let context: ImageManipulatorContext | null = null;
  let image: ImageRef | null = null;
  try {
    context = ImageManipulator.manipulate(sourceUri, {
      maxWidth: target.size,
      maxHeight: target.size,
    });
    image = await context.renderAsync();
    if (!image.width || !image.height) {
      return null;
    }

    // Safety net: `maxWidth`/`maxHeight` already downsample during decode. If a
    // platform ignores them, clamp once here instead of saving a giant image.
    const longest = Math.max(image.width, image.height);
    if (longest > target.size) {
      const scale = target.size / longest;
      context.resize({
        width: Math.max(1, Math.round(image.width * scale)),
        height: Math.max(1, Math.round(image.height * scale)),
      });
      image.release();
      image = await context.renderAsync();
    }

    const saved = await image.saveAsync({ compress: target.compress, format });
    return { uri: saved.uri, width: saved.width, height: saved.height, format };
  } catch (error) {
    logError('artwork-processor', `render:${outputVariant}`, error);
    return null;
  } finally {
    try {
      image?.release();
    } catch {}
    try {
      context?.release();
    } catch {}
  }
}
