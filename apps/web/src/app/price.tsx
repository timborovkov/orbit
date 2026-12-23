import type { ToolPrice } from '@/lib/tool-prices';

/** What one use costs, in quiet words beside the name of the thing that costs it. */
export function Price({ of: price }: { of: ToolPrice | undefined }) {
  return price && <span className="price">{price.label}</span>;
}
