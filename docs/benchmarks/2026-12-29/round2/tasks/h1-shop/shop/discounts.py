"""Discount rules. A rule gives a percentage off; at most one rule applies to a line (the best one)."""
from .catalog import Product

# Category-wide percentage discounts.
CATEGORY_PERCENT = {"kitchen": 10}
# Buying this many or more of one product takes this percentage off that line.
BULK_MIN_QTY = 4
BULK_PERCENT = 15


def best_percent(product: Product, qty: int) -> int:
    """The single best percentage off for `qty` of `product` (0 when none applies)."""
    options = [0, CATEGORY_PERCENT.get(product.category, 0)]
    if qty >= BULK_MIN_QTY:
        options.append(BULK_PERCENT)
    return max(options)
