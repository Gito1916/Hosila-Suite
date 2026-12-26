# Hosila POS: Supermarket, Barcode & Multi-Lane Build Plan

This plan extends **Hosila POS** into a single unified product (`hosila-pos`) that runs **Restaurant / Bar**, **Retail / Supermarket**, or **Hybrid** venues, with full barcode scanning, in-app weighed-item barcode label printing, and multi-lane LAN checkout.

No code has been changed yet. Once approved, we will build in dev mode first and wait for your go-ahead before rebuilding the installer.

---

## 1. Confirmed Scope

| Area | Decision |
|---|---|
| Product & License | **Single product (`Hosila POS` / `hosila-pos`).** Chosen via **Business Mode** in Setup & Settings (`Restaurant / Bar` · `Retail / Supermarket` · `Hybrid`) |
| Multi-Lane | **Yes — Host + Client LAN architecture.** Host PC owns SQLite + license; Lane PCs connect over LAN and share live stock/prices with per-lane shifts and local receipt printers |
| Weighed Items & Labels | **Yes — Weigh manually & print barcode from the app.** Supports dedicated label printers (TSPL / ZPL) and 80 mm thermal printer fallback |
| Inventory Scanning | Scanning an existing barcode opens its **Restock / Edit** drawer; scanning an unknown barcode opens **Add Product** with the barcode pre-filled |
| Tax | **Basket-level tax** (existing engine, unchanged) |
| Stock Tracking | **Quantities only** (no batch/expiry overhead) |
| Promotions / Loyalty | **Not included** (keeps checkout fast and clean) |

---

## 2. Architecture: Multi-Lane (Host + Client)

```mermaid
flowchart LR
  subgraph HOST["Host PC (Lane 1 / Main Till)"]
    HUI["Hosila POS UI"]
    HCORE["Rust Core + Embedded LAN API (:4782)"]
    HDB[("SQLite WAL<br/>hosila_pos.db")]
    HPRN["Local 80mm Printer<br/>+ Cash Drawer<br/>+ Label Printer"]
    HLIC["Hosila POS License<br/>(HSLA-XXXX-...)"]
    HUI -- "Tauri IPC" --> HCORE
    HCORE --> HDB
    HCORE --> HPRN
    HCORE --> HLIC
  end

  subgraph LANE2["Client PC (Lane 2)"]
    L2UI["Hosila POS UI<br/>(same app, Client mode)"]
    L2PRN["Local 80mm Printer<br/>+ Cash Drawer"]
    L2UI -- "Local Tauri IPC<br/>(receipt + drawer)" --> L2PRN
  end

  L2UI -- "LAN HTTP JSON<br/>(paired token, shared stock & orders)" --> HCORE
```

**Why this design is fast and reliable:**
- **Zero sync conflicts:** All orders, stock deductions, and edits commit atomically on the Host's SQLite database.
- **Local hardware per lane:** Each lane prints receipts and kicks its own cash drawer via its own local Tauri process (receiving the formatted ESC/POS bytes from the Host or building them locally).
- **Per-lane shifts:** `shifts` and `orders` gain a `lane_name` column (e.g. `Main Till`, `Lane 2`). Each lane runs its own opening float, cash drops, and Z-Report; Finance shows both per-lane and combined totals.
- **Shared license:** Matches the Hosila Suite spec — one `hosila-pos` key on the Host PC automatically covers connected LAN lanes.
- **Setup:** First-Run Wizard adds a choice at Step 1: **Standalone / Host Till** vs. **Connect as Checkout Lane (Client)** (enter Host IP, port `4782`, pairing code, and Lane Name).

---

## 3. Data Model Extensions (Backwards-Compatible Migrations)

All existing restaurant databases upgrade automatically without losing data:

1. **Generalize items & categories:**
   - Keep `type` (`drink` | `food` | `retail`) — existing Restaurant mode continues to show Drinks & Food seamlessly; Retail mode shows all `retail` (or all active) departments/categories.
   - Add columns to `menu_items`:
     - `sku TEXT NOT NULL DEFAULT ''`
     - `plu TEXT NOT NULL DEFAULT ''` (5-digit code for weighed items, e.g. `00104`, unique when non-empty)
     - `sold_by TEXT NOT NULL DEFAULT 'unit'` (`'unit'` | `'weight'`)
     - `default_unit_label` uses existing `unit` (`pcs`, `kg`, `pack`, `Bottle`, `Portion`)
2. **New `item_barcodes` table (supports multiple barcodes & pack sizes per product):**
   - `id`, `menu_item_id REFERENCES menu_items(id) ON DELETE RESTRICT`, `barcode TEXT NOT NULL UNIQUE`, `pack_qty REAL NOT NULL DEFAULT 1`, `pack_price INTEGER` (optional override price for e.g. 6-pack or carton; if `NULL`, uses `menu_item.price * pack_qty`), `label TEXT` (e.g. `"Single"`, `"6-Pack"`, `"Carton of 24"`).
   - Indexed on `barcode` for `< 1 ms` lookup.
3. **Per-lane tracking:**
   - Add `lane_name TEXT NOT NULL DEFAULT 'Main Till'` to `shifts` and `orders`.
   - `orders.waiter_id` becomes nullable (`INTEGER REFERENCES staff(id)`) so Retail mode doesn't require a waiter (Restaurant mode still enforces Waiter selection).
   - `orders.kind` allows `'quick' | 'tab' | 'hold'` (`hold` = parked retail basket).
4. **Label printer settings:**
   - `business_mode` (`restaurant` | `retail` | `hybrid`)
   - `network_mode` (`host` | `client`), `lan_server_enabled` (`0`/`1`), `lan_port` (`4782`), `lan_pairing_code`, `host_url`, `lane_name`
   - `label_printer_mode` (`tspl` | `zpl` | `escpos_80mm` | `none`), `label_printer_name`, `label_width_mm` (`50`), `label_height_mm` (`30`)

---

## 4. Barcode Scanner & Weighed Label Printing

### 4.1 Global HID Scanner Hook (`useBarcodeScanner.ts`)
- Works with any standard USB or Bluetooth 1D/2D barcode scanner (keyboard wedge mode, Enter suffix — zero drivers).
- Detects rapid keystroke bursts (`< 45 ms` between characters, ≥ 6 chars ending in `Enter`) even when no input box is focused.
- Plays crisp Web Audio feedback: short clean chime on valid scan, low double-beep on unknown barcode or out-of-stock.
- On the **Checkout screen**:
  - Lookup order:
    1. **Weighed prefix `29` EAN-13** (`29` + 5-digit PLU + 5-digit grams + check digit): finds item by `plu`, sets `qty = grams / 1000.0`, computes `round(price_per_kg * qty)`, adds as its own weighed line!
    2. **Receipt barcode** (`POS-XXXX` Code 128): offers instant **Open Bill / Return**!
    3. **Standard barcode** (`item_barcodes.barcode`): adds `pack_qty` (with `pack_price` if set) to the cart!
    4. **Unknown barcode:** error beep + toast with a 1-tap **"Add Product"** button (if staff has `menu_edit` permission) that pre-fills the barcode!
- On the **Inventory screen**:
  - **Barcode already exists:** immediately opens that product's **Detail & Quick Restock** sheet (ready to restock units/packs, update cost/price, or print labels)!
  - **Barcode does not exist:** immediately opens the **Add New Product** sheet with the scanned barcode pre-filled so staff only enters name, category, price, cost, and opening stock!

### 4.2 Weighing & Printing Barcodes In-App
- **For weighed items** (`sold_by = 'weight'`, e.g. Beef @ ₦4,500/kg, Tomatoes @ ₦2,400/kg):
  - App auto-assigns a 5-digit PLU (`00001`, `00002`, ...) when created.
  - Staff opens **"Weigh & Print Label"** (accessible directly from Inventory or a quick navbar/checkout button), picks or searches the weighed item, types the scale weight (e.g. `1.35` kg), previews the exact price (`NGN 6,075`), chooses copies (default 1), and clicks **Print Label**.
  - App encodes `29` + `PLU(5)` + `grams(5)` + `EAN13_check_digit(1)` (13 digits total — readable by every 1D scanner!) and prints a sticker showing:
    - Store Name
    - Product Name
    - `1.350 kg · NGN 6,075` (rate `4,500/kg`)
    - Scannable **EAN-13 barcode**
- **For unbarcoded regular items** (bakery bread, store-packed staples):
  - Click **"Generate & Print Barcode"** on any product → auto-generates an internal EAN-13 (`20` + 10-digit ID + check digit), saves it to `item_barcodes`, and prints `N` shelf/product sticker labels!
- **Printer Protocols (pure Rust via existing `winspool.drv` RAW spooling):**
  - **TSPL** (Xprinter XP-365B / 370B / 420B, Gprinter, TSC — most common affordable label printers)
  - **ZPL** (Zebra label printers)
  - **80 mm ESC/POS fallback** (prints a tear-off barcode slip on the regular receipt printer if no dedicated label printer is attached)
- **Receipt barcode for returns:** Adds a **Code 128** barcode (`GS k 73`) of the order number at the bottom of every settled receipt so cashiers can scan a receipt to process returns.

---

## 5. Retail / Supermarket Checkout UI

When **Business Mode = Retail / Supermarket**:
- **Navbar:** `[Business Name]  Checkout · Held · History · Inventory · Finance · Settings   [Lane 1] [Shift ●] [Avatar] [🔒]` (no Tabs, no Waiter dropdown, no Dockets).
- **Checkout Screen (clean Apple white / hairline / solid green):**
  - **Top bar:** Always-ready **Scan or search barcode / product name** bar + **Qty ×** multiplier (type `5*` then scan to add 5 at once) + **Weigh & Label** button + **Price Check** toggle.
  - **Main left (~65%):** Full-height hairline **Cart Table** (`# | Item | Qty stepper | Unit Price | Line Total`), with the last scanned line highlighted by the 3 px solid green left bar. Typing in the search box shows an instant dropdown list of matching products for unbarcoded items.
  - **Right (~35%):** Subtotal, VAT, large bold **Total**, **Pay (`F12`)** solid green 64 px button, plus compact secondary touch/F-key actions: **Hold Sale (`F8`)**, **Recall Held (`F9`)**, **Price Check (`F3`)**, **Return / Refund**, **Open Drawer**.
- **Hybrid Mode:** Shows a clean mode toggle or both Restaurant POS (with Waiter/Tabs/Dockets) and Barcode Scanning enabled on the same screen.
- **Inventory & Finance:**
  - In Retail mode, Inventory shows **All Products Stock** (not "Drinks Stock"), supports **pack barcodes** (single / pack / carton), **Weigh & Print Label**, and **Scan-to-Restock / Scan-to-Add**.
  - Finance Sales Report switches cleanly between **Departments / Categories** (or Drinks / Food in Restaurant mode), and Shifts show **Lane Name** with per-lane and all-lane filtering.

---

## 6. Build Phases

| Phase | Scope |
|---|---|
| **1. Schema, Barcodes & Business Mode** | Migrations (`item_barcodes`, `sku`, `plu`, `sold_by`, `lane_name`, nullable `waiter_id`, `'hold'` status), Business Mode setting, barcode lookup & EAN-13 generator/decoder, unit tests |
| **2. Label Printing Engine** | Rust TSPL, ZPL, and 80 mm ESC/POS barcode label builders + Code 128 receipt barcode (`GS k`), Label Printer settings & test print, Weigh & Print Label sheet |
| **3. Retail Checkout & Inventory Scanning** | `useBarcodeScanner` HID hook + audio chimes, Scan-first Retail Checkout screen (Qty×, Price Check, Hold/Recall, Return by receipt scan, F-keys), Inventory Scan-to-Restock / Scan-to-Add, virtualized list for large catalogues |
| **4. Multi-Lane Host + Client LAN** | Embedded Rust HTTP server (`axum`) on Host PC with pairing token, `api.ts` dual transport (local IPC vs LAN HTTP) + local lane receipt printing & drawer kick, per-lane Shifts & Z-Reports, Client setup wizard |
| **5. End-to-End Verification** | Rust integration tests (barcodes, weighed EAN-13, pack stock deduction, hold/recall, LAN API auth & concurrency), TypeScript check, dev mode walkthrough |

---

## 7. Quick Check Before Starting

1. **Label printer model (if you already have one in mind):** TSPL (Xprinter / Gprinter) + ZPL (Zebra) + 80 mm fallback covers virtually every printer on the market. Default sticker size `50×30 mm` works for standard retail stickers — any preferred default size?
2. **Order of work:** Ready for me to build all 4 phases in dev mode (without packaging the release installer yet) as soon as you approve this plan?
