"""Line and order totals, in whole cents."""
from .catalog import find
from .discounts import best_percent


def percent_off(cents: int, percent: int) -> int:
    """`cents` less `percent`%, rounded half up to a whole cent."""
    return (cents * (100 - percent) + 50) // 100


def line_total(sku: str, qty: int) -> int:
    product = find(sku)
    unit = percent_off(product.price_cents, best_percent(product, qty))
    return percent_off(unit * qty, best_percent(product, qty))


def order_total(lines: list[tuple[str, int]]) -> int:
    return sum(line_total(sku, qty) for sku, qty in lines)
