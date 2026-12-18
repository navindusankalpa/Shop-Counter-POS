import { useCallback, useEffect, useState, type ChangeEvent, type FormEvent } from 'react';
import type { AuthUser } from '../shared/auth';
import {
  shortenReceiptName,
  type Category,
  type CreateProductInput,
  type ProductImportPreview,
  type ProductListResult,
  type ProductSummary,
  type Supplier,
  type Unit,
  type UpdateProductInput,
} from '../shared/inventory';
import type { Permission } from '../shared/permissions';
import { ProductPicker } from './ProductPicker';
import {
  formatCents,
  formatQuantity,
  lineTotalCents,
  parseQuantity,
  parseRupeesToCents,
  parseSignedQuantity,
} from '../shared/money';

const CSV_HEADER =
  'name,receipt_name,barcode,category,unit,cost,price,vat,low_stock_level,active';
const CSV_EXAMPLE =
  'Basmati Rice 1kg,,4791001234567,Groceries,kg,1000.00,1250.00,taxable,2,yes';

function centsToInput(cents: number): string {
  const whole = Math.floor(cents / 100);
  const fraction = cents % 100;
  return `${whole}.${String(fraction).padStart(2, '0')}`;
}

function actorCan(actor: AuthUser, permission: Permission): boolean {
  return actor.role === 'owner' || actor.permissions.includes(permission);
}

function InventoryError({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-error" role="alert">
      <span className="material-symbols-outlined" aria-hidden="true">
        error
      </span>
      <span>{message}</span>
    </div>
  );
}

function InventorySuccess({ message }: { readonly message: string }): React.JSX.Element {
  return (
    <div className="alert alert-success" role="status">
      <span className="material-symbols-outlined" aria-hidden="true">
        check_circle
      </span>
      <span>{message}</span>
    </div>
  );
}

type DialogState =
  | { readonly kind: 'product'; readonly target?: ProductSummary }
  | { readonly kind: 'receive' }
  | { readonly kind: 'adjust'; readonly target?: ProductSummary }
  | { readonly kind: 'import' }
  | null;

export function InventoryPage({ actor }: { readonly actor: AuthUser }): React.JSX.Element {
  const canEditProducts = actorCan(actor, 'products.edit');
  const canReceiveStock = actorCan(actor, 'stock.receive');
  const canAdjustStock = actorCan(actor, 'stock.adjust');
  const canViewCost = actorCan(actor, 'cost.view');

  const [search, setSearch] = useState('');
  const [includeInactive, setIncludeInactive] = useState(true);
  const [result, setResult] = useState<ProductListResult | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [dialog, setDialog] = useState<DialogState>(null);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const response = await window.pos.inventoryListProducts({ search, includeInactive });
      if (response.ok) {
        setResult(response.data);
      } else {
        setLoadError(response.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, [search, includeInactive]);

  useEffect(() => {
    void load();
  }, [load]);

  function openDialog(next: DialogState): void {
    setActionError(null);
    setSuccess(null);
    setDialog(next);
  }

  async function handleSaved(message: string): Promise<void> {
    setDialog(null);
    setActionError(null);
    setSuccess(message);
    await load();
  }

  const items = result?.items ?? [];

  return (
    <div className="page">
      <div className="page-header">
        <div>
          <h1>Inventory</h1>
          <p>
            Products, prices and stock on hand. Stock is the sum of every receipt, sale and
            adjustment, so it always matches the movement history.
          </p>
        </div>
        <div className="form-actions">
          {canEditProducts && (
            <button
              type="button"
              className="btn btn-primary"
              onClick={() => openDialog({ kind: 'product' })}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                add
              </span>
              Add product
            </button>
          )}
          {canReceiveStock && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openDialog({ kind: 'receive' })}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                local_shipping
              </span>
              Receive stock
            </button>
          )}
          {canAdjustStock && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openDialog({ kind: 'adjust' })}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                tune
              </span>
              Adjust stock
            </button>
          )}
          {canEditProducts && (
            <button
              type="button"
              className="btn btn-secondary"
              onClick={() => openDialog({ kind: 'import' })}
            >
              <span className="material-symbols-outlined" aria-hidden="true">
                upload_file
              </span>
              Import CSV
            </button>
          )}
        </div>
      </div>

      {actionError !== null && <InventoryError message={actionError} />}
      {success !== null && <InventorySuccess message={success} />}

      <div className="card inventory-toolbar">
        <div className="field">
          <label htmlFor="inventory-search">Search products</label>
          <input
            id="inventory-search"
            className="input"
            type="search"
            placeholder="Name, receipt name, barcode or category"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
        </div>
        <label className="checkbox-row" htmlFor="inventory-include-inactive">
          <input
            id="inventory-include-inactive"
            type="checkbox"
            checked={includeInactive}
            onChange={(event) => setIncludeInactive(event.target.checked)}
          />
          <span>Show inactive products</span>
        </label>
        <button type="button" className="btn btn-secondary" onClick={() => void load()}>
          <span className="material-symbols-outlined" aria-hidden="true">
            refresh
          </span>
          Refresh
        </button>
      </div>

      {loadError !== null ? (
        <div className="card">
          <InventoryError message={loadError} />
          <div className="form-actions">
            <button type="button" className="btn btn-secondary" onClick={() => void load()}>
              Try again
            </button>
          </div>
        </div>
      ) : result === null ? (
        <div className="card">
          <p className="card-lead">Loading products…</p>
        </div>
      ) : items.length === 0 ? (
        <div className="card empty-state">
          <span className="material-symbols-outlined" aria-hidden="true">
            inventory_2
          </span>
          <h2 className="section-title">
            {search.trim() === '' ? 'No products yet' : 'No products match your search'}
          </h2>
          <p className="card-lead">
            {canEditProducts
              ? 'Use Add product to create one, or Import CSV to add many at once.'
              : 'Ask someone with permission to add or edit products.'}
          </p>
        </div>
      ) : (
        <>
          <p className="card-lead muted">
            Showing {items.length} of {result.total} product{result.total === 1 ? '' : 's'}.
          </p>
          <div className="table-wrap">
            <table className="data-table">
              <thead>
                <tr>
                  <th scope="col">Product</th>
                  <th scope="col">Barcode</th>
                  <th scope="col">Category</th>
                  <th scope="col">Stock</th>
                  <th scope="col">Price</th>
                  {canViewCost && <th scope="col">Cost</th>}
                  <th scope="col">VAT</th>
                  <th scope="col">Status</th>
                  {(canEditProducts || canAdjustStock) && <th scope="col">Actions</th>}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const lowStock =
                    item.lowStockLevelThousandths > 0 &&
                    item.stockThousandths <= item.lowStockLevelThousandths;
                  return (
                    <tr key={item.id}>
                      <td>
                        {item.name}
                        <span className="cell-sub">Receipt: {item.receiptName}</span>
                      </td>
                      <td>{item.barcode === '' ? '—' : item.barcode}</td>
                      <td>{item.categoryName}</td>
                      <td>
                        {formatQuantity(item.stockThousandths)} {item.unit}
                        {lowStock && (
                          <>
                            {' '}
                            <span className="status-badge badge-warning">Low stock</span>
                          </>
                        )}
                      </td>
                      <td>{formatCents(item.priceCents)}</td>
                      {canViewCost && (
                        <td>{item.costCents === null ? '—' : formatCents(item.costCents)}</td>
                      )}
                      <td>{item.vatExempt ? 'Exempt' : 'Taxable'}</td>
                      <td>
                        <span
                          className={
                            item.active
                              ? 'status-badge status-badge-active'
                              : 'status-badge status-badge-disabled'
                          }
                        >
                          {item.active ? 'Active' : 'Inactive'}
                        </span>
                      </td>
                      {(canEditProducts || canAdjustStock) && (
                        <td className="row-actions">
                          {canEditProducts && (
                            <button
                              type="button"
                              className="btn-inline"
                              aria-label={`Edit ${item.name}`}
                              onClick={() => openDialog({ kind: 'product', target: item })}
                            >
                              Edit
                            </button>
                          )}
                          {canAdjustStock && (
                            <button
                              type="button"
                              className="btn-inline"
                              aria-label={`Adjust stock for ${item.name}`}
                              onClick={() => openDialog({ kind: 'adjust', target: item })}
                            >
                              Adjust
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}

      {dialog?.kind === 'product' && (
        <ProductDialog
          actor={actor}
          {...(dialog.target ? { target: dialog.target } : {})}
          onClose={() => setDialog(null)}
          onSaved={handleSaved}
        />
      )}
      {dialog?.kind === 'receive' && (
        <ReceiveStockDialog onClose={() => setDialog(null)} onSaved={handleSaved} />
      )}
      {dialog?.kind === 'adjust' && (
        <AdjustStockDialog
          {...(dialog.target ? { target: dialog.target } : {})}
          onClose={() => setDialog(null)}
          onSaved={handleSaved}
        />
      )}
      {dialog?.kind === 'import' && (
        <ImportDialog onClose={() => setDialog(null)} onSaved={handleSaved} />
      )}
    </div>
  );
}

interface ProductDialogProps {
  readonly actor: AuthUser;
  readonly target?: ProductSummary;
  readonly onClose: () => void;
  readonly onSaved: (message: string) => void | Promise<void>;
}

function ProductDialog({ actor, target, onClose, onSaved }: ProductDialogProps): React.JSX.Element {
  const editing = target !== undefined;
  const canViewCost = actorCan(actor, 'cost.view');

  const [categories, setCategories] = useState<Category[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [name, setName] = useState(target?.name ?? '');
  const [receiptName, setReceiptName] = useState(target?.receiptName ?? '');
  const [barcode, setBarcode] = useState(target?.barcode ?? '');
  const [categoryId, setCategoryId] = useState(target ? String(target.categoryId) : '');
  const [unit, setUnit] = useState(target?.unit ?? 'pcs');
  const [weighed, setWeighed] = useState(target?.weighed ?? false);
  const [cost, setCost] = useState(
    target?.costCents != null ? centsToInput(target.costCents) : '',
  );
  const [price, setPrice] = useState(target ? centsToInput(target.priceCents) : '');
  const [vatExempt, setVatExempt] = useState(target?.vatExempt ?? false);
  const [lowStock, setLowStock] = useState(
    target ? formatQuantity(target.lowStockLevelThousandths) : '',
  );
  const [active, setActive] = useState(target?.active ?? true);
  const [openingStock, setOpeningStock] = useState('');
  const [generateBarcode, setGenerateBarcode] = useState(false);
  const [units, setUnits] = useState<Unit[] | null>(null);
  const [showNewUnit, setShowNewUnit] = useState(false);
  const [newUnitName, setNewUnitName] = useState('');
  const [unitError, setUnitError] = useState<string | null>(null);
  const [addingUnit, setAddingUnit] = useState(false);
  const [showNewCategory, setShowNewCategory] = useState(false);
  const [newCategoryName, setNewCategoryName] = useState('');
  const [categoryError, setCategoryError] = useState<string | null>(null);
  const [addingCategory, setAddingCategory] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const loadCategories = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const response = await window.pos.inventoryListCategories();
      if (response.ok) {
        setCategories(response.data);
      } else {
        setLoadError(response.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void loadCategories();
  }, [loadCategories]);

  const loadUnits = useCallback(async (): Promise<void> => {
    try {
      const response = await window.pos.inventoryListUnits();
      if (response.ok) {
        setUnits(response.data);
      } else {
        setLoadError(response.error.message);
      }
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void loadUnits();
  }, [loadUnits]);

  async function addUnit(): Promise<void> {
    setUnitError(null);
    const trimmed = newUnitName.trim();
    if (trimmed === '') {
      setUnitError('Enter a unit name, for example box.');
      return;
    }
    setAddingUnit(true);
    try {
      const response = await window.pos.inventoryAddUnit({ name: trimmed });
      if (!response.ok) {
        setUnitError(response.error.message);
        return;
      }
      const created = response.data;
      setUnits((current) => [...(current ?? []), created]);
      setUnit(created.name);
      setNewUnitName('');
      setShowNewUnit(false);
    } catch {
      setUnitError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setAddingUnit(false);
    }
  }

  async function addCategory(): Promise<void> {
    setCategoryError(null);
    const trimmed = newCategoryName.trim();
    if (trimmed === '') {
      setCategoryError('Enter a category name.');
      return;
    }
    setAddingCategory(true);
    try {
      const response = await window.pos.inventoryCreateCategory({ name: trimmed });
      if (!response.ok) {
        setCategoryError(response.error.message);
        return;
      }
      const created = response.data;
      setCategories((current) => {
        const next = [...(current ?? []), created];
        next.sort((left, right) => left.name.localeCompare(right.name));
        return next;
      });
      setCategoryId(String(created.id));
      setNewCategoryName('');
      setShowNewCategory(false);
    } catch {
      setCategoryError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setAddingCategory(false);
    }
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);

    const trimmedName = name.trim();
    if (trimmedName === '') {
      setError('Product name is required.');
      return;
    }
    const parsedCategory = Number(categoryId);
    if (categoryId === '' || !Number.isInteger(parsedCategory) || parsedCategory <= 0) {
      setError('Choose a category.');
      return;
    }
    const trimmedUnit = unit.trim();
    if (trimmedUnit === '') {
      setError('Unit is required.');
      return;
    }
    const priceCents = parseRupeesToCents(price);
    if (priceCents === null) {
      setError('Enter a valid price in rupees, for example 1250.00.');
      return;
    }
    let costCents = 0;
    if (canViewCost) {
      if (cost.trim() === '') {
        costCents = 0;
      } else {
        const parsedCost = parseRupeesToCents(cost);
        if (parsedCost === null) {
          setError('Enter a valid cost in rupees, for example 1000.00.');
          return;
        }
        costCents = parsedCost;
      }
    }
    let lowStockLevelThousandths = 0;
    if (lowStock.trim() !== '') {
      const parsedLowStock = parseQuantity(lowStock, weighed);
      if (parsedLowStock === null) {
        setError(
          weighed
            ? 'Enter a low-stock level with up to 3 decimals.'
            : 'Enter a whole low-stock level for items sold by unit.',
        );
        return;
      }
      lowStockLevelThousandths = parsedLowStock;
    }
    let openingStockThousandths = 0;
    if (openingStock.trim() !== '') {
      const parsedOpening = parseQuantity(openingStock, weighed);
      if (parsedOpening === null) {
        setError(
          weighed
            ? 'Enter an opening stock with up to 3 decimals.'
            : 'Enter a whole opening stock for items sold by unit.',
        );
        return;
      }
      openingStockThousandths = parsedOpening;
    }
    const trimmedBarcode = barcode.trim();

    setSaving(true);
    try {
      if (target === undefined) {
        const input: CreateProductInput = {
          name: trimmedName,
          ...(receiptName.trim() === '' ? {} : { receiptName: receiptName.trim() }),
          barcode: trimmedBarcode,
          categoryId: parsedCategory,
          unit: trimmedUnit,
          weighed,
          priceCents,
          vatExempt,
          lowStockLevelThousandths,
          openingStockThousandths,
          active,
          generateBarcode: generateBarcode && trimmedBarcode === '',
          ...(canViewCost ? { costCents } : {}),
        };
        const response = await window.pos.inventoryCreateProduct(input);
        if (!response.ok) {
          setError(response.error.message);
          return;
        }
        await onSaved('Product added.');
      } else {
        const input: UpdateProductInput = {
          productId: target.id,
          name: trimmedName,
          receiptName:
            receiptName.trim() === '' ? shortenReceiptName(trimmedName) : receiptName.trim(),
          barcode: trimmedBarcode,
          categoryId: parsedCategory,
          unit: trimmedUnit,
          weighed,
          priceCents,
          vatExempt,
          lowStockLevelThousandths,
          active,
          ...(canViewCost ? { costCents } : {}),
          ...(generateBarcode && trimmedBarcode === '' ? { generateBarcode: true } : {}),
        };
        const response = await window.pos.inventoryUpdateProduct(input);
        if (!response.ok) {
          setError(response.error.message);
          return;
        }
        await onSaved('Product updated.');
      }
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="product-dialog-title"
      >
        <div className="modal-header">
          <h2 className="section-title" id="product-dialog-title">
            {editing ? 'Edit product' : 'Add product'}
          </h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            onClick={onClose}
            disabled={saving}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {error !== null && <InventoryError message={error} />}
        {loadError !== null && <InventoryError message={loadError} />}

        <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
          <div className="form-grid-two">
            <div className="field field-span">
              <label htmlFor="product-name">Product name</label>
              <input
                id="product-name"
                className="input"
                autoComplete="off"
                value={name}
                onChange={(event) => setName(event.target.value)}
              />
            </div>
            <div className="field">
              <label htmlFor="product-receipt-name">Receipt name</label>
              <input
                id="product-receipt-name"
                className="input"
                autoComplete="off"
                maxLength={32}
                value={receiptName}
                onChange={(event) => setReceiptName(event.target.value)}
              />
              <span className="hint">Up to 32 characters. Defaults to the shortened name.</span>
            </div>
            <div className="field">
              <label htmlFor="product-barcode">Barcode</label>
              <input
                id="product-barcode"
                className="input"
                autoComplete="off"
                spellCheck={false}
                value={barcode}
                onChange={(event) => setBarcode(event.target.value)}
              />
              <span className="hint">
                4 to 64 letters, numbers, dots, dashes or underscores. Cannot look like a receipt
                code.
              </span>
              {barcode.trim() === '' && (
                <label className="checkbox-row" htmlFor="product-generate-barcode">
                  <input
                    id="product-generate-barcode"
                    type="checkbox"
                    checked={generateBarcode}
                    onChange={(event) => setGenerateBarcode(event.target.checked)}
                  />
                  <span>Generate barcode</span>
                </label>
              )}
            </div>

            <div className="field">
              <label htmlFor="product-category">Category</label>
              <select
                id="product-category"
                className="input"
                value={categoryId}
                onChange={(event) => setCategoryId(event.target.value)}
              >
                <option value="">Choose a category</option>
                {(categories ?? []).map((category) => (
                  <option key={category.id} value={String(category.id)}>
                    {category.name}
                  </option>
                ))}
              </select>
              {!showNewCategory ? (
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => {
                    setCategoryError(null);
                    setShowNewCategory(true);
                  }}
                >
                  New category
                </button>
              ) : (
                <div className="helper-row">
                  <div className="field">
                    <label htmlFor="new-category-name">New category name</label>
                    <input
                      id="new-category-name"
                      className="input"
                      autoComplete="off"
                      value={newCategoryName}
                      onChange={(event) => setNewCategoryName(event.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={addingCategory}
                    onClick={() => void addCategory()}
                  >
                    {addingCategory ? 'Adding…' : 'Add category'}
                  </button>
                </div>
              )}
              {categoryError !== null && <span className="hint">{categoryError}</span>}
            </div>
            <div className="field">
              <label htmlFor="product-unit">Unit</label>
              <select
                id="product-unit"
                className="input"
                value={unit}
                onChange={(event) => setUnit(event.target.value)}
              >
                {unit !== '' && !(units ?? []).some((item) => item.name === unit) && (
                  <option value={unit}>{unit}</option>
                )}
                {(units ?? []).map((item) => (
                  <option key={item.id} value={item.name}>
                    {item.name}
                  </option>
                ))}
              </select>
              {!showNewUnit ? (
                <button
                  type="button"
                  className="btn-link"
                  onClick={() => {
                    setUnitError(null);
                    setShowNewUnit(true);
                  }}
                >
                  Add new unit
                </button>
              ) : (
                <div className="helper-row">
                  <div className="field">
                    <label htmlFor="new-unit-name">New unit name</label>
                    <input
                      id="new-unit-name"
                      className="input"
                      autoComplete="off"
                      maxLength={20}
                      value={newUnitName}
                      onChange={(event) => setNewUnitName(event.target.value)}
                    />
                  </div>
                  <button
                    type="button"
                    className="btn btn-secondary"
                    disabled={addingUnit}
                    onClick={() => void addUnit()}
                  >
                    {addingUnit ? 'Adding…' : 'Add unit'}
                  </button>
                </div>
              )}
              {unitError !== null && <span className="hint">{unitError}</span>}
            </div>

            <div className="field">
              <label htmlFor="product-price">Price (Rs.)</label>
              <input
                id="product-price"
                className="input"
                inputMode="decimal"
                autoComplete="off"
                value={price}
                onChange={(event) => setPrice(event.target.value)}
              />
            </div>
            {canViewCost && (
              <div className="field">
                <label htmlFor="product-cost">Cost (Rs.)</label>
                <input
                  id="product-cost"
                  className="input"
                  inputMode="decimal"
                  autoComplete="off"
                  value={cost}
                  onChange={(event) => setCost(event.target.value)}
                />
                <span className="hint">Updated by the weighted average when stock is received.</span>
              </div>
            )}
            <div className="field">
              <label htmlFor="product-low-stock">Low-stock level</label>
              <input
                id="product-low-stock"
                className="input"
                inputMode="decimal"
                autoComplete="off"
                value={lowStock}
                onChange={(event) => setLowStock(event.target.value)}
              />
              <span className="hint">
                {weighed ? 'Up to 3 decimals.' : 'A whole number.'} Leave blank for no warning.
              </span>
              <label className="checkbox-row" htmlFor="product-weighed">
                <input
                  id="product-weighed"
                  type="checkbox"
                  checked={weighed}
                  onChange={(event) => setWeighed(event.target.checked)}
                />
                <span>Sold by weight (up to 3 decimals)</span>
              </label>
            </div>

            <div className="field field-span">
              <h3 className="section-title">Stock</h3>
              {target !== undefined ? (
                <p className="hint">
                  Current stock: {formatQuantity(target.stockThousandths)} {target.unit}. Change it
                  with Receive stock or Adjust stock.
                </p>
              ) : (
                <>
                  <label htmlFor="product-opening-stock">Opening stock</label>
                  <input
                    id="product-opening-stock"
                    className="input"
                    inputMode="decimal"
                    autoComplete="off"
                    value={openingStock}
                    onChange={(event) => setOpeningStock(event.target.value)}
                    placeholder="0"
                  />
                  <span className="hint">
                    Starts at 0 if left blank. You can increase it later with Receive stock.
                  </span>
                </>
              )}
            </div>

            <div className="field field-span">
              <label className="checkbox-row" htmlFor="product-vat-exempt">
                <input
                  id="product-vat-exempt"
                  type="checkbox"
                  checked={vatExempt}
                  onChange={(event) => setVatExempt(event.target.checked)}
                />
                <span>VAT exempt</span>
              </label>
              {editing && (
                <label className="checkbox-row" htmlFor="product-active">
                  <input
                    id="product-active"
                    type="checkbox"
                    checked={active}
                    onChange={(event) => setActive(event.target.checked)}
                  />
                  <span>Active (available for billing and receiving stock)</span>
                </label>
              )}
            </div>
          </div>

          <div className="form-actions">
            <button
              className="btn btn-secondary"
              type="button"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save product'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface StockDialogProps {
  readonly onClose: () => void;
  readonly onSaved: (message: string) => void | Promise<void>;
}

interface ReceiptLineDraft {
  readonly productId: number;
  readonly name: string;
  readonly quantityThousandths: number;
  readonly unitCostCents: number;
  readonly lineTotalCents: number;
}

function ReceiveStockDialog({ onClose, onSaved }: StockDialogProps): React.JSX.Element {
  const [suppliers, setSuppliers] = useState<Supplier[] | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [supplierId, setSupplierId] = useState('');
  const [reference, setReference] = useState('');
  const [note, setNote] = useState('');
  const [supplierName, setSupplierName] = useState('');
  const [supplierPhone, setSupplierPhone] = useState('');
  const [supplierError, setSupplierError] = useState<string | null>(null);
  const [addingSupplier, setAddingSupplier] = useState(false);
  const [selectedProduct, setSelectedProduct] = useState<ProductSummary | null>(null);
  const [quantity, setQuantity] = useState('');
  const [unitCost, setUnitCost] = useState('');
  const [lineError, setLineError] = useState<string | null>(null);
  const [lines, setLines] = useState<ReceiptLineDraft[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  const load = useCallback(async (): Promise<void> => {
    setLoadError(null);
    try {
      const suppliersResponse = await window.pos.inventoryListSuppliers();
      if (!suppliersResponse.ok) {
        setLoadError(suppliersResponse.error.message);
        return;
      }
      setSuppliers(suppliersResponse.data);
    } catch {
      setLoadError('The secure connection to the app is unavailable. Please try again.');
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function addSupplier(): Promise<void> {
    setSupplierError(null);
    const trimmed = supplierName.trim();
    if (trimmed === '') {
      setSupplierError('Enter a supplier name.');
      return;
    }
    setAddingSupplier(true);
    try {
      const response = await window.pos.inventoryCreateSupplier({
        name: trimmed,
        phone: supplierPhone.trim(),
      });
      if (!response.ok) {
        setSupplierError(response.error.message);
        return;
      }
      const created = response.data;
      setSuppliers((current) => [...(current ?? []), created].sort((a, b) => a.name.localeCompare(b.name)));
      setSupplierId(String(created.id));
      setSupplierName('');
      setSupplierPhone('');
    } catch {
      setSupplierError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setAddingSupplier(false);
    }
  }

  function addLine(): void {
    setLineError(null);
    const product = selectedProduct;
    if (!product) {
      setLineError('Choose a product.');
      return;
    }
    if (lines.some((line) => line.productId === product.id)) {
      setLineError('That product is already on this receipt.');
      return;
    }
    const quantityThousandths = parseQuantity(quantity, product.weighed);
    if (quantityThousandths === null || quantityThousandths <= 0) {
      setLineError(
        product.weighed
          ? `Enter a quantity above zero for ${product.name}, with up to 3 decimals.`
          : `Enter a whole quantity above zero for ${product.name}.`,
      );
      return;
    }
    const unitCostCents = parseRupeesToCents(unitCost);
    if (unitCostCents === null) {
      setLineError('Enter a valid unit cost in rupees, for example 1000.00.');
      return;
    }
    setLines((current) => [
      ...current,
      {
        productId: product.id,
        name: product.name,
        quantityThousandths,
        unitCostCents,
        lineTotalCents: lineTotalCents(unitCostCents, quantityThousandths),
      },
    ]);
    setSelectedProduct(null);
    setQuantity('');
    setUnitCost('');
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    if (lines.length === 0) {
      setError('Add at least one product to the receipt.');
      return;
    }
    setSaving(true);
    try {
      const response = await window.pos.inventoryReceiveStock({
        supplierId: supplierId === '' ? null : Number(supplierId),
        reference,
        note,
        lines: lines.map((line) => ({
          productId: line.productId,
          quantityThousandths: line.quantityThousandths,
          unitCostCents: line.unitCostCents,
        })),
      });
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      await onSaved(`Stock received for ${response.data.lines.length} product(s).`);
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSaving(false);
    }
  }


  return (
    <div className="modal-backdrop">
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="receive-dialog-title"
      >
        <div className="modal-header">
          <h2 className="section-title" id="receive-dialog-title">
            Receive stock
          </h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            onClick={onClose}
            disabled={saving}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {error !== null && <InventoryError message={error} />}
        {loadError !== null && <InventoryError message={loadError} />}

        <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
          <div className="form-grid-two">
            <div className="field">
              <label htmlFor="receive-supplier">Supplier</label>
              <select
                id="receive-supplier"
                className="input"
                value={supplierId}
                onChange={(event) => setSupplierId(event.target.value)}
              >
                <option value="">No supplier</option>
                {(suppliers ?? []).map((supplier) => (
                  <option key={supplier.id} value={String(supplier.id)}>
                    {supplier.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label htmlFor="receive-reference">Reference</label>
              <input
                id="receive-reference"
                className="input"
                autoComplete="off"
                maxLength={60}
                placeholder="Invoice or GRN number"
                value={reference}
                onChange={(event) => setReference(event.target.value)}
              />
            </div>
            <div className="field field-span">
              <div className="helper-row">
                <div className="field">
                  <label htmlFor="new-supplier-name">New supplier name</label>
                  <input
                    id="new-supplier-name"
                    className="input"
                    autoComplete="off"
                    value={supplierName}
                    onChange={(event) => setSupplierName(event.target.value)}
                  />
                </div>
                <div className="field">
                  <label htmlFor="new-supplier-phone">New supplier telephone</label>
                  <input
                    id="new-supplier-phone"
                    className="input"
                    autoComplete="off"
                    value={supplierPhone}
                    onChange={(event) => setSupplierPhone(event.target.value)}
                  />
                </div>
                <button
                  type="button"
                  className="btn btn-secondary"
                  disabled={addingSupplier}
                  onClick={() => void addSupplier()}
                >
                  {addingSupplier ? 'Adding…' : 'Add supplier'}
                </button>
              </div>
              {supplierError !== null && <span className="hint">{supplierError}</span>}
            </div>
            <div className="field field-span">
              <label htmlFor="receive-note">Note</label>
              <input
                id="receive-note"
                className="input"
                autoComplete="off"
                maxLength={300}
                value={note}
                onChange={(event) => setNote(event.target.value)}
              />
            </div>
          </div>

          <fieldset className="form-stack">
            <legend>Products on this receipt</legend>
            {lineError !== null && <InventoryError message={lineError} />}
            <div className="form-grid-two">
              <ProductPicker
                id="receive-product"
                label="Product"
                selected={selectedProduct}
                onSelect={(product) => {
                  setSelectedProduct(product);
                  setLineError(null);
                }}
              />
              <div className="field">
                <label htmlFor="receive-quantity">Quantity</label>
                <input
                  id="receive-quantity"
                  className="input"
                  inputMode="decimal"
                  autoComplete="off"
                  placeholder={selectedProduct?.weighed ? 'For example 2.5' : 'Whole number'}
                  value={quantity}
                  onChange={(event) => setQuantity(event.target.value)}
                />
              </div>
              <div className="field">
                <label htmlFor="receive-unit-cost">Unit cost (Rs.)</label>
                <input
                  id="receive-unit-cost"
                  className="input"
                  inputMode="decimal"
                  autoComplete="off"
                  value={unitCost}
                  onChange={(event) => setUnitCost(event.target.value)}
                />
              </div>
              <div className="field" style={{ justifyContent: 'flex-end' }}>
                <button type="button" className="btn btn-secondary" onClick={addLine}>
                  <span className="material-symbols-outlined" aria-hidden="true">
                    add
                  </span>
                  Add line
                </button>
              </div>
            </div>

            {lines.length === 0 ? (
              <p className="card-lead">No lines added yet. Choose a product, quantity and unit cost, then use Add line.</p>
            ) : (
              <table className="line-table">
                <thead>
                  <tr>
                    <th scope="col">Product</th>
                    <th scope="col">Quantity</th>
                    <th scope="col">Unit cost</th>
                    <th scope="col">Line total</th>
                    <th scope="col" aria-label="Remove" />
                  </tr>
                </thead>
                <tbody>
                  {lines.map((line) => (
                    <tr key={line.productId}>
                      <td>{line.name}</td>
                      <td>{formatQuantity(line.quantityThousandths)}</td>
                      <td>{formatCents(line.unitCostCents)}</td>
                      <td>{formatCents(line.lineTotalCents)}</td>
                      <td>
                        <button
                          type="button"
                          className="btn-inline"
                          aria-label={`Remove ${line.name}`}
                          onClick={() =>
                            setLines((current) =>
                              current.filter((item) => item.productId !== line.productId),
                            )
                          }
                        >
                          Remove
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </fieldset>

          <div className="form-actions">
            <button
              className="btn btn-secondary"
              type="button"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save receipt'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

interface AdjustStockDialogProps extends StockDialogProps {
  readonly target?: ProductSummary;
}

function AdjustStockDialog({
  target,
  onClose,
  onSaved,
}: AdjustStockDialogProps): React.JSX.Element {
  const [selected, setSelected] = useState<ProductSummary | null>(target ?? null);
  const [change, setChange] = useState('');
  const [reason, setReason] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);

  async function handleSubmit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    setError(null);
    if (selected === null) {
      setError('Choose a product.');
      return;
    }
    const changeThousandths = parseSignedQuantity(change, selected.weighed);
    if (changeThousandths === null || changeThousandths === 0) {
      setError(
        selected.weighed
          ? 'Enter a non-zero quantity change, with up to 3 decimals.'
          : 'Enter a non-zero whole quantity change.',
      );
      return;
    }
    if (reason.trim() === '') {
      setError('A reason is required.');
      return;
    }
    setSaving(true);
    try {
      const response = await window.pos.inventoryAdjustStock({
        productId: selected.id,
        quantityChangeThousandths: changeThousandths,
        reason: reason.trim(),
      });
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      await onSaved(
        `Stock adjusted for ${selected.name}. New stock: ${formatQuantity(response.data.stockThousandths)} ${selected.unit}.`,
      );
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal"
        role="dialog"
        aria-modal="true"
        aria-labelledby="adjust-dialog-title"
      >
        <div className="modal-header">
          <h2 className="section-title" id="adjust-dialog-title">
            Adjust stock
          </h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            onClick={onClose}
            disabled={saving}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {error !== null && <InventoryError message={error} />}

        <form className="form-stack" onSubmit={(event) => void handleSubmit(event)} noValidate>
          <ProductPicker
            id="adjust-product"
            label="Product"
            selected={selected}
            includeInactive
            onSelect={(product) => {
              setSelected(product);
              setChange('');
            }}
          />
          <div className="field">
            <label htmlFor="adjust-quantity">Quantity change</label>
            <input
              id="adjust-quantity"
              className="input"
              inputMode="decimal"
              autoComplete="off"
              placeholder="Use a minus sign to reduce, for example -0.5"
              value={change}
              onChange={(event) => setChange(event.target.value)}
            />
            <span className="hint">
              {selected?.weighed
                ? 'Up to 3 decimals for weighed products.'
                : 'Whole numbers only for items sold by unit.'}{' '}
              Stock can never go below zero.
            </span>
          </div>
          <div className="field">
            <label htmlFor="adjust-reason">Reason</label>
            <input
              id="adjust-reason"
              className="input"
              autoComplete="off"
              maxLength={200}
              placeholder="For example damaged, count correction or opening stock"
              value={reason}
              onChange={(event) => setReason(event.target.value)}
            />
            <span className="hint">Recorded in the audit log.</span>
          </div>
          <div className="form-actions">
            <button
              className="btn btn-secondary"
              type="button"
              onClick={onClose}
              disabled={saving}
            >
              Cancel
            </button>
            <button className="btn btn-primary" type="submit" disabled={saving}>
              {saving ? 'Saving…' : 'Save adjustment'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}

function ImportDialog({ onClose, onSaved }: StockDialogProps): React.JSX.Element {
  const [csvText, setCsvText] = useState('');
  const [fileName, setFileName] = useState<string | null>(null);
  const [preview, setPreview] = useState<ProductImportPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function handleFileChange(event: ChangeEvent<HTMLInputElement>): Promise<void> {
    const file = event.target.files?.[0];
    if (!file) {
      return;
    }
    setError(null);
    setPreview(null);
    try {
      const text = await file.text();
      setCsvText(text);
      setFileName(file.name);
    } catch {
      setError('Could not read that file. Choose a UTF-8 CSV file.');
    }
  }

  async function handlePreview(): Promise<void> {
    setError(null);
    setPreview(null);
    setBusy(true);
    try {
      const response = await window.pos.inventoryPreviewProductImport({ csvText });
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      setPreview(response.data);
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  async function handleImport(): Promise<void> {
    if (preview === null || !preview.valid) {
      return;
    }
    setError(null);
    setBusy(true);
    try {
      const response = await window.pos.inventoryImportProducts({ csvText });
      if (!response.ok) {
        setError(response.error.message);
        return;
      }
      await onSaved(`Imported ${response.data.imported} product(s).`);
    } catch {
      setError('The secure connection to the app is unavailable. Please try again.');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="modal-backdrop">
      <div
        className="modal modal-wide"
        role="dialog"
        aria-modal="true"
        aria-labelledby="import-dialog-title"
      >
        <div className="modal-header">
          <h2 className="section-title" id="import-dialog-title">
            Import products from CSV
          </h2>
          <button
            type="button"
            className="btn-icon"
            aria-label="Close"
            onClick={onClose}
            disabled={busy}
          >
            <span className="material-symbols-outlined" aria-hidden="true">
              close
            </span>
          </button>
        </div>

        {error !== null && <InventoryError message={error} />}

        <p className="card-lead">
          The first row must be the header. Nothing is saved until every row is valid, then all
          rows are imported together. Prices and costs are in rupees. VAT is taxable or exempt;
          active is yes or no. Missing categories are created automatically.
        </p>

        <div className="form-actions">
          <label className="btn btn-secondary" htmlFor="import-file">
            <span className="material-symbols-outlined" aria-hidden="true">
              folder_open
            </span>
            Choose CSV file
          </label>
          <input
            id="import-file"
            type="file"
            accept=".csv,text/csv"
            style={{ display: 'none' }}
            onChange={(event) => void handleFileChange(event)}
          />
          {fileName !== null && <span className="hint">{fileName}</span>}
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              setCsvText(`${CSV_HEADER}\n`);
              setPreview(null);
              setError(null);
              setFileName(null);
            }}
          >
            Fill header
          </button>
          <button
            type="button"
            className="btn-link"
            onClick={() => {
              setCsvText(`${CSV_HEADER}\n${CSV_EXAMPLE}\n`);
              setPreview(null);
              setError(null);
              setFileName(null);
            }}
          >
            Fill example
          </button>
        </div>

        <div className="field">
          <label htmlFor="import-csv">CSV text</label>
          <textarea
            id="import-csv"
            className="input textarea"
            spellCheck={false}
            value={csvText}
            onChange={(event) => {
              setCsvText(event.target.value);
              setPreview(null);
              setError(null);
            }}
          />
          <span className="hint">{CSV_HEADER}</span>
        </div>

        <div className="form-actions">
          <button
            type="button"
            className="btn btn-secondary"
            disabled={busy || csvText.trim() === ''}
            onClick={() => void handlePreview()}
          >
            {busy ? 'Checking…' : 'Preview'}
          </button>
        </div>

        {preview !== null && (
          <>
            {preview.errors.length > 0 && (
              <ul className="error-list" aria-label="CSV errors">
                {preview.errors.map((item, index) => (
                  <li key={`${item.row}-${index}`}>
                    Row {item.row}: {item.message}
                  </li>
                ))}
              </ul>
            )}
            {preview.rows.length > 0 && (
              <div>
                <p className="card-lead">
                  {preview.rows.length} product{preview.rows.length === 1 ? '' : 's'} ready to
                  import.
                </p>
                <table className="line-table">
                  <thead>
                    <tr>
                      <th scope="col">Row</th>
                      <th scope="col">Name</th>
                      <th scope="col">Receipt name</th>
                      <th scope="col">Barcode</th>
                      <th scope="col">Category</th>
                      <th scope="col">Price</th>
                      <th scope="col">VAT</th>
                      <th scope="col">Active</th>
                    </tr>
                  </thead>
                  <tbody>
                    {preview.rows.slice(0, 30).map((row) => (
                      <tr key={row.rowNumber}>
                        <td>{row.rowNumber}</td>
                        <td>{row.name}</td>
                        <td>{row.receiptName}</td>
                        <td>{row.barcode === '' ? '—' : row.barcode}</td>
                        <td>{row.categoryName}</td>
                        <td>{formatCents(row.priceCents)}</td>
                        <td>{row.vatExempt ? 'Exempt' : 'Taxable'}</td>
                        <td>{row.active ? 'Yes' : 'No'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
            <div className="form-actions">
              <button
                type="button"
                className="btn btn-primary"
                disabled={busy || !preview.valid}
                onClick={() => void handleImport()}
              >
                Import products
              </button>
              <span className="hint">
                {preview.valid
                  ? 'All rows are valid and can be imported.'
                  : 'Fix the errors above before importing.'}
              </span>
            </div>
          </>
        )}

        <div className="form-actions">
          <button
            className="btn btn-secondary"
            type="button"
            onClick={onClose}
            disabled={busy}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );
}
