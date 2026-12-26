# Hosila POS: Build Review

The code in `C:\Users\Public\Software\Hosila-POS` was reviewed against [hosila_pos_plan.md](file:///C:/Users/Administrator/.gemini/antigravity/brain/6e2d7698-6011-4baa-89b3-b81d6ffd65bc/hosila_pos_plan.md).

## Verdict

**Not ready for a live venue yet, but close.**
- The architecture, order flow, printing and design match the plan well.
- The build already met these targets:
  - Installer size: 1.97 MB
  - JavaScript size: 106 KB gzipped
  - No room, KDS or gradient code anywhere
  - The 4 automated tests pass
- **6 issues should be fixed before real use.** They can delete user files, cause data loss, distort the money figures, or make PIN security weak.

---

## High priority: fix before going live

| # | Issue | Where | Why it matters | Fix |
|---|---|---|---|---|
| H1 | **Backup rotation deletes every `.db` file in the backup folder**, not just Hosila backups | [backup.rs#L55-L72](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/backup.rs#L55-L72) | If the owner points the backup folder at a USB root or a shared folder, other apps' `.db` files get deleted | Only touch files whose names start with `hosila_pos_` |
| H2 | **Deleting a menu item also deletes its whole stock-movement history** (`ON DELETE CASCADE`) | [schema.sql#L149](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/db/schema.sql#L149), [menu.rs#L260](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/menu.rs#L260) | Inventory consumed, margin figures and the audit trail are silently rewritten after the fact | Archive items instead of deleting them (an `archived` flag, hidden in the UI). Make the database refuse deletes of items that have movements or orders |
| H3 | **The backend trusts the payment amounts the screen sends.** It only checks `paid ≥ total` | [orders.rs#L321](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/orders.rs#L321), [tabs.rs#L558](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/tabs.rs#L558) | An overpayment on card or transfer is recorded as revenue, which inflates sales-by-method and the Z-report | Require the amounts to add up exactly to the total. Only cash may have `tendered > amount`, and the difference is the change |
| H4 | **No limit on wrong PIN attempts.** A 4-digit PIN can be guessed in minutes. `check_approver_pin` also works without anyone signed in | [auth.rs#L431](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/auth.rs#L431), [auth.rs#L496](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/auth.rs#L496) | A waiter could find the manager PIN and approve their own voids and discounts | Lock out for 30 s after 5 wrong attempts, then increase the wait. Require a signed-in user for `check_approver_pin`. Log failed approvals |
| H5 | **Two staff members can have the same PIN**, and signing in with "Any Staff" picks whichever matches first | [settings.rs#L52](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/settings.rs#L52) | Sales get credited to the wrong cashier and accountability is lost | When saving, check the new PIN against every active hash and reject duplicates |
| H6 | **The last Owner can be deactivated or demoted** | [settings.rs#L52](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/settings.rs#L52) | Nobody can reach Settings, restore a backup or approve anything | Block any change that would leave zero active Owners who can log in |

---

## Medium priority: money and reporting accuracy

| # | Issue | Where | Fix |
|---|---|---|---|
| M1 | **Z-reports are recalculated every time they are viewed.** A refund issued later changes a shift that is already closed, so a reprinted Z-report no longer matches the printed one | [shifts.rs#L42](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/shifts.rs#L42) | Save the Z-report figures as a snapshot when the shift closes, and show that snapshot for closed shifts |
| M2 | **A cash refund doesn't reduce the current shift's expected cash.** The drawer shows a shortage that isn't real | [tabs.rs#L1005](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/tabs.rs#L1005) | Record refunds as payouts against the open shift (or as negative payment rows with their own `shift_id`) |
| M3 | **The daily backup only runs when the app starts.** POS machines often run for days without restarting | [lib.rs#L40-L52](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/lib.rs#L40-L52) | Add a background check every hour that makes the daily backup if one hasn't been made today |
| M4 | **App-close and pre-restore backups count toward "keep last 14"**, so a few restarts push out the daily backups | [backup.rs#L55](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/backup.rs#L55) | Keep each backup type separately (for example 14 daily, 5 close, 5 manual) |
| M5 | **Drink margin compares mismatched figures.** Cost counts drinks on open tabs, revenue only counts settled bills, and revenue ignores discounts | [reports.rs#L285](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/reports.rs#L285) | Calculate cost from the drink lines of settled orders in the period, and use net revenue |
| M6 | **Split leaves an empty open tab** when every item is moved out | [tabs.rs#L753](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/tabs.rs#L753) | If the source tab has no active items left, close it (status `merged`/`void`) |
| M7 | **Merged source tabs show in History as `VOID` with a total of 0** | [tabs.rs#L719](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/tabs.rs#L719) | Add a `merged` status and leave it out of History |
| M8 | **`panic = "abort"` in release** plus many `lock().unwrap()` calls: any unexpected error closes the whole POS mid-service | [Cargo.toml#L39](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/Cargo.toml#L39) | Return errors instead of unwrapping in commands. Consider keeping `panic = "unwind"` |
| M9 | **With no printer set up, every order creates a failed print job and a toast that stays on screen** | [queue.rs](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/print/queue.rs) | Add a "No printer" mode, or group repeated failures into one toast |

---

## Low priority: polish and UX

- **First run blocks selling.** The wizard only creates the Owner, and the cart needs a Waiter, so a new install can't place an order until someone finds Settings → Staff. Add an "Add your waiters" step to the wizard, or offer to add one from the empty dropdown.
- **Waiter dropdown shows the Waiter role only.** Managers or cashiers who also serve tables can't be chosen. Should it include every active staff member, with waiters listed first? (Needs your decision.)
- **One cart line per item.** You can't have "1 Coke no ice" and "1 Coke with ice" as separate lines.
- **Exports land in a hidden app-data folder.** Only the path is shown in a toast. Use a Save-As dialog or an "Open folder" button.
- **The backend doesn't check the waiter's role.** [orders.rs#L136](file:///C:/Users/Public/Software/Hosila-POS/src-tauri/src/commands/orders.rs#L136) accepts any active staff member.
- **Plan items not yet done:**
  - Logo upload under Restaurant settings
  - A shift filter on the Sales Report (the backend supports it, but there's no control for it)
  - Licence key checking (it is only a text field for now)
- **Sent print jobs are never cleaned up.** The `print_jobs` table keeps growing; delete sent jobs older than 7 days.
- **Open-tab and History lists use one database query per row.** That is fine at current volumes; revisit past roughly 500 rows.

---

## Spec compliance (plan §11)

| Check | Status |
|---|---|
| No room / folio / KDS / WebSocket / breakfast code | ✅ |
| Drinks/Food switch never changes the cart | ✅ |
| Place Order is grey until items, waiter, mode and tab or table/name are all set | ✅ |
| One docket per placement, current round only, showing Waiter and Cashier | ✅ |
| Quick sale prints docket then a PAID receipt; Print Bill says UNSETTLED; reprint says PAID - REPRINT | ✅ |
| Drink stock is deducted when placed and returned on void or refund, with a movement row each time | ✅ (but see H2) |
| Payment methods are managed in Settings; cash type drives expected cash and the drawer kick | ✅ (but see H3, M2) |
| Audit log covers voids, refunds, discounts, price edits, stock changes and reprints | ✅ |
| A printer failure never blocks an order, and Retry works | ✅ |
| Design: white canvas, hairlines, solid green, no cards, touch targets ≥ 48 px | ✅ |
| Installer ≤ 15 MB, all money stored as whole kobo | ✅ (1.97 MB) |

---

## Test coverage gap

The 4 passing tests cover the tax maths, the docket and receipt byte layout, and a sales/shift query. However:
- The "integration" test inserts rows directly with SQL. It **never calls `place_order`, `add_round_to_tab`, `settle_tab`, `void_order_item` or `refund_settled_order`**, which hold the real business rules.
- Those commands take Tauri `State`, which makes them hard to test as written.

**Recommendation:** move each command's logic into a function that takes a database connection and the user (keep the Tauri commands as thin wrappers). Then add tests for:
- Quick sale
- Opening a tab, then adding a round
- Settling with split payment
- Voiding, and checking the stock comes back
- Refunding, and checking both stock and the shift report
- Rejecting an overpayment
- Insufficient stock
- Duplicate PINs

---

## Recommended fix order

1. H1, H2: protect user files and stock history
2. H3, H5, H6: payment integrity, unique PINs, keep at least one Owner
3. H4: PIN lockout
4. M1, M2: snapshot Z-reports and handle cash refunds
5. Refactor the commands so they can be tested, and add the tests above
6. M3–M9, then the low-priority items
