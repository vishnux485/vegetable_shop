import { auth } from './firebase';

export type CloudinaryUploadTarget = 'product' | 'payment_qr';

export interface CloudinaryUploadResult {
  secureUrl: string;
  publicId: string;
  format: string;
  bytes: number;
}

interface SignatureResponse {
  cloudName: string;
  apiKey: string;
  timestamp: number;
  signature: string;
  folder: string;
  publicId: string;
  fullPublicId: string;
  allowedFormats: string;
  maxFileSizeBytes: number;
  error?: string;
}

const ALLOWED_MIME_TYPES = new Set([
  'image/jpeg',
  'image/jpg',
  'image/png',
  'image/webp',
]);

const ALLOWED_EXTENSIONS = new Set(['jpg', 'jpeg', 'png', 'webp']);
export const MAX_CLOUDINARY_IMAGE_BYTES = 5 * 1024 * 1024;

export function isCloudinaryPublicId(publicId?: string | null): boolean {
  if (!publicId || typeof publicId !== 'string') return false;
  return /^fresh-harvest\/(products|payment-qr)\/[a-zA-Z0-9_-]{4,120}$/.test(publicId.trim());
}

export function validateImageFileClient(file: File): void {
  const mime = (file.type || '').toLowerCase();
  const ext = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() || '' : '';

  if (!ALLOWED_MIME_TYPES.has(mime) || (ext && !ALLOWED_EXTENSIONS.has(ext))) {
    throw new Error('Unsupported image format. Please choose a JPG, JPEG, PNG, or WEBP image.');
  }
  if (file.size <= 0) {
    throw new Error('Selected image file is empty.');
  }
  if (file.size > MAX_CLOUDINARY_IMAGE_BYTES) {
    throw new Error('Image size must be 5 MB or smaller.');
  }
}

async function getAdminIdToken(): Promise<string> {
  const user = auth.currentUser;
  if (!user) {
    throw new Error('You must be signed in as an Administrator to upload or delete images.');
  }
  return user.getIdToken();
}

export async function uploadImageToCloudinary(
  file: File,
  target: CloudinaryUploadTarget,
  onProgress?: (percent: number) => void
): Promise<CloudinaryUploadResult> {
  validateImageFileClient(file);
  const idToken = await getAdminIdToken();

  const signEndpoint =
    target === 'product'
      ? '/api/cloudinary/sign-product'
      : '/api/cloudinary/sign-payment-qr';

  onProgress?.(5);

  const signRes = await fetch(signEndpoint, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({
      fileName: file.name,
      mimeType: file.type.toLowerCase(),
      fileSize: file.size,
    }),
  });

  const signData = (await signRes.json().catch(() => ({}))) as Partial<SignatureResponse>;
  if (!signRes.ok || !signData.cloudName || !signData.apiKey || !signData.signature || !signData.folder || !signData.publicId || !signData.timestamp) {
    throw new Error(
      signData.error || `Upload authorization failed (HTTP ${signRes.status}).`
    );
  }

  onProgress?.(12);

  const formData = new FormData();
  formData.append('file', file);
  formData.append('api_key', signData.apiKey);
  formData.append('timestamp', String(signData.timestamp));
  formData.append('signature', signData.signature);
  formData.append('folder', signData.folder);
  formData.append('public_id', signData.publicId);
  formData.append('allowed_formats', signData.allowedFormats || 'jpg,jpeg,png,webp');

  const uploadUrl = `https://api.cloudinary.com/v1_1/${encodeURIComponent(signData.cloudName)}/image/upload`;

  return new Promise<CloudinaryUploadResult>((resolve, reject) => {
    const xhr = new XMLHttpRequest();
    xhr.open('POST', uploadUrl, true);

    xhr.upload.onprogress = (event) => {
      if (event.lengthComputable && event.total > 0) {
        const rawPct = Math.round((event.loaded / event.total) * 85) + 12;
        onProgress?.(Math.min(98, Math.max(12, rawPct)));
      }
    };

    xhr.onerror = () => {
      reject(new Error('Network error while uploading image to Cloudinary.'));
    };

    xhr.onabort = () => {
      reject(new Error('Image upload was cancelled.'));
    };

    xhr.onload = () => {
      let parsed: {
        secure_url?: string;
        public_id?: string;
        format?: string;
        bytes?: number;
        error?: { message?: string };
      } = {};
      try {
        parsed = JSON.parse(xhr.responseText || '{}');
      } catch {
        reject(new Error('Unexpected response from Cloudinary upload service.'));
        return;
      }

      if (xhr.status < 200 || xhr.status >= 300) {
        reject(new Error(parsed.error?.message || `Cloudinary upload failed (HTTP ${xhr.status}).`));
        return;
      }

      const secureUrl = typeof parsed.secure_url === 'string' ? parsed.secure_url.trim() : '';
      const publicId = typeof parsed.public_id === 'string' ? parsed.public_id.trim() : '';

      if (!secureUrl.startsWith('https://res.cloudinary.com/') || !publicId) {
        reject(new Error('Cloudinary returned an invalid image URL or public ID.'));
        return;
      }

      onProgress?.(100);
      resolve({
        secureUrl,
        publicId,
        format: String(parsed.format || ''),
        bytes: Number(parsed.bytes || file.size),
      });
    };

    xhr.send(formData);
  });
}

export async function deleteCloudinaryImage(publicId?: string | null): Promise<{ deleted: boolean; message?: string }> {
  if (!isCloudinaryPublicId(publicId)) {
    return { deleted: false };
  }

  const idToken = await getAdminIdToken();
  const res = await fetch('/api/cloudinary/delete', {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Authorization: `Bearer ${idToken}`,
    },
    body: JSON.stringify({ publicId: publicId!.trim() }),
  });

  const data = (await res.json().catch(() => ({}))) as { ok?: boolean; error?: string; code?: string };
  if (res.status === 409 && data.code === 'ASSET_IN_USE') {
    return { deleted: false, message: data.error };
  }
  if (!res.ok) {
    throw new Error(data.error || `Could not delete old Cloudinary image (HTTP ${res.status}).`);
  }
  return { deleted: true };
}
