import { useEffect, useMemo, useState } from 'react';
import { ArrowDown, ArrowUp, ArrowUpDown, Calendar, Download, Plus, Printer, Search, UserCheck } from 'lucide-react';
import type { Guest, HotelSettings, PaginatedGuestsResponse, Stay } from '../types';
import { validateDateRange } from '../utils/dateValidation';
import { exportToExcelXlsx } from '../utils/excelExport';
import { printStructuredTable } from '../utils/tablePrint';
import { Drawer } from './Drawer';
import { HoverTip } from './HoverTip';
import { Modal } from './Modal';
import { PaginationBar } from './PaginationBar';

interface GuestDirectoryViewProps {
  guests: Guest[];
  stays: Stay[];
  settings: HotelSettings;
  focusedGuestId: number | null;
  onClearFocusedGuest: () => void;
  authFetch: (url: string, init?: RequestInit) => Promise<Response>;
  onOpenFolio: (stayId: number) => void;
  onCheckInGuest: (guest: Guest) => void;
  mutate: <T = unknown>(
    url: string,
    method: 'POST' | 'PATCH' | 'DELETE',
    body?: Record<string, unknown>,
    successMessage?: string
  ) => Promise<T | null>;
}

export function GuestDirectoryView({
  guests,
  stays,
  settings,
  focusedGuestId,
  onClearFocusedGuest,
  authFetch,
  onOpenFolio,
  onCheckInGuest,
  mutate,
}: GuestDirectoryViewProps) {
  const [search, setSearch] = useState('');
  const [lodgeFrom, setLodgeFrom] = useState('');
  const [lodgeTo, setLodgeTo] = useState('');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);
  const [sortBy, setSortBy] = useState<'full_name' | 'contact' | 'id_number' | 'stay_count' | 'lifetime_spend'>('full_name');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>('asc');
  const [pagedGuests, setPagedGuests] = useState<Guest[]>([]);
  const [totalGuests, setTotalGuests] = useState<number>(guests.length);
  const [loadingPage, setLoadingPage] = useState(false);

  const [selectedGuest, setSelectedGuest] = useState<Guest | null>(null);
  const [editorOpen, setEditorOpen] = useState(false);
  const [editingGuest, setEditingGuest] = useState<Guest | null>(null);

  const [fullName, setFullName] = useState('');
  const [email, setEmail] = useState('');
  const [phone, setPhone] = useState('');
  const [idNumber, setIdNumber] = useState('');
  const [company, setCompany] = useState('');
  const [notes, setNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const staysByGuest = useMemo(() => {
    const map = new Map<number, Stay[]>();
    for (const s of stays) {
      if (s.status === 'cancelled') continue;
      const list = map.get(s.guest_id) ?? [];
      list.push(s);
      map.set(s.guest_id, list);
    }
    return map;
  }, [stays]);

  const inHouseByGuest = useMemo(() => {
    const map = new Map<number, Stay>();
    for (const s of stays) {
      if (s.status === 'checked_in' && !map.has(s.guest_id)) {
        map.set(s.guest_id, s);
      }
    }
    return map;
  }, [stays]);

  const hasDateFilter = Boolean(lodgeFrom || lodgeTo);
  const dateRangeError = useMemo(
    () => validateDateRange(lodgeFrom, lodgeTo, { allowEmpty: true }),
    [lodgeFrom, lodgeTo]
  );

  // Open focused guest from Global Quick Search
  useEffect(() => {
    if (focusedGuestId === null) return;
    const match = guests.find((g) => g.id === focusedGuestId) ?? null;
    if (match) setSelectedGuest(match);
    onClearFocusedGuest();
  }, [focusedGuestId, guests, onClearFocusedGuest]);

  // Reset to page 1 on filter or sort change
  useEffect(() => {
    setPage(1);
  }, [search, lodgeFrom, lodgeTo, pageSize, sortBy, sortDir]);

  function handleSort(column: 'full_name' | 'contact' | 'id_number' | 'stay_count' | 'lifetime_spend') {
    if (sortBy === column) {
      setSortDir((prev) => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortBy(column);
      setSortDir(column === 'stay_count' || column === 'lifetime_spend' ? 'desc' : 'asc');
    }
  }

  // Server-side paginated fetch
  useEffect(() => {
    if (dateRangeError) return;
    let active = true;
    async function loadPage() {
      setLoadingPage(true);
      try {
        const params = new URLSearchParams({
          page: String(page),
          pageSize: String(pageSize),
          sortBy,
          sortDir,
        });
        if (search.trim()) params.set('q', search.trim());
        if (lodgeFrom) params.set('from', lodgeFrom);
        if (lodgeTo) params.set('to', lodgeTo);

        const res = await authFetch(`/api/guests/paginated?${params.toString()}`);
        if (!res.ok) return;
        const data = (await res.json()) as PaginatedGuestsResponse;
        if (active) {
          setPagedGuests(data.guests);
          setTotalGuests(data.total);
        }
      } catch {
        // Fallback handled below
      } finally {
        if (active) setLoadingPage(false);
      }
    }
    loadPage();
    return () => {
      active = false;
    };
  }, [authFetch, page, pageSize, sortBy, sortDir, search, lodgeFrom, lodgeTo, dateRangeError, guests]);

  // Full filtered & sorted list (used for WYSIWYG Excel export & structured Print)
  const filteredGuestsForExport = useMemo(() => {
    const q = search.trim().toLowerCase();
    const filtered = guests.filter((g) => {
      if (hasDateFilter && !dateRangeError) {
        const guestStays = staysByGuest.get(g.id) ?? [];
        const matchedStay = guestStays.some((s) => {
          if (s.status !== 'checked_in' && s.status !== 'checked_out') return false;
          const afterStart = !lodgeFrom || s.check_out_date >= lodgeFrom;
          const beforeEnd = !lodgeTo || s.check_in_date <= lodgeTo;
          return afterStart && beforeEnd;
        });
        if (!matchedStay) return false;
      }

      if (!q) return true;
      return (
        g.full_name.toLowerCase().includes(q) ||
        g.email.toLowerCase().includes(q) ||
        g.phone.toLowerCase().includes(q) ||
        g.id_number.toLowerCase().includes(q) ||
        g.company.toLowerCase().includes(q)
      );
    });

    const mult = sortDir === 'desc' ? -1 : 1;
    return [...filtered].sort((a, b) => {
      let cmp = 0;
      if (sortBy === 'stay_count') {
        cmp = a.stay_count - b.stay_count;
      } else if (sortBy === 'lifetime_spend') {
        cmp = Number(a.lifetime_spend) - Number(b.lifetime_spend);
      } else if (sortBy === 'contact') {
        const ac = (a.email || a.phone || '').toLowerCase();
        const bc = (b.email || b.phone || '').toLowerCase();
        cmp = ac.localeCompare(bc);
      } else if (sortBy === 'id_number') {
        cmp = (a.id_number || '').toLowerCase().localeCompare((b.id_number || '').toLowerCase());
      } else {
        cmp = a.full_name.toLowerCase().localeCompare(b.full_name.toLowerCase());
      }
      if (cmp !== 0) return cmp * mult;
      return a.full_name.toLowerCase().localeCompare(b.full_name.toLowerCase());
    });
  }, [guests, staysByGuest, search, lodgeFrom, lodgeTo, hasDateFilter, dateRangeError, sortBy, sortDir]);

  const selectedGuestStays = useMemo(() => {
    if (!selectedGuest) return [];
    return stays.filter((s) => s.guest_id === selectedGuest.id);
  }, [selectedGuest, stays]);

  function openCreateModal() {
    setEditingGuest(null);
    setFullName('');
    setEmail('');
    setPhone('');
    setIdNumber('');
    setCompany('');
    setNotes('');
    setEditorOpen(true);
  }

  function openEditModal(guest: Guest) {
    setEditingGuest(guest);
    setFullName(guest.full_name);
    setEmail(guest.email);
    setPhone(guest.phone);
    setIdNumber(guest.id_number);
    setCompany(guest.company);
    setNotes(guest.notes);
    setEditorOpen(true);
  }

  async function handleSaveGuest(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    try {
      const payload = {
        full_name: fullName,
        email,
        phone,
        id_number: idNumber,
        company,
        notes,
      };
      const ok = editingGuest
        ? await mutate(`/api/guests/${editingGuest.id}`, 'PATCH', payload, 'Guest profile updated')
        : await mutate('/api/guests', 'POST', payload, 'Guest added to directory');
      if (ok) {
        setEditorOpen(false);
        if (editingGuest && selectedGuest?.id === editingGuest.id) {
          setSelectedGuest({ ...editingGuest, ...payload });
        }
      }
    } finally {
      setSubmitting(false);
    }
  }

  function buildDirectoryTableData() {
    const headers = ['Guest Name', 'Company', 'Email', 'Phone', 'Document ID', 'Stays', 'Lifetime Spend'];
    let totalStays = 0;
    let totalSpend = 0;

    const rows: Array<Array<string | number>> = filteredGuestsForExport.map((guest) => {
      const spend = Number(Number(guest.lifetime_spend).toFixed(2));
      totalStays += guest.stay_count;
      totalSpend += spend;
      return [
        guest.full_name,
        guest.company || '—',
        guest.email || '—',
        guest.phone || '—',
        guest.id_number || '—',
        guest.stay_count,
        spend,
      ];
    });

    return { headers, rows, totalStays, totalSpend: Math.round(totalSpend * 100) / 100 };
  }

  function handleExportExcel() {
    if (dateRangeError) return;
    const rangeLabel = hasDateFilter
      ? `${lodgeFrom || 'Start'} to ${lodgeTo || 'Today'}`
      : 'All Time';
    const { headers, rows, totalStays, totalSpend } = buildDirectoryTableData();

    exportToExcelXlsx(
      hasDateFilter
        ? `hosila-guest-directory-${lodgeFrom || 'all'}-to-${lodgeTo || 'now'}.xlsx`
        : 'hosila-guest-directory.xlsx',
      'Guest Directory',
      headers,
      [
        ...rows,
        ['TOTAL', '', '', '', `${rows.length} guests`, totalStays, totalSpend],
      ],
      `${settings.hotel_name} — Guest Directory (${rangeLabel})`
    );
  }

  function handlePrintTable() {
    if (dateRangeError) return;
    const rangeLabel = hasDateFilter
      ? `Lodged ${lodgeFrom || 'Beginning'} to ${lodgeTo || 'Present'}`
      : 'All Recorded Guests';
    const { headers, rows, totalStays, totalSpend } = buildDirectoryTableData();

    const formattedRows = rows.map((r) => [
      r[0],
      r[1],
      r[2],
      r[3],
      r[4],
      r[5],
      `${currency}${Number(r[6]).toFixed(2)}`,
    ]);

    printStructuredTable({
      hotelName: settings.hotel_name,
      hotelLogoUrl: settings.hotel_logo_url,
      title: 'Guest Directory',
      subtitle: `${rangeLabel}${search.trim() ? ` · Filter: "${search.trim()}"` : ''}`,
      headers,
      rows: formattedRows,
      alignments: ['left', 'left', 'left', 'left', 'left', 'right', 'right'],
      footerRow: ['TOTAL', '', '', '', `${rows.length} guests`, totalStays, `${currency}${totalSpend.toFixed(2)}`],
    });
  }

  const currency = settings.currency_symbol;

  return (
    <div className="space-y-6 print-full">
      {/* Print-Only Header */}
      <div className="hidden print-only border-b border-ink/15 pb-4 mb-6">
        <div className="flex items-center justify-between">
          <div>
            {settings.hotel_logo_url && (
              <img
                src={settings.hotel_logo_url}
                alt={settings.hotel_name}
                className="mb-2 max-h-10 object-contain"
              />
            )}
            <div className="text-lg font-semibold text-ink">{settings.hotel_name}</div>
            <div className="text-xs text-ink/80">
              Guest Directory &amp; Lodge Register ·{' '}
              {hasDateFilter ? `Lodged ${lodgeFrom || 'Beginning'} to ${lodgeTo || 'Present'}` : 'All Recorded Guests'}
            </div>
          </div>
          <div className="text-right font-mono text-xs text-ink/78">
            Printed {new Date().toISOString().slice(0, 10)}
          </div>
        </div>
      </div>

      {/* Filter & Export Controls */}
      <div className="no-print space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div className="flex flex-wrap items-center gap-3">
            <div className="relative w-64">
              <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/70" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search name, email, phone, ID..."
                className="w-full rounded-xl border border-ink/12 bg-surface py-2 pl-9 pr-3 text-sm text-ink placeholder:text-ink/60"
              />
            </div>

            <HoverTip text="Filter guests who lodged within a specific date range for printing or Excel export.">
              <div
                className={`flex flex-wrap items-center gap-2 rounded-xl border bg-surface px-3 py-1.5 text-xs text-ink/85 ${
                  dateRangeError ? 'border-[#E05252]' : 'border-ink/12'
                }`}
              >
                <Calendar className="h-3.5 w-3.5 text-ink/72" />
                <span>Lodged:</span>
                <input
                  type="date"
                  aria-label="Lodged from date"
                  max={lodgeTo || undefined}
                  value={lodgeFrom}
                  onChange={(e) => setLodgeFrom(e.target.value)}
                  className="bg-transparent font-mono text-xs tabular-nums text-ink focus:outline-none"
                />
                <span>to</span>
                <input
                  type="date"
                  aria-label="Lodged to date"
                  min={lodgeFrom || undefined}
                  value={lodgeTo}
                  onChange={(e) => setLodgeTo(e.target.value)}
                  className="bg-transparent font-mono text-xs tabular-nums text-ink focus:outline-none"
                />
                {hasDateFilter && (
                  <button
                    type="button"
                    onClick={() => {
                      setLodgeFrom('');
                      setLodgeTo('');
                    }}
                    className="ml-1 font-medium text-ink underline decoration-[#6AD4B0] decoration-2 underline-offset-4"
                  >
                    All
                  </button>
                )}
              </div>
            </HoverTip>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <HoverTip text="Download the current guest list or date-filtered lodge register as an Excel (.xlsx) workbook.">
              <button
                type="button"
                disabled={Boolean(dateRangeError)}
                onClick={handleExportExcel}
                className="inline-flex items-center gap-1.5 rounded-xl border border-ink/15 bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-ink/[0.04] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <Download className="h-3.5 w-3.5" />
                Export Excel (.xlsx)
              </button>
            </HoverTip>
            <HoverTip text="Print the displayed guest list as a clean structured table.">
              <button
                type="button"
                disabled={Boolean(dateRangeError)}
                onClick={handlePrintTable}
                className="inline-flex items-center gap-1.5 rounded-xl border border-ink/15 bg-surface px-3.5 py-2 text-xs font-medium text-ink hover:bg-ink/[0.04] disabled:opacity-40 disabled:cursor-not-allowed whitespace-nowrap shrink-0"
              >
                <Printer className="h-3.5 w-3.5" />
                Print List
              </button>
            </HoverTip>
            <button
              type="button"
              onClick={openCreateModal}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#6AD4B0] px-4 py-2 text-xs font-semibold text-[#1D1D1F] hover:bg-[#6AD4B0]/85 transition-colors whitespace-nowrap shrink-0"
            >
              <Plus className="h-3.5 w-3.5" />
              Add Guest
            </button>
          </div>
        </div>

        {dateRangeError && (
          <div className="rounded-xl border border-[#E05252]/35 bg-[#E05252]/8 px-3.5 py-2 text-xs font-medium text-danger-ink">
            {dateRangeError}
          </div>
        )}
      </div>

      {/* Full-Width Paginated Directory Table */}
      <div className="overflow-hidden rounded-2xl border border-ink/10 bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full text-left border-collapse">
            <thead>
              <tr className="border-b border-ink/10 bg-ink/[0.02] text-xs font-medium text-ink/78">
                {(
                  [
                    { key: 'full_name', label: 'Guest Name', align: 'left' },
                    { key: 'contact', label: 'Contact', align: 'left' },
                    { key: 'id_number', label: 'Document ID', align: 'left' },
                    { key: 'stay_count', label: 'Stays', align: 'right' },
                    { key: 'lifetime_spend', label: 'Lifetime Spend', align: 'right' },
                  ] as const
                ).map((col) => {
                  const active = sortBy === col.key;
                  return (
                    <th
                      key={col.key}
                      aria-sort={active ? (sortDir === 'asc' ? 'ascending' : 'descending') : 'none'}
                      className={`py-3 px-4 ${col.align === 'right' ? 'text-right' : ''}`}
                    >
                      <button
                        type="button"
                        onClick={() => handleSort(col.key)}
                        className={`inline-flex items-center gap-1 font-medium transition-colors hover:text-ink ${
                          col.align === 'right' ? 'justify-end' : ''
                        } ${active ? 'text-ink font-semibold' : ''}`}
                      >
                        <span>{col.label}</span>
                        {active ? (
                          sortDir === 'asc' ? (
                            <ArrowUp className="h-3.5 w-3.5 text-accent-ink" />
                          ) : (
                            <ArrowDown className="h-3.5 w-3.5 text-accent-ink" />
                          )
                        ) : (
                          <ArrowUpDown className="h-3 w-3 opacity-50" />
                        )}
                      </button>
                    </th>
                  );
                })}
                <th className="no-print py-3 px-4 text-right">Actions</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-ink/8 text-sm">
              {loadingPage && pagedGuests.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center text-xs text-ink/72">
                    Loading guest directory...
                  </td>
                </tr>
              ) : pagedGuests.length === 0 ? (
                <tr>
                  <td colSpan={6} className="py-12 text-center">
                    <p className="text-sm text-ink/75">
                      {hasDateFilter
                        ? 'No guests lodged within the selected date range.'
                        : 'No matching guests found.'}
                    </p>
                    <button
                      type="button"
                      onClick={openCreateModal}
                      className="mt-3 inline-flex items-center gap-1.5 rounded-xl bg-[#6AD4B0] px-4 py-2 text-xs font-semibold text-[#1D1D1F] hover:bg-[#6AD4B0]/85 transition-colors"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Add Guest
                    </button>
                  </td>
                </tr>
              ) : (
                pagedGuests.map((guest) => {
                  const isSelected = selectedGuest?.id === guest.id;
                  const activeStay = inHouseByGuest.get(guest.id);
                  return (
                    <tr
                      key={guest.id}
                      onClick={() => setSelectedGuest(guest)}
                      className={`cursor-pointer transition-colors ${
                        isSelected ? 'bg-[#6AD4B0]/14' : 'hover:bg-ink/[0.02]'
                      }`}
                    >
                      <td className="py-3 px-4">
                        <div className="flex items-center gap-2">
                          <span className="font-medium text-ink">{guest.full_name}</span>
                          {activeStay && (
                            <span className="inline-flex items-center gap-1 font-mono text-[11px] font-medium text-ink">
                              <span className="h-1.5 w-1.5 rounded-full bg-[#6AD4B0]" />
                              In-House Rm {activeStay.room_number}
                            </span>
                          )}
                        </div>
                        {guest.company && <div className="text-xs text-ink/75">{guest.company}</div>}
                      </td>
                      <td className="py-3 px-4">
                        <div className="text-xs text-ink">{guest.email || '—'}</div>
                        <div className="font-mono text-xs tabular-nums text-ink/75">{guest.phone || '—'}</div>
                      </td>
                      <td className="py-3 px-4 font-mono text-xs tabular-nums text-ink/85 whitespace-nowrap">
                        {guest.id_number || '—'}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-xs tabular-nums text-ink">
                        {guest.stay_count}
                      </td>
                      <td className="py-3 px-4 text-right font-mono text-sm tabular-nums text-ink whitespace-nowrap">
                        {currency}
                        {Number(guest.lifetime_spend).toFixed(2)}
                      </td>
                      <td className="no-print py-3 px-4 text-right whitespace-nowrap">
                        <div className="inline-flex items-center gap-2.5 text-xs font-medium">
                          <HoverTip text="Open the Check-In modal with this guest pre-selected.">
                            <button
                              type="button"
                              onClick={(e) => {
                                e.stopPropagation();
                                onCheckInGuest(guest);
                              }}
                              className="rounded-lg bg-[#6AD4B0]/25 px-2.5 py-1 font-semibold text-ink hover:bg-[#6AD4B0]/45 transition-colors"
                            >
                              Check In
                            </button>
                          </HoverTip>
                          <button
                            type="button"
                            onClick={(e) => {
                              e.stopPropagation();
                              openEditModal(guest);
                            }}
                            className="text-ink/80 hover:text-ink"
                          >
                            Edit
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })
              )}
            </tbody>
          </table>
        </div>

        <PaginationBar
          page={page}
          pageSize={pageSize}
          totalItems={totalGuests}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
          itemLabel="guests"
        />
      </div>

      {/* Print-Only Footer */}
      <div className="hidden print-only pt-6 mt-6 border-t border-ink/15 text-xs text-ink/78 flex justify-between">
        <span>
          {settings.hotel_name} · {settings.hotel_address} · {settings.hotel_phone}
        </span>
        <span>Powered by Hosila</span>
      </div>

      {/* Right-Side Slide-Over Guest Profile Drawer */}
      <Drawer
        open={Boolean(selectedGuest)}
        onClose={() => setSelectedGuest(null)}
        title={selectedGuest ? selectedGuest.full_name : ''}
        subtitle={selectedGuest?.company || 'Guest Profile & Stay History'}
      >
        {selectedGuest && (
          <div className="space-y-6">
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => {
                  const g = selectedGuest;
                  setSelectedGuest(null);
                  onCheckInGuest(g);
                }}
                className="flex flex-1 items-center justify-center gap-2 rounded-xl bg-[#6AD4B0] py-2.5 text-xs font-semibold text-[#1D1D1F] hover:bg-[#6AD4B0]/85 transition-colors"
              >
                <UserCheck className="h-4 w-4" />
                Check In / Reserve
              </button>
              <button
                type="button"
                onClick={() => openEditModal(selectedGuest)}
                className="rounded-xl border border-ink/15 px-4 py-2.5 text-xs font-medium text-ink hover:bg-ink/[0.04]"
              >
                Edit
              </button>
            </div>

            <dl className="space-y-3 text-sm border-t border-ink/8 pt-4">
              <div className="flex justify-between gap-3">
                <dt className="text-xs text-ink/75">Email</dt>
                <dd className="text-xs text-ink text-right truncate">{selectedGuest.email || '—'}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-xs text-ink/75">Phone</dt>
                <dd className="font-mono text-xs tabular-nums text-ink">{selectedGuest.phone || '—'}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-xs text-ink/75">ID / Passport</dt>
                <dd className="font-mono text-xs tabular-nums text-ink">{selectedGuest.id_number || '—'}</dd>
              </div>
              <div className="flex justify-between gap-3">
                <dt className="text-xs text-ink/75">Lifetime Spend</dt>
                <dd className="font-mono text-xs font-semibold tabular-nums text-ink">
                  {currency}
                  {Number(selectedGuest.lifetime_spend).toFixed(2)} ({selectedGuest.stay_count}{' '}
                  {selectedGuest.stay_count === 1 ? 'stay' : 'stays'})
                </dd>
              </div>
              {selectedGuest.notes && (
                <div className="pt-2 border-t border-ink/8">
                  <dt className="text-xs text-ink/75 mb-1">Preferences &amp; Notes</dt>
                  <dd className="text-xs leading-relaxed text-ink/80">{selectedGuest.notes}</dd>
                </div>
              )}
            </dl>

            <div className="border-t border-ink/8 pt-4 space-y-3">
              <div className="text-xs font-medium text-ink/78">Stay &amp; Folio History</div>
              {selectedGuestStays.length === 0 ? (
                <p className="text-xs text-ink/72">No stays recorded for this guest yet.</p>
              ) : (
                <div className="space-y-2">
                  {selectedGuestStays.map((stay) => (
                    <div
                      key={stay.id}
                      className="flex items-center justify-between gap-2 rounded-xl border border-ink/10 px-3.5 py-2.5"
                    >
                      <div className="min-w-0">
                        <div className="text-xs font-medium text-ink">
                          {stay.room_id ? `Room ${stay.room_number}` : 'Unassigned'} ·{' '}
                          <span className="capitalize">{stay.status.replace('_', ' ')}</span>
                        </div>
                        <div className="font-mono text-xs tabular-nums text-ink/75">
                          {stay.check_in_date} → {stay.check_out_date}
                        </div>
                      </div>
                      <button
                        type="button"
                        onClick={() => {
                          setSelectedGuest(null);
                          onOpenFolio(stay.id);
                        }}
                        className="rounded-lg bg-[#6AD4B0]/25 px-2.5 py-1 text-xs font-semibold text-ink hover:bg-[#6AD4B0]/45 whitespace-nowrap shrink-0"
                      >
                        Folio
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        )}
      </Drawer>

      {/* Add / Edit Guest Modal */}
      <Modal
        open={editorOpen}
        onClose={() => setEditorOpen(false)}
        title={editingGuest ? 'Edit Guest Profile' : 'New Guest Profile'}
      >
        <form onSubmit={handleSaveGuest} className="space-y-4">
          <div>
            <label className="block text-xs font-medium text-ink/85 mb-1.5">Full Name *</label>
            <input
              type="text"
              required
              value={fullName}
              onChange={(e) => setFullName(e.target.value)}
              className="w-full rounded-xl border border-ink/15 bg-canvas px-3.5 py-2.5 text-sm text-ink"
            />
          </div>
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-ink/85 mb-1.5">Email Address</label>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="Used for confirmation receipts"
                className="w-full rounded-xl border border-ink/15 bg-canvas px-3.5 py-2.5 text-sm text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink/85 mb-1.5">Phone Number</label>
              <input
                type="text"
                value={phone}
                onChange={(e) => setPhone(e.target.value)}
                className="w-full rounded-xl border border-ink/15 bg-canvas px-3.5 py-2.5 text-sm text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink/85 mb-1.5">Passport / ID Number</label>
              <input
                type="text"
                value={idNumber}
                onChange={(e) => setIdNumber(e.target.value)}
                className="w-full rounded-xl border border-ink/15 bg-canvas px-3.5 py-2.5 font-mono text-sm text-ink"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-ink/85 mb-1.5">Company / Organization</label>
              <input
                type="text"
                value={company}
                onChange={(e) => setCompany(e.target.value)}
                className="w-full rounded-xl border border-ink/15 bg-canvas px-3.5 py-2.5 text-sm text-ink"
              />
            </div>
          </div>
          <div>
            <label className="block text-xs font-medium text-ink/85 mb-1.5">Preferences &amp; Notes</label>
            <textarea
              rows={3}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="Room preferences, dietary notes, billing instructions..."
              className="w-full rounded-xl border border-ink/15 bg-canvas px-3.5 py-2.5 text-sm text-ink"
            />
          </div>
          <div className="flex justify-end gap-2 pt-2">
            <button
              type="button"
              onClick={() => setEditorOpen(false)}
              className="rounded-xl px-4 py-2 text-sm font-medium text-ink/85 hover:bg-ink/[0.05]"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={submitting}
              className="rounded-xl bg-[#6AD4B0] px-5 py-2 text-sm font-semibold text-[#1D1D1F] hover:bg-[#6AD4B0]/85 disabled:opacity-50"
            >
              {submitting ? 'Saving...' : editingGuest ? 'Update Guest' : 'Save Guest'}
            </button>
          </div>
        </form>
      </Modal>
    </div>
  );
}
