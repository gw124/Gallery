# -*- coding: utf-8 -*-
"""build_gallery.py 的回归测试：python -m unittest discover -s tests -v"""

import html
import io
import json
import os
import re
import shutil
import tempfile
import unittest
import urllib.parse
from contextlib import redirect_stdout
from datetime import datetime
from pathlib import Path
from unittest import mock

from PIL import Image

import build_gallery
from build_gallery import GalleryBuilder


IMAGE_BYTES_CACHE = {}


def png_bytes(size=(64, 48), color=(180, 80, 60)):
    return IMAGE_BYTES_CACHE.setdefault(size, _make_png(size, color))


def _make_png(size, color):
    import io
    buf = io.BytesIO()
    Image.new('RGB', size, color).save(buf, format='PNG')
    return buf.getvalue()


class GalleryTestBase(unittest.TestCase):
    def setUp(self):
        self._tmp = tempfile.TemporaryDirectory(prefix='gallery-test-')
        self.root = Path(self._tmp.name)

    def tearDown(self):
        self._tmp.cleanup()

    def write_config(self, **overrides):
        config = {
            'input': './',
            'output': './build_output',
            'title': '测试画廊',
            'footer': 'TEST.GALLERY',
            'footer-link': 'https://example.com/',
            'start-date': '2020-10-01',
            'galleries': {},
        }
        config.update(overrides)
        path = self.root / 'config.json'
        path.write_text(json.dumps(config, ensure_ascii=False), encoding='utf-8')
        return path

    def add_image(self, album, filename, data=None, size=(64, 48), color=(180, 80, 60)):
        folder = self.root / album
        folder.mkdir(parents=True, exist_ok=True)
        path = folder / filename
        path.write_bytes(data if data is not None else png_bytes(size, color))
        return path

    def build(self, **overrides):
        config_path = self.write_config(**overrides)
        builder = GalleryBuilder(config_path)
        builder.build()
        return builder


class CopyrightYearTests(GalleryTestBase):
    def copyright_for(self, **overrides):
        config_path = self.write_config(**overrides)
        return GalleryBuilder(config_path).get_copyright_year()

    def test_numeric_start_date_accepts_int_and_numeric_string(self):
        year = datetime.now().year
        self.assertEqual(self.copyright_for(**{'start-date': 2000}), f'2000-{year}')
        self.assertEqual(self.copyright_for(**{'start-date': '2000'}), f'2000-{year}')

    def test_start_date_supported_formats(self):
        year = datetime.now().year
        for value in ('2000-10-01', '2000/10/01', '2000.10.01', '2000', 2000):
            with self.subTest(value=value):
                self.assertEqual(self.copyright_for(**{'start-date': value}), f'2000-{year}')

    def test_invalid_and_future_values_do_not_crash(self):
        year = datetime.now().year
        self.assertEqual(self.copyright_for(**{'start-date': '2000-13-99'}), str(year))
        self.assertEqual(self.copyright_for(**{'start-date': 'bad'}), str(year))
        self.assertEqual(self.copyright_for(**{'start-date': True}), str(year))
        self.assertEqual(self.copyright_for(**{'start-date': str(year + 5)}), str(year))
        self.assertEqual(self.copyright_for(**{'start-date': None}), str(year))

    def test_removed_start_year_field_is_ignored(self):
        year = datetime.now().year
        result = self.copyright_for(**{'start-date': None, 'start-year': 2001})
        self.assertEqual(result, str(year))
        self.assertEqual(self.copyright_for(**{'start-date': 'bad', 'start-year': '2001'}), str(year))


class BasicBuildTests(GalleryTestBase):
    def test_cli_accepts_explicit_content_config(self):
        """发布流可用 --config 指向独立内容目录，主题仍来自代码仓库。"""
        self.add_image('内容相册', 'one.png')
        config_path = self.write_config(title='独立内容构建')
        build_gallery.main(['--config', str(config_path)])
        out = self.root / 'build_output'
        self.assertTrue((out / 'index.html').is_file())
        self.assertTrue((out / 'album_内容相册.html').is_file())
        self.assertIn('独立内容构建', (out / 'index.html').read_text(encoding='utf-8'))
        self.assertFalse((out / 'config.json').exists())

    def test_build_outputs_pages_assets_and_thumbnail(self):
        self.add_image('01-精选', 'big.png', size=(1600, 1200), color=(10, 120, 200))
        self.build(title='My <Gallery> & "Friends"')

        out = self.root / 'build_output'
        for name in ('index.html', 'style.css', 'enhancements.js', 'album_01-精选.html',
                     '.gallery-build.json'):
            self.assertTrue((out / name).is_file(), name)
        # 旧版内置 Brand 字体已移除，不再复制到构建输出；四区域全部改用新版在线字体
        self.assertFalse((out / 'assets/fonts/brand.ttf').exists())
        # 旧实现会公开配置文件；现在配置只在构建期使用
        self.assertFalse((out / 'config.json').exists())
        self.assertEqual((out / '01-精选' / 'big.png').read_bytes(), png_bytes((1600, 1200)))

        index = (out / 'index.html').read_text(encoding='utf-8')
        self.assertIn('<title>My &lt;Gallery&gt; &amp; &quot;Friends&quot;</title>', index)
        self.assertNotIn('My <Gallery>', index)
        self.assertNotIn('favicon.ico', index)
        self.assertNotIn('config.json?', index)
        self.assertIn('--title-font: "Orbitron", "Noto Sans SC", "PingFang SC"', index)
        self.assertIn('© 2020-%s' % datetime.now().year, index)
        self.assertIn('href="album_01-%E7%B2%BE%E9%80%89.html"', index)

        album_html = (out / 'album_01-精选.html').read_text(encoding='utf-8')
        match = re.search(r'<img src="(_thumbs/[^"]+\.webp)"', album_html)
        self.assertIsNotNone(match, '相册网格应使用生成的缩略图')
        thumb = out / match.group(1)
        self.assertTrue(thumb.is_file())
        with Image.open(thumb) as im:
            self.assertEqual(im.format, 'WEBP')
            self.assertLessEqual(max(im.size), 800)
        self.assertLess(thumb.stat().st_size, (out / '01-精选' / 'big.png').stat().st_size)

        # 媒体详情页使用原图，且复制按钮的数据属性正确
        media_pages = list(out.glob('media_*.html'))
        self.assertEqual(len(media_pages), 1)
        media_html = media_pages[0].read_text(encoding='utf-8')
        self.assertIn('src="01-%E7%B2%BE%E9%80%89/big.png"', media_html)
        self.assertIn('data-media-url="01-%E7%B2%BE%E9%80%89/big.png"', media_html)
        self.assertNotIn('const mediaUrl', media_html)

    def test_configured_cover_and_video_placeholder(self):
        self.add_image('混合', 'a.png')
        (self.root / '混合' / 'movie.mp4').write_bytes(b'not-a-real-video')
        self.add_image('封面', 'b.png')
        self.build(galleries={'封面': {'cover': 'https://cdn.example.com/cover.jpg?x=1&y=2'}})
        out = self.root / 'build_output'
        index = (out / 'index.html').read_text(encoding='utf-8')
        self.assertIn('src="https://cdn.example.com/cover.jpg?x=1&amp;y=2"', index)
        self.assertIn('2 个文件', index)
        album_html = (out / 'album_混合.html').read_text(encoding='utf-8')
        self.assertIn('data:image/svg+xml;base64,', album_html)
        self.assertIn('movie.mp4', album_html)
        # 视频仍在详情页以 <video> + 下载回退呈现
        video_page = next(p for p in out.glob('media_*.html') if '<video controls' in p.read_text(encoding='utf-8'))
        video_html = video_page.read_text(encoding='utf-8')
        self.assertIn('<video controls', video_html)
        self.assertIn('type="video/mp4"', video_html)
        self.assertIn('点击下载视频文件', video_html)



class FaviconTests(GalleryTestBase):
    def test_default_builtin_svg_copied_and_linked_on_all_pages(self):
        self.add_image('Sample', 'a.png')
        self.build()
        out = self.root / 'build_output'
        expected = '<link rel="icon" href="./assets/favicon.svg" type="image/svg+xml">'
        for page in ('index.html', 'album_Sample.html'):
            html = (out / page).read_text(encoding='utf-8')
            self.assertIn(expected, html)
            self.assertLess(html.index('rel="icon"'), html.index('rel="stylesheet"'))
        favicon = (out / 'assets' / 'favicon.svg').read_text(encoding='utf-8')
        self.assertIn('<svg', favicon)
        self.assertIn('linearGradient', favicon)
        admin_html = (out / 'admin' / 'index.html').read_text(encoding='utf-8')
        self.assertIn('<link rel="icon" href="../assets/favicon.svg" type="image/svg+xml">', admin_html)

    def test_reserved_source_directories_never_appear_as_albums(self):
        self.add_image('Real Album', 'a.png')
        for reserved in ('assets', 'themes', 'admin', 'tests', 'cloudflare-worker', 'guest-upload'):
            folder = self.root / reserved
            folder.mkdir(parents=True, exist_ok=True)
            (folder / 'source-icon.png').write_bytes(png_bytes())
        builder = self.build()
        self.assertEqual([album['name'] for album in builder.scan_gallery()], ['Real Album'])

    def test_blank_or_missing_uses_builtin(self):
        for overrides in ({}, {'favicon': ''}, {'favicon': '   '}, {'favicon': None}):
            with self.subTest(overrides=overrides):
                builder = GalleryBuilder(self.write_config(**overrides))
                self.assertEqual(builder.favicon, './assets/favicon.svg')
                self.assertEqual(builder.favicon_tag(), '    <link rel="icon" href="./assets/favicon.svg" type="image/svg+xml">\n')

    def test_custom_https_png_query_url_rendered_and_escaped(self):
        self.add_image('Sample', 'a.png')
        self.build(favicon='https://cdn.example.com/icons/site.png?v=2&size=64')
        out = self.root / 'build_output'
        expected = '<link rel="icon" href="https://cdn.example.com/icons/site.png?v=2&amp;size=64" type="image/png">'
        for page in ('index.html', 'album_Sample.html'):
            html = (out / page).read_text(encoding='utf-8')
            self.assertIn(expected, html)
            self.assertNotIn('href="./assets/favicon.svg"', html)

    def test_mime_detection_protocol_relative_and_relative_paths(self):
        cases = [
            ('https://cdn.example/icon.ico', 'https://cdn.example/icon.ico', 'image/x-icon'),
            ('https://cdn.example/icon.webp?x=1', 'https://cdn.example/icon.webp?x=1', 'image/webp'),
            ('https://cdn.example/favicon?version=2', 'https://cdn.example/favicon?version=2', ''),
            ('//cdn.example/icon.gif', 'https://cdn.example/icon.gif', 'image/gif'),
            ('./assets/brand.svg', './assets/brand.svg', 'image/svg+xml'),
            ('/custom/fav.png', '/custom/fav.png', 'image/png'),
        ]
        for raw, href, mime in cases:
            with self.subTest(raw=raw):
                builder = GalleryBuilder(self.write_config(favicon=raw))
                type_attr = f' type="{mime}"' if mime else ''
                self.assertEqual(builder.favicon, href)
                self.assertEqual(builder.favicon_tag(), f'    <link rel="icon" href="{href}"{type_attr}>\n')

    def test_dangerous_or_invalid_links_fallback_to_builtin(self):
        bad_values = ['javascript:alert(1)', 'data:image/svg+xml,<svg/>', 'ftp://example.com/a.ico', 'https://', 'https://user:pass@example.com/a.ico', 'https://example.com/a b.ico', 'https://example.com/a"onload.ico', 'https://example.com/a\nb.ico', './a\\b.ico', 123, ['https://example.com/a.ico'], 'x' * 2049]
        for raw in bad_values:
            with self.subTest(raw=str(raw)[:35]):
                with redirect_stdout(io.StringIO()) as warnings:
                    builder = GalleryBuilder(self.write_config(favicon=raw))
                self.assertEqual(builder.favicon, './assets/favicon.svg')
                self.assertIn('<link rel="icon" href="./assets/favicon.svg" type="image/svg+xml">', builder.favicon_tag())
                self.assertIn('警告', warnings.getvalue())
        # 任何危险内容都不会进入 HTML
        self.build(favicon='javascript:alert(1)')
        html = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        self.assertNotIn('javascript:', html)


class GuestUploadRenderingTests(GalleryTestBase):
    VERIFIER = 'pbkdf2-sha256$120000$' + 'A' * 22 + '$' + 'B' * 43

    def guest_config(self, out):
        text = (out / 'guest-upload' / 'config.js').read_text(encoding='utf-8')
        prefix = 'window.GALLERY_GUEST_UPLOAD = '
        payload = text.split(prefix, 1)[1].rsplit(';', 1)[0]
        return json.loads(payload), text

    def test_no_guest_album_means_no_upload_entry_and_empty_public_config(self):
        self.add_image('Temp', 'a.png')
        self.build()
        out = self.root / 'build_output'
        index = (out / 'index.html').read_text(encoding='utf-8')
        self.assertNotIn('footer-upload-link', index)
        self.assertNotIn('guest-upload-entry', (out / 'album_Temp.html').read_text(encoding='utf-8'))
        config, text = self.guest_config(out)
        self.assertEqual(config['albums'], [])
        self.assertEqual(config['maxFileMB'], 25)
        self.assertEqual(config['maxFilesPerBatch'], 30)
        self.assertNotIn('pbkdf2', text)
        self.assertNotIn('GALLERYY_GUEST', text)
        for name in ('index.html', 'guest-upload.css', 'guest-upload.mjs', 'config.js'):
            self.assertTrue((out / 'guest-upload' / name).is_file(), name)
        html = (out / 'guest-upload' / 'index.html').read_text(encoding='utf-8')
        self.assertRegex(html, r'href="\./guest-upload\.css\?v=[0-9a-f]{12}"')
        self.assertRegex(html, r'src="\./guest-upload\.mjs\?v=[0-9a-f]{12}"')
        self.assertNotIn('GALLERY_GUEST_UPLOAD_TOKEN', html)

    def test_open_album_without_password_adds_footer_and_album_header_entry(self):
        self.add_image('Temp', 'a.png')
        self.add_image('Private Album', 'b.png')
        worker = 'https://githb-gallery.example.workers.dev/'
        with mock.patch.dict(os.environ, {'GALLERY_ADMIN_WORKER_URL': worker}):
            self.build(**{'guest-upload': {'Temp': ''}})
        out = self.root / 'build_output'
        for page in ('index.html', 'album_Temp.html', 'album_Private_Album.html'):
            html = (out / page).read_text(encoding='utf-8')
            self.assertIn('href="guest-upload/" class="footer-link footer-upload-link"', html)
            self.assertIn('<span>Upload</span>', html)
        temp = (out / 'album_Temp.html').read_text(encoding='utf-8')
        other = (out / 'album_Private_Album.html').read_text(encoding='utf-8')
        self.assertIn('<a class="guest-upload-entry" href="guest-upload/?album=Temp">上传到此相册</a>', temp)
        self.assertNotIn('guest-upload-entry', other)
        config, _ = self.guest_config(out)
        self.assertEqual(config['albums'], [{'name': 'Temp', 'title': 'Temp', 'passwordRequired': False}])
        self.assertEqual(config['workerUrl'], worker.rstrip('/'))

    def test_password_album_exposes_only_boolean_not_verifier_or_plaintext(self):
        self.add_image('Vault', 'a.png')
        self.build(**{'guest-upload': {'Vault': self.VERIFIER}})
        out = self.root / 'build_output'
        config, public_text = self.guest_config(out)
        self.assertEqual(config['albums'], [{'name': 'Vault', 'title': 'Vault', 'passwordRequired': True}])
        self.assertNotIn(self.VERIFIER, public_text)
        self.assertNotIn('A' * 22, public_text)
        self.assertNotIn(self.VERIFIER, (out / 'album_Vault.html').read_text(encoding='utf-8'))
        self.assertIn('guest-upload-entry', (out / 'album_Vault.html').read_text(encoding='utf-8'))

    def test_guest_entry_still_shown_when_public_social_links_disabled(self):
        self.add_image('Temp', 'a.png')
        self.build(**{'guest-upload': {'Temp': ''}, 'footer-social': {'secondLineEnabled': False, 'links': []}})
        html = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        self.assertIn('footer-upload-link', html)

    def test_invalid_or_unknown_guest_entries_are_ignored(self):
        self.add_image('Temp', 'a.png')
        for raw in ({'Temp': 'plain-text-password', 'Missing': ''}, {'Temp': 123}, ['Temp'], 'Temp', {'Temp': 'pbkdf2-sha256$10$' + 'A' * 22 + '$' + 'B' * 43}):
            with self.subTest(raw=str(raw)[:40]):
                with redirect_stdout(io.StringIO()):
                    self.build(**{'guest-upload': raw})
                out = self.root / 'build_output'
                config, text = self.guest_config(out)
                self.assertEqual(config['albums'], [])
                self.assertNotIn('footer-upload-link', (out / 'index.html').read_text(encoding='utf-8'))
                self.assertNotIn('plain-text-password', text)

    def test_display_name_and_unicode_query_are_encoded(self):
        self.add_image('03-旅行 相册', 'a.png')
        self.build(**{'guest-upload': {'03-旅行 相册': ''}})
        out = self.root / 'build_output'
        html = next(out.glob('album_03*.html')).read_text(encoding='utf-8')
        self.assertIn('href="guest-upload/?album=03-%E6%97%85%E8%A1%8C%20%E7%9B%B8%E5%86%8C"', html)
        config, _ = self.guest_config(out)
        self.assertEqual(config['albums'][0]['name'], '03-旅行 相册')
        self.assertEqual(config['albums'][0]['title'], '旅行 相册')


class AdminBuildTests(GalleryTestBase):
    def test_admin_assets_copied_and_public_oauth_config_injected(self):
        self.add_image('A', 'a.png')
        env = {
            'GALLERY_ADMIN_CLIENT_ID': 'cid_</script><script>alert(1)</script>',
            'GALLERY_ADMIN_WORKER_URL': 'https://gallery-oauth.example.workers.dev/',
            'GALLERY_ADMIN_REDIRECT_URI': 'https://image.example/admin/',
            'GALLERY_ADMIN_USERS': '@GWen124, CoOwner',
            'GALLERY_ADMIN_REPO': 'Acme/MyGallery',
            'GALLERY_CONTENT_BRANCH': 'albums',
            'GALLERY_ADMIN_CLIENT_SECRET': 'must-never-be-published',
        }
        with mock.patch.dict(os.environ, env):
            self.build()
        out = self.root / 'build_output' / 'admin'
        for name in ('index.html', 'admin.css', 'admin.mjs', 'config.js',
                     'lib/github.mjs', 'lib/settings.mjs', 'lib/footer-settings.mjs', 'lib/font-settings.mjs',
                     'lib/media-batch.mjs', 'lib/draft-store.mjs', 'lib/guest-upload-settings.mjs'):
            self.assertTrue((out / name).is_file(), name)
        # 后台 HTML 与 ES Modules 使用内容指纹版本，避免 CDN 返回旧字体逻辑或旧 UI
        admin_html = (out / 'index.html').read_text(encoding='utf-8')
        self.assertRegex(admin_html, r'href="\./admin\.css\?v=[0-9a-f]{12}"')
        self.assertRegex(admin_html, r'src="\./config\.js\?v=[0-9a-f]{12}"')
        self.assertRegex(admin_html, r'src="\./admin\.mjs\?v=[0-9a-f]{12}"')
        # 后台分区版面：五个独立标签页 + 全站草稿箱；所有页面仍读写同一份仓库内容
        for tab in ('upload', 'site', 'fonts', 'footer', 'content'):
            self.assertIn(f'data-admin-tab="{tab}"', admin_html)
            self.assertIn(f'data-view="{tab}"', admin_html)
        self.assertIn('id="draft-save-bar"', admin_html)
        self.assertIn('id="publish-all-btn"', admin_html)
        self.assertIn('id="discard-all-btn"', admin_html)
        self.assertNotIn('id="settings-save-bar"', admin_html)
        self.assertNotIn('id="save-settings-btn"', admin_html)
        self.assertEqual(admin_html.count('role="tabpanel"'), 5)
        # 独立登录页已取消：/admin/ 未登录时直接前往 GitHub 授权
        self.assertNotIn('id="login-view"', admin_html)
        self.assertNotIn('id="login-btn"', admin_html)
        # 内容管理：全选 + 相册/媒体重命名弹窗；站点设置只有手动排序
        self.assertIn('id="select-all-media"', admin_html)
        self.assertIn('id="selection-summary"', admin_html)
        self.assertIn('id="rename-modal"', admin_html)
        self.assertIn('id="rename-input"', admin_html)
        self.assertIn('id="move-media-btn"', admin_html)
        self.assertIn('id="library-move-target"', admin_html)
        self.assertIn('id="library-move-conflict"', admin_html)
        self.assertIn('id="album-order-list"', admin_html)
        self.assertIn('id="setting-favicon"', admin_html)
        self.assertIn('id="favicon-preview"', admin_html)
        self.assertIn('id="guest-upload-editor"', admin_html)
        self.assertIn('id="back-home-btn"', admin_html)
        self.assertIn('href="../" aria-label="返回画廊首页"', admin_html)
        self.assertIn('<span>返回首页</span>', admin_html)
        self.assertNotIn('setting-album-sort', admin_html)
        admin_js = (out / 'admin.mjs').read_text(encoding='utf-8')
        self.assertIn("const ADMIN_TAB_NAMES = ['upload', 'site', 'fonts', 'footer', 'content'];", admin_js)
        self.assertIn('function activateAdminTab(name,', admin_js)
        self.assertIn("showBanner('正在前往 GitHub 授权…', 'info');", admin_js)
        self.assertNotIn("$('login-btn')", admin_js)
        self.assertIn('function handleRenameSubmit(event)', admin_js)
        self.assertIn('planAlbumRename(old, safe, state.tree)', admin_js)
        self.assertIn('reorderAlbumOrder(dragged, name, after)', admin_js)
        self.assertIn('order-new-badge', admin_js)
        self.assertIn('function handleMoveSelected()', admin_js)
        self.assertIn('queue-album-select', admin_js)
        self.assertIn('每个文件会记住添加时的目标相册', admin_html)
        self.assertIn('async function handlePublishAllDrafts()', admin_js)
        self.assertIn('function restorePersistedDraft()', admin_js)
        self.assertNotIn('async function handleUpload()', admin_js)
        self.assertNotIn('async function handleSaveSettings(', admin_js)
        self.assertNotIn('async function handleDelete()', admin_js)
        self.assertNotIn('setting-album-sort', admin_js)
        self.assertNotIn('ALBUM_SORT_HINTS', admin_js)
        self.assertRegex(admin_js, r"from '\./lib/github\.mjs\?v=[0-9a-f]{12}'")
        self.assertRegex(admin_js, r"from '\./lib/font-settings\.mjs\?v=[0-9a-f]{12}'")
        self.assertRegex(admin_js, r"from '\./lib/media-batch\.mjs\?v=[0-9a-f]{12}'")
        self.assertRegex(admin_js, r"from '\./lib/draft-store\.mjs\?v=[0-9a-f]{12}'")
        self.assertRegex(admin_js, r"from '\./lib/guest-upload-settings\.mjs\?v=[0-9a-f]{12}'")
        self.assertIn('buildGuestUploadConfig(guestEntries)', admin_js)
        settings_js = (out / 'lib/settings.mjs').read_text(encoding='utf-8')
        self.assertRegex(settings_js, r"from '\./font-settings\.mjs\?v=[0-9a-f]{12}'")
        script = (out / 'config.js').read_text(encoding='utf-8')
        self.assertNotIn('</script>', script)
        self.assertNotIn('must-never-be-published', script)
        self.assertIn('window.GALLERY_ADMIN_CONFIG = ', script)
        payload = script.split('window.GALLERY_ADMIN_CONFIG = ', 1)[1].rstrip().rstrip(';')
        config = json.loads(payload)
        self.assertEqual(config['workerUrl'], 'https://gallery-oauth.example.workers.dev')
        self.assertEqual(config['redirectUri'], 'https://image.example/admin/')
        self.assertEqual(config['adminUsers'], ['GWen124', 'CoOwner'])
        self.assertEqual(config['repoOwner'], 'Acme')
        self.assertEqual(config['repoName'], 'MyGallery')
        self.assertEqual(config['contentBranch'], 'albums')
        self.assertEqual(config['clientId'], env['GALLERY_ADMIN_CLIENT_ID'])
        # 后台页面本身不内联任何密钥；config.js 只包含上述公开字段
        self.assertEqual(set(config), {'clientId', 'workerUrl', 'redirectUri', 'adminUsers', 'repoOwner', 'repoName', 'contentBranch'})

    def test_admin_defaults_to_empty_disabled_public_config(self):
        self.add_image('A', 'a.png')
        with mock.patch.dict(os.environ, {}, clear=False):
            for key in list(os.environ):
                if key.startswith('GALLERY_ADMIN_') or key in ('GALLERY_CONTENT_BRANCH', 'GITHUB_REPOSITORY'):
                    os.environ.pop(key)
            self.build()
        script = (self.root / 'build_output' / 'admin' / 'config.js').read_text(encoding='utf-8')
        config = json.loads(script.split('window.GALLERY_ADMIN_CONFIG = ', 1)[1].rstrip().rstrip(';'))
        self.assertEqual(config['clientId'], '')
        self.assertEqual(config['workerUrl'], '')
        self.assertEqual(config['contentBranch'], 'main')
        self.assertEqual(config['adminUsers'], ['GWen124'])



class FontRenderingTests(GalleryTestBase):
    def test_missing_fonts_key_uses_new_online_fonts_on_every_region(self):
        self.add_image('A', 'a.png')
        with mock.patch.dict(os.environ, {}, clear=False):
            for key in list(os.environ):
                if key.startswith('GALLERY_ADMIN_'):
                    os.environ.pop(key)
            self.build(**{'title-font': 'brand', 'footer-font': 'brand', 'global-font': 'brand'})
        out = self.root / 'build_output'
        expected = '"Orbitron", "Noto Sans SC", "PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, BlinkMacSystemFont, sans-serif'
        for page in (out / 'index.html', out / 'album_A.html', *list(out.glob('media_*.html'))):
            html_text = page.read_text(encoding='utf-8')
            style = re.search(r'<style>(.*?)</style>', html_text, re.S).group(1)
            for var in ('--title-font', '--cards-font', '--global-font', '--footer-font'):
                self.assertIn(f'{var}: {expected};', style)
            self.assertNotIn("'Brand'", style)
            self.assertNotIn('brand.ttf', html_text)
            self.assertIn('fonts.googleapis.com/css2?family=Orbitron', html_text)
            self.assertIn('fonts.googleapis.com/css2?family=Noto+Sans+SC', html_text)
            self.assertEqual(html_text.count('rel="stylesheet" href="https://fonts.googleapis.com'), 2)
            self.assertIn('&amp;display=swap', html_text)
        self.assertFalse((out / 'assets/fonts').exists())
        css = (out / 'style.css').read_text(encoding='utf-8')
        self.assertNotIn('Brand', css)
        self.assertNotIn('@font-face', css)

    def test_online_presets_for_four_regions_emit_google_links_and_english_first_stacks(self):
        self.add_image('A', 'a.png')
        fonts = {
            'header': {'fontA': 'Noto Sans SC', 'fontB': 'Orbitron'},
            'cards': {'fontA': 'Noto Sans SC', 'fontB': 'Inter'},
            'global': {'fontA': 'ZCOOL QingKe HuangYou', 'fontB': 'Roboto'},
            'footer': {'fontA': 'LXGW WenKai TC', 'fontB': 'JetBrains Mono'},
        }
        self.build(fonts=fonts)
        out = self.root / 'build_output'
        html_text = (out / 'index.html').read_text(encoding='utf-8')
        style = re.search(r'<style>(.*?)</style>', html_text, re.S).group(1)
        self.assertIn('--title-font: "Orbitron", "Noto Sans SC", "PingFang SC"', style)
        self.assertIn('--cards-font: "Inter", "Noto Sans SC", "PingFang SC"', style)
        self.assertIn('--global-font: "Roboto", "ZCOOL QingKe HuangYou", "PingFang SC"', style)
        self.assertIn('--footer-font: "JetBrains Mono", "LXGW WenKai TC", "PingFang SC"', style)
        self.assertNotIn("'Brand'", style)
        links = re.findall(r'<link rel="stylesheet" href="(https://fonts\.googleapis\.com/[^"]+)">', html_text)
        decoded = [html.unescape(x) for x in links]
        self.assertEqual(len(decoded), 7)
        self.assertEqual(len(set(decoded)), 7)
        joined = ' '.join(decoded)
        for family in ('Noto+Sans+SC', 'Orbitron', 'Inter', 'ZCOOL+QingKe+HuangYou', 'Roboto', 'LXGW+WenKai+TC', 'JetBrains+Mono'):
            self.assertIn('family=' + family, joined)
        self.assertIn('&amp;display=swap', html_text)
        self.assertEqual((out / 'album_A.html').read_text(encoding='utf-8').count('fonts.googleapis.com/css2?family=Orbitron'), 1)
        self.assertEqual(html_text.count('fonts.googleapis.com/css2?family=Noto+Sans+SC'), 1)

    def test_mixed_online_presets_custom_installed_google_css_and_direct_font_files(self):
        self.add_image('A', 'a.png')
        css_link = 'https://fonts.googleapis.com/css2?family=LXGW+WenKai+TC:wght@300&display=swap'
        font_file = 'https://cdn.example.com/fonts/My%20Mono.woff2?v=2&x=1'
        ttf_file = 'https://cdn.example.com/fonts/Serif.ttf'
        fonts = {
            # 旧 useDedicated:true 已废弃并被忽略，仍然使用这里的新版在线字体 Ma Shan Zheng + Inter
            'header': {'fontA': 'Ma Shan Zheng', 'fontB': 'Inter', 'useDedicated': True},
            'cards': {'fontA': '微软雅黑', 'fontB': 'Georgia'},
            'global': {'fontA': css_link, 'fontB': font_file},
            'footer': {'fontA': ttf_file, 'fontB': ''},
        }
        self.build(fonts=fonts)
        html_text = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        style = re.search(r'<style>(.*?)</style>', html_text, re.S).group(1)
        self.assertIn('--title-font: "Inter", "Ma Shan Zheng", "PingFang SC"', style)
        self.assertIn('--cards-font: "Georgia", "微软雅黑", "PingFang SC"', style)
        self.assertNotIn("'Brand'", style)
        # 直链字体用与 HomePage 相同 FNV 命名；英文数字字体排在中文字体前
        self.assertIn('"global-font-b-', style)
        self.assertIn('"LXGW WenKai TC", "PingFang SC"', style)
        self.assertIn('--footer-font: "footer-font-a-', style)
        # Google Fonts 链接：两个预设 + 自定义 CSS 链接；直链字体用 @font-face
        links = [html.unescape(x) for x in re.findall(r'<link rel="stylesheet" href="(https://fonts\.googleapis\.com/[^"]+)">', html_text)]
        self.assertEqual(links, [
            build_gallery.GOOGLE_FONT_URLS['Inter'],
            build_gallery.GOOGLE_FONT_URLS['Ma Shan Zheng'],
            css_link,
        ])
        self.assertIn('@font-face { font-family: "global-font-b-', style)
        self.assertIn(f'src: url("{font_file}") format("woff2"); font-display: swap;', style)
        self.assertIn(f'src: url("{ttf_file}") format("truetype"); font-display: swap;', style)
        self.assertIn('@font-face { font-family: "footer-font-a-', style)
        self.assertNotIn('&amp;x=1', style)
        self.assertIn('global-font-a-ax82fn', GalleryBuilder._runtime_font_name('https://cdn.example.com/fonts/Mono.woff2?v=2', 'global', 'a'))
        self.assertIn('global-font-b-ax82fn', GalleryBuilder._runtime_font_name('https://cdn.example.com/fonts/Mono.woff2?v=2', 'global', 'b'))

    def test_invalid_or_injected_font_values_are_ignored_safely(self):
        self.add_image('A', 'a.png')
        fonts = {
            'header': {'fontA': 'Arial; } body { display:none', 'fontB': 'javascript:alert(1)', 'useDedicated': True},
            'cards': {'fontA': 'https://evil.example/font.css', 'fontB': 'https://fonts.googleapis.com/css2?family=Bad" onload="x'},
            'global': {'fontA': 'https://cdn.example.com/x.woff2?x="><script>alert(1)</script>', 'fontB': 'Bad/Name', 'useDedicated': 'yes'},
            'footer': {'fontA': 'x' * 501, 'fontB': 123},
        }
        self.build(fonts=fonts, **{'title-font': "Brand</style><script>alert('legacy')</script>"})
        html_text = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        self.assertEqual(html_text.count('</style>'), 1)
        style = re.search(r'<style>(.*?)</style>', html_text, re.S).group(1)
        fallback = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", system-ui, -apple-system, BlinkMacSystemFont, sans-serif'
        # 新版字体全非法时忽略该值并回退系统字体栈；旧 Brand 字段直接废弃，不进入输出
        for var in ('--title-font', '--cards-font', '--global-font', '--footer-font'):
            self.assertIn(f'{var}: {fallback};', style)
        self.assertNotIn('Brand', html_text)
        self.assertNotIn('legacy', html_text)
        self.assertNotIn('<script>', html_text.replace('&lt;script&gt;', ''))
        self.assertEqual(html_text.count('<link rel="stylesheet" href="https://fonts.googleapis.com'), 0)
        self.assertNotIn('evil.example', html_text)
        self.assertNotIn('javascript:', html_text)
        self.assertNotIn('display:none', style)
        self.assertNotIn('onload', html_text)
        self.assertNotIn('@font-face', style)

    def test_legacy_font_fields_are_ignored_in_favor_of_new_online_defaults(self):
        self.add_image('A', 'a.png')
        self.build(**{'title-font': 'Georgia, serif', 'global-font': 'Arial, sans-serif', 'footer-font': ''})
        html_text = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        style = re.search(r'<style>(.*?)</style>', html_text, re.S).group(1)
        for var in ('--title-font', '--cards-font', '--global-font', '--footer-font'):
            self.assertIn(f'{var}: "Orbitron", "Noto Sans SC", "PingFang SC"', style)
        self.assertNotIn('Georgia', style)
        self.assertNotIn('Arial, sans-serif', style)
        css = (self.root / 'build_output' / 'style.css').read_text(encoding='utf-8')
        self.assertIn('font-family: var(--cards-font, var(--global-font));', css)


class EscapingAndUrlTests(GalleryTestBase):
    def test_malicious_names_are_escaped_and_links_resolve(self):
        self.add_image('01-相册<img src=x onerror=alert(1)>', 'evil" onerror="alert(1).png')
        self.add_image('A#B', 'c#1.png')
        self.add_image('a b', 'x.png')
        self.add_image('a_b', 'y.png')
        self.build()
        out = self.root / 'build_output'

        index_path = out / 'index.html'
        index = index_path.read_text(encoding='utf-8')
        self.assertNotIn('<img src=x', index)
        self.assertNotIn('onerror="alert', index)
        self.assertIn('&lt;img src=x onerror=alert(1)&gt;', index)

        album_links = re.findall(r'<a href="(album_[^"]+)">', index)
        self.assertEqual(len(album_links), 4)
        self.assertEqual(len(set(album_links)), 4, '空格/下划线相册不能生成同名页面')
        for link in album_links:
            self.assertIsNone(re.search(r'[#?<>"\s]', link), link)
            page = out / urllib.parse.unquote(html.unescape(link))
            self.assertTrue(page.is_file(), page)
            content = page.read_text(encoding='utf-8')
            self.assertNotIn('onerror="alert', content)
            self.assertNotIn('<img src=x', content)
            media_links = re.findall(r'<a href="(media_[^"]+)">', content)
            self.assertEqual(len(media_links), 1)
            self.assertIsNone(re.search(r'[#?<>"\s]', media_links[0]), media_links[0])
            self.assertTrue((out / urllib.parse.unquote(media_links[0])).is_file())
            media_page = (out / urllib.parse.unquote(media_links[0])).read_text(encoding='utf-8')
            self.assertNotIn('const mediaUrl', media_page)
            self.assertNotRegex(media_page, r'<h2>[^<]*<img')

        # 顶层页面文件名都必须是安全的，不含引号/尖括号/#/空格
        for page in out.glob('*.html'):
            self.assertIsNone(re.search(r'[#<>"\s]', page.name), page.name)

        hash_album = out / ('album_g-' + build_gallery.hashlib.sha1('A#B'.encode()).hexdigest()[:12] + '.html')
        self.assertTrue(hash_album.is_file())
        hash_html = hash_album.read_text(encoding='utf-8')
        self.assertIn('src="_thumbs/', hash_html)
        self.assertIn('href="media_g-', hash_html)
        # 媒体详情页引用原图，路径段都被正确编码
        media_page = next(p for p in out.glob('media_g-*.html') if 'A%23B' in p.read_text(encoding='utf-8') or 'A#B' in p.read_text(encoding='utf-8'))
        media_html = media_page.read_text(encoding='utf-8')
        self.assertIn('src="A%23B/c%231.png"', media_html)
        self.assertIn('data-media-url="A%23B/c%231.png"', media_html)
        self.assertIn('>A#B</a>', media_html)
        self.assertTrue((out / 'A#B' / 'c#1.png').is_file())

        # 空格相册与下划线相册分别可访问到各自的图片（详情页引用原图 URL 与复制链接数据）
        media_pages = [p.read_text(encoding='utf-8') for p in out.glob('media_*.html')]
        self.assertTrue(any('data-media-url="a%20b/x.png"' in v for v in media_pages))
        self.assertTrue(any('a_b/y.png' in v for v in media_pages))

    def test_chinese_names_are_percent_encoded_but_keep_legacy_page_names(self):
        self.add_image('精选', '风景 1.png')
        self.build()
        out = self.root / 'build_output'
        album = out / 'album_精选.html'
        self.assertTrue(album.is_file())
        content = album.read_text(encoding='utf-8')
        self.assertIn('href="media_%E7%B2%BE%E9%80%89_0_', content)
        media_page = next(out.glob('media_*.html'))
        html_text = media_page.read_text(encoding='utf-8')
        self.assertIn('src="%E7%B2%BE%E9%80%89/%E9%A3%8E%E6%99%AF%201.png"', html_text)
        self.assertTrue((out / '精选' / '风景 1.png').is_file())


class BuildRobustnessTests(GalleryTestBase):
    def test_empty_gallery_still_produces_valid_index(self):
        self.build()
        out = self.root / 'build_output'
        index = (out / 'index.html').read_text(encoding='utf-8')
        self.assertIn('暂无相册', index)
        self.assertNotIn('pagination-container', index)
        self.assertFalse(list(out.glob('album_*.html')))
        self.assertTrue((out / '.gallery-build.json').is_file())

    def test_rebuild_removes_stale_files(self):
        first = self.add_image('A', 'old.png')
        self.build()
        out = self.root / 'build_output'
        self.assertTrue((out / 'A' / 'old.png').is_file())
        old_pages = {p.name for p in out.glob('media_*.html')}
        first.unlink()
        self.add_image('A', 'new.png')
        GalleryBuilder(self.root / 'config.json').build()
        self.assertFalse((out / 'A' / 'old.png').exists())
        self.assertTrue((out / 'A' / 'new.png').is_file())
        new_pages = {p.name for p in out.glob('media_*.html')}
        self.assertEqual(len(new_pages), 1)
        self.assertNotEqual(old_pages, new_pages)
        index = (out / 'index.html').read_text(encoding='utf-8')
        self.assertIn('1 张图片', index)

    def test_refuses_to_wipe_project_or_input(self):
        config_path = self.write_config(output='./')
        with self.assertRaises(ValueError):
            GalleryBuilder(config_path).build()
        self.assertTrue(config_path.is_file())
        self.assertTrue((self.root / 'build_output').exists() is False)

        config_path = self.write_config(output='..')
        with self.assertRaises(ValueError):
            GalleryBuilder(config_path).build()
        self.assertTrue(config_path.is_file())

    def test_refuses_to_wipe_unrelated_existing_directory(self):
        out = self.root / 'out'
        out.mkdir()
        (out / 'keep.txt').write_text('important', encoding='utf-8')
        config_path = self.write_config(output='./out')
        with self.assertRaises(RuntimeError):
            GalleryBuilder(config_path).build()
        self.assertEqual((out / 'keep.txt').read_text(encoding='utf-8'), 'important')

    def test_accepts_legacy_output_directory_without_marker(self):
        out = self.root / 'build_output'
        out.mkdir()
        for name in ('index.html', 'style.css', 'enhancements.js'):
            (out / name).write_text('legacy', encoding='utf-8')
        (out / 'stale.html').write_text('stale', encoding='utf-8')
        self.add_image('A', 'a.png')
        GalleryBuilder(self.write_config()).build()
        self.assertFalse((out / 'stale.html').exists())
        self.assertTrue((out / '.gallery-build.json').is_file())
        self.assertIn('测试画廊', (out / 'index.html').read_text(encoding='utf-8'))

    def test_copy_failure_fails_the_build(self):
        self.add_image('A', 'a.png')
        config_path = self.write_config()
        with mock.patch.object(build_gallery.shutil, 'copy2', side_effect=OSError('disk full')):
            with self.assertRaisesRegex(RuntimeError, '复制媒体文件失败'):
                GalleryBuilder(config_path).build()

    def test_broken_image_falls_back_to_original(self):
        self.add_image('A', 'broken.png', data=b'this is not a png')
        self.build()
        out = self.root / 'build_output'
        album = (out / 'album_A.html').read_text(encoding='utf-8')
        self.assertIn('src="A/broken.png"', album)
        self.assertFalse((out / '_thumbs').exists())
        self.assertTrue((out / 'A' / 'broken.png').is_file())

    def test_gallery_without_media_directories_is_skipped(self):
        (self.root / '空目录').mkdir()
        (self.root / 'notes.txt').write_text('not media', encoding='utf-8')
        self.build()
        index = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        self.assertIn('暂无相册', index)
        self.assertNotIn('album_', index)



class FooterRenderingTests(GalleryTestBase):
    def _without_admin_env(self):
        for key in list(os.environ):
            if key.startswith('GALLERY_ADMIN_') or key in ('GALLERY_CONTENT_BRANCH', 'GITHUB_REPOSITORY'):
                os.environ.pop(key)

    def test_default_footer_matches_homepage_two_line_style_on_all_pages(self):
        self.add_image('A', 'a.png')
        with mock.patch.dict(os.environ, {}, clear=False):
            self._without_admin_env()
            self.build()
        out = self.root / 'build_output'
        pages = [out / 'index.html', out / 'album_A.html'] + list(out.glob('media_*.html'))
        self.assertGreaterEqual(len(pages), 3)
        for page in pages:
            html_text = page.read_text(encoding='utf-8')
            self.assertIn('<footer class="site-footer">', html_text, page.name)
            self.assertIn('Copyright © 2020-%s' % datetime.now().year, html_text)
            self.assertIn('class="footer-inline-link footer-site-link">TEST.GALLERY</a>', html_text)
            self.assertIn('Powered by <a href="https://gw124.com/"', html_text)
            self.assertIn('class="footer-inline-link footer-powered-link">Wen</a>', html_text)
            self.assertIn('<nav class="footer-second-line" aria-label="页脚链接">', html_text)
            for name, url, icon in (
                ('Github', 'https://github.com/GWen124', 'Github'),
                ('Blog', 'https://blog.gw124.com/', 'Blog'),
                ('Email', 'mailto:admin@gw124.com', 'Envelope'),
                ('Telegram', 'https://t.me/WenGe124_Bot', 'Telegram'),
            ):
                self.assertIn(re.escape(f'<span>{name}</span>'), html_text)
                self.assertIn(f'href="{url}"', html_text)
            self.assertEqual(html_text.count('class="footer-link"'), 4)
            self.assertEqual(html_text.count('class="footer-link-icon-svg"'), 4)
            self.assertNotIn('footer-action', html_text)

        icons = json.loads((out / 'assets/icons/footer-icons.json').read_text(encoding='utf-8'))
        github_body = icons['icons']['Github']['body']
        self.assertIn(github_body, (out / 'index.html').read_text(encoding='utf-8'))

    def test_custom_footer_links_support_order_hide_icons_fallback_and_escaping(self):
        self.add_image('A', 'a.png')
        links = [
            {'name': 'GitHub <主站>', 'url': 'https://github.com/GWen124?a=1&b=2', 'icon': 'Github', 'enabled': True},
            {'name': 'Hidden Star', 'url': 'https://hidden.example/', 'icon': 'Star', 'enabled': False},
            {'name': 'Unknown icon', 'url': 'mailto:a@b.com', 'icon': 'NotARealIcon', 'enabled': True},
            {'name': 'Bad scheme', 'url': 'javascript:alert(1)', 'icon': 'Github', 'enabled': True},
            {'name': 'Quote " link', 'url': 'https://example.com/a"b', 'icon': 'xicon:Rss', 'enabled': True},
            {'name': '<script>alert(1)</script>', 'url': 'https://x.test/', 'icon': 'Star', 'enabled': True},
        ]
        with mock.patch.dict(os.environ, {}, clear=False):
            self._without_admin_env()
            self.build(**{'footer-social': {'secondLineEnabled': True, 'links': links}})
        out = self.root / 'build_output'
        html_text = (out / 'index.html').read_text(encoding='utf-8')
        self.assertEqual(html_text.count('class="footer-link"'), 4)
        self.assertEqual(html_text.count('class="footer-link-icon-svg"'), 4)
        self.assertIn('GitHub &lt;主站&gt;', html_text)
        self.assertIn('href="https://github.com/GWen124?a=1&amp;b=2"', html_text)
        self.assertIn('Quote &quot; link', html_text)
        self.assertIn('href="https://example.com/a&quot;b"', html_text)
        self.assertIn('&lt;script&gt;alert(1)&lt;/script&gt;', html_text)
        self.assertNotIn('<script>alert(1)</script>', html_text)
        self.assertNotIn('Hidden Star', html_text)
        self.assertNotIn('hidden.example', html_text)
        self.assertNotIn('Bad scheme', html_text)
        self.assertNotIn('javascript:', html_text)
        icon_file = Path(__file__).resolve().parent.parent / 'assets' / 'icons' / 'footer-icons.json'
        icons = json.loads(icon_file.read_text(encoding='utf-8'))
        # 未知图标和 xicon: 前缀都按 HomePage 的解析规则处理：未知回退 Link，前缀被去掉
        self.assertGreaterEqual(html_text.count(icons['icons']['Link']['body']), 1)
        self.assertIn(icons['icons']['Rss']['body'], html_text)
        self.assertIn(icons['icons']['Github']['body'], html_text)
        self.assertIn(icons['icons']['Star']['body'], html_text)

    def test_footer_second_line_toggle_and_admins_keep_login_entry(self):
        self.add_image('A', 'a.png')
        disabled_links = {'secondLineEnabled': False, 'links': [
            {'name': 'Should Hide', 'url': 'https://hide.example/', 'icon': 'Star', 'enabled': True},
        ]}
        with mock.patch.dict(os.environ, {}, clear=False):
            self._without_admin_env()
            self.build(**{'footer-social': disabled_links})
        out = self.root / 'build_output'
        html_text = (out / 'index.html').read_text(encoding='utf-8')
        self.assertIn('Copyright © 2020-', html_text)
        self.assertNotIn('footer-second-line', html_text)
        self.assertNotIn('Should Hide', html_text)
        self.assertNotIn('hide.example', html_text)

        env = {'GALLERY_ADMIN_CLIENT_ID': 'client-public', 'GALLERY_ADMIN_WORKER_URL': 'https://gallery-oauth.example.workers.dev'}
        with mock.patch.dict(os.environ, env):
            self.build(**{'footer-social': disabled_links})
        html_text = (out / 'index.html').read_text(encoding='utf-8')
        self.assertIn('<nav class="footer-second-line" aria-label="页脚链接">', html_text)
        self.assertNotIn('Should Hide', html_text)
        self.assertEqual(html_text.count('class="footer-link"'), 0)
        # HomePage 风格：Login 直接发起 OAuth，登录后由 enhancements.js 切换为 Settings + Exit
        self.assertEqual(html_text.count('class="footer-link footer-action"'), 3)
        self.assertIn('href="admin/?login=1" class="footer-link footer-action" data-footer-auth="login" data-oauth-ready="1"', html_text)
        self.assertIn('<span>Login</span>', html_text)
        self.assertIn('href="admin/" class="footer-link footer-action" data-footer-auth="settings"', html_text)
        self.assertIn('data-footer-auth="settings" title="打开 Gallery 管理后台" hidden>', html_text)
        self.assertIn('<span>Settings</span>', html_text)
        self.assertIn('<button type="button" class="footer-link footer-action" data-footer-auth="logout"', html_text)
        self.assertIn('data-footer-auth="logout" title="退出管理员登录" hidden>', html_text)
        self.assertIn('<span>Exit</span>', html_text)
        icons = json.loads(Path(__file__).resolve().parent.parent.joinpath('assets/icons/footer-icons.json').read_text(encoding='utf-8'))
        for icon_name in ('SignInAlt', 'Cog', 'SignOutAlt'):
            self.assertIn(icons['icons'][icon_name]['body'], html_text)
        # hidden 的 Settings / Exit 仍带 hidden 属性，只由脚本在已登录时显示
        self.assertIn('[hidden]', (out / 'style.css').read_text(encoding='utf-8'))

        # 只配置了 Worker URL、还缺 Client ID：第二行仍显示 Login 入口，但不标记为 OAuth 就绪，也不自动跳转
        partial_env = {'GALLERY_ADMIN_WORKER_URL': 'https://gallery-oauth.example.workers.dev'}
        with mock.patch.dict(os.environ, partial_env, clear=False):
            self._without_admin_env()
            os.environ.update(partial_env)
            self.build(**{'footer-social': disabled_links})
        partial_html = (out / 'index.html').read_text(encoding='utf-8')
        self.assertIn('href="admin/" class="footer-link footer-action" data-footer-auth="login" data-oauth-ready="0"', partial_html)
        self.assertIn('data-footer-auth="settings"', partial_html)
        self.assertNotIn('href="admin/?login=1"', partial_html)

    def test_footer_links_empty_or_malformed_and_first_line_escaping(self):
        self.add_image('A', 'a.png')
        with mock.patch.dict(os.environ, {}, clear=False):
            self._without_admin_env()
            self.build(footer='F & <G>', **{'footer-link': 'javascript:alert(1)', 'footer-social': {'secondLineEnabled': True, 'links': []}})
        html_text = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        self.assertIn('F &amp; &lt;G&gt;', html_text)
        self.assertIn('class="footer-inline-link footer-site-link">F &amp; &lt;G&gt;</a>', html_text)
        self.assertNotIn('javascript:alert(1)', html_text)
        # 第一行链接危险协议回退 #
        self.assertIn('<a href="#" target="_blank" rel="noopener noreferrer" class="footer-inline-link footer-site-link">', html_text)
        self.assertNotIn('footer-second-line', html_text)
        self.assertNotIn('class="footer-link"', html_text)
        self.assertIn('Copyright © 2020-', html_text)


class PaginationMarkupTests(GalleryTestBase):
    def test_pagination_is_hidden_by_default_and_has_no_hardcoded_count(self):
        for i in range(1, 11):
            self.add_image(f'{i:02d}-相册{i}', 'a.png', color=(i * 20, 100, 150))
        self.build()
        out = self.root / 'build_output'
        index = (out / 'index.html').read_text(encoding='utf-8')
        self.assertEqual(index.count('<div class="album" data-page="1">'), 10)
        self.assertNotIn('共 10 项', index)
        self.assertNotIn('显示 1-9 项', index)
        self.assertIn('<div class="pagination-container" hidden>', index)
        self.assertIn('<span id="pagination-info"></span>', index)
        # 10 个相册各自一页 + 首页 + 10 张媒体详情页
        self.assertEqual(len(list(out.glob('album_*.html'))), 10)
        self.assertEqual(len(list(out.glob('media_*.html'))), 10)

        js = (out / 'enhancements.js').read_text(encoding='utf-8')
        self.assertNotIn('fetch(', js)
        self.assertNotIn('innerHTML', js)
        self.assertNotIn('GALLERY.GW124.TOP', js)
        self.assertNotIn('config.json', js)
        self.assertIn('document.baseURI', js)
        # 一屏一页：脚本启用 viewport-ready，固定每页 6 项（桌面 3列×2行，手机/平板 2列×3行），页码窗口 + 省略号；不再整页 scrollTo
        self.assertIn("classList.add('gallery-viewport-ready')", js)
        self.assertIn('var PAGE_SIZE = 6;', js)
        self.assertRegex(index, r'<link rel="stylesheet" href="style\.css\?v=[0-9a-f]{12}">')
        self.assertRegex(index, r'<script src="enhancements\.js\?v=[0-9a-f]{12}"></script>')
        self.assertIn('function computePageLayout()', js)
        self.assertIn('var cols = width >= 1000 ? 3 : 2;', js)
        self.assertIn('var rows = Math.ceil(PAGE_SIZE / cols);', js)
        self.assertIn("setProperty('--gallery-cols'", js)
        self.assertIn("setProperty('--gallery-rows-active'", js)
        self.assertIn('pagination-ellipsis', js)
        self.assertNotIn('window.scrollTo', js)
        css = (out / 'style.css').read_text(encoding='utf-8')
        self.assertIn('[hidden]', css)
        self.assertIn('html.gallery-viewport-ready body', css)
        self.assertIn('height: 100dvh', css)
        self.assertIn('overflow: hidden', css)
        self.assertIn('repeat(var(--gallery-cols', css)
        self.assertIn('repeat(var(--gallery-rows-active', css)
        self.assertIn('.pagination-ellipsis', css)



class ManualAlbumOrderTests(GalleryTestBase):
    def setUp(self):
        super().setUp()
        # 带序号与不带序号混合，准备不同的媒体数量
        for name in ('a.png', 'b.png', 'c.png'):
            self.add_image('03-Gamma', name)
        self.add_image('01-Zeta', 'a.png')
        for name in ('a.png', 'b.png'):
            self.add_image('02-Alpha', name)
        for name in ('a.png', 'b.png', 'c.png'):
            self.add_image('Delta', name)
        self.add_image('beta', 'a.png')

    def sorted_names(self, **overrides):
        builder = GalleryBuilder(self.write_config(**overrides))
        return [album['name'] for album in builder.scan_gallery()]

    def test_without_manual_order_uses_default_numeric_then_name(self):
        expected = ['01-Zeta', '02-Alpha', '03-Gamma', 'Delta', 'beta']
        self.assertEqual(self.sorted_names(), expected)
        self.assertEqual(self.sorted_names(**{'album-order': []}), expected)
        # 旧 album-sort 方案字段已被移除，不再影响排序
        self.assertEqual(self.sorted_names(**{'album-sort': 'name-desc'}), expected)
        self.assertEqual(self.sorted_names(**{'album-sort': 'count-desc'}), expected)

    def test_manual_order_places_listed_albums_first_in_exact_order(self):
        self.assertEqual(
            self.sorted_names(**{'album-order': ['beta', '03-Gamma', 'Delta']}),
            ['beta', '03-Gamma', 'Delta', '01-Zeta', '02-Alpha'],
        )
        self.assertEqual(
            self.sorted_names(**{'album-order': ['Video', 'Animation', '03-Gamma', 'Delta', '02-Alpha', 'beta']}),
            ['03-Gamma', 'Delta', '02-Alpha', 'beta', '01-Zeta'],
        )

    def test_unknown_duplicate_and_malformed_entries_are_ignored(self):
        self.assertEqual(
            self.sorted_names(**{'album-order': ['beta', 'MissingAlbum', 123, '../bad', '', 'beta', '03-Gamma']}),
            ['beta', '03-Gamma', '01-Zeta', '02-Alpha', 'Delta'],
        )
        default = ['01-Zeta', '02-Alpha', '03-Gamma', 'Delta', 'beta']
        self.assertEqual(self.sorted_names(**{'album-order': 'beta-first'}), default)
        self.assertEqual(self.sorted_names(**{'album-order': [None, {}, '/absolute']}), default)

    def test_built_index_uses_manual_order_and_ignores_old_sort_mode(self):
        self.build(**{'album-sort': 'count-desc', 'album-order': ['beta', '03-Gamma', 'Delta']})
        index = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        titles = re.findall(r'<h3 class="album-title">([^<]+)</h3>', index)
        self.assertEqual(titles, ['beta', 'Gamma', 'Delta', 'Zeta', 'Alpha'])

    def test_manual_order_controls_responsive_pagination_order(self):
        self.build(**{'album-order': ['Delta', 'beta', '03-Gamma', '02-Alpha', '01-Zeta']})
        index = (self.root / 'build_output' / 'index.html').read_text(encoding='utf-8')
        self.assertEqual(re.findall(r'<h3 class="album-title">([^<]+)</h3>', index), ['Delta', 'beta', 'Gamma', 'Alpha', 'Zeta'])
        # 静态 HTML 仍完整输出，由前端每页显示 6 个；手动顺序决定 DOM 次序
        self.assertEqual(index.count('<div class="album" data-page="1">'), 5)


if __name__ == '__main__':
    unittest.main()
