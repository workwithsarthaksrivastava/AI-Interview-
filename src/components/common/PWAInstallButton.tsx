import React, { useState } from 'react';
import { Download, Smartphone, Share, PlusSquare, X } from 'lucide-react';
import { usePWAInstall } from '../../hooks/usePWAInstall';

interface PWAInstallButtonProps {
  variant?: 'header' | 'menu';
  onAction?: () => void;
}

export const PWAInstallButton: React.FC<PWAInstallButtonProps> = ({
  variant = 'header',
  onAction
}) => {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showGuideModal, setShowGuideModal] = useState(false);

  // If already running as an installed PWA, hide the install prompt
  if (isInstalled) {
    return null;
  }

  // For floating header button, only show when native prompt is ready or on iOS Safari
  if (variant === 'header' && !isInstallable && !isIOS) {
    return null;
  }

  const handleClick = async () => {
    if (isInstallable) {
      await install();
      onAction?.();
    } else {
      setShowGuideModal(true);
    }
  };

  return (
    <>
      {variant === 'header' ? (
        <button
          onClick={handleClick}
          className="px-3.5 py-2.5 rounded-2xl bg-gradient-to-r from-sage-600 to-emerald-700 hover:from-sage-500 hover:to-emerald-600 text-white border border-emerald-300/60 shadow-lg backdrop-blur-md text-xs font-semibold flex items-center gap-2 transition-all active:scale-[0.97] cursor-pointer"
          title="Install Shakshatkar AI App"
          aria-label="Install Shakshatkar AI App"
        >
          <Download className="w-4 h-4 shrink-0" />
          <span className="hidden sm:inline">Install App</span>
          <span className="sm:hidden">Install</span>
        </button>
      ) : (
        <button
          onClick={handleClick}
          className="w-full flex items-center justify-between px-3 py-2 rounded-xl text-xs font-medium text-text-secondary hover:text-text-primary hover:bg-sage-500/10 transition-colors cursor-pointer"
        >
          <div className="flex items-center gap-2.5">
            <Smartphone className="w-4 h-4 text-mint" />
            <div className="text-left">
              <span className="font-semibold text-text-primary">Install Mobile App</span>
              <p className="text-[10px] text-text-muted font-normal">
                {isInstallable ? 'One-tap install on your device' : 'Add to mobile home screen'}
              </p>
            </div>
          </div>
          <span className="text-[10px] font-semibold px-2 py-0.5 rounded bg-mint/20 text-mint border border-mint/30">
            PWA
          </span>
        </button>
      )}

      {/* Mobile Installation Guide Modal (iOS Safari / Fallback Mobile Browser Instructions) */}
      {showGuideModal && (
        <div
          className="fixed inset-0 z-[100] flex items-center justify-center bg-black/60 backdrop-blur-sm p-4"
          role="dialog"
          aria-modal="true"
          aria-labelledby="pwa-install-title"
        >
          <div className="w-full max-w-sm rounded-2xl glass-3 border border-sage-300/30 p-6 shadow-2xl space-y-4 text-left animate-in fade-in zoom-in-95 duration-150">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2.5">
                <div className="w-10 h-10 rounded-xl bg-gradient-to-br from-sage-600 to-emerald-700 flex items-center justify-center text-white shadow-md">
                  <Smartphone className="w-5 h-5" />
                </div>
                <div>
                  <h3 id="pwa-install-title" className="text-base font-bold text-text-primary">
                    Install Shakshatkar AI
                  </h3>
                  <p className="text-[11px] text-text-muted">
                    {isIOS ? 'iPhone & iPad (Safari)' : 'Mobile Browser Installation'}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowGuideModal(false)}
                className="p-1.5 rounded-lg text-text-muted hover:text-text-primary hover:bg-sage-500/15 transition-colors cursor-pointer"
                aria-label="Close guide"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isIOS ? (
              <ol className="space-y-3 text-xs text-text-secondary bg-sage-500/10 border border-sage-400/20 rounded-xl p-3.5">
                <li className="flex items-start gap-2.5">
                  <Share className="w-4 h-4 text-mint shrink-0 mt-0.5" />
                  <span>
                    1. Tap the <strong className="text-text-primary">Share</strong> button in the Safari browser toolbar.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <PlusSquare className="w-4 h-4 text-mint shrink-0 mt-0.5" />
                  <span>
                    2. Scroll down and tap <strong className="text-text-primary">Add to Home Screen</strong>, then tap <strong className="text-text-primary">Add</strong>.
                  </span>
                </li>
              </ol>
            ) : (
              <ol className="space-y-3 text-xs text-text-secondary bg-sage-500/10 border border-sage-400/20 rounded-xl p-3.5">
                <li className="flex items-start gap-2.5">
                  <Download className="w-4 h-4 text-mint shrink-0 mt-0.5" />
                  <span>
                    1. Open your mobile browser menu (<strong>⋮</strong> in Chrome / Edge) or tap the address-bar install icon.
                  </span>
                </li>
                <li className="flex items-start gap-2.5">
                  <PlusSquare className="w-4 h-4 text-mint shrink-0 mt-0.5" />
                  <span>
                    2. Select <strong className="text-text-primary">Install app</strong> or <strong className="text-text-primary">Add to Home screen</strong> to launch Shakshatkar AI as a standalone app.
                  </span>
                </li>
              </ol>
            )}

            <button
              onClick={() => {
                setShowGuideModal(false);
                onAction?.();
              }}
              className="w-full py-2.5 rounded-xl bg-gradient-to-r from-sage-600 to-emerald-700 hover:from-sage-500 hover:to-emerald-600 text-white text-xs font-semibold shadow-md transition-all cursor-pointer"
            >
              Got it
            </button>
          </div>
        </div>
      )}
    </>
  );
};
