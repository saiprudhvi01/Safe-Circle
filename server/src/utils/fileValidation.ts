export interface MagicValidationResult {
  valid: boolean;
  detectedMime: string | null;
  safeExt: string | null;
  error?: string;
}

const ALLOWED_MIMES = new Set(['image/png', 'image/jpeg', 'image/webp', 'application/pdf']);

/**
 * Validates uploaded KYC documents by inspecting actual file magic bytes rather than
 * trusting client-supplied MIME types or filename extensions.
 */
export function validateMagicBytes(buffer: Buffer, options?: { allowSvgInDev?: boolean }): MagicValidationResult {
  if (!buffer || buffer.length < 4) {
    return { valid: false, detectedMime: null, safeExt: null, error: 'File is empty or truncated.' };
  }

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer.length >= 8 &&
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    return { valid: true, detectedMime: 'image/png', safeExt: '.png' };
  }

  // JPEG: FF D8 FF
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return { valid: true, detectedMime: 'image/jpeg', safeExt: '.jpg' };
  }

  // WEBP: RIFF....WEBP
  if (
    buffer.length >= 12 &&
    buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
    buffer.subarray(8, 12).toString('ascii') === 'WEBP'
  ) {
    return { valid: true, detectedMime: 'image/webp', safeExt: '.webp' };
  }

  // PDF: %PDF-
  if (buffer.length >= 5 && buffer.subarray(0, 5).toString('ascii') === '%PDF-') {
    return { valid: true, detectedMime: 'application/pdf', safeExt: '.pdf' };
  }

  // Optional SVG check ONLY for non-production demo tests (never allowed in prod due to XSS risk)
  if (options?.allowSvgInDev) {
    const head = buffer.subarray(0, 128).toString('utf8').trimStart();
    if (head.startsWith('<svg') || head.startsWith('<?xml')) {
      return { valid: true, detectedMime: 'image/svg+xml', safeExt: '.svg' };
    }
  }

  return {
    valid: false,
    detectedMime: null,
    safeExt: null,
    error: `Unsupported or spoofed file signature. Allowed formats: ${Array.from(ALLOWED_MIMES).join(', ')}.`,
  };
}
