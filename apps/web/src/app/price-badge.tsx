import { Badge } from '@/components/ui/badge';
import type { ToolPrice } from '@/lib/tool-prices';

/** What one use costs, next to the name of the thing that costs it. */
export function PriceBadge({ price }: { price: ToolPrice | undefined }) {
  if (!price) return null;
  return <Badge variant={price.free ? 'secondary' : 'outline'}>{price.label}</Badge>;
}
