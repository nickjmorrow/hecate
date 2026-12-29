"""Products in a small online shop (sample data). Prices are whole cents."""
from dataclasses import dataclass


@dataclass(frozen=True)
class Product:
    sku: str
    name: str
    price_cents: int
    category: str


CATALOG = {
    "MUG-01": Product("MUG-01", "Glazed mug", 1800, "kitchen"),
    "BWL-02": Product("BWL-02", "Ramen bowl", 2400, "kitchen"),
    "CAN-03": Product("CAN-03", "Beeswax candle", 1200, "home"),
    "TEA-04": Product("TEA-04", "Loose leaf tea", 950, "pantry"),
}


def find(sku: str) -> Product:
    return CATALOG[sku]
