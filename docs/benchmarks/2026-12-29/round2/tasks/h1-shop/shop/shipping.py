"""Shipping: free from FREE_FROM_CENTS (after discounts), else a flat fee."""
FREE_FROM_CENTS = 5000
FLAT_CENTS = 695


def shipping_cents(subtotal_cents: int) -> int:
    return 0 if subtotal_cents >= FREE_FROM_CENTS else FLAT_CENTS
