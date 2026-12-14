// Contextual info pills (inline banners and click-to-open popovers) controlled by the header "Guide" toggle.
import { createContext, useContext, useEffect, useRef, useState } from 'react';

const HintsContext = createContext({ showHints: true, toggleHints: () => {} });

export function HintsProvider({ children }) {
  const [showHints, setShowHints] = useState(true);
  const toggleHints = () => setShowHints((v) => !v);
  return <HintsContext.Provider value={{ showHints, toggleHints }}>{children}</HintsContext.Provider>;
}

export function useHints() {
  return useContext(HintsContext);
}

const TONES = {
  indigo: 'border-indigo-200 bg-indigo-50 text-indigo-800',
  marigold: 'border-marigold-400/50 bg-marigold-100 text-marigold-800',
  slate: 'border-slate-200 bg-slate-100 text-slate-700',
};

function InfoIcon({ className = 'size-3.5 shrink-0' }) {
  return (
    <svg viewBox="0 0 16 16" fill="none" className={className} aria-hidden="true">
      <circle cx="8" cy="8" r="6.75" stroke="currentColor" strokeWidth="1.5" />
      <path d="M8 7.25V11" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round" />
      <circle cx="8" cy="4.9" r="0.85" fill="currentColor" />
    </svg>
  );
}

export default function InfoPill({ label, children, tone = 'indigo', variant = 'banner', align = 'left', alwaysShow = false, className = '' }) {
  const { showHints } = useHints();
  const [open, setOpen] = useState(false);
  const wrapRef = useRef(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target)) setOpen(false);
    };
    const onKeyDown = (e) => {
      if (e.key === 'Escape') setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown);
    document.addEventListener('keydown', onKeyDown);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown);
      document.removeEventListener('keydown', onKeyDown);
    };
  }, [open]);

  if (!showHints && !alwaysShow) return null;

  const toneStyle = TONES[tone] ?? TONES.indigo;

  if (variant === 'banner') {
    return (
      <span className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs font-medium leading-snug ${toneStyle} ${className}`}>
        <InfoIcon />
        <span>{children ?? label}</span>
      </span>
    );
  }

  return (
    <span ref={wrapRef} className={`relative inline-flex items-center ${className}`}>
      <button
        type="button"
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
        className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-xs font-medium transition hover:brightness-95 ${toneStyle}`}
      >
        <InfoIcon />
        <span>{label}</span>
      </button>
      {open && (
        <div
          role="note"
          className={`absolute top-full z-30 mt-1.5 w-72 max-w-[80vw] rounded-xl border border-indigo-200 bg-white p-3 text-left text-xs font-normal leading-relaxed text-slate-700 shadow-lg shadow-indigo-900/15 ${align === 'right' ? 'right-0' : 'left-0'}`}
        >
          {children}
        </div>
      )}
    </span>
  );
}
