export const PAGE_SIZE = 100;

export interface Page<T> {
  items: T[];
  cursor: string | null;
  hasMore: boolean;
}

export function mergeItems<T extends { id: string }>(current: T[], incoming: T[]): T[] {
  return [...new Map([...current, ...incoming].map(item => [item.id, item])).values()];
}

export function firstPage<T extends { id: string }>(items: T[], selected?: T): Page<T> {
  return {
    items: selected ? mergeItems(items, [selected]) : items,
    cursor: items.at(-1)?.id ?? null,
    hasMore: items.length === PAGE_SIZE,
  };
}

export function nextPage<T extends { id: string }>(current: Page<T>, items: T[]): Page<T> {
  return {
    items: mergeItems(current.items, items),
    cursor: items.at(-1)?.id ?? current.cursor,
    hasMore: items.length === PAGE_SIZE,
  };
}
