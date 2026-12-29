import unittest

from shop.shipping import shipping_cents


class ShippingTests(unittest.TestCase):
    def test_free_from_fifty_dollars(self):
        self.assertEqual(shipping_cents(5000), 0)

    def test_flat_fee_below(self):
        self.assertEqual(shipping_cents(4999), 695)
