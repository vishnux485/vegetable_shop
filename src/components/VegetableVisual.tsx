import React, { useEffect, useState } from 'react';

interface VegetableVisualProps {
  src?: string;
  name: string;
  className?: string;
}

const getTheme = (name: string): { bg: string; accent: string; secondary: string; kind: string } => {
  const n = name.toLowerCase();
  if (n.includes('onion') || n.includes('beet') || n.includes('purple')) {
    return { bg: 'from-[#f8f5f8] to-[#efe8ef]', accent: '#7e22ce', secondary: '#a855f7', kind: 'bulb' };
  }
  if (n.includes('potato') || n.includes('ginger') || n.includes('garlic')) {
    return { bg: 'from-[#f8f6f2] to-[#ede8df]', accent: '#a16207', secondary: '#ca8a04', kind: 'root' };
  }
  if (n.includes('corn')) {
    return { bg: 'from-[#f9f8f1] to-[#eff2dc]', accent: '#ca8a04', secondary: '#15803d', kind: 'corn' };
  }
  if (n.includes('chilli') || n.includes('pepper') || n.includes('capsicum')) {
    return { bg: 'from-[#f2f7f3] to-[#e4efe6]', accent: '#15803d', secondary: '#166534', kind: 'pepper' };
  }
  if (n.includes('tomato')) {
    return { bg: 'from-[#fbf4f3] to-[#f2e5e2]', accent: '#dc2626', secondary: '#15803d', kind: 'tomato' };
  }
  if (n.includes('carrot')) {
    return { bg: 'from-[#fcf6f0] to-[#f5e7da]', accent: '#ea580c', secondary: '#16a34a', kind: 'root' };
  }
  if (n.includes('pea') || n.includes('okra') || n.includes('bhindi')) {
    return { bg: 'from-[#f2f8f3] to-[#e2efe4]', accent: '#166534', secondary: '#22c55e', kind: 'pod' };
  }
  return { bg: 'from-[#f3f8f4] to-[#e5f0e7]', accent: '#15803d', secondary: '#4ade80', kind: 'leaf' };
};

export const VegetableVisual: React.FC<VegetableVisualProps> = ({ src, name, className = '' }) => {
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    setFailed(false);
  }, [src]);

  const showImage = Boolean(src && src.trim() && !failed);

  if (showImage) {
    return (
      <div className={`relative overflow-hidden bg-slate-100 ${className}`}>
        <img
          src={src}
          alt={name}
          referrerPolicy="no-referrer"
          loading="lazy"
          onError={() => setFailed(true)}
          className="h-full w-full object-cover transition-transform duration-300 group-hover:scale-[1.03]"
        />
      </div>
    );
  }

  const theme = getTheme(name);
  return (
    <div
      className={`relative flex flex-col items-center justify-center overflow-hidden bg-gradient-to-br ${theme.bg} ${className}`}
      role="img"
      aria-label={name}
    >
      <svg
        viewBox="0 0 120 90"
        className="h-20 w-24 transition-transform duration-300 group-hover:scale-105"
        fill="none"
        aria-hidden="true"
      >
        <ellipse cx="60" cy="76" rx="28" ry="5" fill="#0f172a" fillOpacity="0.06" />
        {theme.kind === 'bulb' && (
          <>
            <path d="M60 18 C57 26, 42 36, 42 52 C42 64, 50 72, 60 72 C70 72, 78 64, 78 52 C78 36, 63 26, 60 18 Z" fill={theme.accent} fillOpacity="0.88" />
            <path d="M60 22 C54 34, 52 50, 56 70" stroke="#ffffff" strokeOpacity="0.35" strokeWidth="2" />
            <path d="M60 22 C66 34, 68 50, 64 70" stroke="#ffffff" strokeOpacity="0.25" strokeWidth="1.5" />
            <path d="M58 18 L55 11 M60 18 L60 9 M62 18 L65 11" stroke="#65a30d" strokeWidth="2.2" strokeLinecap="round" />
          </>
        )}
        {theme.kind === 'root' && (
          <>
            <ellipse cx="48" cy="52" rx="18" ry="14" transform="rotate(-14 48 52)" fill={theme.accent} fillOpacity="0.86" />
            <ellipse cx="72" cy="56" rx="16" ry="12" transform="rotate(12 72 56)" fill={theme.secondary} fillOpacity="0.82" />
            <circle cx="42" cy="48" r="1.8" fill="#422006" fillOpacity="0.35" />
            <circle cx="52" cy="56" r="1.5" fill="#422006" fillOpacity="0.3" />
            <circle cx="76" cy="52" r="1.8" fill="#422006" fillOpacity="0.35" />
          </>
        )}
        {theme.kind === 'corn' && (
          <>
            <rect x="49" y="18" width="22" height="50" rx="11" fill={theme.accent} fillOpacity="0.9" />
            <path d="M49 30 H71 M49 40 H71 M49 50 H71 M49 60 H71" stroke="#fef08a" strokeOpacity="0.55" strokeWidth="1.5" />
            <path d="M56 18 V68 M64 18 V68" stroke="#fef08a" strokeOpacity="0.45" strokeWidth="1.5" />
            <path d="M49 46 C40 44, 38 62, 52 70 C50 60, 51 52, 49 46 Z" fill={theme.secondary} />
            <path d="M71 46 C80 44, 82 62, 68 70 C70 60, 69 52, 71 46 Z" fill={theme.secondary} />
          </>
        )}
        {theme.kind === 'pepper' && (
          <>
            <path d="M44 33 C36 33, 34 52, 40 65 C43 70, 50 72, 56 68 C62 72, 69 70, 74 65 C80 52, 78 33, 70 33 C65 33, 62 35, 58 35 C54 35, 50 33, 44 33 Z" fill={theme.accent} fillOpacity="0.9" />
            <path d="M58 35 C58 26, 63 22, 66 20" stroke={theme.secondary} strokeWidth="3.5" strokeLinecap="round" />
            <path d="M44 41 C42 49, 43 57, 46 61" stroke="#ffffff" strokeOpacity="0.3" strokeWidth="2.5" strokeLinecap="round" />
          </>
        )}
        {theme.kind === 'pod' && (
          <>
            <path d="M32 54 C42 30, 70 22, 88 30 C78 54, 52 66, 32 54 Z" fill={theme.accent} fillOpacity="0.88" />
            <circle cx="48" cy="48" r="5" fill="#bbf7d0" fillOpacity="0.7" />
            <circle cx="60" cy="41" r="5.5" fill="#bbf7d0" fillOpacity="0.7" />
            <circle cx="72" cy="36" r="4.5" fill="#bbf7d0" fillOpacity="0.7" />
            <path d="M88 30 L94 24" stroke={theme.accent} strokeWidth="2.5" strokeLinecap="round" />
          </>
        )}
        {(theme.kind === 'leaf' || theme.kind === 'tomato') && (
          <>
            <path d="M60 70 C36 62, 32 34, 60 16 C88 34, 84 62, 60 70 Z" fill={theme.accent} fillOpacity="0.86" />
            <path d="M60 22 V72" stroke="#dcfce7" strokeWidth="2" strokeLinecap="round" />
            <path d="M60 36 L47 29 M60 46 L73 39 M60 56 L48 50" stroke="#dcfce7" strokeOpacity="0.65" strokeWidth="1.6" strokeLinecap="round" />
          </>
        )}
      </svg>
      <span className="mt-1 text-xs font-medium tracking-tight text-slate-600">{name}</span>
    </div>
  );
};
