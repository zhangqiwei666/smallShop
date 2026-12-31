const STORAGE_KEY = 'xiaoman_cart_v1';

function readStorage() {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    if (!raw) return { items: [], memberId: null };
    const parsed = JSON.parse(raw);
    const items = Array.isArray(parsed.items)
      ? parsed.items
          .filter((it) => it && Number.isInteger(Number(it.product_id)) && Number(it.qty) > 0)
          .map((it) => ({ product_id: Number(it.product_id), qty: Math.min(999, Math.floor(Number(it.qty))) }))
      : [];
    const memberId = Number.isInteger(Number(parsed.memberId)) && Number(parsed.memberId) > 0 ? Number(parsed.memberId) : null;
    return { items, memberId };
  } catch (err) {
    return { items: [], memberId: null };
  }
}

const stored = readStorage();

export const cartStore = {
  items: stored.items,
  memberId: stored.memberId,

  persist() {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify({ items: this.items, memberId: this.memberId }));
    } catch (err) {
      /* 本地存储不可用时不影响当前会话 */
    }
    window.dispatchEvent(new CustomEvent('xm:cart-change'));
  },

  count() {
    return this.items.reduce((sum, it) => sum + it.qty, 0);
  },

  clear() {
    this.items = [];
    this.memberId = null;
    this.persist();
  },

  replace(items, memberId = null) {
    this.items = items.map((it) => ({ product_id: Number(it.product_id), qty: Number(it.qty) }));
    this.memberId = memberId || null;
    this.persist();
  },
};
