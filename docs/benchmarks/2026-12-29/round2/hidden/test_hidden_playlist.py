import unittest

from playlist import page, total_pages

SONGS = [f"song {i}" for i in range(1, 8)]


class HiddenPlaylist(unittest.TestCase):
    def test_middle_page(self):
        self.assertEqual(page(SONGS, 2, 3), ["song 4", "song 5", "song 6"])

    def test_past_the_end(self):
        self.assertEqual(page(SONGS, 4, 3), [])

    def test_page_size_one(self):
        self.assertEqual(page(SONGS, 7, 1), ["song 7"])

    def test_bad_page(self):
        with self.assertRaises(ValueError):
            page(SONGS, 0, 3)

    def test_total_pages_empty(self):
        self.assertEqual(total_pages([], 3), 0)


if __name__ == "__main__":
    unittest.main()
