import unittest

from shop.pricing import line_total, order_total
from shop.report import monthly_total


class HiddenH1(unittest.TestCase):
    def test_one_discount_per_line(self):
        self.assertEqual(line_total("MUG-01", 1), 1620)
        self.assertEqual(line_total("BWL-02", 4), 8160)
        self.assertEqual(line_total("MUG-01", 5), 7650)

    def test_no_discount(self):
        self.assertEqual(line_total("TEA-04", 3), 2850)

    def test_order_and_month(self):
        self.assertEqual(order_total([("CAN-03", 2), ("MUG-01", 1)]), 4020)
        self.assertEqual(monthly_total([[("TEA-04", 1)], [("BWL-02", 3)]]), 950 + 695 + 6480)


if __name__ == "__main__":
    unittest.main()
