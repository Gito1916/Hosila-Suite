---
product: "hosila-pos"
productLabel: "Hosila POS"
version: "1.1.0"
publishedAt: "2027-01-01"
channel: "stable"
fileName: "Hosila-POS-Setup.exe"
downloadUrl: "/api/download/hosila-pos"
summary: "Adds one-click Weekly Bar Stock Reconciliation with custom Monday–Sunday audit week selection and 2-sheet Excel export, plus smoother multi-lane onboarding and live version tracking."
highlights:
  - "One-click Weekly Bar Stock Reconciliation inside Finance → Stock Audit"
  - "Custom selectable audit weeks defaulting to the previous completed Monday–Sunday week"
  - "2-sheet Excel export (Bar Stock Reconciliation summary + Stock Movements audit ledger)"
  - "Direct Connect as Lane onboarding shortcut for secondary checkout tills"
breakingChanges: false
---

### Added
- **Weekly Bar Stock Reconciliation (`Finance → Stock Audit`):** Audit every stock-tracked drink (or all tracked stock) on one screen showing **Opening Stock**, **Restocked**, **Net Sold**, **Adjustments**, **Expected Closing**, **Actual Closing**, **Physical Count Variance** (Qty, Cost Value, and Retail Value), and **Settled Sales**.
- **Custom Selectable Audit Weeks:** Defaults automatically to the **previous completed Monday–Sunday week** so Tuesday or mid-week audits never slip off-cycle. Includes **`Prev Week`** / **`Next Week`** 7-day steppers, **`Last Week (Mon–Sun)`** and **`This Week`** presets, exact weekday labels, and custom From/To date pickers.
- **One-Click 2-Sheet Excel Export:** Export a complete auditor-ready `.xlsx` workbook containing both the **Bar Stock Reconciliation** sheet (with totals) and the full **Stock Movements** ledger for the exact audit window.

### Improved
- **Faster Secondary Lane Onboarding:** Secondary tills can now click **Connect as Lane** straight from the Activation screen without activating locally first, and Host PC onboarding displays the **Host PC Machine ID** with one-click copy.
- **Automatic Version Tracking:** Settings, LAN discovery, and website release downloads now stay synchronized automatically on every patch or feature update.
