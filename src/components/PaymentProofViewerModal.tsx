import React, { useEffect, useState } from 'react';
import { AlertCircle, Download, FileText, Loader2, ShieldCheck, X } from 'lucide-react';
import { buildApiUrl, getAuthToken } from '../lib/api';

interface PaymentProofViewerModalProps {
  submissionId: string;
  title?: string;
  utrNumber?: string;
  onClose: () => void;
}

export const PaymentProofViewerModal: React.FC<PaymentProofViewerModalProps> = ({
  submissionId,
  title = 'Payment Confirmation Proof',
  utrNumber,
  onClose,
}) => {
  const [blobUrl, setBlobUrl] = useState<string | null>(null);
  const [mimeType, setMimeType] = useState<string>('');
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let active = true;
    let objectUrl: string | null = null;

    const loadProof = async () => {
      setLoading(true);
      setError(null);
      try {
        const token = getAuthToken();
        const res = await fetch(buildApiUrl(`/api/payment-proofs/${encodeURIComponent(submissionId)}`), {
          credentials: 'include',
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        if (!res.ok) {
          let message = `Unable to load payment proof (${res.status})`;
          try {
            const errBody = (await res.json()) as { error?: string };
            if (errBody?.error) message = errBody.error;
          } catch {
            // ignore non-JSON error bodies
          }
          throw new Error(message);
        }
        const blob = await res.blob();
        if (!active) return;
        objectUrl = URL.createObjectURL(blob);
        setMimeType(blob.type || res.headers.get('content-type') || '');
        setBlobUrl(objectUrl);
      } catch (err) {
        if (active) {
          setError(err instanceof Error ? err.message : 'Unable to load payment proof.');
        }
      } finally {
        if (active) setLoading(false);
      }
    };

    loadProof();

    return () => {
      active = false;
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [submissionId]);

  const isPdf = mimeType.toLowerCase().includes('pdf');

  return (
    <div className="no-print fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/60 p-4 backdrop-blur-[2px]">
      <div className="flex max-h-[90vh] w-full max-w-2xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
          <div>
            <div className="flex items-center gap-1.5 text-[11px] font-medium text-emerald-700">
              <ShieldCheck className="h-3.5 w-3.5" />
              <span>Private Authenticated Proof View</span>
            </div>
            <h3 className="mt-0.5 font-display text-lg font-bold text-slate-900">{title}</h3>
            {utrNumber && (
              <p className="mt-0.5 font-mono text-xs text-slate-500 tabular-nums">
                UTR: {utrNumber}
              </p>
            )}
          </div>
          <div className="flex items-center gap-2">
            {blobUrl && (
              <a
                href={blobUrl}
                download={`payment-proof-${submissionId}${isPdf ? '.pdf' : ''}`}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50"
              >
                <Download className="h-3.5 w-3.5" />
                Download
              </a>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-lg p-1.5 text-slate-400 hover:bg-slate-100 hover:text-slate-700"
              aria-label="Close proof viewer"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        <div className="flex flex-1 items-center justify-center overflow-auto bg-slate-100 p-4">
          {loading ? (
            <div className="flex flex-col items-center gap-2 py-16 text-sm text-slate-500">
              <Loader2 className="h-6 w-6 animate-spin text-emerald-700" />
              <span>Loading encrypted proof…</span>
            </div>
          ) : error ? (
            <div className="flex max-w-sm items-start gap-2 rounded-xl border border-rose-200 bg-rose-50 p-4 text-xs text-rose-800">
              <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
              <span>{error}</span>
            </div>
          ) : blobUrl ? (
            isPdf ? (
              <div className="flex h-[65vh] w-full flex-col gap-3">
                <iframe
                  src={blobUrl}
                  title="Payment Proof PDF"
                  className="h-full w-full rounded-lg border border-slate-200 bg-white"
                />
                <div className="flex items-center justify-center gap-2 text-xs text-slate-600">
                  <FileText className="h-4 w-4" />
                  <span>If the PDF does not render inline, use the Download button above.</span>
                </div>
              </div>
            ) : (
              <img
                src={blobUrl}
                alt={title}
                className="max-h-[70vh] w-auto rounded-lg border border-slate-200 bg-white object-contain shadow-sm"
              />
            )
          ) : null}
        </div>
      </div>
    </div>
  );
};
