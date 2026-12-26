"""Path parsing and launch arguments without starting desktop programs."""
import os
from pathlib import Path
import runpy
import tempfile
import unittest
from unittest.mock import patch

links = runpy.run_path(str(Path(__file__).resolve().parents[1] / 'config/tmux/path_links.py'))


class PathLinks(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.project = self.root / 'project #1'
        self.project.mkdir()

    def resolve(self, value, modal=False):
        return links['command']('/dev/pts/9', '%2', str(self.project), value, modal)

    def test_local_desktop_paths(self):
        downloads = self.root / 'Downloads'
        downloads.mkdir()
        with patch.dict(os.environ, HOME=str(self.root)):
            for name in ('~/Downloads/', str(downloads), '../Downloads'):
                self.assertEqual(self.resolve(name), ['xdg-open', str(self.project / '../Downloads')
                                                     if name.startswith('..') else str(downloads)])
        image = self.project / '图 片.PNG'
        image.touch()
        self.assertEqual(self.resolve(image.name, True), ['xdg-open', str(image)])

    def test_regular_file_and_literal_arguments(self):
        name = "foo '$(echo hello); #.py"
        file = self.project / name
        file.touch()
        text = '输出："' + name + ':128"'
        token = links['token_at'](text, text.index('echo'))
        args = self.resolve(token, True)
        self.assertEqual(args[1:4], ['display-popup', '-N', '-E'])
        self.assertEqual(args[-4:], ['nvim', '+128', '--', str(file)])
        self.assertEqual(args[args.index('-d') + 1], str(self.project).replace('#', '##'))
        self.assertEqual(self.resolve(name)[-3:], ['nvim', '--', str(file)])

    def test_invalid_paths_and_special_files(self):
        (self.project / 'valid.txt').touch()
        (self.project / 'broken.png').symlink_to('nonexistent')
        os.mkfifo(self.project / 'pipe.jpg')
        for name in ('missing.png', 'broken.png', 'pipe.jpg', 'valid.txt/', 'valid.txt:0',
                     'valid.txt:+q', 'valid.txt:1:2', 'https://example.com/valid.txt', None):
            with self.subTest(name=name):
                self.assertIsNone(self.resolve(name))

    def test_coordinates_and_urls(self):
        text = '文件：图.png，https://host/img.png?src=valid.txt'
        for col in (3, 4, 5):
            self.assertEqual(links['token_at'](text, col), '图.png')
        self.assertIsNone(links['token_at'](text, text.index('valid')))
        self.assertIsNone(links['token_at'](text, 1000))


if __name__ == '__main__':
    unittest.main()
