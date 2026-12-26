import React, { useState } from 'react';
import { Check, Copy, KeyRound } from 'lucide-react';
import { LicenseStatus } from '../lib/types';
import { api, extractError } from '../lib/api';
import { Button } from '../components/Button';

interface ActivationGateProps {
  license: LicenseStatus;
  onActivated: (next: LicenseStatus) => Promise<void>;
  onConnectClientLane?: () => void;
}

export const ActivationGate: React.FC<ActivationGateProps> = ({
  license,
  onActivated,
  onConnectClientLane,
}) => {
  const [keyInput, setKeyInput] = useState('');
  const [copied, setCopied] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(
    license.status === 'invalid' ? license.message : null,
  );

  const handleCopyId = async () => {
    try {
      await navigator.clipboard.writeText(license.machine_id);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 1800);
    } catch {}
  };

  const handleActivate = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!keyInput.trim()) {
      setError('Paste your HSL1 activation key from Hosila KeyGen.');
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const next = await api.activateLicense(keyInput);
      await onActivated(next);
    } catch (err) {
      setError(extractError(err));
    } finally {
      setBusy(false);
    }
  };

  const handleStartTrial = async () => {
    setBusy(true);
    setError(null);
    try {
      const next = await api.startOfflineTrial();
      await onActivated(next);
    } catch (err) {
      setError(extractError(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="h-full w-full bg-canvas overflow-y-auto flex items-center justify-center px-6 py-10">
      <div className="w-full max-w-lg space-y-6">
        <div className="flex items-center gap-3">
          <img src="/hosila-logo.png" alt="Hosila POS" className="w-10 h-10 object-contain" />
          <div>
            <h1 className="text-[28px] font-semibold text-ink leading-tight">Activate Hosila POS</h1>
            <p className="text-[14px] text-ink-2 mt-0.5">
              Offline license activation — works completely without internet.
            </p>
          </div>
        </div>

        {/* Host PC Machine ID */}
        <div className="py-4 border-y border-hairline flex items-center justify-between gap-4">
          <div className="min-w-0">
            <div className="text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2">
              Host PC Machine ID
            </div>
            <div className="text-[20px] font-semibold text-ink tabular-nums tracking-wide mt-0.5 font-mono">
              {license.machine_id}
            </div>
            <div className="text-[13px] text-ink-2 mt-0.5">
              Share this Machine ID with Hosila to generate your official POS key.
            </div>
          </div>
          <Button variant="secondary" onClick={() => void handleCopyId()} className="shrink-0">
            {copied ? <Check className="w-4 h-4 text-accent-ink" /> : <Copy className="w-4 h-4" />}
            {copied ? 'Copied' : 'Copy ID'}
          </Button>
        </div>

        {/* Key Paste Form */}
        <form onSubmit={handleActivate} className="space-y-4">
          <div>
            <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
              Activation Key (HSL1...)
            </label>
            <textarea
              value={keyInput}
              onChange={(e) => setKeyInput(e.target.value)}
              placeholder="HSL1.eyJ2IjoxLC..."
              rows={4}
              spellCheck={false}
              className="w-full p-3.5 rounded-[10px] bg-fill text-ink text-[14px] font-mono border-none outline-none focus:ring-2 focus:ring-accent resize-none"
            />
          </div>

          {error && <div className="text-[14px] font-medium text-danger-ink">{error}</div>}

          <Button type="submit" variant="primary" size="lg" fullWidth disabled={busy}>
            <KeyRound className="w-5 h-5" />
            {busy ? 'Verifying Key...' : 'Activate Hosila POS'}
          </Button>
        </form>

        {license.trial_available && (
          <div className="pt-4 border-t border-hairline flex items-center justify-between gap-4">
            <div className="text-[14px] text-ink-2">
              Evaluating first? Start a one-time <strong className="text-ink">14-day full-access trial</strong> on this PC.
            </div>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={() => void handleStartTrial()}
              className="shrink-0"
            >
              Start 14-Day Trial
            </Button>
          </div>
        )}

        {onConnectClientLane && (
          <div className="pt-4 border-t border-hairline flex items-center justify-between gap-4">
            <div className="text-[14px] text-ink-2">
              Setting up a secondary checkout till? Client lanes share your Host PC&apos;s license over LAN.
            </div>
            <Button
              variant="secondary"
              disabled={busy}
              onClick={onConnectClientLane}
              className="shrink-0"
            >
              Connect as Lane
            </Button>
          </div>
        )}
      </div>
    </div>
  );
};
