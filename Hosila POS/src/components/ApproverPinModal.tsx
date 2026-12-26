import React, { useState, useEffect } from 'react';
import { Modal } from './Modal';
import { PinPad } from './PinPad';

interface ApproverPinModalProps {
  open: boolean;
  title: string;
  subtitle?: string;
  requireReason?: boolean;
  reasonPlaceholder?: string;
  onClose: () => void;
  onConfirm: (pin: string, reason: string) => Promise<void>;
}

export const ApproverPinModal: React.FC<ApproverPinModalProps> = ({
  open,
  title,
  subtitle,
  requireReason = false,
  reasonPlaceholder = 'Enter reason...',
  onClose,
  onConfirm,
}) => {
  const [pin, setPin] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => {
    if (open) {
      setPin('');
      setReason('');
      setError(null);
      setLoading(false);
    }
  }, [open]);

  const handleSubmit = async (enteredPin: string) => {
    if (requireReason && !reason.trim()) {
      setError('Please enter a reason first.');
      return;
    }
    setLoading(true);
    setError(null);
    try {
      await onConfirm(enteredPin, reason.trim());
      onClose();
    } catch (e) {
      setError(typeof e === 'string' ? e : e instanceof Error ? e.message : 'Approval failed.');
      setPin('');
    } finally {
      setLoading(false);
    }
  };

  return (
    <Modal open={open} title={title} subtitle={subtitle} onClose={onClose} maxWidth={420}>
      {requireReason && (
        <div className="mb-5">
          <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
            Reason
          </label>
          <input
            type="text"
            value={reason}
            onChange={(e) => setReason(e.target.value)}
            placeholder={reasonPlaceholder}
            className="pos-input"
          />
        </div>
      )}
      <div className="text-center text-[14px] text-ink-2 mb-2">Enter manager / approver PIN</div>
      <PinPad
        value={pin}
        onChange={setPin}
        onSubmit={handleSubmit}
        loading={loading}
        error={error}
      />
    </Modal>
  );
};
