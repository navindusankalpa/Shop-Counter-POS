# Contributing to Shop Counter POS

Thank you for helping. Shop Counter POS handles real money in real shops, so correctness and data safety come before new features.

## Ways to help

- **Report a bug** through [Issues](https://github.com/navindusankalpa/Shop-Counter-POS/issues/new/choose).
- **Test with real hardware.** Reports on receipt printers, cash drawers and barcode scanners are especially useful. Include the make and model.
- **Suggest a feature** or ask a question in [Discussions](https://github.com/navindusankalpa/Shop-Counter-POS/discussions).
- **Improve the code or the README** with a pull request.

## Before you open a pull request

1. Open an issue or a discussion first for anything larger than a small fix, so we can agree on the approach.
2. Keep each pull request to one change.
3. Add or update tests for anything that touches money, VAT, stock, permissions, receipts or the database.
4. Run the checks below and make sure they all pass.

## Set up

Requirements: Windows 10 or 11 (64-bit) and Node.js 24 with npm.

```
npm install
npm run dev
```

## Checks

```
npm run typecheck
npm run lint
npm test
npm run test:e2e
```

## Ground rules

- **Money is stored in whole cents.** Never use floating-point numbers for amounts.
- **Never edit a released database migration.** Add a new file in `migrations/` instead.
- **Never weaken or delete a test** to make it pass.
- **No real customer data, passwords or keys** in the repository, issues or screenshots.
- **Ask before adding a dependency**, and pin its exact version.
- The renderer has no access to Node.js. Database work stays in the main process, and every IPC channel validates its input and checks permissions.

## Reporting a security problem

Please do not post security problems in public issues. Use GitHub's **Report a vulnerability** button on the repository's Security tab instead.

## Licence

By contributing, you agree that your contribution is released under the [MIT licence](LICENSE).
