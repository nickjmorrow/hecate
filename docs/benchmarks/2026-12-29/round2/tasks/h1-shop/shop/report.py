"""A month's sales report: orders in, totals out."""
from .pricing import order_total
from .shipping import shipping_cents


def order_with_shipping(lines: list[tuple[str, int]]) -> int:
    subtotal = order_total(lines)
    return subtotal + shipping_cents(subtotal)


def monthly_total(orders: list[list[tuple[str, int]]]) -> int:
    return sum(order_with_shipping(o) for o in orders)


def money(cents: int) -> str:
    return f"${cents // 100}.{cents % 100:02d}"
