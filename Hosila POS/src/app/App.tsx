import React, { useCallback, useEffect, useRef, useState } from 'react';
import { listen } from '@tauri-apps/api/event';
import { AppBootstrap, NavPage, OrderSummary, StaffUser } from '../lib/types';
import {
  api,
  clearClientLaneConfig,
  extractError,
  getClientLaneConfig,
  hasPerm,
  isClientLaneMode,
} from '../lib/api';
import { ToastHost, ToastItem } from '../components/Toast';
import { Navbar } from './Navbar';
import { PinLock } from './PinLock';
import { FirstRunWizard } from './FirstRunWizard';
import { ActivationGate } from './ActivationGate';
import { ShiftModal } from './ShiftModal';
import { RetailCheckoutPage } from '../pages/RetailCheckoutPage';
import { PosPage } from '../pages/PosPage';
import { TabsPage } from '../pages/TabsPage';
import { HistoryPage } from '../pages/HistoryPage';
import { InventoryPage } from '../pages/InventoryPage';
import { FinancePage } from '../pages/FinancePage';
import { SettingsPage, SettingsSection } from '../pages/SettingsPage';
import { Modal } from '../components/Modal';
import { Button } from '../components/Button';

interface PrintStatusEvent {
  id: number;
  kind: string;
  status: string;
  error: string;
}

export const App: React.FC = () => {
  const [boot, setBoot] = useState<AppBootstrap | null>(null);
  const [bootError, setBootError] = useState<string | null>(null);
  const [user, setUser] = useState<StaffUser | null>(null);
  const [openTabs, setOpenTabs] = useState<OrderSummary[]>([]);
  const [page, setPage] = useState<NavPage>('pos');
  const [settingsSection, setSettingsSection] = useState<SettingsSection | undefined>(undefined);
  const [renewModalOpen, setRenewModalOpen] = useState(false);
  const [renewKeyInput, setRenewKeyInput] = useState('');
  const [renewBusy, setRenewBusy] = useState(false);
  const [preselectedTabId, setPreselectedTabId] = useState<number | null>(null);
  const [shiftModalOpen, setShiftModalOpen] = useState(false);
  const [connectClientFromGate, setConnectClientFromGate] = useState(false);
  const [toasts, setToasts] = useState<ToastItem[]>([]);

  const idleTimerRef = useRef<number | null>(null);

  const dismissToast = useCallback((id: string) => {
    if (id.startsWith('print-job-')) {
      const jobId = Number(id.replace('print-job-', ''));
      if (Number.isFinite(jobId) && jobId > 0) {
        void api.dismissPrintJob(jobId).catch(() => {});
      }
    }
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  const pushToast = useCallback(
    (
      message: string,
      kind: 'info' | 'error' = 'info',
      opts?: { actionLabel?: string; onAction?: () => void; persistent?: boolean; id?: string },
    ) => {
      const id = opts?.id ?? `${Date.now()}-${Math.random()}`;
      setToasts((prev) => [
        ...prev.filter((t) => t.id !== id),
        {
          id,
          message,
          kind,
          actionLabel: opts?.actionLabel,
          onAction: opts?.onAction,
          persistent: opts?.persistent,
        },
      ]);
      if (!opts?.persistent) {
        window.setTimeout(() => {
          setToasts((prev) => prev.filter((t) => t.id !== id));
        }, 4200);
      }
    },
    [],
  );

  const refreshBootstrap = useCallback(async () => {
    const b = await api.getBootstrap();
    setBootError(null);
    setBoot(b);
    return b;
  }, []);

  const refreshOpenTabs = useCallback(async () => {
    try {
      const tabs = await api.listOpenTabs();
      setOpenTabs(tabs);
    } catch {
      // Ignore if not signed in
    }
  }, []);

  const refreshAll = useCallback(async () => {
    await refreshBootstrap();
    await refreshOpenTabs();
  }, [refreshBootstrap, refreshOpenTabs]);

  // Initial load
  const loadInitial = useCallback(async () => {
    try {
      const b = await refreshBootstrap();
      if (b.setup_completed) {
        const cur = await api.getCurrentUser();
        if (cur) {
          setUser(cur);
          const bm = b.settings.business_mode;
          setPage(bm === 'retail' ? 'checkout' : 'pos');
          await refreshOpenTabs();
        }
      }
    } catch (e) {
      const msg = extractError(e);
      setBootError(msg);
      pushToast(msg, 'error', { persistent: true });
    }
  }, [refreshBootstrap, refreshOpenTabs, pushToast]);

  useEffect(() => {
    void loadInitial();
  }, [loadInitial]);

  // Listen to background print queue status events from Rust
  useEffect(() => {
    let unlisten: (() => void) | undefined;
    void listen<PrintStatusEvent>('print-job-status', (ev) => {
      const job = ev.payload;
      if (job.status === 'failed') {
        const toastId = `print-job-${job.id}`;
        pushToast(`Print failed (${job.kind}): ${job.error}`, 'error', {
          id: toastId,
          persistent: true,
          actionLabel: 'Retry Print',
          onAction: () => {
            setToasts((prev) => prev.filter((t) => t.id !== toastId));
            void api
              .retryPrintJob(job.id)
              .then(() => pushToast(`Retrying ${job.kind}...`))
              .catch((e) => pushToast(extractError(e), 'error'));
          },
        });
      } else if (job.status === 'sent') {
        setToasts((prev) => prev.filter((t) => t.id !== `print-job-${job.id}`));
      }
    }).then((fn) => {
      unlisten = fn;
    });
    return () => {
      if (unlisten) unlisten();
    };
  }, [pushToast, dismissToast]);

  // Idle auto-lock timer
  const lockTerminal = useCallback(async () => {
    try {
      await api.logout();
    } catch {}
    setUser(null);
  }, []);

  useEffect(() => {
    if (!user || !boot) return;
    const mins = Number(boot.settings.idle_auto_lock_minutes || 0);
    if (!mins || mins <= 0) return;
    const ms = mins * 60_000;

    const resetTimer = () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
      idleTimerRef.current = window.setTimeout(() => {
        void lockTerminal();
      }, ms);
    };
    resetTimer();
    const events = ['pointerdown', 'keydown', 'touchstart'];
    events.forEach((ev) => window.addEventListener(ev, resetTimer, { passive: true }));
    return () => {
      if (idleTimerRef.current !== null) window.clearTimeout(idleTimerRef.current);
      events.forEach((ev) => window.removeEventListener(ev, resetTimer));
    };
  }, [user, boot, lockTerminal]);

  const handleAuthenticated = async (loggedInUser: StaffUser) => {
    setUser(loggedInUser);
    const b = await refreshBootstrap();
    const bm = b.settings.business_mode;
    setPage(bm === 'retail' ? 'checkout' : 'pos');
    await refreshOpenTabs();
    // Surface any failed print jobs left in queue
    for (const job of b.failed_print_jobs) {
      const toastId = `print-job-${job.id}`;
      pushToast(`Pending failed print (${job.kind}): ${job.error}`, 'error', {
        id: toastId,
        persistent: true,
        actionLabel: 'Retry Print',
        onAction: () => {
          dismissToast(toastId);
          void api.retryPrintJob(job.id);
        },
      });
    }
  };

  if (!boot) {
    const clientCfg = getClientLaneConfig();
    if (bootError && clientCfg) {
      return (
        <div className="h-full w-full bg-canvas flex items-center justify-center p-6">
          <div className="max-w-md w-full space-y-4 text-center">
            <h1 className="text-[24px] font-semibold text-ink">Cannot Reach Host PC</h1>
            <p className="text-[15px] text-ink-2">
              {clientCfg.laneName} could not connect to{' '}
              <span className="font-mono text-ink">{clientCfg.hostUrl}</span>. Check that Hosila POS is running on the Host PC and both PCs are on the same network.
            </p>
            <div className="text-[13px] text-danger-ink">{bootError}</div>
            <div className="flex gap-3 justify-center pt-2">
              <Button variant="primary" onClick={() => void loadInitial()}>
                Retry Connection
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  clearClientLaneConfig();
                  window.location.reload();
                }}
              >
                Disconnect Lane
              </Button>
            </div>
          </div>
        </div>
      );
    }
    return (
      <div className="h-full w-full bg-canvas flex items-center justify-center text-ink-2 text-[16px]">
        Starting Hosila POS...
      </div>
    );
  }

  // Activation Gate before Onboarding / Sign-In when unlicensed (Client Lanes inherit Host license)
  if (
    !isClientLaneMode() &&
    !connectClientFromGate &&
    (boot.license.status === 'unlicensed' || (!boot.setup_completed && boot.license.read_only))
  ) {
    return (
      <>
        <ActivationGate
          license={boot.license}
          onActivated={async (next) => {
            await refreshBootstrap();
            pushToast(next.message);
          }}
          onConnectClientLane={
            !boot.setup_completed ? () => setConnectClientFromGate(true) : undefined
          }
        />
        <ToastHost toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  if (!boot.setup_completed && !isClientLaneMode()) {
    return (
      <>
        <FirstRunWizard
          initialRole={connectClientFromGate ? 'client' : 'host'}
          machineId={boot.license.machine_id}
          licenseStatus={boot.license.status}
          onBackToActivation={
            connectClientFromGate ? () => setConnectClientFromGate(false) : undefined
          }
          onComplete={handleAuthenticated}
          onConnectedAsClient={() => {
            setConnectClientFromGate(false);
            void loadInitial();
          }}
        />
        <ToastHost toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  if (!user) {
    return (
      <>
        <PinLock
          restaurantName={boot.settings.restaurant_name || 'Hosila POS'}
          staff={boot.staff}
          onAuthenticated={handleAuthenticated}
        />
        <ToastHost toasts={toasts} onDismiss={dismissToast} />
      </>
    );
  }

  const currency = boot.settings.currency || 'NGN';
  const businessMode: 'restaurant' | 'retail' | 'hybrid' =
    boot.settings.business_mode === 'retail'
      ? 'retail'
      : boot.settings.business_mode === 'hybrid'
        ? 'hybrid'
        : 'restaurant';
  const clientCfg = getClientLaneConfig();
  const laneBadge = clientCfg
    ? clientCfg.laneName
    : boot.settings.lan_server_enabled === '1'
      ? boot.settings.lane_name || 'Main Till'
      : null;
  const showLicenseBanner =
    boot.license.status === 'grace' ||
    boot.license.status === 'expired' ||
    boot.license.status === 'trial_expired' ||
    boot.license.status === 'invalid' ||
    (boot.license.status === 'trial' && (boot.license.days_remaining ?? 99) <= 3);

  return (
    <div className="h-full w-full flex flex-col bg-canvas">
      <Navbar
        restaurantName={boot.settings.restaurant_name || 'Hosila POS'}
        businessMode={businessMode}
        laneBadge={laneBadge}
        activePage={page}
        onNavigate={(p) => {
          setSettingsSection(undefined);
          setPage(p);
        }}
        user={user}
        activeShift={boot.active_shift}
        openTabsCount={openTabs.length}
        onOpenShiftModal={() => setShiftModalOpen(true)}
        onLock={() => void lockTerminal()}
        onSwitchUser={() => void lockTerminal()}
      />

      {showLicenseBanner && (
        <div className="px-6 py-2.5 bg-fill border-b border-hairline flex items-center justify-between gap-4 shrink-0">
          <div className="text-[14px] text-ink flex items-center gap-3 min-w-0">
            <span className="font-semibold text-danger-ink uppercase text-[12px] tracking-[0.04em] shrink-0">
              {boot.license.read_only ? 'Read-Only Mode' : 'Renewal Notice'}
            </span>
            <span className="truncate">{boot.license.message}</span>
          </div>
          <Button
            variant="primary"
            onClick={() => {
              if (hasPerm(user, 'settings')) {
                setSettingsSection('license');
                setPage('settings');
              } else {
                setRenewKeyInput('');
                setRenewModalOpen(true);
              }
            }}
            className="h-10 px-4 text-[14px] shrink-0"
          >
            Activate / Renew
          </Button>
        </div>
      )}

      <main className="flex-1 min-h-0 overflow-hidden">
        {page === 'checkout' && (
          <RetailCheckoutPage
            categories={boot.categories}
            menuItems={boot.menu_items}
            paymentMethods={boot.payment_methods}
            taxes={boot.taxes}
            settings={boot.settings}
            user={user}
            currency={currency}
            onOrderCompleted={async (msg) => {
              await refreshAll();
              pushToast(msg);
            }}
            onCatalogueChanged={async () => {
              await refreshBootstrap();
            }}
            onToast={pushToast}
          />
        )}

        {page === 'pos' && (
          <PosPage
            categories={boot.categories}
            menuItems={boot.menu_items}
            staff={boot.staff}
            openTabs={openTabs}
            paymentMethods={boot.payment_methods}
            taxes={boot.taxes}
            settings={boot.settings}
            user={user}
            currency={currency}
            preselectedTabId={preselectedTabId}
            onClearPreselectedTab={() => setPreselectedTabId(null)}
            onOrderCompleted={async (msg) => {
              await refreshAll();
              pushToast(msg);
            }}
            onToast={pushToast}
          />
        )}

        {page === 'tabs' && (
          <TabsPage
            openTabs={openTabs}
            staff={boot.staff}
            paymentMethods={boot.payment_methods}
            taxes={boot.taxes}
            settings={boot.settings}
            user={user}
            currency={currency}
            onAddItemsToTab={(orderId) => {
              setPreselectedTabId(orderId);
              setPage('pos');
            }}
            onChanged={refreshAll}
            onToast={pushToast}
          />
        )}

        {page === 'history' && (
          <HistoryPage
            businessMode={businessMode}
            staff={boot.staff}
            paymentMethods={boot.payment_methods}
            currency={currency}
            onChanged={refreshAll}
            onToast={pushToast}
          />
        )}

        {page === 'inventory' && (hasPerm(user, 'inventory_stock') || hasPerm(user, 'menu_edit')) && (
          <InventoryPage
            categories={boot.categories}
            menuItems={boot.menu_items}
            businessMode={businessMode}
            user={user}
            currency={currency}
            onChanged={async () => {
              await refreshBootstrap();
            }}
            onToast={pushToast}
          />
        )}

        {page === 'finance' && (hasPerm(user, 'finance_reports') || hasPerm(user, 'x_report')) && (
          <FinancePage
            businessMode={businessMode}
            user={user}
            currency={currency}
            onOpenShiftModal={() => setShiftModalOpen(true)}
            onToast={pushToast}
          />
        )}

        {page === 'settings' && hasPerm(user, 'settings') && (
          <SettingsPage
            settings={boot.settings}
            license={boot.license}
            initialSection={settingsSection}
            staff={boot.staff}
            roles={boot.roles}
            paymentMethods={boot.payment_methods}
            taxes={boot.taxes}
            onChanged={refreshAll}
            onToast={pushToast}
          />
        )}
      </main>

      <Modal
        open={renewModalOpen}
        title="Activate / Renew Hosila POS"
        subtitle={`Host PC Machine ID: ${boot.license.machine_id}`}
        onClose={() => setRenewModalOpen(false)}
        maxWidth={480}
        footer={
          <>
            <Button variant="secondary" onClick={() => setRenewModalOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={renewBusy || !renewKeyInput.trim()}
              onClick={async () => {
                setRenewBusy(true);
                try {
                  const updated = await api.activateLicense(renewKeyInput);
                  setRenewModalOpen(false);
                  await refreshBootstrap();
                  pushToast(`Activated: ${updated.message}`);
                } catch (e) {
                  pushToast(extractError(e), 'error');
                } finally {
                  setRenewBusy(false);
                }
              }}
            >
              {renewBusy ? 'Verifying...' : 'Activate Key'}
            </Button>
          </>
        }
      >
        <textarea
          value={renewKeyInput}
          onChange={(e) => setRenewKeyInput(e.target.value)}
          placeholder="Paste HSL1 activation key..."
          rows={4}
          spellCheck={false}
          className="w-full p-3.5 rounded-[10px] bg-fill text-ink text-[14px] font-mono border-none outline-none focus:ring-2 focus:ring-accent resize-none"
        />
      </Modal>

      <ShiftModal
        open={shiftModalOpen}
        onClose={() => setShiftModalOpen(false)}
        activeShift={boot.active_shift}
        user={user}
        currency={currency}
        onShiftChanged={async () => {
          await refreshBootstrap();
        }}
        onToast={pushToast}
      />

      <ToastHost toasts={toasts} onDismiss={dismissToast} />
    </div>
  );
};
