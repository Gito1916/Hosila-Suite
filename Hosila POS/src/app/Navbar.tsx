import React, { useState } from 'react';
import { Lock, User } from 'lucide-react';
import { NavPage, ShiftRecord, StaffUser } from '../lib/types';
import { hasPerm } from '../lib/api';

interface NavbarProps {
  restaurantName: string;
  businessMode: 'restaurant' | 'retail' | 'hybrid';
  laneBadge?: string | null;
  activePage: NavPage;
  onNavigate: (page: NavPage) => void;
  user: StaffUser;
  activeShift: ShiftRecord | null;
  openTabsCount: number;
  onOpenShiftModal: () => void;
  onLock: () => void;
  onSwitchUser: () => void;
}

const ALL_NAV_ITEMS: Array<{
  page: NavPage;
  label: string;
  perm?: string;
  modes?: Array<'restaurant' | 'retail' | 'hybrid'>;
}> = [
  { page: 'checkout', label: 'Checkout', perm: 'sell', modes: ['retail', 'hybrid'] },
  { page: 'pos', label: 'POS', perm: 'sell', modes: ['restaurant', 'hybrid'] },
  { page: 'tabs', label: 'Tabs', perm: 'sell', modes: ['restaurant', 'hybrid'] },
  { page: 'history', label: 'History', perm: 'sell' },
  { page: 'inventory', label: 'Inventory', perm: 'inventory_stock' },
  { page: 'finance', label: 'Finance', perm: 'finance_reports' },
  { page: 'settings', label: 'Settings', perm: 'settings' },
];

export const Navbar: React.FC<NavbarProps> = ({
  restaurantName,
  businessMode,
  laneBadge,
  activePage,
  onNavigate,
  user,
  activeShift,
  openTabsCount,
  onOpenShiftModal,
  onLock,
  onSwitchUser,
}) => {
  const [menuOpen, setMenuOpen] = useState(false);

  const visibleItems = ALL_NAV_ITEMS.filter((item) => {
    if (item.modes && !item.modes.includes(businessMode)) return false;
    if (!item.perm) return true;
    if (item.page === 'inventory') {
      return hasPerm(user, 'inventory_stock') || hasPerm(user, 'menu_edit');
    }
    if (item.page === 'finance') {
      return hasPerm(user, 'finance_reports') || hasPerm(user, 'x_report');
    }
    return hasPerm(user, item.perm);
  });

  return (
    <header className="h-14 shrink-0 bg-canvas border-b border-hairline px-6 flex items-center justify-between gap-4 pos-no-select">
      {/* Business Name */}
      <div className="flex items-center gap-2.5 shrink-0 max-w-[240px]">
        <img
          src="/hosila-logo.png"
          alt={restaurantName}
          className="w-7 h-7 object-contain shrink-0"
        />
        <span className="text-[17px] font-semibold tracking-tight text-ink truncate" title={restaurantName}>
          {restaurantName || 'Restaurant'}
        </span>
      </div>

      {/* Center Nav Links */}
      <nav className="flex items-center gap-1 h-full overflow-x-auto">
        {visibleItems.map((item) => {
          const active = activePage === item.page;
          return (
            <button
              key={item.page}
              type="button"
              onClick={() => onNavigate(item.page)}
              className={`relative h-full px-4 inline-flex items-center gap-2 text-[16px] font-medium cursor-pointer transition-colors ${
                active ? 'text-ink' : 'text-ink-2 hover:text-ink'
              }`}
            >
              <span>{item.label}</span>
              {item.page === 'tabs' && openTabsCount > 0 && (
                <span className="inline-flex items-center justify-center min-w-[20px] h-5 px-1.5 rounded-full bg-accent text-on-accent text-[12px] font-semibold tabular-nums">
                  {openTabsCount}
                </span>
              )}
              {active && (
                <span className="absolute inset-x-3 bottom-0 h-[2px] bg-accent" />
              )}
            </button>
          );
        })}
      </nav>

      {/* Right Controls: Lane Badge, Shift, Staff Avatar, Lock */}
      <div className="flex items-center gap-1.5 shrink-0">
        {laneBadge && (
          <span className="h-8 px-2.5 rounded-[8px] bg-fill text-[12px] font-semibold text-ink-2 inline-flex items-center">
            {laneBadge}
          </span>
        )}
        <button
          type="button"
          onClick={onOpenShiftModal}
          className="h-12 px-3 rounded-[10px] hover:bg-fill inline-flex items-center gap-2 text-[15px] font-medium text-ink cursor-pointer press-feedback"
        >
          <span
            className={`w-2.5 h-2.5 rounded-full ${
              activeShift ? 'bg-accent' : 'bg-ink-3'
            }`}
          />
          <span>Shift</span>
        </button>

        <div className="relative">
          <button
            type="button"
            onClick={() => setMenuOpen((o) => !o)}
            aria-label="Account menu"
            title={user.name}
            className="w-12 h-12 rounded-[10px] hover:bg-fill inline-flex items-center justify-center cursor-pointer press-feedback"
          >
            <span className="w-9 h-9 rounded-full bg-fill border border-hairline inline-flex items-center justify-center text-ink">
              <User className="w-5 h-5" />
            </span>
          </button>

          {menuOpen && (
            <>
              <div className="fixed inset-0 z-40" onClick={() => setMenuOpen(false)} />
              <div
                className="absolute right-0 mt-1 w-56 bg-canvas rounded-[12px] border border-hairline z-50 py-1.5"
                style={{ boxShadow: '0 8px 32px rgba(0,0,0,0.12)' }}
              >
                <div className="px-4 py-2.5 border-b border-hairline">
                  <div className="text-[15px] font-semibold text-ink truncate">{user.name}</div>
                  <div className="text-[13px] text-ink-2">{user.role_name}</div>
                </div>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onSwitchUser();
                  }}
                  className="w-full h-12 px-4 text-left text-[15px] text-ink hover:bg-fill cursor-pointer"
                >
                  Switch Staff
                </button>
                <button
                  type="button"
                  onClick={() => {
                    setMenuOpen(false);
                    onLock();
                  }}
                  className="w-full h-12 px-4 text-left text-[15px] text-danger-ink hover:bg-fill cursor-pointer"
                >
                  Sign Out / Lock
                </button>
              </div>
            </>
          )}
        </div>

        <button
          type="button"
          onClick={onLock}
          aria-label="Lock terminal"
          title="Lock terminal"
          className="w-12 h-12 rounded-[10px] hover:bg-fill inline-flex items-center justify-center text-ink-2 hover:text-ink cursor-pointer press-feedback"
        >
          <Lock className="w-5 h-5" />
        </button>
      </div>
    </header>
  );
};
