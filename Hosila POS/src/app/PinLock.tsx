import React, { useEffect, useState } from 'react';
import { StaffUser } from '../lib/types';
import { api, extractError } from '../lib/api';
import { PinPad } from '../components/PinPad';

interface PinLockProps {
  restaurantName: string;
  staff: StaffUser[];
  onAuthenticated: (user: StaffUser) => void;
}

export const PinLock: React.FC<PinLockProps> = ({
  restaurantName,
  staff,
  onAuthenticated,
}) => {
  const loginStaff = staff.filter((s) => s.active && s.can_login);
  const [selectedStaffId, setSelectedStaffId] = useState<number | null>(null);
  const [pin, setPin] = useState('');
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Support physical keyboard entry for quick cashier PIN unlock
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (loading) return;
      if (e.key >= '0' && e.key <= '9') {
        setPin((prev) => (prev.length < 6 ? prev + e.key : prev));
      } else if (e.key === 'Backspace') {
        setPin((prev) => prev.slice(0, -1));
      } else if (e.key === 'Enter' && pin.length >= 4) {
        void submitPin(pin);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [pin, loading, selectedStaffId]);

  const submitPin = async (entered: string) => {
    setLoading(true);
    setError(null);
    try {
      const user = await api.loginPin(selectedStaffId, entered);
      onAuthenticated(user);
    } catch (e) {
      setError(extractError(e));
      setPin('');
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="h-full w-full bg-canvas flex flex-col items-center justify-center px-6 pos-no-select">
      <div className="flex flex-col items-center mb-6">
        <img src="/hosila-logo.png" alt="Hosila POS" className="w-12 h-12 object-contain mb-3" />
        <h1 className="text-[28px] font-semibold text-ink tracking-tight">
          {restaurantName || 'Hosila POS'}
        </h1>
        <p className="text-[15px] text-ink-2 mt-1">
          {selectedStaffId
            ? `Enter PIN for ${loginStaff.find((s) => s.id === selectedStaffId)?.name ?? ''}`
            : 'Enter your staff PIN to continue'}
        </p>
      </div>

      {loginStaff.length > 1 && (
        <div className="flex flex-wrap justify-center gap-2 mb-6 max-w-xl">
          <button
            type="button"
            onClick={() => {
              setSelectedStaffId(null);
              setError(null);
            }}
            className={`h-11 px-4 rounded-[10px] text-[14px] font-medium cursor-pointer press-feedback ${
              selectedStaffId === null
                ? 'bg-accent text-on-accent'
                : 'bg-fill text-ink-2 hover:text-ink'
            }`}
          >
            Any Staff
          </button>
          {loginStaff.map((s) => {
            const active = selectedStaffId === s.id;
            return (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setSelectedStaffId(s.id);
                  setError(null);
                }}
                className={`h-11 px-4 rounded-[10px] text-[14px] font-medium cursor-pointer press-feedback ${
                  active ? 'bg-accent text-on-accent' : 'bg-fill text-ink hover:brightness-95'
                }`}
              >
                {s.name}
              </button>
            );
          })}
        </div>
      )}

      <PinPad
        value={pin}
        onChange={setPin}
        onSubmit={submitPin}
        loading={loading}
        error={error}
      />
    </div>
  );
};
