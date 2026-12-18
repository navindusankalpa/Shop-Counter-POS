export const PERMISSION_KEYS = [
  'sales.create',
  'sales.discount',
  'sales.cancel',
  'returns.accept',
  'day.manage',
  'inventory.view',
  'products.edit',
  'stock.receive',
  'stock.adjust',
  'dashboard.view',
  'reports.view',
  'cost.view',
  'users.manage',
  'settings.printer',
  'backup.create',
] as const;

export type Permission = (typeof PERMISSION_KEYS)[number];

export const PERMISSION_LABELS: Readonly<Record<Permission, string>> = {
  'sales.create': 'Create sales',
  'sales.discount': 'Give discounts',
  'sales.cancel': 'Cancel sales',
  'returns.accept': 'Accept returns',
  'day.manage': 'Open and close the day',
  'inventory.view': 'View inventory',
  'products.edit': 'Add and edit products',
  'stock.receive': 'Receive stock',
  'stock.adjust': 'Adjust stock',
  'dashboard.view': 'View dashboard',
  'reports.view': 'View reports',
  'cost.view': 'View cost prices',
  'users.manage': 'Manage users',
  'settings.printer': 'Change printer settings',
  'backup.create': 'Create backups',
};
