import React from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Package,
  RefreshCw,
  ShieldCheck,
  Truck,
  XCircle,
} from 'lucide-react';

interface StatusTextProps {
  status: string;
}

export const StatusText: React.FC<StatusTextProps> = ({ status }) => {
  const s = status.toLowerCase();
  if (
    s === 'successful' ||
    s === 'approved' ||
    s === 'paid' ||
    s === 'collected' ||
    s === 'completed' ||
    s === 'delivered' ||
    s === 'confirmed' ||
    s === 'active' ||
    s === 'available' ||
    s === 'verified'
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-emerald-700 whitespace-nowrap">
        {s === 'verified' || s === 'approved' || s === 'collected' ? (
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <CheckCircle2 className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{status}</span>
      </span>
    );
  }
  if (
    s === 'preparing' ||
    s === 'processing' ||
    s === 'ready for pickup' ||
    s === 'ready for delivery' ||
    s === 'refunded'
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 whitespace-nowrap">
        {s === 'refunded' ? (
          <RefreshCw className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <Package className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{status}</span>
      </span>
    );
  }
  if (s === 'out for delivery') {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
        <Truck className="h-3.5 w-3.5 shrink-0" />
        <span>{status}</span>
      </span>
    );
  }
  if (
    s === 'awaiting payment' ||
    s === 'verification pending' ||
    s === 'payment verification pending' ||
    s === 'utr submitted / unverified' ||
    s === 'pending' ||
    s === 'low stock'
  ) {
    return (
      <span className="inline-flex items-center gap-1.5 text-xs font-medium text-amber-700 whitespace-nowrap">
        {s === 'low stock' ? (
          <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
        ) : (
          <Clock className="h-3.5 w-3.5 shrink-0" />
        )}
        <span>{status}</span>
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1.5 text-xs font-medium text-rose-700 whitespace-nowrap">
      <XCircle className="h-3.5 w-3.5 shrink-0" />
      <span>{status}</span>
    </span>
  );
};
