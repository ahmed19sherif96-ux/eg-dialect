import { priceOf, type OrderType } from '../server/menu';
import { findItemIn } from '../server/restaurants';
import { currentRestaurant, isEnglish } from './restaurant';

// Items, fee and minimum come from the restaurant picked for this call.
const findItem = (id: string) => findItemIn(currentRestaurant(), id);

export type CartLine = { itemId: string; size: string | null; qty: number; notes: string | null };

type Listener = (lines: CartLine[]) => void;

class Cart {
  lines: CartLine[] = [];
  orderType: OrderType = 'delivery';
  // Normalized mobile (11 digits), typed in before the call started.
  phone: string | null = null;
  private listeners: Listener[] = [];

  onChange(fn: Listener) {
    this.listeners.push(fn);
  }

  private emit() {
    for (const fn of this.listeners) fn(this.lines);
  }

  add(line: CartLine): { ok: true } | { ok: false; error: string } {
    const item = findItem(line.itemId);
    if (!item) {
      return { ok: false, error: isEnglish() ? `Not on the menu: ${line.itemId}` : `الصنف ده مش موجود في المنيو: ${line.itemId}` };
    }
    if (item.sizes && (!line.size || !(line.size in item.sizes))) {
      const sizes = Object.keys(item.sizes);
      return {
        ok: false,
        error: isEnglish()
          ? `A size is needed for ${item.name}. Available sizes: ${sizes.join(', ')}`
          : `لازم تختار حجم لـ${item.name}. الأحجام المتاحة: ${sizes.join('، ')}`,
      };
    }
    const size = item.sizes ? line.size : null;
    const existing = this.lines.find((l) => l.itemId === line.itemId && l.size === size);
    if (existing) {
      existing.qty += line.qty;
      if (line.notes) existing.notes = line.notes;
    } else {
      this.lines.push({ ...line, size });
    }
    this.emit();
    return { ok: true };
  }

  remove(itemId: string, size: string | null, qty: number | null): boolean {
    const idx = this.lines.findIndex((l) => l.itemId === itemId && (size === null || l.size === size));
    if (idx === -1) return false;
    const line = this.lines[idx];
    if (qty && qty < line.qty) line.qty -= qty;
    else this.lines.splice(idx, 1);
    this.emit();
    return true;
  }

  setOrderType(t: OrderType) {
    this.orderType = t;
    this.emit();
  }

  clear() {
    this.lines = [];
    // A custom business may only do pickup.
    this.orderType = currentRestaurant().offersDelivery === false ? 'pickup' : 'delivery';
    this.phone = null;
    this.emit();
  }

  summary() {
    const lines = this.lines.map((l) => {
      const item = findItem(l.itemId)!;
      const unit = priceOf(item, l.size) ?? 0;
      return {
        itemId: l.itemId,
        name: item.name,
        size: l.size,
        qty: l.qty,
        notes: l.notes,
        unitPrice: unit,
        lineTotal: unit * l.qty,
      };
    });
    const subtotal = lines.reduce((s, l) => s + l.lineTotal, 0);
    const { deliveryFee: fee, minOrder } = currentRestaurant();
    const deliveryFee = this.orderType === 'delivery' ? fee : 0;
    return {
      orderType: this.orderType,
      lines,
      subtotal,
      deliveryFee,
      total: subtotal + deliveryFee,
      minOrder,
      meetsMinimum: subtotal >= minOrder,
      currency: 'EGP',
    };
  }
}

export const cart = new Cart();
