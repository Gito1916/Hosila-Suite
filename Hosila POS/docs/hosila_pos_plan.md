# Hosila POS: Standalone Windows App, Build Spec v2

Hosila POS is forked from `Hosila-apps/restaurant` and its backend in `Hosila-backend/app/local_oms/` (`pos.py`, `pos_advanced.py`, the POS-mapping parts of `inventory.py`, and `thermal_print.py`). It is a **single-till, offline Windows app**. Build it in `c:\Users\Public\Software\Hosila-POS\` and **do not modify the existing PMS**.

> [!IMPORTANT]
> **Spec for the builder (Gemini).** Follow sections 1–9 exactly. Anything not covered here gets the simplest choice that matches the design rules in §8. Section 11 is the checklist used to review the build.

---

## 1. Confirmed decisions

| Topic | Decision |
|---|---|
| Terminals | **One till.** Local SQLite, no network server |
| Drinks/Food switch | **The cart is not affected** by the switch, so one order can mix drinks and food |
| Quick sale prints | **Docket + PAID receipt** |
| Drink stock deduction | **When the order is placed** (quick sale or tab round). A voided item returns its stock |
| Dockets | **One docket per order/round**, containing everything in it (drinks and food together) on the one 80 mm printer |
| Waiter vs cashier | **Waiter** is picked in the cart from a dropdown and is required. **Cashier** is the logged-in staff member, recorded automatically |
| Payment methods | Managed in **Settings** (add, edit, enable/disable, reorder) |
| Open Tabs actions | Add items, print bill, settle, transfer, merge, split, void item (manager PIN), reprint docket |

---

## 2. Stack

**Tauri 2 (Rust core) + React 19 + Vite + TypeScript + Tailwind v4 + SQLite (`rusqlite`, bundled, WAL mode).**

- The installer is about 10 MB (NSIS), RAM use is about 60–120 MB, and cold start takes under 1 s. It uses the WebView2 runtime built into Windows 10/11.
- The UI talks to Rust through **Tauri `invoke` commands**: no HTTP server and no open ports.
- Allowed frontend dependencies: `react`, `react-dom`, `lucide-react` (named imports only). **Do not add** `motion`, chart libraries, UI kits, state libraries, routers or date libraries. Charts are hand-drawn SVG. Navigation is a simple state switch.
- Rust crates: `tauri`, `rusqlite` (bundled), `serde`, `argon2`, `windows` (winspool), `chrono`, `rust_xlsxwriter` (Excel export), `csv`.
- Build machine prerequisites: `rustup` (stable MSVC) and the VS 2022 Build Tools (C++). Node v22 is already in `.tools/node`.

```mermaid
flowchart LR
  UI["React UI (WebView2)"] -- "invoke()" --> CORE["Rust core: orders, tabs, stock, reports, auth"]
  CORE --> DB[("SQLite WAL: hosila_pos.db")]
  CORE --> Q["Print queue (background thread)"]
  Q --> USB["Windows spooler RAW"]
  Q --> LAN["TCP 9100"]
  CORE --> BK["Auto backup"]
```

**Folder layout**
```
Hosila-POS/
  src/                 React app
    app/               App.tsx, Navbar, PinLock, toasts
    pages/             Pos, Tabs, History, Inventory, Finance, Settings
    components/        UI primitives (see §8.6)
    lib/               api.ts (typed invoke wrappers), money.ts, format.ts
    styles/            tokens.css, index.css
  src-tauri/src/
    db/                schema.sql, migrations, seed
    commands/          auth, menu, orders, tabs, stock, reports, settings, printing, backup
    print/             escpos.rs (port of thermal_print.py), spool.rs, queue.rs
```

---

## 3. Keep / scrap

| Kept and ported | Scrapped, along with all related code, types, fields and UI |
|---|---|
| Menu + cart, tax engine (inclusive/exclusive) | **Post to Room**: `room_charge`, `in_house`, guest search, folio/`fin_charges`, the "Charged to Room" banner, `Room #` on docket and receipt |
| Open tabs: rounds, transfer, merge, split, void with PIN | **Order Display / KDS**: `CurrentOrdersView`, order status workflow, WebSockets, alert tones, guest-portal order ringing |
| Order history, receipt reprint, sales report, drink stock | Breakfast sheet, hotel multi-tenancy, SSO, PWA/service worker, POS stations |
| Shifts (open, cash drop, X/Z) | Email receipts, accounting integration |
| ESC/POS docket and receipt templates | `EditOrderModal` edit window (replaced by void + add round) |

---

## 4. Roles, staff and permissions

- **Staff** (Settings → Staff) have: name, role, PIN (4–6 digits, argon2-hashed), active flag, and a `can_login` flag.
- **Waiters** are staff with the role `Waiter`. They appear in the cart's waiter dropdown, and they may exist without login rights (`can_login = false`).
- **Cashier** = the logged-in user. It is stored on the order (`cashier_id`), on each round (`placed_by_id`) and on each payment (`received_by_id`).
- Default roles: **Owner** (everything), **Manager**, **Cashier**, **Waiter**. Each permission can be toggled per role:

| Permission | Owner | Manager | Cashier | Waiter (if can log in) |
|---|---|---|---|---|
| Sell / place orders / add to tab | ✓ | ✓ | ✓ | ✓ |
| Settle bills | ✓ | ✓ | ✓ | – |
| Print bill (unsettled) | ✓ | ✓ | ✓ | ✓ |
| Transfer / merge / split | ✓ | ✓ | ✓ | – |
| Void item / refund bill (approver) | ✓ | ✓ | – | – |
| Discount / complimentary | ✓ | ✓ | – | – |
| Inventory: restock / adjust | ✓ | ✓ | – | – |
| Menu edit and prices | ✓ | ✓ | – | – |
| Finance reports | ✓ | ✓ | X-report only | – |
| Settings | ✓ | – | – | – |

- **Approver flow:** an action that needs approval opens a PIN pad. Any staff member with the approver permission enters their PIN, and the approval is written to `audit_log`.

---

## 5. Pages

The top navbar holds 6 pages: **POS · Tabs · History · Inventory · Finance · Settings**. Pages the user lacks permission for are hidden.

### 5.1 POS
- **Left pane:** a Drinks | Food segmented control, search, category filter chips, and the **menu as a list** (one row per item; see §8.5). Tapping a row adds 1 to the cart; tapping again increments. Drink rows show stock. A drink at 0 stock is disabled, unless Settings allows negative stock.
- **Right pane (cart, fixed 400 px):**
  1. **Waiter** dropdown (required). It defaults to the last waiter used this session.
  2. Cart lines: name, qty stepper (− qty +), line total. Tapping a line opens a note and remove option.
  3. Totals: subtotal, each tax, **Total**.
  4. Mode selector: **New Order | Add to Tab**.
     - **New Order** shows **Pay Now | Open Tab**.
       - *Open Tab* asks for a table no. and/or customer name (at least one required).
       - *Pay Now* opens the payment sheet.
     - **Add to Tab** shows a searchable list of open tabs (table · customer · waiter · total · age). Picking one selects it.
  5. A primary button labelled **Place Order** / **Pay & Print**. It is grey and disabled until valid, then **solid Hosila green**.
     - Valid means: the cart is not empty, a waiter is selected, a mode is chosen, and either a target tab is picked or table/name is filled (Open Tab).
     - On success the docket prints **immediately**, the cart clears, and a toast appears ("Order #0123 placed · docket printed").
- **Payment sheet:** payment methods from Settings appear as large buttons. It supports **split tender**, a keypad for the amount tendered, and quick-cash buttons. It shows change due. A Cash-type tender kicks the cash drawer if that is enabled.
- **Add to Tab with a different waiter** than the tab's: the new round keeps its own waiter, and the tab keeps its original waiter.

```mermaid
flowchart TD
  A["Pick items (Drinks/Food toggle, cart unaffected)"] --> W["Select waiter (required)"]
  W --> B{"New Order or Add to Tab?"}
  B -- "Add to Tab" --> C["Pick open tab"] --> G["Place Order (green)"] --> P1["Print docket for this round, deduct drinks"]
  B -- "New Order" --> D{"Pay Now or Open Tab?"}
  D -- "Pay Now" --> E["Payment sheet (split tender)"] --> F["Settle, deduct drinks"] --> P2["Print docket + PAID receipt"]
  D -- "Open Tab" --> H["Table and/or customer name"] --> G2["Place Order (green)"] --> P3["Print docket, tab open"]
```

### 5.2 Tabs (open, unsettled)
- **Master/detail layout.** The left side lists open tabs as rows: table/customer · waiter · items · total · age. A tab older than the configurable threshold shows its age in danger red. The right side shows the selected tab.
- **Detail:** header (table, customer, waiter, opened time, cashier), then items grouped by **Round 1, Round 2…** with time and waiter, then totals.
- **Actions** (bar at the bottom of the detail pane):
  - **Add Items** (goes to POS with Add to Tab preselected)
  - **Print Bill** (receipt marked **UNSETTLED**)
  - **Settle**
  - **More ▾** containing Transfer (table/waiter), Merge, Split (by item/qty), Reprint Docket (choose round), and Void Item (reason + approver PIN, returns stock)
- Settling prints the receipt marked **PAID** and moves the bill to History.

### 5.3 History (settled bills)
- A list filtered by date range (Today by default), with search by order no., table or customer, plus waiter and payment-method filters. The detail pane shows the receipt preview, payments and an audit trail.
- Actions: **Reprint Receipt** (marked **PAID · REPRINT**), and **Refund/Void Bill** (approver PIN + reason; reverses payments and returns drink stock).

### 5.4 Inventory / Menu
- Sub-tabs (segmented control): **Drinks Stock · Menu · Stock Movements · Suppliers**.
- **Drinks Stock** list columns: item, category, unit, in stock, low-stock level, cost, price, stock value. Low-stock rows show danger text.
  - Actions: **Restock** (supplier, qty or packs × pack size, unit cost) and **Adjust** (wastage, breakage, count correction; reason required).
  - **Stock Count** mode: enter the counted qty per item. The app calculates the variance and posts adjustments.
- **Menu**: add and edit drinks and food (name, category, price, unit, cost [drinks], track stock [drinks only, default on], low-stock level, available toggle, sort order). Categories are managed here, each typed as Drink or Food.
- **Stock Movements**: a ledger of sale, restock, adjust, void-return and count entries, filterable.
- CSV import/export for menu and stock.

### 5.5 Finance
- Sub-tabs: **Sales Report · Analysis · Shifts**. Every view has a date-range filter (Today / Yesterday / This week / This month / Custom).
- **Sales Report** is a table grouped by **Drinks** and then **Food**, each with a subtotal. Columns: item, category, unit price, units sold, gross, discounts, net. Below it: tax total, grand total, and a breakdown by payment method and by waiter. Export to **Excel and PDF**, and a **print summary** on the 80 mm printer.
- **Analysis**:
  - KPI row: total revenue, drink revenue, food revenue, orders, average bill
  - Top 10 drinks and top 10 food (horizontal SVG bars)
  - Revenue by hour
  - Inventory value at cost and at retail
  - Inventory consumed (qty and cost) over the period
  - Drink gross margin
  - Voids and discounts totals
- **Shifts**: open shift, cash drop, X-report, close with Z-report (expected vs counted cash, variance), shift history.

### 5.6 Settings
Sections are listed on the left as a simple text list inside the page (not an app sidebar):
- **Restaurant**: name, address, phone, email, TIN/VAT no., logo, currency (NGN), receipt header and footer
- **Staff**: list and add/edit staff (name, role, PIN, can log in, active)
- **Roles & Permissions**: the matrix from §4
- **Payment Methods**: add/edit name, type (`cash` | `card` | `transfer` | `other`), active, sort order. `cash` type counts toward expected cash in the Z-report and triggers the drawer kick. Defaults: Cash, POS Card, Bank Transfer
- **Taxes**: name, rate, inclusive/exclusive, active
- **Printer**: Windows printer dropdown or LAN IP:port, cut mode (partial/full), cash drawer on/off, **Test Print**
- **Behaviour**: require an open shift to sell, allow negative drink stock (default off), tab age warning (minutes), idle auto-lock (minutes), order number prefix
- **Backup**: backup folder, keep last N, Backup now, Restore (Owner PIN)
- **About**: version and licence

---

## 6. Printing (port `thermal_print.py` exactly; 48 columns, Font A)

**Docket** is printed for every placement: a new tab, an add-to-tab round, or a quick sale. It contains **only the items in that order or round**.
```
BAR / RESTAURANT              (centered, bold)
DOCKET                        ROUND 2   (for add-to-tab rounds)
================================================
Table#: 5                          KOT#: 0123
Customer: JOHN                 Type: Dine In
Waiter: Musa
Date: 12/25/2026           Time: 3:59:06 PM
================================================
Qty: 2.00 Btl
Item Name: Star Lager
Note: chilled
Total: 1,600.00
================================================
Cashier :Amaka
Printed Time :4:00:12 PM
<feed><cut>
```
- Removed from the original: the `Room #` line and the room-service order type. `Server:` is renamed to `Waiter:`, `Prepared By` to `Cashier`, and a `Customer:` line is added.

**Receipt** (Print Bill / Settle / Quick Sale / Reprint): keep the current layout, with these changes:
- `Server:` becomes `Waiter:`, and `Bill Prepared By:` becomes `Cashier:`. The Room line is removed.
- The status line (centered, bold) reads **UNSETTLED**, **PAID**, or **PAID · REPRINT**. For UNSETTLED, the payment type is left blank and the footer reads "This is not a receipt of payment".
- Split tender prints one line per method plus `Change`.

**Engine rules**
- `CUT_PARTIAL = GS V A 3`; full cut = `GS V A 0`, selectable in Settings. Drawer kick = `ESC p 0 25 250`.
- ASCII sanitising stays as in `_clean_ascii` (₦ becomes `NGN`).
- Jobs go onto a **background queue**. The UI never waits on the printer. On failure the app shows a persistent toast with **Retry**; the job is kept in `print_jobs` until it prints or is dismissed.
- Printer enumeration uses the Win32 `EnumPrinters` call (not PowerShell).

---

## 7. Data model (SQLite)

Money is stored as **INTEGER kobo**, quantities as REAL, and timestamps as ISO-8601 local text. Each placement, settlement, void or refund is **one transaction**.

```
settings(key PK, value)
roles(id, name) · role_permissions(role_id, perm)
staff(id, name, role_id, pin_hash, can_login, active, created_at)
payment_methods(id, name, type, active, sort)
taxes(id, name, rate_bp, inclusive, active)
categories(id, name, type['drink'|'food'], sort, active)
menu_items(id, category_id, type, name, unit, price, cost, track_stock, stock_qty, low_stock_at, available, sort)
orders(id, number, kind['quick'|'tab'], status['open'|'settled'|'void'|'refunded'],
       table_no, customer_name, waiter_id, cashier_id, opened_at, settled_at,
       subtotal, tax_total, discount_total, total, tax_json, shift_id)
order_rounds(id, order_id, round_no, waiter_id, placed_by_id, placed_at)
order_items(id, order_id, round_id, menu_item_id, name, type, unit, unit_price, qty, line_total,
            notes, voided, void_reason, voided_by_id, approved_by_id)
payments(id, order_id, method_id, amount, tendered, change, received_by_id, created_at, refunded)
stock_movements(id, menu_item_id, qty_delta, kind['sale'|'restock'|'adjust'|'void_return'|'count'|'refund_return'],
                unit_cost, supplier_id, ref_order_id, reason, by_id, created_at)
suppliers(id, name, phone, notes)
shifts(id, opened_by_id, opened_at, opening_float, closed_by_id, closed_at, counted_cash, expected_cash)
cash_drops(id, shift_id, kind, amount, reason, by_id, created_at)
print_jobs(id, kind, payload, status, attempts, error, created_at)
audit_log(id, action, entity, entity_id, by_id, approved_by_id, details_json, created_at)
```
Indexes: `orders(status, settled_at)`, `orders(opened_at)`, `order_items(order_id)`, `stock_movements(menu_item_id, created_at)`.

The first run opens a wizard: restaurant name, Owner name and PIN, and printer. It seeds the default roles, payment methods and the VAT tax (inactive).

---

## 8. Design system

### 8.1 Principles
Clean, modern and Apple-like: **pure white, black text, hairline borders, solid Hosila green.** Content sits directly on the canvas, separated by spacing and 1 px rules. **No cards on cards, no shadows on static content, and no gradients.** **Light mode only**; no dark mode.

### 8.2 Color tokens (`styles/tokens.css`)

| Token | Value | Use |
|---|---|---|
| `--canvas` | `#FFFFFF` | Every background. Pure white everywhere |
| `--ink` | `#1D1D1F` | Primary text, icons |
| `--ink-2` | `#6E6E73` | Secondary text, labels, column headers |
| `--ink-3` | `#AEAEB2` | Placeholders, disabled text |
| `--hairline` | `#E5E5EA` | All borders and dividers, 1 px |
| `--fill` | `#F5F5F7` | Hover/pressed rows, inputs, segmented-control track (the only grey surface) |
| `--accent` | `#6AD4B0` | **Solid** primary buttons, selected states, active nav underline, focus ring, selected list row bar |
| `--accent-ink` | `#1E8665` | Green text on white (positive numbers, links) |
| `--on-accent` | `#0B2E22` | Text and icons on green buttons. **Never white text on green** (contrast) |
| `--danger` | `#E05252` | Solid destructive buttons |
| `--danger-ink` | `#C83E3E` | Unsettled/void/low-stock/age-warning text |

- Green is always solid. **No transparent or tinted green backgrounds** (no `/10` or `/20` opacity variants). A selected row uses `--fill` plus a 3 px solid green left bar.
- No other hues. Status is shown with text color and weight, not colored pills.

### 8.3 Typography
- Font stack: `"Segoe UI Variable Display", "Segoe UI", system-ui, sans-serif`. It ships with Windows, so no web fonts are loaded.
- Numbers always use `font-variant-numeric: tabular-nums` and are right-aligned.
- Scale: page title 28/600 · section 20/600 · body 16/400 · list primary 17/500 · secondary 14/400 `--ink-2` · column header 12/600 uppercase, tracking 0.04em, `--ink-2` · cart total 32/700.

### 8.4 Layout and touch
- Target 1366×768 and 1920×1080 touch screens. Use an 8 px spacing grid. Minimum touch target **48 px**; primary actions **64 px**.
- **Navbar:** 56 px, white, bottom hairline. Logo + "Hosila POS" on the left. Page links in the center as text labels (16/500); the active page has `--ink` text and a 2 px solid green underline, inactive pages use `--ink-2`. On the right: shift status dot (green = open), staff name ▾ (switch user / log out), lock icon.
- Pages are full-bleed below the navbar, with 24 px side padding. Panes are separated by a single vertical hairline.
- Radius: 10 px for buttons, inputs and segmented controls; 14 px for sheets and modals; **0 for lists and tables**.
- Motion: only 150 ms ease-out on sheet open and press states. Press feedback is a `--fill` background plus `scale(0.98)`.
- Disable text selection, the context menu and pinch-zoom on the POS page.

### 8.5 POS wireframe (menu as a list, no cards)
```
┌─────────────────────────────────────────────────────────────────────────────────────────┐
│ ◉ Hosila POS     POS   Tabs   History   Inventory   Finance   Settings    ● Shift  Amaka ▾ 🔒│
│                  ───                                                                        │
├──────────────────────────────────────────────────────────┬──────────────────────────────┤
│  [  Drinks  |  Food  ]        🔍 Search items…            │ Waiter            [ Musa  ▾ ] │
│  All  Beer  Spirits  Wine  Soft  Water                    │──────────────────────────────│
│──────────────────────────────────────────────────────────│ Star Lager        − 2 +  1,600│
│  Star Lager                    Bottle · 48 in stock  800  │ Coke 50cl         − 1 +    500│
│──────────────────────────────────────────────────────────│ Jollof Rice       − 1 +  2,500│
│  Heineken                      Bottle · 12 in stock  1,000│   note: extra pepper          │
│──────────────────────────────────────────────────────────│                              │
│  Coke 50cl                     Bottle · 3 left       500  │──────────────────────────────│
│──────────────────────────────────────────────────────────│ Subtotal                4,600 │
│  Hennessy VS (shot)            Glass · out of stock  3,000│ VAT 7.5%                  345 │
│  (disabled, ink-3)                                        │ Total            NGN 4,945    │
│──────────────────────────────────────────────────────────│ [ New Order | Add to Tab ]   │
│  …                                                        │ [  Pay Now  |  Open Tab  ]   │
│                                                           │ Table [ 5 ]  Name [ John ]   │
│                                                           │ ┌──────────────────────────┐ │
│                                                           │ │       Place Order        │ │ ← solid green, 64 px
│                                                           │ └──────────────────────────┘ │
└──────────────────────────────────────────────────────────┴──────────────────────────────┘
```
- **List rows:** 64 px high, full-width, separated by hairlines. Item name on the left (17/500); a secondary meta line (unit · stock); price right-aligned, tabular. Low stock shows as "3 left" in `--danger-ink`. When an item is in the cart, the row shows a qty badge on the right as a solid green circle with `--on-accent` text.
- Optional **2-column list** at widths ≥ 1600 px (still rows, not cards).
- Cart lines are hairline-separated with no boxes. The qty stepper uses 44 px circular `--fill` buttons.

### 8.6 Components (build once, reuse)

| Component | Style |
|---|---|
| `Button` | primary: solid `--accent` with `--on-accent` text · secondary: white with hairline border and `--ink` text · danger: solid `--danger` with white text · ghost: text only. Heights 48 / 64 |
| `Segmented` | `--fill` track; selected segment is white with hairline and `--ink` text. Used for Drinks/Food, New/Add to Tab, sub-tabs |
| `ListRow` / `Table` | hairline rows, sticky uppercase column headers, no outer border |
| `Select` | for the waiter etc.; opens a touch-friendly bottom sheet list (not a native tiny dropdown) |
| `Sheet` | slides in from the right (480 px) for payment, tab picker and forms; white with one soft shadow `0 8px 32px rgba(0,0,0,.12)`, over a dim backdrop `rgba(0,0,0,.25)` |
| `Modal` | centered, 14 px radius, for confirmations and the PIN pad |
| `PinPad` | 3×4 grid of 72 px keys, `--fill` keys, dots indicator |
| `Keypad` | numeric entry for tendered amount, qty and stock |
| `OnScreenKeyboard` | QWERTY, shown for search, names and notes on touch devices (toggle in Settings) |
| `Toast` | bottom-center, black background with white text; error toasts add a danger left bar and a Retry action |
| `Stat` | KPI: label (12 uppercase `--ink-2`) over a 28/600 number. No boxes, separated by vertical hairlines |
| `BarChart` | inline SVG, solid green bars, hairline axis |

### 8.7 Other pages
- **Tabs / History:** list on the left (420 px) and a detail pane on the right separated by a hairline. A selected row gets the green left bar. The action bar sits at the bottom of the detail pane.
- **Inventory / Finance:** a segmented control at the top, then full-width hairline tables. Filters sit on one line above each table.
- **Settings:** a section list on the left as plain text rows, and the form on the right. Labels sit above inputs; inputs are 48 px with a `--fill` background, no border, and a 2 px green ring on focus.
- **PIN lock screen:** white background, the logo, a staff name list or a "Enter PIN" prompt, and the PinPad centered.

---

## 9. Performance targets
- Cold start to the PIN screen in under 1 s. Adding an item updates the cart within 16 ms. Placing an order commits in under 50 ms, and the docket reaches the spooler in under 300 ms.
- The menu is loaded into memory once and search is client-side. Rows are rendered with `content-visibility: auto`; a virtualised list is only needed if there are more than 500 items.
- Reports use SQL aggregates and must finish in under 200 ms on one year of data.
- JS bundle under 250 KB gzipped.

---

## 10. Build phases

| Phase | Scope |
|---|---|
| 1 | Scaffold Tauri + React + Tailwind, tokens and components (§8.6), SQLite schema/migrations/seed, first-run wizard, PIN login/lock, navbar |
| 2 | POS page, cart, waiter select, order flow, tax engine, payment sheet with split tender, ESC/POS port and print queue |
| 3 | Tabs (rounds, print bill, settle, transfer, merge, split, void + approver) and History (reprint, refund) |
| 4 | Inventory/Menu (stock, restock, adjust, count, movements, suppliers, CSV) |
| 5 | Finance (sales report, analysis, Excel/PDF export, 80 mm summary) and Shifts (X/Z) |
| 6 | Settings (all sections), backup/restore, audit log views, NSIS installer with `hosila.ico`, real test on the 80 mm printer |

---

## 11. Acceptance and review checklist
- [ ] No references remain to room, folio, in_house, KDS, websocket, breakfast, hotel_id or station switching.
- [ ] The Drinks/Food switch never changes the cart.
- [ ] Place Order stays disabled until: items present, waiter selected, mode selected, and a tab picked or table/name entered.
- [ ] Each placement prints exactly one docket containing only that round's items, showing Waiter and Cashier.
- [ ] Quick sale prints the docket, then the PAID receipt. Print Bill shows UNSETTLED; reprint shows PAID · REPRINT.
- [ ] Drink stock drops on placement and returns on void or refund. Every change has a matching `stock_movements` row.
- [ ] Payment methods added in Settings appear in the payment sheet. A cash-type method drives the Z-report expected cash and the drawer kick.
- [ ] Voids, refunds, discounts, price edits, stock adjustments and reprints are written to `audit_log` with the approver.
- [ ] A printer failure never blocks or loses an order, and the Retry action works.
- [ ] Design: pure white canvas, hairlines only, solid green (no tinted green), no gradients, no card grids, all touch targets ≥ 48 px.
- [ ] Installer is ≤ 15 MB, cold start is under 1 s, and money calculations are integer-only.
