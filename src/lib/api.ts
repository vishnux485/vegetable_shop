export const DEFAULT_DELIVERY_ADDRESS = 'Sethu Institute of Technology';

let authToken: string | null = null;

export const setAuthToken = (token: string | null): void => {
  authToken = token;
};

export const getAuthToken = (): string | null => authToken;

export async function apiRequest<T>(path: string, options: RequestInit = {}): Promise<T> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    ...((options.headers as Record<string, string>) || {}),
  };
  if (authToken) {
    headers['Authorization'] = `Bearer ${authToken}`;
  }
  const res = await fetch(path, {
    ...options,
    headers,
  });
  const text = await res.text();
  let data: unknown = null;
  try {
    data = text ? JSON.parse(text) : null;
  } catch {
    data = null;
  }
  if (!res.ok) {
    const errMsg =
      data && typeof data === 'object' && 'error' in data && typeof (data as { error: unknown }).error === 'string'
        ? (data as { error: string }).error
        : `Request failed (${res.status})`;
    throw new Error(errMsg);
  }
  return data as T;
}

export const formatINR = (amount: number): string => {
  const val = Number.isFinite(amount) ? amount : 0;
  return `₹${val.toLocaleString('en-IN', { minimumFractionDigits: val % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
};

export const formatDate = (iso: string): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('en-IN', { day: '2-digit', month: 'short', year: 'numeric' });
};

export const formatDateTime = (iso: string): string => {
  if (!iso) return '—';
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString('en-IN', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
  });
};

export function getIstDateKey(iso: string | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  if (Number.isNaN(d.getTime())) return '';
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Kolkata',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(d);
}

export function getTodayIstDateKey(): string {
  return getIstDateKey(new Date());
}

export type SellingUnitOptionValue = 'gram' | 'kg' | 'bunch' | 'packet';

export const SELLING_UNIT_OPTIONS: ReadonlyArray<{ value: SellingUnitOptionValue; label: string }> = [
  { value: 'gram', label: 'Gram' },
  { value: 'kg', label: 'Kg' },
  { value: 'bunch', label: 'Bunch' },
  { value: 'packet', label: 'Packet' },
];

export function normalizeSellingUnitMeasurement(
  value: unknown
): SellingUnitOptionValue | undefined {
  if (typeof value !== 'string') return undefined;
  const lowered = value.trim().toLowerCase();
  if (lowered === 'gram' || lowered === 'g') return 'gram';
  if (lowered === 'kg') return 'kg';
  if (lowered === 'bunch') return 'bunch';
  if (lowered === 'packet') return 'packet';
  return undefined;
}

export function formatSellingUnitMeasurement(value: SellingUnitOptionValue): string {
  switch (value) {
    case 'gram':
      return 'Gram';
    case 'kg':
      return 'Kg';
    case 'bunch':
      return 'Bunch';
    case 'packet':
      return 'Packet';
  }
}

export function sellingUnitMeasurementToUnit(
  value: SellingUnitOptionValue
): 'Gram' | 'KG' | 'Bunch' | 'Packet' {
  switch (value) {
    case 'gram':
      return 'Gram';
    case 'kg':
      return 'KG';
    case 'bunch':
      return 'Bunch';
    case 'packet':
      return 'Packet';
  }
}

export function formatSellingUnit(product: {
  selling_unit_qty?: number;
  selling_unit_measurement?: SellingUnitOptionValue;
  unit?: string;
}): string {
  const normalized = normalizeSellingUnitMeasurement(product.selling_unit_measurement);
  if (product.selling_unit_qty && product.selling_unit_qty > 0 && normalized) {
    return `${product.selling_unit_qty} ${formatSellingUnitMeasurement(normalized)}`;
  }
  if (product.unit) {
    const unitNorm = normalizeSellingUnitMeasurement(product.unit);
    if (unitNorm) return formatSellingUnitMeasurement(unitNorm);
    return product.unit;
  }
  return 'Packet';
}

export function normalizeAndValidateUtr(raw: string): { valid: boolean; value: string; error?: string } {
  const cleaned = raw.replace(/\s+/g, '').trim().toUpperCase();
  if (!cleaned) {
    return { valid: false, value: '', error: 'Please enter your UPI UTR / transaction reference number.' };
  }
  if (!/^[A-Z0-9]{6,32}$/.test(cleaned)) {
    return {
      valid: false,
      value: cleaned,
      error: 'UTR must be 6–32 letters or numbers (no spaces or special characters).',
    };
  }
  return { valid: true, value: cleaned };
}

export function downloadCsv(filename: string, headers: string[], rows: (string | number | boolean | null | undefined)[][]): void {
  const escapeCell = (val: string | number | boolean | null | undefined): string => {
    const str = String(val ?? '');
    if (/[",\n]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csv = [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}
