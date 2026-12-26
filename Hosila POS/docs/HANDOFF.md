# Hosila POS — Project Handoff & Context

> **Origin Conversation:** [Original Build Session](conversation://6e2d7698-6011-4baa-89b3-b81d6ffd65bc)
> **Location:** Moved from `C:\Users\Public\Software\Hosila-POS` to `C:\Users\Administrator\Desktop\Hosila Suite\Hosila POS` on 2026-12-26.

## 1. Product Overview
**Hosila POS** is a standalone, offline-first Windows native POS desktop application built with **Tauri 2 + Rust + SQLite (WAL) + React 19 + TypeScript + Tailwind CSS v4**.

- **Single Product (`hosila-pos`):** Supports three Business Modes selectable in First-Run Setup and **Settings → Mode & Behaviour**:
  1. **Restaurant / Bar (`restaurant`):** Touch-optimized split-pane POS (Drinks | Food list + persistent cart, Waiter assignment, New Order / Add to Tab / Quick Sale), Open Tabs (round-by-round items, unsettled/settled receipts, Transfer, Merge, Split, Manager-PIN Void), History, Inventory & Menu, Finance (Sales Report + Analysis + Shifts/X/Z), and Settings.
  2. **Retail / Supermarket (`retail`):** Scan-first Checkout (`RetailCheckoutPage.tsx`) with global USB/Bluetooth HID barcode scanning (`useBarcodeScanner.ts`), multi-pack barcodes, weighed EAN-13 prefix-29 stickers (`29PPPPPWWWWWC`), in-app TSPL/ZPL/80mm barcode label printing (`WeighLabelSheet.tsx`), Price Check (`F3`), Hold/Recall parked baskets (`F8`/`F9`), Pay (`F12`), Cash Drawer kick, Code 128 receipt return barcodes, and Inventory scan-to-restock / scan-to-add-product.
  3. **Hybrid (`hybrid`):** Enables both Retail Checkout and Restaurant POS/Tabs side by side.
- **Multi-Lane LAN (`lan_server.rs`):** Host PC owns SQLite (`%APPDATA%\com.hosila.pos\hosila_pos.db`), holds the `hosila-pos` offline license, and runs an embedded HTTP JSON server (`tiny_http`, port `4782`, paired via 6-digit code + per-lane PIN session token). Client Lane PCs connect over LAN/Wi-Fi and execute receipts, barcode labels, and cash drawer kicks locally on their own USB printers. Shifts and sales reports track `lane_name` independently.

## 2. Offline Licensing Engine
- Fully integrated with the official **Hosila Suite Offline Activation Key Engine** (`src-tauri/src/license.rs`, `src-tauri/src/commands/license.rs`, `src/app/ActivationGate.tsx`, Settings → License & Activation).
- **Product ID:** `hosila-pos`
- **Ed25519 Public Key:** `MCowBQYDK2VwAyEAR27XVAxZEFcOz9eSFkR+W6DdRW4FAZKRqjttw4EiXzM=`
- Compatible with both `Hosila Keygen` (desktop) and `hosila-keygen-mobile` in this `Hosila Suite` folder.
- Client Lanes inherit the Host PC's license automatically.

## 3. Strict Design System & Engineering Rules
- **Light Mode Only / Apple-Clean Hosila Palette:** Pure `#FFFFFF` canvas, `#1D1D1F` ink, `#6E6E73`/`#AEAEB2` secondary ink, 1px `#E5E5EA` hairlines, `#F5F5F7` fill, **solid `#6AD4B0`** accent with `#0B2E22` (`--on-accent`) ink, `#E05252` danger.
- **Zero** gradients, **zero** translucent green tints (`bg-accent/`), **zero** card grids, **zero** sidebars (56px top navbar only), **48px+** touch targets, **64px** primary CTA.
- **Tailwind v4 Rule:** Keep `.pos-input` and `.pos-input-compact` inside `@layer components` in `src/styles/index.css` so utility classes like `pl-11` never get overridden.
- **Minimal Dependencies:** Do not add `motion`, chart libs, UI kits, or routers to `package.json`.
- **Zero PMS Leakage:** Standalone Hosila POS must never contain `room_charge`, `in_house`, `folio`, `kds`, `breakfast`, or `hotel_id`.
- **Release Installer Policy:** **Do NOT run `npm run tauri build` / repackage the Windows installer until the user explicitly asks.**

## 4. Local Toolchain Paths (Windows PowerShell)
Prepend before running `npm`, `npx`, or `cargo`:
```powershell
$env:Path = "$env:USERPROFILE\.cargo\bin;C:\Users\Public\Software\.tools\node;$env:Path"
```
- **Run Dev Mode:** `npm run tauri dev`
- **TypeScript Check:** `npx tsc --noEmit`
- **Frontend Bundle Check:** `npx vite build`
- **Rust Test Suite:** `Set-Location src-tauri; cargo test --lib --jobs 1` (use `--jobs 1` to avoid RAM/CPU contention on this machine)

## 5. Current Verified Status (as of 2026-12-26)
- **Rust Tests (`cargo test --lib --jobs 1`):** 15/15 passing (0 warnings, 0 errors).
- **TypeScript (`npx tsc --noEmit`):** 0 errors.
- **Vite Build (`npx vite build`):** Passing (`121.66 kB` gzipped JS).
- **Pending User Action:** Dev mode testing of the new Retail / Barcode / Weigh-Label / Multi-Lane features, followed by release installer rebuild when the user gives the go-ahead.

## 6. Included Specification Docs
- `docs/hosila_pos_plan.md` — Original standalone Hosila POS specification & design system.
- `docs/hosila_pos_retail_plan.md` — Approved Supermarket / Retail, Barcode Scanning, Weighed Labels, and Multi-Lane LAN specification.
- `docs/hosila_pos_review.md` — Code review audit & resolved findings log.
