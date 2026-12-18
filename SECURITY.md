# Security policy

Shop Counter POS handles sales, cash and staff accounts, so security problems are taken seriously. Thank you for helping keep shops that use it safe.

## Supported versions

Security fixes are made for the **latest release** only. Please update to the newest version before reporting a problem, and check whether it still happens.

## Reporting a problem

**Please do not report security problems in public issues or discussions.**

Report them privately instead:

1. Open the repository's **Security** tab.
2. Click **Report a vulnerability**.
3. Describe the problem, the steps to reproduce it, the app version (shown on the **About** page) and your Windows version.

Only the maintainer can see your report. We aim to reply within a week, and will keep you updated while a fix is prepared. If you would like to be credited in the release notes, say so in your report.

Please do not include real customer data, passwords, backup passphrases or recovery codes in a report.

## What counts as a security problem

For example:

- A user can do something their role or permissions should not allow, such as see cost prices, give discounts above their limit, cancel bills or change settings
- Sign-in, PIN lock or the Owner password can be bypassed
- Sales, stock or cash records can be changed without it showing in the Activity log
- Backups can be opened without the backup passphrase
- The app sends data anywhere without the user's choice
- A crafted file (CSV import, backup file) can harm the app or the PC

## Known limits

These are known and are not treated as vulnerabilities:

- Staff roles control use of the app. They cannot protect data from someone who has full control of the Windows account the app runs under.
- The live database is protected by the Windows account, not encrypted. Backups are encrypted.
- The installer is not code-signed yet, so Windows shows an unknown-publisher warning.

## How updates reach shops

Fixes are published as a new release. Installed copies find it automatically and install it at day close. A release can also be marked as a required security update, which installs even if the Owner skipped earlier updates.
