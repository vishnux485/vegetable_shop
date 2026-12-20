import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  QrCode,
  ShieldCheck,
  Trash2,
  Upload,
  X,
} from 'lucide-react';
import { formatINR } from '../lib/api';
import { extractFriendlyError } from '../lib/firebase';
import { submitManualUpiProof } from '../lib/firestoreService';
import type { AuthSessionUser } from '../types';

export interface ManualUpiSessionPayload {
  kind: 'normal' | 'preorder';
  internalId: string;
  orderRef: string;
  amount: number;
  itemLabel: string;
  expectedCollectionDate?: string;
  upiSettings: {
    enabled: boolean;
    upi_id: string;
    display_name: string;
    qr_image_url: string;
    instructions: string;
  };
  isResubmit?: boolean;
  rejectionReason?: string;
}

interface ManualUpiPaymentModalProps {
  session: ManualUpiSessionPayload;
  user: AuthSessionUser;
  onSubmitted: (result: { message: string; order_ref: string; status: string }) => void;
  onClose: () => void;
}

const ALLOWED_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'image/webp'];
const ALLOWED_EXTS = ['jpg', 'jpeg', 'png', 'webp'];
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

export const ManualUpiPaymentModal: React.FC<ManualUpiPaymentModalProps> = ({
  session,
  user,
  onSubmitted,
  onClose,
}) => {
  const [utr, setUtr] = useState('');
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewUrl, setPreviewUrl] = useState('');
  const [uploadProgress, setUploadProgress] = useState(0);
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [submittedMessage, setSubmittedMessage] = useState<string | null>(null);

  const isPreOrder = session.kind === 'preorder';
  const upiConfigured = Boolean(
    session.upiSettings.enabled &&
      session.upiSettings.upi_id.trim() &&
      session.upiSettings.qr_image_url.trim()
  );

  const handleCopyUpi = async () => {
    if (!session.upiSettings.upi_id) return;
    try {
      await navigator.clipboard.writeText(session.upiSettings.upi_id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError('Could not copy automatically. Please select and copy the UPI ID manually.');
    }
  };

  const handleFileChange = (file: File | undefined) => {
    setError(null);
    setUploadProgress(0);
    if (!file) return;
    const ext = file.name.includes('.') ? file.name.split('.').pop()?.toLowerCase() || '' : '';
    if (!ALLOWED_TYPES.includes(file.type.toLowerCase()) || (ext && !ALLOWED_EXTS.includes(ext))) {
      setError('Accepted screenshot formats: JPG, JPEG, PNG, or WEBP only.');
      return;
    }
    if (file.size <= 0) {
      setError('Selected image file is empty. Please choose another screenshot.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setError('Payment screenshot must be 5 MB or smaller.');
      return;
    }
    setSelectedFile(file);
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') setPreviewUrl(reader.result);
    };
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (busy) return;
    setError(null);
    const cleanedUtr = utr.trim().replace(/\s+/g, '');
    if (cleanedUtr.length < 6 || cleanedUtr.length > 32 || !/^[A-Za-z0-9\-_]+$/.test(cleanedUtr)) {
      setError('Enter a valid UPI Transaction Reference / UTR number (6–32 letters or digits).');
      return;
    }
    if (!selectedFile) {
      setError('Please upload your UPI payment confirmation screenshot.');
      return;
    }
    setBusy(true);
    setUploadProgress(2);
    try {
      const res = await submitManualUpiProof({
        user,
        orderType: isPreOrder ? 'pre_order_full' : 'normal_order',
        orderInternalId: session.internalId,
        orderRef: session.orderRef,
        amount: session.amount,
        utrNumber: cleanedUtr,
        itemsSummary: session.itemLabel,
        expectedCollectionDate: session.expectedCollectionDate,
        file: selectedFile,
        onProgress: (pct) => setUploadProgress(pct),
      });
      setUploadProgress(100);
      setSubmittedMessage(res.message);
      onSubmitted(res);
    } catch (err) {
      setUploadProgress(0);
      setError(extractFriendlyError(err, 'Unable to submit payment proof.'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center overflow-hidden overscroll-contain bg-slate-950/55 p-3 backdrop-blur-[2px] sm:p-4"
      role="dialog"
      aria-modal="true"
    >
      <div className="flex max-h-[90dvh] w-full max-w-xl flex-col overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-2xl">
        <div className="flex shrink-0 items-start justify-between border-b border-emerald-800 bg-emerald-900 px-5 py-4 text-white sm:px-6 sm:py-5">
          <div>
            <div className="flex items-center gap-2 text-xs text-emerald-200">
              <QrCode className="h-3.5 w-3.5" />
              <span>Manual UPI QR Code Payment</span>
            </div>
            <h2 className="mt-1 font-display text-xl font-semibold">
              {session.isResubmit ? 'Resubmit Payment Proof' : 'Complete Your Payment'}
            </h2>
            <p className="mt-0.5 font-mono text-xs text-emerald-200 tabular-nums">
              Ref: {session.orderRef}
            </p>
          </div>
          <button
            type="button"
            disabled={busy}
            onClick={onClose}
            className="rounded-lg p-1 text-emerald-200 transition-colors hover:bg-white/10 hover:text-white"
            aria-label="Close payment window"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {submittedMessage ? (
          <div className="modal-scroll-area flex-1 space-y-5 p-6 text-center sm:p-8">
            <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-full bg-emerald-100 text-emerald-700">
              <CheckCircle2 className="h-7 w-7" />
            </div>
            <div>
              <h3 className="font-display text-xl font-bold text-slate-900">
                Payment Verification Pending
              </h3>
              <p className="mt-2 text-sm leading-relaxed text-slate-600">{submittedMessage}</p>
            </div>
            <p className="rounded-lg border border-slate-200 bg-slate-50 px-4 py-2.5 font-mono text-xs text-slate-700 tabular-nums">
              Reference: {session.orderRef} · Amount: {formatINR(session.amount)} · UTR: {utr.trim()}
            </p>
            <button
              type="button"
              onClick={onClose}
              className="w-full rounded-lg bg-emerald-700 px-4 py-2.5 text-sm font-semibold text-white hover:bg-emerald-800"
            >
              View Order Status
            </button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="modal-scroll-area flex-1 space-y-5 p-5 sm:p-6">
            {session.isResubmit && session.rejectionReason && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
                <p className="font-semibold">Previous payment proof was rejected</p>
                <p className="mt-0.5">Reason: {session.rejectionReason}</p>
              </div>
            )}

            <div className="flex flex-wrap items-baseline justify-between gap-3 border-b border-slate-100 pb-4">
              <div>
                <p className="text-xs text-slate-500">
                  {isPreOrder ? 'Advance Pre-Order' : 'Regular Vegetable Order'}
                </p>
                <p className="mt-0.5 text-sm font-medium text-slate-900">{session.itemLabel}</p>
                {session.expectedCollectionDate && (
                  <p className="mt-0.5 text-xs text-slate-500">
                    Pickup date: {session.expectedCollectionDate}
                  </p>
                )}
              </div>
              <div className="text-right">
                <p className="text-xs text-slate-500">
                  {isPreOrder ? 'Full Amount Payable (100%)' : 'Exact Amount Payable'}
                </p>
                <p className="font-display text-2xl font-bold text-emerald-800 tabular-nums">
                  {formatINR(session.amount)}
                </p>
              </div>
            </div>

            {isPreOrder && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-900">
                <div className="flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="h-4 w-4 shrink-0 text-emerald-700" />
                  <span>100% Full Payment Only — No Partial Payment / No Pay on Delivery</span>
                </div>
                <p className="mt-1 text-emerald-800">
                  Your pre-order will be sent to the shopkeeper for preparation only after the administrator verifies the full payment in the shop&apos;s UPI account.
                </p>
              </div>
            )}

            {!session.upiSettings.enabled ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-center text-sm text-amber-900">
                Manual UPI payments are currently paused by the store administrator. Please check back shortly.
              </div>
            ) : !upiConfigured ? (
              <div className="rounded-xl border border-amber-200 bg-amber-50 p-5 text-center text-xs leading-relaxed text-amber-900">
                <p className="font-semibold">Shop UPI QR code not configured yet</p>
                <p className="mt-1">
                  The administrator must upload the shop&apos;s real UPI QR code image and enter the UPI ID in <strong>Admin → Payment Settings</strong> before customers can pay.
                </p>
              </div>
            ) : (
              <div className="grid gap-4 rounded-xl border border-slate-200 bg-slate-50/80 p-4 sm:grid-cols-12 sm:items-center">
                <div className="flex justify-center sm:col-span-5">
                  <div className="overflow-hidden rounded-xl border border-slate-200 bg-white p-2">
                    <img
                      src={session.upiSettings.qr_image_url}
                      alt={`${session.upiSettings.display_name} UPI QR Code`}
                      referrerPolicy="no-referrer"
                      className="h-44 w-44 object-contain"
                    />
                  </div>
                </div>
                <div className="space-y-2.5 sm:col-span-7">
                  <div>
                    <p className="text-[11px] font-medium text-slate-500">Pay to</p>
                    <p className="text-sm font-semibold text-slate-900">
                      {session.upiSettings.display_name}
                    </p>
                  </div>
                  <div>
                    <p className="text-[11px] font-medium text-slate-500">UPI ID</p>
                    <div className="mt-1 flex items-center gap-2">
                      <span className="truncate rounded-md border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs font-medium text-slate-900">
                        {session.upiSettings.upi_id}
                      </span>
                      <button
                        type="button"
                        onClick={handleCopyUpi}
                        className="inline-flex shrink-0 items-center gap-1 rounded-md border border-emerald-700 bg-white px-2.5 py-1.5 text-xs font-semibold text-emerald-800 hover:bg-emerald-50"
                      >
                        {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
                        <span>{copied ? 'Copied' : 'Copy'}</span>
                      </button>
                    </div>
                  </div>
                  <p className="text-[11px] text-slate-600">
                    Works with <strong>Google Pay</strong>, <strong>PhonePe</strong>, <strong>Paytm</strong>, BHIM &amp; all UPI apps.
                  </p>
                  {session.upiSettings.instructions && (
                    <p className="text-[11px] leading-relaxed text-slate-500">
                      {session.upiSettings.instructions}
                    </p>
                  )}
                </div>
              </div>
            )}

            {upiConfigured && (
              <>
                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    UPI Transaction Reference Number (UTR)
                  </label>
                  <input
                    type="text"
                    required
                    value={utr}
                    onChange={(e) => setUtr(e.target.value)}
                    placeholder="e.g. 435281940215"
                    className="w-full rounded-lg border border-slate-300 px-3.5 py-2.5 font-mono text-sm text-slate-900 outline-none focus:border-emerald-700 focus:ring-2 focus:ring-emerald-100"
                  />
                  <p className="mt-1 text-[11px] text-slate-500">
                    Find the 12-digit UTR / Ref ID in your UPI app payment receipt.
                  </p>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Payment Confirmation Screenshot (JPG, JPEG, PNG, or WEBP · max 5 MB)
                  </label>
                  <label className={`flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center transition-colors hover:border-emerald-600 hover:bg-emerald-50/40 ${busy ? 'pointer-events-none opacity-75' : ''}`}>
                    {selectedFile ? (
                      <div className="space-y-2">
                        {previewUrl && (
                          <img
                            src={previewUrl}
                            alt="Uploaded payment confirmation preview"
                            className="mx-auto max-h-36 rounded-lg border border-slate-200 bg-white object-contain"
                          />
                        )}
                        <p className="text-xs font-medium text-emerald-800">
                          {selectedFile.name} ({Math.max(1, Math.round(selectedFile.size / 1024))} KB) · Click to replace
                        </p>
                      </div>
                    ) : (
                      <>
                        <Upload className="h-5 w-5 text-slate-400" />
                        <span className="mt-2 text-xs font-medium text-slate-700">
                          Tap or click to upload UPI payment screenshot
                        </span>
                        <span className="mt-0.5 text-[11px] text-slate-500">
                          Stored privately in Cloudinary (visible only to you &amp; admin)
                        </span>
                      </>
                    )}
                    <input
                      type="file"
                      accept="image/jpeg,image/jpg,image/png,image/webp"
                      disabled={busy}
                      className="sr-only"
                      onChange={(e) => {
                        handleFileChange(e.target.files?.[0]);
                        e.target.value = '';
                      }}
                    />
                  </label>
                  {selectedFile && !busy && (
                    <div className="mt-2 flex justify-end">
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedFile(null);
                          setPreviewUrl('');
                          setUploadProgress(0);
                          setError(null);
                        }}
                        className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2.5 py-1 text-[11px] font-medium text-slate-600 hover:bg-rose-50 hover:text-rose-700"
                      >
                        <Trash2 className="h-3 w-3" />
                        Remove screenshot
                      </button>
                    </div>
                  )}
                  {busy && uploadProgress > 0 && (
                    <div className="mt-3 space-y-1">
                      <div className="flex items-center justify-between text-[11px] font-medium text-emerald-800">
                        <span>Uploading private payment screenshot…</span>
                        <span className="tabular-nums">{uploadProgress}%</span>
                      </div>
                      <div className="h-2 w-full overflow-hidden rounded-full bg-slate-200">
                        <div
                          className="h-full rounded-full bg-emerald-700 transition-all duration-150"
                          style={{ width: `${uploadProgress}%` }}
                        />
                      </div>
                    </div>
                  )}
                </div>
              </>
            )}

            {error && (
              <div className="flex items-start gap-2 rounded-lg border border-rose-200 bg-rose-50 px-3 py-2.5 text-xs text-rose-800">
                <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                <span>{error}</span>
              </div>
            )}

            <div className="flex flex-col gap-2 pt-1">
              <button
                type="submit"
                disabled={busy || !upiConfigured}
                className="w-full rounded-lg bg-emerald-700 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-emerald-800 disabled:cursor-not-allowed disabled:opacity-50"
              >
                {busy
                  ? uploadProgress > 0 && uploadProgress < 100
                    ? `Uploading proof (${uploadProgress}%)…`
                    : 'Submitting payment proof…'
                  : 'Submit Payment Proof'}
              </button>
              <button
                type="button"
                disabled={busy}
                onClick={onClose}
                className="w-full rounded-lg border border-slate-200 px-4 py-2 text-xs font-medium text-slate-600 hover:bg-slate-50"
              >
                Close
              </button>
            </div>
          </form>
        )}
      </div>
    </div>
  );
};
