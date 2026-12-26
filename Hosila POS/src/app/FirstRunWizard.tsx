import React, { useEffect, useState } from 'react';
import { Check, Copy } from 'lucide-react';
import { api, extractError, pingLanHost, saveClientLaneConfig } from '../lib/api';
import { StaffUser, WindowsPrinterInfo } from '../lib/types';
import { Button } from '../components/Button';
import { Segmented } from '../components/Segmented';

interface FirstRunWizardProps {
  initialRole?: 'host' | 'client';
  machineId?: string;
  licenseStatus?: string;
  onBackToActivation?: () => void;
  onComplete: (owner: StaffUser) => void;
  onConnectedAsClient: () => void;
}

export const FirstRunWizard: React.FC<FirstRunWizardProps> = ({
  initialRole = 'host',
  machineId,
  licenseStatus,
  onBackToActivation,
  onComplete,
  onConnectedAsClient,
}) => {
  const [installRole, setInstallRole] = useState<'host' | 'client'>(initialRole);
  const [copiedMachineId, setCopiedMachineId] = useState(false);
  const [businessMode, setBusinessMode] = useState<'restaurant' | 'retail' | 'hybrid'>('restaurant');
  const [restaurantName, setRestaurantName] = useState('');
  const [restaurantAddress, setRestaurantAddress] = useState('');
  const [restaurantPhone, setRestaurantPhone] = useState('');
  const [ownerName, setOwnerName] = useState('');
  const [ownerPin, setOwnerPin] = useState('');
  const [confirmPin, setConfirmPin] = useState('');
  const [waitersText, setWaitersText] = useState('');
  const [printerMode, setPrinterMode] = useState<'windows' | 'lan' | 'none'>('windows');
  const [printers, setPrinters] = useState<WindowsPrinterInfo[]>([]);
  const [printerName, setPrinterName] = useState('');
  const [printerIp, setPrinterIp] = useState('');
  const [printerPort, setPrinterPort] = useState('9100');

  // Client lane setup fields
  const [hostUrl, setHostUrl] = useState('');
  const [pairingCode, setPairingCode] = useState('');
  const [laneName, setLaneName] = useState('Lane 2');
  const [pingOk, setPingOk] = useState<string | null>(null);

  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    api
      .listPrinters()
      .then((list) => {
        setPrinters(list);
        const def = list.find((p) => p.is_default) ?? list[0];
        if (def) setPrinterName(def.name);
      })
      .catch(() => {});
  }, []);

  const handleFinish = async (e: React.FormEvent) => {
    e.preventDefault();
    setError(null);
    if (!restaurantName.trim()) return setError('Enter your restaurant name.');
    if (!ownerName.trim()) return setError('Enter the owner name.');
    if (!/^\d{4,6}$/.test(ownerPin)) return setError('Owner PIN must be 4 to 6 digits.');
    if (ownerPin !== confirmPin) return setError('PINs do not match.');

    setSaving(true);
    try {
      const waiter_names = waitersText
        .split(/[,\n]/)
        .map((s) => s.trim())
        .filter(Boolean);
      const owner = await api.completeFirstRun({
        restaurant_name: restaurantName.trim(),
        restaurant_address: restaurantAddress.trim(),
        restaurant_phone: restaurantPhone.trim(),
        business_mode: businessMode,
        owner_name: ownerName.trim(),
        owner_pin: ownerPin,
        waiter_names: businessMode === 'retail' ? [] : waiter_names,
        printer_mode: printerMode,
        printer_name: printerName,
        printer_ip: printerIp.trim(),
        printer_port: printerPort.trim() || '9100',
      });
      onComplete(owner);
    } catch (err) {
      setError(extractError(err));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="h-full w-full bg-canvas overflow-y-auto py-10 px-6">
      <div className="max-w-xl mx-auto">
        <div className="flex items-center gap-3 mb-2">
          <img src="/hosila-logo.png" alt="Hosila POS" className="w-10 h-10 object-contain" />
          <h1 className="text-[28px] font-semibold text-ink">Welcome to Hosila POS</h1>
        </div>
        <p className="text-[15px] text-ink-2 mb-6">
          Set up this computer as your standalone / Host till, or connect it as a secondary checkout lane.
        </p>

        <div className="mb-8">
          <Segmented
            fullWidth
            value={installRole}
            onChange={(v) => {
              if (v === 'host' && onBackToActivation) {
                onBackToActivation();
                return;
              }
              setInstallRole(v);
              setError(null);
            }}
            options={[
              { value: 'host', label: 'Standalone / Main Host Till' },
              { value: 'client', label: 'Connect as Checkout Lane (Client)' },
            ]}
          />
        </div>

        {installRole === 'host' && machineId && (
          <div className="mb-6 py-3 px-4 rounded-[10px] bg-fill flex items-center justify-between gap-4">
            <div className="min-w-0">
              <div className="text-[11px] font-semibold uppercase tracking-[0.04em] text-ink-2">
                Host PC Machine ID {licenseStatus === 'trial' ? '· 14-Day Trial Active' : ''}
              </div>
              <div className="text-[16px] font-semibold text-ink font-mono tabular-nums tracking-wide">
                {machineId}
              </div>
              <div className="text-[12px] text-ink-2">
                Use this ID anytime in Settings → License &amp; Activation to request your official Hosila POS key.
              </div>
            </div>
            <Button
              type="button"
              variant="secondary"
              onClick={async () => {
                try {
                  await navigator.clipboard.writeText(machineId);
                  setCopiedMachineId(true);
                  window.setTimeout(() => setCopiedMachineId(false), 1800);
                } catch {}
              }}
              className="shrink-0"
            >
              {copiedMachineId ? (
                <Check className="w-4 h-4 text-accent-ink" />
              ) : (
                <Copy className="w-4 h-4" />
              )}
              {copiedMachineId ? 'Copied' : 'Copy ID'}
            </Button>
          </div>
        )}

        {installRole === 'client' ? (
          <div className="space-y-5">
            <p className="text-[14px] text-ink-2">
              Open <strong>Settings → Network & Lanes</strong> on your Host PC, enable the Multi-Lane Host Server, and enter its address and 6-digit pairing code below.
            </p>
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                Host PC Address *
              </label>
              <input
                type="text"
                value={hostUrl}
                onChange={(e) => setHostUrl(e.target.value)}
                placeholder="http://192.168.1.50:4782"
                className="pos-input font-mono"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Pairing Code *
                </label>
                <input
                  type="text"
                  value={pairingCode}
                  onChange={(e) => setPairingCode(e.target.value)}
                  placeholder="e.g. 482910"
                  className="pos-input font-mono tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  This Lane's Name *
                </label>
                <input
                  type="text"
                  value={laneName}
                  onChange={(e) => setLaneName(e.target.value)}
                  placeholder="Lane 2"
                  className="pos-input"
                />
              </div>
            </div>

            {pingOk && <div className="text-[14px] font-medium text-accent-ink">{pingOk}</div>}
            {error && <div className="text-[15px] font-medium text-danger-ink">{error}</div>}

            <div className="flex gap-3 pt-2">
              <Button
                variant="secondary"
                size="lg"
                disabled={!hostUrl.trim()}
                onClick={async () => {
                  setError(null);
                  setPingOk(null);
                  try {
                    const info = await pingLanHost(hostUrl);
                    setPingOk(`Found "${info.restaurant_name}" (${info.business_mode} mode)`);
                  } catch (e) {
                    setError(extractError(e));
                  }
                }}
              >
                Test Connection
              </Button>
              <Button
                variant="primary"
                size="lg"
                fullWidth
                disabled={!hostUrl.trim() || !pairingCode.trim()}
                onClick={async () => {
                  setError(null);
                  setSaving(true);
                  try {
                    await pingLanHost(hostUrl);
                    saveClientLaneConfig({
                      hostUrl: hostUrl.trim(),
                      pairingCode: pairingCode.trim(),
                      laneName: laneName.trim() || 'Lane 2',
                    });
                    onConnectedAsClient();
                  } catch (e) {
                    setError(extractError(e));
                  } finally {
                    setSaving(false);
                  }
                }}
              >
                {saving ? 'Connecting...' : 'Connect Checkout Lane'}
              </Button>
            </div>
          </div>
        ) : (
        <form onSubmit={handleFinish} className="space-y-8">
          {/* Section 1: Business Mode & Info */}
          <div className="space-y-4 pb-6 border-b border-hairline">
            <h2 className="text-[20px] font-semibold text-ink">1. Business Mode & Information</h2>
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                How do you sell?
              </label>
              <Segmented
                fullWidth
                value={businessMode}
                onChange={setBusinessMode}
                options={[
                  { value: 'restaurant', label: 'Restaurant / Bar' },
                  { value: 'retail', label: 'Retail / Supermarket' },
                  { value: 'hybrid', label: 'Hybrid (Both)' },
                ]}
              />
            </div>
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                {businessMode === 'retail' ? 'Store Name *' : 'Business / Restaurant Name *'}
              </label>
              <input
                type="text"
                value={restaurantName}
                onChange={(e) => setRestaurantName(e.target.value)}
                placeholder={
                  businessMode === 'retail'
                    ? 'e.g. Hosila Mart Supermarket'
                    : 'e.g. Hosila Kitchen & Lounge'
                }
                className="pos-input"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Address
                </label>
                <input
                  type="text"
                  value={restaurantAddress}
                  onChange={(e) => setRestaurantAddress(e.target.value)}
                  placeholder="Street, City"
                  className="pos-input"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Phone
                </label>
                <input
                  type="text"
                  value={restaurantPhone}
                  onChange={(e) => setRestaurantPhone(e.target.value)}
                  placeholder="080..."
                  className="pos-input"
                />
              </div>
            </div>
          </div>

          {/* Section 2: Owner Account */}
          <div className="space-y-4 pb-6 border-b border-hairline">
            <h2 className="text-[20px] font-semibold text-ink">2. Owner Account</h2>
            <div>
              <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                Owner Name *
              </label>
              <input
                type="text"
                value={ownerName}
                onChange={(e) => setOwnerName(e.target.value)}
                placeholder="e.g. Amaka"
                className="pos-input"
              />
            </div>
            <div className="grid grid-cols-2 gap-4">
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  PIN (4–6 digits) *
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={ownerPin}
                  onChange={(e) => setOwnerPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="••••"
                  className="pos-input tabular-nums"
                />
              </div>
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Confirm PIN *
                </label>
                <input
                  type="password"
                  inputMode="numeric"
                  maxLength={6}
                  value={confirmPin}
                  onChange={(e) => setConfirmPin(e.target.value.replace(/\D/g, ''))}
                  placeholder="••••"
                  className="pos-input tabular-nums"
                />
              </div>
            </div>
          </div>

          {/* Section 3: Waiters (Optional, hidden in pure Retail mode) */}
          {businessMode !== 'retail' && (
            <div className="space-y-3 pb-6 border-b border-hairline">
              <h2 className="text-[20px] font-semibold text-ink">3. Waiters (Optional)</h2>
              <p className="text-[14px] text-ink-2">
                Add your waiters now (comma-separated) so you can start taking orders immediately. You can add or edit staff anytime in Settings.
              </p>
              <input
                type="text"
                value={waitersText}
                onChange={(e) => setWaitersText(e.target.value)}
                placeholder="e.g. Musa, Tunde, Grace"
                className="pos-input"
              />
            </div>
          )}

          {/* Section 4: Thermal Printer */}
          <div className="space-y-4 pb-6 border-b border-hairline">
            <h2 className="text-[20px] font-semibold text-ink">
              {businessMode === 'retail' ? '3. 80mm Thermal Printer' : '4. 80mm Thermal Printer'}
            </h2>
            <Segmented
              value={printerMode}
              onChange={setPrinterMode}
              options={[
                { value: 'windows', label: 'Windows / USB' },
                { value: 'lan', label: 'Network (LAN)' },
                { value: 'none', label: 'No Printer Yet' },
              ]}
            />
            {printerMode === 'none' ? (
              <p className="text-[14px] text-ink-2">
                Printing is paused until you connect a printer in Settings. Orders will process without print errors.
              </p>
            ) : printerMode === 'windows' ? (
              <div>
                <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                  Installed Windows Printer
                </label>
                {printers.length === 0 ? (
                  <p className="text-[14px] text-ink-2">
                    No local Windows printers detected yet. You can configure this later in Settings.
                  </p>
                ) : (
                  <div className="divide-y divide-hairline border-y border-hairline max-h-48 overflow-y-auto">
                    {printers.map((p) => {
                      const active = printerName === p.name;
                      return (
                        <button
                          key={p.name}
                          type="button"
                          onClick={() => setPrinterName(p.name)}
                          className={`w-full h-12 px-3 flex items-center justify-between text-left cursor-pointer ${
                            active ? 'bg-fill border-l-[3px] border-l-accent font-medium' : 'hover:bg-fill'
                          }`}
                        >
                          <span className="truncate">{p.name}</span>
                          <span className="text-[13px] text-ink-2 shrink-0">
                            {p.is_default ? 'Default' : p.port}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>
            ) : (
              <div className="grid grid-cols-3 gap-4">
                <div className="col-span-2">
                  <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                    Printer IP Address
                  </label>
                  <input
                    type="text"
                    value={printerIp}
                    onChange={(e) => setPrinterIp(e.target.value)}
                    placeholder="192.168.1.100"
                    className="pos-input tabular-nums"
                  />
                </div>
                <div>
                  <label className="block text-[12px] font-semibold uppercase tracking-[0.04em] text-ink-2 mb-1.5">
                    Port
                  </label>
                  <input
                    type="text"
                    value={printerPort}
                    onChange={(e) => setPrinterPort(e.target.value.replace(/\D/g, ''))}
                    className="pos-input tabular-nums"
                  />
                </div>
              </div>
            )}
          </div>

          {error && <div className="text-[15px] font-medium text-danger-ink">{error}</div>}

          <Button type="submit" variant="primary" size="lg" fullWidth disabled={saving}>
            {saving ? 'Setting up Hosila POS...' : 'Complete Setup & Launch'}
          </Button>
        </form>
        )}
      </div>
    </div>
  );
};
