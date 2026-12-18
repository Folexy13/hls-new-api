# HLS Dashboard and Voucher System

This summary describes the current source code, not a verification of the live deployment. The workspace has two repositories: `api/` for the Node.js/TypeScript backend and `fe/` for the React/Vite frontend.

## Implemented

### Growth Dashboard

- Responsive desktop and mobile dashboard with real backend reporting.
- Benfek and principal totals, registration growth and activation statistics.
- Product counts, paid orders, gross sales and voucher metrics.
- Date filters, previous-period comparison and registration charts.
- Manual social follower snapshots with validation and duplicate protection.
- CSV report export.
- Voucher submission review, approval and rejection.
- Backend authorization checks against the account's current admin role.

Access remains **admin-only**. Stakeholders receive exported reports; separate stakeholder accounts are not required.

### Benfek Vouchers

- Approved and pending balances loaded from the backend.
- Task listing and a single task bottom sheet, including pending, rejected, expired and full states.
- External platform opening, username entry and submission confirmation.
- Saved drafts, restoration after reopening, and keyboard-aware layout.
- Admin task creation/editing through the backend; the task-management UI is still missing.
- Fixed social-task reward of NGN 1,000 after admin approval.
- Duplicate protection, idempotent retries and concurrent capacity checks.
- In-app submission, approval and rejection notifications.

**Voucher spending is not implemented and remains locked.** Existing users have not automatically received registration rewards.

## Key Files

Paths are relative to the shared workspace root.

| File | Responsibility |
| --- | --- |
| [api/src/services/growth.service.ts](../src/services/growth.service.ts) | Dashboard reporting, social snapshots and CSV |
| [api/src/routes/growth.routes.ts](../src/routes/growth.routes.ts) | Dashboard request validation and admin authorization |
| [api/src/services/voucher.service.ts](../src/services/voucher.service.ts) | Task state, balances, approvals, locking and notices |
| [api/src/routes/voucher.routes.ts](../src/routes/voucher.routes.ts) | Voucher and admin task request handling |
| [api/src/controllers/benfek.controller.ts](../src/controllers/benfek.controller.ts) | Existing Benfek notifications, including voucher notices |
| [fe/src/pages/admin/GrowthPage.tsx](../../fe/src/pages/admin/GrowthPage.tsx) | Dashboard screens, controls and review queue |
| [fe/src/pages/admin/growth.css](../../fe/src/pages/admin/growth.css) | Dashboard styling |
| [fe/src/services/growthService.ts](../../fe/src/services/growthService.ts) | Dashboard and review client calls |
| [fe/src/pages/benfek/VoucherPage.tsx](../../fe/src/pages/benfek/VoucherPage.tsx) | Benfek balances and task list |
| [fe/src/components/benfek/VoucherTaskSheet.tsx](../../fe/src/components/benfek/VoucherTaskSheet.tsx) | Task sheet, saved drafts and submission |
| [fe/src/components/benfek/voucher-task-sheet.css](../../fe/src/components/benfek/voucher-task-sheet.css) | Sheet styling |
| [fe/src/services/voucherService.ts](../../fe/src/services/voucherService.ts) | Voucher client calls and currency formatting |

## Remaining Work

1. Build the admin task-management screens using the existing backend.
2. Implement the once-only NGN 2,000 unreferred-registration reward. Confirm whether existing accounts should qualify before any backfill.
3. Add voucher history and audited reversal/refund operations.
4. Implement qualifying pharmacy invitations, existing-account linking and genuine purchase recording. The principal Purchases page currently uses mock data.
5. Complete spending eligibility, medication-only redemption, remaining-payment confirmation and pharmacy settlement.
6. Implement the proposed registration-approval, manual-loading and pending-capacity settings; they are not currently configurable.
7. Add browser push or other approved voucher notification channels. Current voucher notices are in-app only.
8. Add pagination/filtering for task and review lists, which currently stop at 200 records. Connect redemption reporting when redemption exists.

## Tests

Backend coverage: `api/tests/growth.test.cjs`, `growth.integration.test.cjs`, `voucher.integration.test.cjs`, and `cors.test.cjs`.

Frontend coverage: `fe/tests/growth.browser.cjs` and `voucher.browser.cjs`.

Dashboard tests, implemented voucher-rule tests and browser checks passed during implementation. The full voucher acceptance set remains incomplete because registration and pharmacy/redemption features are unfinished.

Database integration tests are opt-in. Voucher fixtures require the dedicated disposable test database enforced by the test file; never weaken that guard or run fixtures against shared testing/production. Browser tests require Playwright and Chrome.

Backend typechecking and frontend builds passed. Standalone frontend typechecking still reports pre-existing errors in unrelated modules.
