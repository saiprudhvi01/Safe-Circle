import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DeleteObjectCommand, GetObjectCommand, PutObjectCommand, S3Client } from '@aws-sdk/client-s3';
import { getSignedUrl } from '@aws-sdk/s3-request-presigner';
import { config } from '../config.js';

export function ensureUploadDir(): void {
  if (!fs.existsSync(config.uploadDir)) {
    fs.mkdirSync(config.uploadDir, { recursive: true });
  }
}

let s3ClientInstance: S3Client | null = null;
function isRemoteStorage(): boolean {
  return (
    (config.storageProvider === 's3' || config.storageProvider === 'r2') &&
    Boolean(config.s3.bucket && config.s3.accessKeyId && config.s3.secretAccessKey)
  );
}

function getS3Client(): S3Client {
  if (!s3ClientInstance) {
    s3ClientInstance = new S3Client({
      region: config.s3.region || 'auto',
      endpoint: config.s3.endpoint || undefined,
      forcePathStyle: config.s3.forcePathStyle,
      credentials: {
        accessKeyId: config.s3.accessKeyId,
        secretAccessKey: config.s3.secretAccessKey,
      },
    });
  }
  return s3ClientInstance;
}

/**
 * Uploads a validated KYC document buffer to private S3/R2 storage when configured,
 * otherwise stores it inside the private local upload directory.
 */
export async function storeKycObject(objectKey: string, buffer: Buffer, contentType: string): Promise<string> {
  const safeKey = path.basename(objectKey);
  if (isRemoteStorage()) {
    await getS3Client().send(
      new PutObjectCommand({
        Bucket: config.s3.bucket,
        Key: `kyc/${safeKey}`,
        Body: buffer,
        ContentType: contentType,
        ServerSideEncryption: config.storageProvider === 's3' ? 'AES256' : undefined,
      })
    );
    return `s3:${safeKey}`;
  }

  ensureUploadDir();
  fs.writeFileSync(resolvePrivateFilePath(safeKey), buffer);
  return safeKey;
}

export async function deleteKycObject(storedKey: string): Promise<void> {
  if (storedKey.startsWith('s3:') && isRemoteStorage()) {
    const raw = storedKey.slice(3);
    await getS3Client().send(new DeleteObjectCommand({ Bucket: config.s3.bucket, Key: `kyc/${path.basename(raw)}` }));
    return;
  }
  const full = resolvePrivateFilePath(storedKey);
  if (fs.existsSync(full)) fs.unlinkSync(full);
}

/**
 * Returns a short-lived presigned URL (S3/R2 presigned GET URL or local HMAC-signed URL).
 */
export async function getSignedKycUrlAsync(storedKey: string, ttlSeconds: number = config.signedUrlTtlSeconds): Promise<string> {
  if (storedKey.startsWith('s3:') && isRemoteStorage()) {
    const raw = path.basename(storedKey.slice(3));
    return getSignedUrl(
      getS3Client(),
      new GetObjectCommand({ Bucket: config.s3.bucket, Key: `kyc/${raw}` }),
      { expiresIn: ttlSeconds }
    );
  }
  return createSignedDocUrl(storedKey, ttlSeconds);
}

/**
 * Synchronous HMAC-signed URL helper for local private file storage.
 */
export function createSignedDocUrl(relativeFilename: string, ttlSeconds: number = config.signedUrlTtlSeconds): string {
  const safeName = path.basename(relativeFilename.replace(/^s3:/, ''));
  const exp = Math.floor(Date.now() / 1000) + ttlSeconds;
  const payload = `${safeName}:${exp}`;
  const sig = crypto.createHmac('sha256', config.signedUrlSecret).update(payload).digest('hex');
  return `/api/files/${encodeURIComponent(safeName)}?exp=${exp}&sig=${sig}`;
}

export function verifySignedDocToken(relativeFilename: string, exp: number, sig: string): boolean {
  if (!Number.isFinite(exp) || exp < Math.floor(Date.now() / 1000)) {
    return false;
  }
  const safeName = path.basename(relativeFilename);
  const payload = `${safeName}:${exp}`;
  const expected = crypto.createHmac('sha256', config.signedUrlSecret).update(payload).digest('hex');
  if (sig.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(sig), Buffer.from(expected));
}

export function resolvePrivateFilePath(relativeFilename: string): string {
  ensureUploadDir();
  const safeName = path.basename(relativeFilename.replace(/^s3:/, ''));
  return path.resolve(config.uploadDir, safeName);
}

/**
 * Generates demo SVG placeholder KYC cards ONLY in non-production environments.
 */
export function ensureDemoKycFile(filename: string, title: string, subtitle: string, accent: string): string | null {
  if (config.isProduction) return null;

  ensureUploadDir();
  const safeName = path.basename(filename);
  const fullPath = resolvePrivateFilePath(safeName);
  if (!fs.existsSync(fullPath)) {
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="640" height="380" viewBox="0 0 640 380">
  <rect width="640" height="380" rx="18" fill="#0f172a"/>
  <rect x="20" y="20" width="600" height="340" rx="14" fill="#1e293b" stroke="${accent}" stroke-width="3"/>
  <rect x="44" y="48" width="110" height="110" rx="12" fill="#334155"/>
  <circle cx="99" cy="88" r="24" fill="${accent}" opacity="0.85"/>
  <path d="M62 146c6-24 22-34 37-34s31 10 37 34" fill="${accent}" opacity="0.85"/>
  <text x="180" y="84" fill="#f8fafc" font-family="system-ui,sans-serif" font-size="24" font-weight="700">${title}</text>
  <text x="180" y="116" fill="#94a3b8" font-family="system-ui,sans-serif" font-size="16">${subtitle}</text>
  <rect x="180" y="138" width="220" height="10" rx="5" fill="#475569"/>
  <rect x="44" y="200" width="552" height="2" fill="#334155"/>
  <text x="44" y="242" fill="#cbd5e1" font-family="monospace" font-size="14">VERIFICATION ARTIFACT · PRIVATE STORAGE · PRESIGNED ACCESS</text>
  <text x="44" y="274" fill="#64748b" font-family="monospace" font-size="13">DOC REF: ${safeName}</text>
  <rect x="44" y="302" width="190" height="30" rx="6" fill="${accent}" opacity="0.2"/>
  <text x="60" y="322" fill="${accent}" font-family="system-ui,sans-serif" font-size="13" font-weight="700">SAFE CIRCLE KYC DEMO</text>
</svg>`;
    fs.writeFileSync(fullPath, svg, 'utf8');
  }
  return safeName;
}
