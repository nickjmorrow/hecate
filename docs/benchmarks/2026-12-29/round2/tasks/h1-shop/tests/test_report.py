import unittest

from shop.report import monthly_total, money


class ReportTests(unittest.TestCase):
    def test_money(self):
        self.assertEqual(money(123456), "$1234.56")

    def test_monthly_total(self):
        orders = [
            [("CAN-03", 1)],                  # 12.00, no discount, + 6.95 shipping
            [("MUG-01", 2), ("TEA-04", 1)],   # mugs 10% off: 32.40, tea 9.50 -> 41.90 + 6.95
            [("BWL-02", 4)],                  # bulk 15% beats kitchen 10%: 81.60, free shipping
        ]
        self.assertEqual(money(monthly_total(orders)), "$149.40")
