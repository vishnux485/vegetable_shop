import React, { useState } from 'react';
import {
  AlertCircle,
  Check,
  CheckCircle2,
  Copy,
  FileText,
  QrCode,
  ShieldCheck,
  Upload,
  X,
} from 'lucide-react';
import { apiRequest, formatINR } from '../lib/api';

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
  onSubmitted: (result: { message: string; order_ref: string; status: string }) => void;
  onClose: () => void;
}

const ALLOWED_TYPES = ['image/jpeg', 'image/jpg', 'image/png', 'application/pdf'];
const MAX_BYTES = 5 * 1024 * 1024; // 5 MB

export const ManualUpiPaymentModal: React.FC<ManualUpiPaymentModalProps> = ({
  session,
  onSubmitted,
  onClose,
}) => {
  const [utr, setUtr] = useState('');
  const [fileName, setFileName] = useState('');
  const [fileMime, setFileMime] = useState('');
  const [fileSize, setFileSize] = useState(0);
  const [fileDataUrl, setFileDataUrl] = useState('');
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
    if (!file) return;
    if (!ALLOWED_TYPES.includes(file.type.toLowerCase())) {
      setError('Accepted proof formats: JPG, JPEG, PNG, or PDF only.');
      return;
    }
    if (file.size > MAX_BYTES) {
      setError('Screenshot or PDF must be 5 MB or smaller.');
      return;
    }
    const reader = new FileReader();
    reader.onload = () => {
      if (typeof reader.result === 'string') {
        setFileDataUrl(reader.result);
        setFileName(file.name);
        setFileMime(file.type.toLowerCase());
        setFileSize(file.size);
      }
    };
    reader.onerror = () => setError('Could not read the selected file. Please try again.');
    reader.readAsDataURL(file);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    const cleanedUtr = utr.trim().replace(/\s+/g, '');
    if (cleanedUtr.length < 6 || cleanedUtr.length > 32 || !/^[A-Za-z0-9\-_]+$/.test(cleanedUtr)) {
      setError('Enter a valid UPI Transaction Reference / UTR number (6–32 letters or digits).');
      return;
    }
    if (!fileDataUrl) {
      setError('Please upload your payment confirmation screenshot or PDF receipt.');
      return;
    }
    setBusy(true);
    try {
      const res = await apiRequest<{ message: string; order_ref: string; status: string }>(
        '/api/manual-upi/submit-proof',
        {
          method: 'POST',
          body: JSON.stringify({
            order_type: isPreOrder ? 'pre_order_full' : 'normal_order',
            order_internal_id: session.internalId,
            utr_number: cleanedUtr,
            amount: session.amount,
            proof_file_name: fileName,
            proof_mime_type: fileMime,
            proof_data_url: fileDataUrl,
          }),
        }
      );
      setSubmittedMessage(res.message);
      onSubmitted(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Unable to submit payment proof.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/55 p-4 backdrop-blur-[2px]">
      <div className="max-h-[92vh] w-full max-w-xl overflow-y-auto rounded-2xl border border-slate-200 bg-white shadow-2xl">
        {/* Header */}
        <div className="flex items-start justify-between border-b border-emerald-800 bg-emerald-900 px-6 py-5 text-white">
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
          <div className="space-y-5 p-8 text-center">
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
          <form onSubmit={handleSubmit} className="space-y-5 p-6">
            {/* Rejection notice if resubmitting */}
            {session.isResubmit && session.rejectionReason && (
              <div className="rounded-lg border border-rose-200 bg-rose-50 px-3.5 py-2.5 text-xs text-rose-800">
                <p className="font-semibold">Previous payment proof was rejected</p>
                <p className="mt-0.5">Reason: {session.rejectionReason}</p>
              </div>
            )}

            {/* Order Summary & Exact Amount */}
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

            {/* Pre-Order strict rule */}
            {isPreOrder && (
              <div className="rounded-lg border border-emerald-200 bg-emerald-50/70 px-3.5 py-2.5 text-xs leading-relaxed text-emerald-900">
                <div className="flex items-center gap-1.5 font-semibold">
                  <ShieldCheck className="h-4 w-4 text-emerald-700 shrink-0" />
                  <span>100% Full Payment Only — No Partial Payment / No Pay on Delivery</span>
                </div>
                <p className="mt-1 text-emerald-800">
                  Your pre-order will be sent to the shopkeeper for preparation only after the administrator manually verifies the full payment in the shop&apos;s UPI account.
                </p>
              </div>
            )}

            {/* Dynamic Shop UPI QR & Details */}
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

            {/* Proof Upload Fields */}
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
                    Find the 12-digit UTR / Ref ID in your UPI app payment receipt. Duplicate UTRs are blocked.
                  </p>
                </div>

                <div>
                  <label className="mb-1 block text-xs font-medium text-slate-700">
                    Payment Confirmation Screenshot (JPG, PNG, or PDF · max 5 MB)
                  </label>
                  <label className="flex cursor-pointer flex-col items-center justify-center rounded-xl border border-dashed border-slate-300 bg-slate-50 px-4 py-5 text-center transition-colors hover:border-emerald-600 hover:bg-emerald-50/40">
                    {fileDataUrl ? (
                      fileMime === 'application/pdf' ? (
                        <div className="flex items-center gap-2 text-xs font-medium text-emerald-800">
                          <FileText className="h-5 w-5" />
                          <span>{fileName} ({Math.round(fileSize / 1024)} KB)</span>
                        </div>
                      ) : (
                        <div className="space-y-2">
                          <img
                            src={fileDataUrl}
                            alt="Uploaded payment confirmation preview"
                            className="mx-auto max-h-32 rounded-lg border border-slate-200 object-contain"
                          />
                          <p className="text-xs font-medium text-emerald-800">
                            {fileName} · Click to replace
                          </p>
                        </div>
                      )
                    ) : (
                      <>
                        <Upload className="h-5 w-5 text-slate-400" />
                        <span className="mt-2 text-xs font-medium text-slate-700">
                          Click to upload payment screenshot or PDF
                        </span>
                        <span className="mt-0.5 text-[11px] text-slate-500">
                          Stored privately and visible only to you and the admin
                        </span>
                      </>
                    )}
                    <input
                      type="file"
                      accept="image/jpeg,image/png,application/pdf"
                      className="sr-only"
                      onChange={(e) => handleFileChange(e.target.files?.[0])}
                    />
                  </label>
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
                {busy ? 'Submitting payment proof…' : 'Submit Payment Proof'}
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
