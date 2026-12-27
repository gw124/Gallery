#!/usr/bin/env python3
"""
自定义图片画廊生成器
替代Thumbsup，提供完全自定义的静态网站生成。

设计约定：
- 每次构建都是干净构建（输出目录会重建），不依赖文件时间戳判断增量。
- 所有来自配置、目录名、文件名的内容在写入 HTML 前都会被转义。
- 用于 URL 的相册名/文件名逐段做百分号编码；页面文件名只使用安全字符。
- 字体、页脚、版权年份在构建期写入 HTML，不再由浏览器读取 config.json 二次覆盖。
"""

from __future__ import annotations

import argparse
import base64
import hashlib
import html as html_lib
import json
import os
import re
import shutil
import time
import urllib.parse
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime
from pathlib import Path
from urllib.parse import urlsplit

try:  # Pillow 用于生成缩略图；缺失时降级为直接使用原图
    from PIL import Image, ImageOps
except ImportError:  # pragma: no cover - requirements.txt 中已声明 Pillow
    Image = ImageOps = None


VIDEO_EXTENSIONS = {'.mp4', '.avi', '.mov', '.wmv', '.flv', '.webm', '.mkv', '.m4v'}
IMAGE_EXTENSIONS = {'.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.tiff', '.svg'}

VIDEO_MIME_TYPES = {
    '.mp4': 'video/mp4',
    '.m4v': 'video/mp4',
    '.webm': 'video/webm',
    '.mov': 'video/quicktime',
    '.avi': 'video/x-msvideo',
    '.wmv': 'video/x-ms-wmv',
    '.flv': 'video/x-flv',
    '.mkv': 'video/x-matroska',
}

# Pillow 能读取并重新编码为 WebP 的栅格格式（SVG 不支持；GIF 取第一帧）
THUMBNAIL_EXTENSIONS = {'.jpg', '.jpeg', '.png', '.gif', '.bmp', '.webp', '.tiff'}
THUMBNAIL_DIR = '_thumbs'
THUMBNAIL_MAX_SIZE = (800, 800)
THUMBNAIL_QUALITY = 82

DEFAULT_FAVICON = './assets/favicon.svg'
GUEST_PASSWORD_RE = re.compile(r'^pbkdf2-sha256\$(\d+)\$([A-Za-z0-9_-]{16,})\$([A-Za-z0-9_-]{32,})$')
GUEST_MAX_FILE_MB = 25
GUEST_MAX_FILES_PER_BATCH = 30
BUILD_MARKER = '.gallery-build.json'
BUILD_FORMAT_VERSION = 2


# 在线字体（参考 HomePage fontSettings）：预设名 → Google Fonts CSS；四个区域对应 Gallery 实际界面
GOOGLE_FONT_URLS = {
    'Noto Sans SC': 'https://fonts.googleapis.com/css2?family=Noto+Sans+SC:wght@100..900&display=swap',
    'ZCOOL QingKe HuangYou': 'https://fonts.googleapis.com/css2?family=ZCOOL+QingKe+HuangYou&display=swap',
    'Ma Shan Zheng': 'https://fonts.googleapis.com/css2?family=Ma+Shan+Zheng&display=swap',
    'LXGW WenKai TC': 'https://fonts.googleapis.com/css2?family=LXGW+WenKai+TC:wght@300;400;700&display=swap',
    'Orbitron': 'https://fonts.googleapis.com/css2?family=Orbitron:wght@400..900&display=swap',
    'Inter': 'https://fonts.googleapis.com/css2?family=Inter:wght@300..800&display=swap',
    'Roboto': 'https://fonts.googleapis.com/css2?family=Roboto:wght@300;400;500;700&display=swap',
    'JetBrains Mono': 'https://fonts.googleapis.com/css2?family=JetBrains+Mono:wght@400;500;700&display=swap',
    'Montserrat': 'https://fonts.googleapis.com/css2?family=Montserrat:wght@300..800&display=swap',
    'Poppins': 'https://fonts.googleapis.com/css2?family=Poppins:wght@300;400;500;600;700&display=swap',
}
FONT_REGION_KEYS = ('header', 'cards', 'global', 'footer')
FONT_PRESET_CANONICAL = {name.lower(): name for name in GOOGLE_FONT_URLS}
FONT_SYSTEM_FALLBACK = [
    '"PingFang SC"', '"Hiragino Sans GB"', '"Microsoft YaHei"', 'system-ui', '-apple-system', 'BlinkMacSystemFont', 'sans-serif',
]

# 只允许字母/数字/下划线/点/连字符/空格/中日韩等 Unicode 文字作为“可读的”页面文件名
LEGACY_KEY_RE = re.compile(r'^[\w.\- ]+$')

VIDEO_PLACEHOLDER_SVG = '''<svg width="400" height="300" viewBox="0 0 400 300" fill="none" xmlns="http://www.w3.org/2000/svg">
<rect width="400" height="300" fill="#f0f0f0"/>
<circle cx="200" cy="150" r="30" fill="#333"/>
<path d="M185 135L215 150L185 165V135Z" fill="white"/>
<text x="200" y="200" text-anchor="middle" fill="#666" font-family="Arial" font-size="16">视频文件</text>
</svg>'''
VIDEO_PLACEHOLDER_URL = 'data:image/svg+xml;base64,' + base64.b64encode(
    VIDEO_PLACEHOLDER_SVG.encode('utf-8')
).decode('ascii')

# Footer 第二行默认社交链接（与 HomePage 的 bundledFooterSettings 默认值一致）
DEFAULT_FOOTER_LINKS = [
    {'name': 'Github', 'url': 'https://github.com/GWen124', 'icon': 'Github', 'enabled': True},
    {'name': 'Blog', 'url': 'https://blog.gw124.com/', 'icon': 'Blog', 'enabled': True},
    {'name': 'Email', 'url': 'mailto:admin@gw124.com', 'icon': 'Envelope', 'enabled': True},
    {'name': 'Telegram', 'url': 'https://t.me/WenGe124_Bot', 'icon': 'Telegram', 'enabled': True},
]
_FOOTER_ICON_CACHE = {}

PAGINATION_SVG_PREV = '''<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <polyline points="15,18 9,12 15,6"></polyline>
                    </svg>'''
PAGINATION_SVG_NEXT = '''<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                        <polyline points="9,18 15,12 9,6"></polyline>
                    </svg>'''
COPY_ICON_SVG = '''<svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" aria-hidden="true">
                            <rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect>
                            <path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path>
                        </svg>'''


def escape(value) -> str:
    """转义 HTML 文本和属性值（包含单双引号）。"""
    return html_lib.escape(str(value), quote=True)


def quote_segment(value) -> str:
    """把单个路径段编码为 URL 片段（/ 也编码，避免注入额外路径层级）。"""
    return urllib.parse.quote(str(value), safe='')


def is_within(child: Path, parent: Path) -> bool:
    """child 是否等于 parent 或位于 parent 之内（兼容 Python 3.8）。"""
    try:
        Path(child).resolve().relative_to(Path(parent).resolve())
        return True
    except ValueError:
        return False


class GalleryBuilder:
    def __init__(self, config_path=None):
        self.project_dir = Path(__file__).resolve().parent
        if config_path is None:
            config_path = self.project_dir / 'config.json'
        else:
            config_path = Path(config_path).expanduser()
        self.config_path = Path(config_path).resolve()

        try:
            with open(self.config_path, 'r', encoding='utf-8') as f:
                self.config = json.load(f)
        except json.JSONDecodeError as exc:
            raise ValueError(f'配置文件不是合法的 JSON: {self.config_path}: {exc}') from exc

        if not isinstance(self.config, dict):
            raise ValueError(f'配置文件顶层必须是 JSON 对象: {self.config_path}')

        config_dir = self.config_path.parent
        input_value = self.config.get('input', './')
        output_value = self.config.get('output', './build_output')
        if not isinstance(input_value, str) or not input_value.strip():
            raise ValueError('config.json 的 "input" 必须是非空字符串')
        if not isinstance(output_value, str) or not output_value.strip():
            raise ValueError('config.json 的 "output" 必须是非空字符串')

        def resolve(value: str) -> Path:
            p = Path(value).expanduser()
            return (p if p.is_absolute() else config_dir / p).resolve()

        self.input_dir = resolve(input_value.strip())
        self.output_dir = resolve(output_value.strip())

        self.title = self._as_text(self.config.get('title'), 'Image Gallery')
        self.footer = self._as_text(self.config.get('footer'), 'Gallery')
        self.footer_link = self._as_text(self.config.get('footer-link'), '#')
        self.favicon = self._normalise_favicon(self.config.get('favicon', DEFAULT_FAVICON))
        self.guest_upload_albums = []

        # 版权起始年份（旧 start-year 字段已移除，仅读取 start-date）
        self.start_date = self.config.get('start-date', None)

    @staticmethod
    def _normalise_favicon(raw):
        """网页标签图标链接；缺失/留空使用内置 assets/favicon.svg，危险或非法协议回退内置图标。"""
        if raw is None or raw == '':
            return DEFAULT_FAVICON
        if not isinstance(raw, str):
            print('⚠️  警告: favicon 必须是文本链接，已回退内置图标')
            return DEFAULT_FAVICON
        text = raw.strip()
        if not text:
            return DEFAULT_FAVICON
        forbidden = set('"\'<>`\\')
        if len(text) > 2048 or any(ch.isspace() or ord(ch) < 32 or ch in forbidden for ch in text):
            print('⚠️  警告: favicon 链接包含非法字符或过长，已回退内置图标')
            return DEFAULT_FAVICON
        if text.startswith('//'):
            text = 'https:' + text
        parsed = urlsplit(text)
        scheme = parsed.scheme.lower()
        if scheme in ('http', 'https'):
            try:
                hostname = parsed.hostname
            except ValueError:
                hostname = None
            if not hostname or parsed.username is not None or parsed.password is not None:
                print('⚠️  警告: favicon 的 http(s) 链接无效，已回退内置图标')
                return DEFAULT_FAVICON
            return text
        if scheme or text.startswith('/\\') or '\\' in text:
            print(f'⚠️  警告: favicon 只允许 http(s) 或站内相对路径，已忽略: {text}')
            return DEFAULT_FAVICON
        return text

    def favicon_tag(self):
        """生成 <link rel="icon">；已知图片后缀带 MIME type，未知后缀交给浏览器判断。"""
        href = self.favicon
        suffix = Path(urlsplit(href).path).suffix.lower()
        mime = {'.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon', '.gif': 'image/gif',
                '.webp': 'image/webp', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg'}.get(suffix, '')
        type_attr = f' type="{mime}"' if mime else ''
        return f'    <link rel="icon" href="{escape(href)}"{type_attr}>\n'

    @staticmethod
    def _as_text(value, default: str) -> str:
        if value is None:
            return default
        return value if isinstance(value, str) else str(value)

    # ------------------------------------------------------------------ 版权年份
    def get_copyright_year(self):
        """由 start-date 生成版权年份；支持 YYYY、YYYY-MM-DD、YYYY/MM/DD、YYYY.MM.DD 与整数年份。"""
        current_year = datetime.now().year
        raw_date = self.start_date
        if raw_date in (None, ''):
            return str(current_year)
        parsed_year = None
        if isinstance(raw_date, bool):
            parsed_year = None
        elif isinstance(raw_date, int):
            parsed_year = raw_date
        elif isinstance(raw_date, float):
            if raw_date.is_integer():
                parsed_year = int(raw_date)
        elif isinstance(raw_date, str):
            text = raw_date.strip()
            try:
                if '-' in text:
                    parsed_year = datetime.strptime(text, '%Y-%m-%d').year
                elif '/' in text:
                    parsed_year = datetime.strptime(text, '%Y/%m/%d').year
                elif '.' in text:
                    parsed_year = datetime.strptime(text, '%Y.%m.%d').year
                elif text.isdigit():
                    parsed_year = int(text)
            except ValueError:
                parsed_year = None
        if parsed_year is None or not 1 <= parsed_year <= 9999:
            print(f"⚠️  警告: 无法解析start-date '{raw_date}'，将忽略此配置")
            return str(current_year)
        if parsed_year > current_year:
            print(f"⚠️  警告: 开始年份 {parsed_year} 大于当前年份 {current_year}，将使用当前年份")
            return str(current_year)
        if parsed_year == current_year:
            return str(current_year)
        return f"{parsed_year}-{current_year}"

    # ------------------------------------------------------------------ 扫描
    @staticmethod
    def get_media_type(file_path):
        """根据扩展名判断媒体类型。"""
        ext = file_path.suffix.lower()
        if ext in VIDEO_EXTENSIONS:
            return 'video'
        if ext in IMAGE_EXTENSIONS:
            return 'image'
        return 'unknown'

    def parse_album_name(self, folder_name):
        """
        解析相册文件夹名称，提取序号和显示名称。
        支持 "01-相册名"、"001_相册名"、"03.相册名"、"04 相册名"。
        注意：任何以“数字+分隔符”开头的目录都会被视为带序号，
        例如 "2024-旅行" 的显示名是 "旅行"。
        """
        match = re.match(r'^(\d+)[-_.\s]+(.+)$', folder_name)
        if match:
            return (int(match.group(1)), match.group(2), folder_name)
        return (None, folder_name, folder_name)

    def _normalise_cover(self, cover_path):
        """校验/规范化相册封面配置，拒绝可执行协议。"""
        if not isinstance(cover_path, str):
            return None
        cover_path = cover_path.strip()
        if not cover_path:
            return None
        parsed = urlsplit(cover_path)
        if parsed.scheme.lower() in ('http', 'https'):
            return cover_path
        if cover_path.startswith('//'):
            return 'https:' + cover_path
        if parsed.scheme:
            print(f'⚠️  警告: 忽略不支持的封面地址: {cover_path}')
            return None
        # 相对输出目录的路径；兼容旧配置里以 "/" 开头的写法
        return cover_path.lstrip('/')

    def album_custom_order(self):
        """读取手动排序列表（相册文件夹名）；忽略非字符串、空值、重复和路径式名称。"""
        raw = self.config.get('album-order', [])
        if not isinstance(raw, list):
            print('⚠️  警告: album-order 不是数组，已忽略')
            return []
        order = []
        seen = set()
        for item in raw:
            if not isinstance(item, str):
                continue
            name = item.strip()
            if not name or name in seen or '/' in name or '\\' in name or name.startswith('.') or len(name) > 120:
                continue
            seen.add(name)
            order.append(name)
        return order

    def sort_albums(self, albums):
        """按 config.album-order 的手动顺序排序；未配置时使用默认规则。"""
        def default_key(album):
            # 有序号的按数值升序排在前面，无序号按显示名排序排在后面（旧默认行为）
            return (album['order'] is None, album['order'] if album['order'] is not None else 0,
                    album['display_name'], album['name'])

        order = self.album_custom_order()
        if not order:
            return sorted(albums, key=default_key)
        ranks = {name: index for index, name in enumerate(order)}
        missing = len(ranks)
        return sorted(albums, key=lambda a: (ranks.get(a['name'], missing),) + default_key(a))

    def scan_gallery(self):
        """扫描输入目录顶层的相册文件夹。"""
        galleries_config = self.config.get('galleries', {})
        if not isinstance(galleries_config, dict):
            print('⚠️  警告: galleries 配置不是对象，已忽略')
            galleries_config = {}

        reserved_names = {'assets', 'themes', 'admin', 'tests', 'cloudflare-worker', 'guest-upload'}
        reserved_dirs = {(self.project_dir / name).resolve() for name in reserved_names}
        reserved_dirs.update((self.input_dir / name).resolve() for name in reserved_names)
        albums = []

        for item in sorted(self.input_dir.iterdir(), key=lambda p: p.name):
            if not item.is_dir():
                continue
            # 跳过隐藏目录（.git/.github/.venv ...）以及项目自身的程序/测试/主题/资源目录
            if item.name.startswith('.'):
                continue
            if item.resolve() in reserved_dirs:
                continue
            if is_within(item.resolve(), self.output_dir):
                continue

            order, display_name, folder_name = self.parse_album_name(item.name)
            album = {
                'name': item.name,
                'display_name': display_name,
                'order': order,
                'path': item,
                'media': [],
                'thumbnail': None,
                'cover': None,
                'count': 0,
            }

            album_config = galleries_config.get(item.name, {})
            if isinstance(album_config, dict):
                album['cover'] = self._normalise_cover(album_config.get('cover', ''))

            media_files = sorted((p for p in item.iterdir() if p.is_file()), key=lambda p: p.name)
            for media_file in media_files:
                media_type = self.get_media_type(media_file)
                if media_type not in ('image', 'video'):
                    continue
                try:
                    stat = media_file.stat()
                except OSError as exc:
                    print(f'⚠️  警告: 无法读取文件 {media_file}: {exc}')
                    continue
                media_info = {
                    'name': media_file.name,
                    'path': media_file,
                    'type': media_type,
                    'size': stat.st_size,
                    'modified': datetime.fromtimestamp(stat.st_mtime),
                    # URL 中相册名与文件名都逐段编码，# ? % 空格等不会破坏链接
                    'url': f'{quote_segment(item.name)}/{quote_segment(media_file.name)}',
                    'thumb_url': None,  # 图片稍后生成缩略图，失败则回退为原图 URL
                }
                album['media'].append(media_info)
                if album['thumbnail'] is None:
                    album['thumbnail'] = media_info

            album['count'] = len(album['media'])
            if album['count'] > 0:
                albums.append(album)

        # 后台手动排序列表优先；缺失时回退原先的序号优先 + 名称升序
        albums = self.sort_albums(albums)
        self._assign_page_names(albums)
        return albums

    def _assign_page_names(self, albums):
        """
        为每个相册分配唯一、对文件系统/URL 都安全的页面 key。
        - 普通名字（如 Background、"01-精选"）沿用旧的 album_<name>.html 形式，保持已有链接兼容。
        - 含 # ? % 引号 等特殊字符、或与其它相册（忽略大小写）重名的，改用稳定哈希。
        """
        eligible = {}
        candidates = {}
        for album in albums:
            name = album['name']
            if LEGACY_KEY_RE.fullmatch(name):
                candidate = name.replace(' ', '_')
                candidates[name] = candidate
                eligible.setdefault(candidate.casefold(), []).append(name)

        reserved_legacy = {key.casefold() for key, names in eligible.items() if len(names) == 1}
        taken = set()
        for album in albums:
            name = album['name']
            candidate = candidates.get(name)
            if candidate is not None and len(eligible[candidate.casefold()]) == 1:
                key = candidate
            else:
                digest = hashlib.sha1(name.encode('utf-8')).hexdigest()
                length = 12
                key = 'g-' + digest[:length]
                while key.casefold() in reserved_legacy or key.casefold() in taken:
                    length += 2
                    key = 'g-' + digest[:length]
            taken.add(key.casefold())
            page = f'album_{key}.html'
            album['page'] = page
            album['page_url'] = quote_segment(page)

            for index, media in enumerate(album['media']):
                media_hash = hashlib.md5(media['name'].encode('utf-8')).hexdigest()[:8]
                media_page = f'media_{key}_{index}_{media_hash}.html'
                media['page'] = media_page
                media['page_url'] = quote_segment(media_page)

    # ------------------------------------------------------------------ 复制媒体
    def copy_media_files(self, albums):
        """并行复制媒体文件到全新的输出目录；任何失败都会让构建失败。"""
        tasks = [(album, media) for album in albums for media in album['media']]
        if not tasks:
            print('📋 没有需要复制的媒体文件')
            return

        def copy_single(album, media):
            album_dir = self.output_dir / album['name']
            album_dir.mkdir(parents=True, exist_ok=True)
            shutil.copy2(media['path'], album_dir / media['name'])

        print(f'📋 开始并行复制 {len(tasks)} 个媒体文件...')
        start_time = time.time()
        completed = 0
        failures = []
        with ThreadPoolExecutor(max_workers=min(8, len(tasks))) as executor:
            futures = {executor.submit(copy_single, album, media): (album, media) for album, media in tasks}
            for future in as_completed(futures):
                album, media = futures[future]
                try:
                    future.result()
                except Exception as exc:  # noqa: BLE001 - 汇总后在主线程报错
                    failures.append(f'{album["name"]}/{media["name"]}: {exc}')
                completed += 1
                if completed % 10 == 0 or completed == len(tasks):
                    print(f'   进度: {completed}/{len(tasks)}')
        elapsed = time.time() - start_time
        if failures:
            raise RuntimeError('复制媒体文件失败:\n  ' + '\n  '.join(failures))
        print(f'✅ 媒体文件复制完成，耗时: {elapsed:.2f}秒')

    # ------------------------------------------------------------------ 缩略图
    def generate_thumbnails(self, albums):
        """为栅格图片生成 WebP 缩略图；失败的单张图片回退为原图，不阻断构建。"""
        for album in albums:
            for media in album['media']:
                media['thumb_url'] = media['url']

        tasks = [
            (album, media)
            for album in albums
            for media in album['media']
            if media['type'] == 'image' and media['path'].suffix.lower() in THUMBNAIL_EXTENSIONS
        ]
        if not tasks:
            return
        if Image is None:
            print('⚠️  警告: 未安装 Pillow，跳过缩略图生成（将直接使用原图）')
            return

        def render(album, media):
            group = hashlib.sha1(album['name'].encode('utf-8')).hexdigest()[:12]
            filename = hashlib.sha1(media['name'].encode('utf-8')).hexdigest()[:16] + '.webp'
            rel_path = f'{THUMBNAIL_DIR}/{group}/{filename}'
            dest = self.output_dir / THUMBNAIL_DIR / group / filename
            try:
                with Image.open(media['path']) as source:
                    source.seek(0)  # 动图取第一帧作为静态预览
                    frame = ImageOps.exif_transpose(source)
                    has_alpha = frame.mode in ('RGBA', 'LA', 'PA') or (
                        frame.mode == 'P' and 'transparency' in frame.info
                    )
                    if has_alpha:
                        if frame.mode != 'RGBA':
                            frame = frame.convert('RGBA')
                    elif frame.mode != 'RGB':
                        frame = frame.convert('RGB')
                    frame.thumbnail(THUMBNAIL_MAX_SIZE, Image.Resampling.LANCZOS)
                    dest.parent.mkdir(parents=True, exist_ok=True)
                    frame.save(dest, 'WEBP', quality=THUMBNAIL_QUALITY, method=4)
                return rel_path
            except Exception:
                try:
                    dest.unlink()
                except OSError:
                    pass
                raise

        print(f'🖼️  生成 {len(tasks)} 张缩略图...')
        start_time = time.time()
        generated = 0
        with ThreadPoolExecutor(max_workers=min(4, len(tasks))) as executor:
            futures = {executor.submit(render, album, media): (album, media) for album, media in tasks}
            for future in as_completed(futures):
                album, media = futures[future]
                try:
                    rel_path = future.result()
                    media['thumb_url'] = rel_path
                    generated += 1
                except Exception as exc:  # noqa: BLE001
                    print(f'⚠️  警告: 无法为 {album["name"]}/{media["name"]} 生成缩略图，回退为原图: {exc}')
        print(f'✅ 缩略图生成完成: {generated}/{len(tasks)}，耗时: {time.time() - start_time:.2f}秒')

    # ------------------------------------------------------------------ HTML 公共片段
    @staticmethod
    def _font_url_chars_safe(value):
        forbidden = (60, 62, 34, 39, 96, 92)  # < > " ' ` backslash
        return not any(ch.isspace() or ord(ch) in forbidden for ch in value)

    @classmethod
    def _is_google_font_css_url(cls, value):
        if not isinstance(value, str) or len(value) > 500 or 'fonts.googleapis.com/css' not in value or not cls._font_url_chars_safe(value):
            return False
        try:
            parsed = urlsplit(value)
        except ValueError:
            return False
        return parsed.scheme.lower() in ('http', 'https') and (parsed.hostname or '').lower() == 'fonts.googleapis.com' and parsed.path.startswith('/css')

    @classmethod
    def _is_font_file_url(cls, value):
        if not isinstance(value, str) or len(value) > 500 or not re.match(r'^https?://', value, re.IGNORECASE) or not cls._font_url_chars_safe(value):
            return False
        try:
            parsed = urlsplit(value)
        except ValueError:
            return False
        return parsed.scheme.lower() in ('http', 'https') and bool(parsed.hostname) and bool(re.search(r'\.(ttf|woff2?|otf)$', parsed.path, re.IGNORECASE))

    @classmethod
    def _normalise_online_font(cls, raw):
        """与 HomePage fontSettings.normalizeFontValue 一致：预设名/Google CSS/字体直链/已安装字体名，其余清空。"""
        if not isinstance(raw, str):
            return ''
        value = raw.strip()
        if not value or len(value) > 500:
            return ''
        preset = FONT_PRESET_CANONICAL.get(value.lower())
        if preset:
            return preset
        if cls._is_google_font_css_url(value):
            return value
        if re.match(r'^https?://', value, re.IGNORECASE):
            return value if cls._is_font_file_url(value) else ''
        if re.fullmatch(r'[A-Za-z0-9\u3400-\u9fff _.\-]+', value):
            return value
        return ''

    def font_settings(self):
        """解析 config.fonts 的四个在线字体区域；缺失或非法项回退新版默认在线字体。

        旧版 title-font / footer-font / global-font / useDedicated 字段已废弃并忽略。
        """
        raw = self.config.get('fonts')
        settings = {}
        for region in FONT_REGION_KEYS:
            item = {'fontA': 'Noto Sans SC', 'fontB': 'Orbitron'}
            candidate = raw.get(region) if isinstance(raw, dict) else None
            if isinstance(candidate, dict):
                item['fontA'] = self._normalise_online_font(candidate.get('fontA', ''))
                item['fontB'] = self._normalise_online_font(candidate.get('fontB', ''))
            settings[region] = item
        return settings

    @staticmethod
    def _font_hash_base36(value):
        """与 HomePage getRuntimeFontName 相同的 FNV-1a 32-bit hashString（UTF-16 code units）。"""
        digest = 2166136261
        data = value.encode('utf-16-le')
        for i in range(0, len(data), 2):
            unit = data[i] | (data[i + 1] << 8)
            digest ^= unit
            digest = (digest * 16777619) & 0xFFFFFFFF
        digits = '0123456789abcdefghijklmnopqrstuvwxyz'
        if digest == 0:
            return '0'
        out = ''
        while digest:
            out = digits[digest % 36] + out
            digest //= 36
        return out

    @classmethod
    def _runtime_font_name(cls, value, region, kind):
        value = (value or '').strip()
        if not value:
            return ''
        preset = FONT_PRESET_CANONICAL.get(value.lower())
        if preset:
            return preset
        if cls._is_google_font_css_url(value):
            match = re.search(r'family=([^:&]+)', value)
            if match:
                return urllib.parse.unquote_plus(match.group(1))
        if re.match(r'^https?://', value, re.IGNORECASE):
            return f'{region}-font-{kind}-{cls._font_hash_base36(value)}'
        return value

    @staticmethod
    def _quote_css_font_name(name):
        return '"' + str(name).replace('\\', '\\\\').replace('"', '\\"') + '"'

    def _online_font_stack(self, font_a, font_b, region, resources):
        """生成 online 字体栈并收集需要注入的 Google Fonts link / @font-face。"""
        families = []
        for kind, value in (('b', font_b), ('a', font_a)):
            name = self._runtime_font_name(value, region, kind)
            if name:
                families.append(self._quote_css_font_name(name))
            if not value:
                continue
            preset = FONT_PRESET_CANONICAL.get(value.lower())
            if preset:
                resources['links'].append(GOOGLE_FONT_URLS[preset])
            elif self._is_google_font_css_url(value):
                resources['links'].append(value)
            elif self._is_font_file_url(value):
                ext = Path(urlsplit(value).path).suffix.lower()
                fmt = {'.ttf': 'truetype', '.otf': 'opentype', '.woff': 'woff', '.woff2': 'woff2'}.get(ext, 'truetype')
                resources['faces'].append((name, value, fmt))
        families.extend(FONT_SYSTEM_FALLBACK)
        return ', '.join(families)

    def font_assets(self):
        """构建一次：各区域最终 CSS 变量、Google Fonts 样式表链接、字体文件 @font-face。"""
        if getattr(self, '_font_assets_cache', None) is not None:
            return self._font_assets_cache
        settings = self.font_settings()
        resources = {'links': [], 'faces': []}
        values = {}
        for region in FONT_REGION_KEYS:
            cfg = settings[region]
            var = {'header': '--title-font', 'cards': '--cards-font', 'global': '--global-font', 'footer': '--footer-font'}[region]
            values[var] = self._online_font_stack(cfg['fontA'], cfg['fontB'], region, resources)
        # 去重并保持顺序
        links = list(dict.fromkeys(resources['links']))
        faces = []
        seen_faces = set()
        for name, url, fmt in resources['faces']:
            if name in seen_faces:
                continue
            seen_faces.add(name)
            safe_url = url.replace('\\', '\\\\').replace('"', '\\"')
            faces.append(f'@font-face {{ font-family: {self._quote_css_font_name(name)}; src: url("{safe_url}") format("{fmt}"); font-display: swap; }}')
        css = ':root { ' + ' '.join(f'{key}: {value};' for key, value in values.items()) + ' }'
        if faces:
            css += '\n' + '\n'.join(faces)
        # <style> 是原始文本：只需确保不能闭合标签；不能用 HTML 实体转义 & 否则会破坏 URL 查询串
        css = css.replace('<', '\\3c ')
        font_links = ''.join(f'    <link rel="stylesheet" href="{escape(href)}">\n' for href in links)
        self._font_assets_cache = (css, font_links)
        return self._font_assets_cache

    @staticmethod
    def _static_version(path):
        """静态资源内容指纹：HTML 用 ?v=hash 引用，避免浏览器 / CDN 继续使用旧 CSS/JS。"""
        return hashlib.sha256(Path(path).read_bytes()).hexdigest()[:12]

    def _theme_version(self, filename):
        cache = getattr(self, '_theme_versions', None)
        if cache is None:
            cache = self._theme_versions = {}
        if filename not in cache:
            cache[filename] = self._static_version(self.project_dir / 'themes' / 'simple' / filename)
        return cache[filename]

    def _head(self, title, description):
        css_vars, font_links = self.font_assets()
        style_version = self._theme_version('style.css')
        favicon_tag = self.favicon_tag()
        return f'''<!DOCTYPE html>
<html lang="zh-CN">
<head>
    <meta charset="UTF-8">
    <meta name="viewport" content="width=device-width, initial-scale=1.0">
    <title>{escape(title)}</title>
{favicon_tag}    <link rel="stylesheet" href="style.css?v={style_version}">
{font_links}    <style>{css_vars}</style>
    <meta name="description" content="{escape(description)}">
    <meta name="robots" content="index, follow">
</head>
<body>
    <div class="header">
        <h1>{escape(self.title)}</h1>
    </div>
'''

    def _load_footer_icons(self):
        """读取 HomePage 同源的 224 个 xicon 图标数据（只读仓库内受信任 JSON）。"""
        path = self.project_dir / 'assets' / 'icons' / 'footer-icons.json'
        key = str(path)
        if key not in _FOOTER_ICON_CACHE:
            try:
                with open(path, 'r', encoding='utf-8') as f:
                    data = json.load(f)
                icons = data.get('icons') if isinstance(data, dict) else None
                _FOOTER_ICON_CACHE[key] = icons if isinstance(icons, dict) else {}
            except (OSError, ValueError) as exc:
                print(f'⚠️  警告: 无法读取页脚图标库 {path}: {exc}')
                _FOOTER_ICON_CACHE[key] = {}
        return _FOOTER_ICON_CACHE[key]

    @staticmethod
    def _is_safe_footer_social_url(url):
        if not isinstance(url, str) or not url or len(url) > 2048:
            return False
        try:
            parsed = urlsplit(url)
        except ValueError:
            return False
        if parsed.scheme.lower() not in ('http', 'https', 'mailto'):
            return False
        if parsed.scheme.lower() in ('http', 'https') and (parsed.username or parsed.password):
            return False
        if parsed.scheme.lower() in ('http', 'https') and not parsed.netloc:
            return False
        if parsed.scheme.lower() == 'mailto' and not parsed.path:
            return False
        return True

    def footer_social_settings(self):
        """返回 (是否显示第二行, 链接列表)。缺失时使用 HomePage 风格默认值。"""
        raw = self.config.get('footer-social')
        if raw is None:
            return True, [dict(item) for item in DEFAULT_FOOTER_LINKS]
        if not isinstance(raw, dict):
            return True, [dict(item) for item in DEFAULT_FOOTER_LINKS]
        enabled = raw.get('secondLineEnabled', True)
        if not isinstance(enabled, bool):
            enabled = True
        raw_links = raw.get('links')
        if not isinstance(raw_links, list):
            return enabled, [dict(item) for item in DEFAULT_FOOTER_LINKS]
        links = []
        for item in raw_links[:50]:
            if not isinstance(item, dict):
                continue
            name = item.get('name')
            url = item.get('url')
            icon = item.get('icon', '')
            item_enabled = item.get('enabled', True)
            if not isinstance(name, str) or not name.strip() or len(name.strip()) > 100:
                continue
            if not self._is_safe_footer_social_url(url):
                continue
            if not isinstance(icon, str):
                icon = ''
            if not isinstance(item_enabled, bool):
                continue
            links.append({'name': name.strip(), 'url': url.strip(), 'icon': icon.strip()[:100], 'enabled': item_enabled})
        return enabled, links

    def guest_upload_settings(self, albums):
        """读取 config.guest-upload：相册名 → 空字符串（无密码）或合法 PBKDF2 验证串；只返回当前真实存在的相册。"""
        raw = self.config.get('guest-upload', {})
        if raw is None:
            return []
        if not isinstance(raw, dict):
            print('⚠️  警告: guest-upload 配置不是对象，已忽略')
            return []
        actual = {album['name']: album['display_name'] for album in albums}
        result = []
        for album_name, verifier in raw.items():
            if not isinstance(album_name, str) or album_name not in actual:
                continue
            if not isinstance(verifier, str):
                print(f'⚠️  警告: 免登录上传相册“{album_name}”的密码记录无效，已忽略')
                continue
            if verifier:
                match = GUEST_PASSWORD_RE.fullmatch(verifier)
                if not match or not (1000 <= int(match.group(1)) <= 600000):
                    print(f'⚠️  警告: 免登录上传相册“{album_name}”的密码记录格式无效，已禁用该入口')
                    continue
            result.append({'name': album_name, 'title': actual[album_name], 'passwordRequired': bool(verifier)})
            if len(result) >= 50:
                break
        return result

    def render_footer_icon(self, icon_name):
        """把受信任图标库里的 SVG 内容内联到页脚；未知名称回退 Link。"""
        icons = self._load_footer_icons()
        name = str(icon_name or '').strip()
        name = re.sub(r'^(xicon:|fa:)', '', name, flags=re.IGNORECASE)
        entry = icons.get(name) or icons.get('Link')
        if not isinstance(entry, dict):
            return ''
        view_box = escape(entry.get('viewBox', '0 0 512 512'))
        body = entry.get('body', '')
        if not isinstance(body, str):
            return ''
        return (f'<svg class="footer-link-icon-svg" xmlns="http://www.w3.org/2000/svg" '
                f'viewBox="{view_box}" width="18" height="18" fill="currentColor" aria-hidden="true" focusable="false">{body}</svg>')

    def _footer(self):
        """参照 HomePage 的两行式 Footer：版权/站点/作者 + 公开社交链接 + Login/Settings/Exit 管理入口。"""
        href = self.footer_link.strip()
        scheme = urlsplit(href).scheme.lower() if href else ''
        if scheme not in ('', 'http', 'https', 'mailto'):
            href = '#'
        year = escape(self.get_copyright_year())
        social_enabled, links = self.footer_social_settings()
        visible_links = [item for item in links if item['enabled']]
        guest_albums = getattr(self, 'guest_upload_albums', [])
        admin_config = self.admin_runtime_config()
        oauth_ready = bool(admin_config['clientId'] and admin_config['workerUrl'])
        # Worker URL 或 Client ID 任一已配置时即展示第二行 Login；完整 OAuth 就绪后点击会直接发起登录
        admin_visible = bool(admin_config['clientId'] or admin_config['workerUrl'])
        parts = [f"""
    <footer class="site-footer">
        <div class="footer-content footer-copyright">
            <span class="footer-copy-group">Copyright © {year} <a href="{escape(href)}" target="_blank" rel="noopener noreferrer" class="footer-inline-link footer-site-link">{escape(self.footer)}</a></span>
            <span class="footer-sep" aria-hidden="true">•</span>
            <span class="footer-power-group">Powered by <a href="https://gw124.com/" target="_blank" rel="noopener noreferrer" class="footer-inline-link footer-powered-link">Wen</a></span>
        </div>
"""]
        if admin_visible or guest_albums or (social_enabled and visible_links):
            parts.append('        <nav class="footer-second-line" aria-label="页脚链接">\n')
            if social_enabled:
                for item in visible_links:
                    icon_svg = self.render_footer_icon(item.get('icon', ''))
                    parts.append(
                        f'            <a href="{escape(item["url"])}" target="_blank" rel="noopener noreferrer" class="footer-link">'
                        f'<span class="footer-link-icon" aria-hidden="true">{icon_svg}</span><span>{escape(item["name"])}</span></a>\n'
                    )
            if guest_albums:
                upload_icon = self.render_footer_icon('CloudUploadAlt')
                parts.append(
                    f'            <a href="guest-upload/" class="footer-link footer-upload-link" title="免登录上传图片或视频">'
                    f'<span class="footer-link-icon" aria-hidden="true">{upload_icon}</span><span>Upload</span></a>\n'
                )
            if admin_visible:
                login_href = 'admin/?login=1' if oauth_ready else 'admin/'
                login_icon = self.render_footer_icon('SignInAlt')
                settings_icon = self.render_footer_icon('Cog')
                logout_icon = self.render_footer_icon('SignOutAlt')
                # Login 始终是第二行可见入口；登录后由 enhancements.js 切换为 Settings + Exit（与 HomePage 一致）
                parts.append(
                    f'            <a href="{login_href}" class="footer-link footer-action" data-footer-auth="login" data-oauth-ready="{1 if oauth_ready else 0}" title="使用 GitHub 登录 Gallery 管理后台">'
                    f'<span class="footer-link-icon" aria-hidden="true">{login_icon}</span><span>Login</span></a>\n'
                )
                parts.append(
                    f'            <a href="admin/" class="footer-link footer-action" data-footer-auth="settings" title="打开 Gallery 管理后台" hidden>'
                    f'<span class="footer-link-icon" aria-hidden="true">{settings_icon}</span><span>Settings</span></a>\n'
                )
                parts.append(
                    f'            <button type="button" class="footer-link footer-action" data-footer-auth="logout" title="退出管理员登录" hidden>'
                    f'<span class="footer-link-icon" aria-hidden="true">{logout_icon}</span><span>Exit</span></button>\n'
                )
            parts.append('        </nav>\n')
        parts.append('    </footer>\n')
        return ''.join(parts)

    def _pagination(self):
        # 默认 hidden：没有 JS 时展示完整列表且不出现无效的分页控件；JS 初始化后按需显示
        return f'''
        <div class="pagination-container" hidden>
            <div class="pagination-info">
                <span id="pagination-info"></span>
            </div>
            <div class="pagination">
                <button type="button" class="pagination-btn prev-btn" id="prev-btn" disabled>
                    {PAGINATION_SVG_PREV}
                    上一页
                </button>
                <div class="pagination-numbers" id="pagination-numbers">
                </div>
                <button type="button" class="pagination-btn next-btn" id="next-btn" disabled>
                    下一页
                    {PAGINATION_SVG_NEXT}
                </button>
            </div>
        </div>
'''

    @staticmethod
    def _format_size(size):
        if size < 1024:
            return f'{size} B'
        if size < 1024 * 1024:
            return f'{size / 1024:.1f} KB'
        if size < 1024 * 1024 * 1024:
            return f'{size / (1024 * 1024):.2f} MB'
        return f'{size / (1024 * 1024 * 1024):.2f} GB'

    # ------------------------------------------------------------------ 页面生成
    def generate_index_html(self, albums):
        """生成首页HTML。"""
        parts = [
            self._head(self.title, f'图片画廊 - {self.title}'),
            '''
    <div class="main">
        <div class="breadcrumb">
            <a href="index.html">首页</a> / <span>所有相册</span>
        </div>

        <div class="albums" id="albums-container">
''',
        ]

        if not albums:
            parts.append('            <p class="empty-state">暂无相册。请在项目目录中添加包含图片或视频的文件夹后重新构建。</p>\n')

        for album in albums:
            if album.get('cover'):
                thumbnail_url = album['cover']
            elif album['thumbnail']:
                if album['thumbnail']['type'] == 'video':
                    thumbnail_url = VIDEO_PLACEHOLDER_URL
                else:
                    thumbnail_url = album['thumbnail'].get('thumb_url') or album['thumbnail']['url']
            else:
                thumbnail_url = None

            media_types = {media['type'] for media in album['media']}
            if 'video' in media_types and 'image' in media_types:
                type_text = f"{album['count']} 个文件"
            elif 'video' in media_types:
                type_text = f"{album['count']} 个视频"
            else:
                type_text = f"{album['count']} 张图片"

            display_name = escape(album['display_name'])
            parts.append(f'''
            <div class="album" data-page="1">
                <a href="{escape(album['page_url'])}">
                    <div class="album-thumbnail">
''')
            if thumbnail_url:
                parts.append(f'                        <img src="{escape(thumbnail_url)}" alt="{display_name}" loading="lazy" decoding="async">\n')
            else:
                parts.append('                        <div class="no-thumbnail">无预览图</div>\n')
            parts.append(f'''                    </div>
                    <div class="album-info">
                        <h3 class="album-title">{display_name}</h3>
                        <p class="album-count">{escape(type_text)}</p>
                    </div>
                </a>
            </div>
''')

        parts.append('        </div>\n')
        if albums:
            parts.append(self._pagination())
        parts.append('    </div>\n')
        parts.append(self._footer())
        parts.append('\n    <script src="enhancements.js?v=' + self._theme_version('enhancements.js') + '"></script>\n</body>\n</html>\n')
        return ''.join(parts)

    def generate_album_html(self, album):
        """生成相册页面HTML。"""
        display_name = escape(album['display_name'])
        guest_enabled = any(item['name'] == album['name'] for item in getattr(self, 'guest_upload_albums', []))
        guest_link = f'\n            <a class="guest-upload-entry" href="guest-upload/?album={quote_segment(album["name"])}">上传到此相册</a>' if guest_enabled else ''
        parts = [
            self._head(f"{album['display_name']} - {self.title}", f"相册 - {album['display_name']}"),
            f'''
    <div class="main">
        <div class="breadcrumb">
            <a href="index.html">首页</a> / <span>{display_name}</span>
        </div>

        <div class="album-header">
            <h2>{display_name}</h2>{guest_link}
        </div>

        <div class="albums" id="media-container">
''',
        ]

        for media in album['media']:
            if media['type'] == 'video':
                thumbnail_url = VIDEO_PLACEHOLDER_URL
            else:
                thumbnail_url = media.get('thumb_url') or media['url']
            media_name = escape(media['name'])
            parts.append(f'''
            <div class="album" data-page="1">
                <a href="{escape(media['page_url'])}">
                    <div class="album-thumbnail">
                        <img src="{escape(thumbnail_url)}" alt="{media_name}" loading="lazy" decoding="async">
                    </div>
                    <div class="album-info">
                        <h3 class="album-title">{media_name}</h3>
                        <p class="album-count">{media['modified'].strftime('%Y-%m-%d')}</p>
                    </div>
                </a>
            </div>
''')

        parts.append('        </div>\n')
        parts.append(self._pagination())
        parts.append('    </div>\n')
        parts.append(self._footer())
        parts.append('\n    <script src="enhancements.js?v=' + self._theme_version('enhancements.js') + '"></script>\n</body>\n</html>\n')
        return ''.join(parts)

    def generate_media_html(self, album, media):
        """生成媒体查看页面HTML。"""
        album_name = escape(album['display_name'])
        media_name = escape(media['name'])
        media_url = escape(media['url'])
        parts = [
            self._head(
                f"{media['name']} - {album['display_name']} - {self.title}",
                f"媒体文件 - {media['name']}",
            ),
            f'''
    <div class="main">
        <div class="breadcrumb">
            <a href="index.html">首页</a> / <a href="{escape(album['page_url'])}">{album_name}</a> / <span>{media_name}</span>
        </div>

        <div class="media-viewer">
            <div class="media-content">
''',
        ]

        if media['type'] == 'video':
            mime_type = VIDEO_MIME_TYPES.get(media['path'].suffix.lower(), 'video/mp4')
            parts.append(f'''                <video controls preload="metadata" style="width: 100%; max-width: 800px; height: auto;" onerror="this.style.display='none'; this.nextElementSibling.hidden=false;">
                    <source src="{media_url}" type="{escape(mime_type)}">
                    您的浏览器不支持视频播放。
                </video>
                <div hidden style="padding: 20px; text-align: center; background: #f5f5f5; border-radius: 8px;">
                    <p>视频加载失败或当前浏览器不支持该格式</p>
                    <p>文件路径: {media_url}</p>
                    <p>MIME类型: {escape(mime_type)}</p>
                    <a href="{media_url}" download>点击下载视频文件</a>
                </div>
''')
        else:
            parts.append(f'                <img src="{media_url}" alt="{media_name}" loading="eager" decoding="sync">\n')

        parts.append(f'''            </div>
            
            <div class="media-details">
                <h2>{media_name}</h2>
                <p class="media-date">{media['modified'].strftime('%Y-%m-%d %H:%M')}</p>
                <p class="media-size">文件大小: {escape(self._format_size(media['size']))}</p>
                
                <div class="media-actions">
                    <button type="button" id="copy-url-btn" class="copy-btn" data-media-url="{media_url}">
                        {COPY_ICON_SVG}
                        复制链接
                    </button>
                    <span id="copy-status" class="copy-status" role="status" aria-live="polite"></span>
                </div>
            </div>
        </div>
    </div>
''')
        parts.append(self._footer())
        parts.append('\n    <script src="enhancements.js?v=' + self._theme_version('enhancements.js') + '"></script>\n</body>\n</html>\n')
        return ''.join(parts)

    # ------------------------------------------------------------------ 主题文件
    def copy_theme_files(self):
        """复制主题文件到输出目录（不再公开 config.json）。"""
        sources = [
            (self.project_dir / 'themes' / 'simple' / 'style.css', self.output_dir / 'style.css'),
            (self.project_dir / 'themes' / 'simple' / 'enhancements.js', self.output_dir / 'enhancements.js'),
        ]
        for src, dest in sources:
            if not src.is_file():
                raise FileNotFoundError(f'缺少主题文件: {src}')
            shutil.copy2(src, dest)

        # 内置网页标签图标（默认 favicon，可由 config.favicon 替换为外部链接或站内路径）
        favicon_src = self.project_dir / 'assets' / 'favicon.svg'
        if favicon_src.is_file():
            favicon_dest = self.output_dir / 'assets' / 'favicon.svg'
            favicon_dest.parent.mkdir(parents=True, exist_ok=True)
            shutil.copy2(favicon_src, favicon_dest)

        # 后台图标选择器与页脚共用同一份图标数据；前台由构建器内联 SVG，不额外发请求
        icons_src = self.project_dir / 'assets' / 'icons'
        if icons_src.exists():
            icons_dest = self.output_dir / 'assets' / 'icons'
            icons_dest.mkdir(parents=True, exist_ok=True)
            for icon_file in icons_src.iterdir():
                if icon_file.is_file() and icon_file.suffix.lower() == '.json':
                    shutil.copy2(icon_file, icons_dest / icon_file.name)

    # ------------------------------------------------------------------ 站内管理后台
    def admin_runtime_config(self):
        """生成后台的公开运行配置（只含 Client ID / Worker URL / 仓库名等公开值，绝不含任何密钥）。"""
        client_id = os.environ.get('GALLERY_ADMIN_CLIENT_ID', '').strip()
        worker_url = os.environ.get('GALLERY_ADMIN_WORKER_URL', '').strip().rstrip('/')
        redirect_uri = os.environ.get('GALLERY_ADMIN_REDIRECT_URI', '').strip()
        raw_users = os.environ.get('GALLERY_ADMIN_USERS', '').strip() or 'GWen124'
        admin_users = [
            item.strip().lstrip('@')
            for item in raw_users.split(',')
            if item.strip().lstrip('@')
        ]
        full_repo = (
            os.environ.get('GALLERY_ADMIN_REPO', '').strip()
            or os.environ.get('GITHUB_REPOSITORY', '').strip()
            or 'gw124/Gallery'
        )
        owner, _, repo_name = full_repo.partition('/')
        if not owner or not repo_name:
            owner, repo_name = 'gw124', 'Gallery'
        return {
            'clientId': client_id,
            'workerUrl': worker_url,
            'redirectUri': redirect_uri,
            'adminUsers': admin_users,
            'repoOwner': owner,
            'repoName': repo_name,
            'contentBranch': os.environ.get('GALLERY_CONTENT_BRANCH', 'main').strip() or 'main',
        }

    def copy_admin_files(self):
        """把 admin/ 静态后台复制到 /admin/，并在构建期注入公开 OAuth 配置（不落盘到源码仓库）。"""
        admin_src = self.project_dir / 'admin'
        if not admin_src.is_dir():
            raise FileNotFoundError(f'缺少后台源目录: {admin_src}')
        admin_dest = self.output_dir / 'admin'
        shutil.copytree(admin_src, admin_dest, ignore=shutil.ignore_patterns('config.js', '__pycache__'))
        config = self.admin_runtime_config()
        payload = json.dumps(config, ensure_ascii=False, separators=(',', ':'))
        # 放进外部 JS 文件也做转义，避免特殊环境变量值闭合标签或破坏脚本。
        payload = (payload.replace('&', '\\u0026').replace('<', '\\u003c').replace('>', '\\u003e')
                   .replace('\u2028', '\\u2028').replace('\u2029', '\\u2029'))
        text = (
            '/* 由 build_gallery.py 在构建时生成；只包含公开配置，不包含任何 Client Secret / Token。 */\n'
            f'window.GALLERY_ADMIN_CONFIG = {payload};\n'
        )
        config_path = admin_dest / 'config.js'
        config_path.write_text(text, encoding='utf-8')

        # GitHub Pages / Cloudflare 会长期缓存静态 CSS、JS 与 ES Modules。为后台静态
        # 资源引用加内容指纹，发布新版本后浏览器立即拿到匹配当前 HTML 的 JS/CSS。
        versions = {
            name: self._static_version(admin_dest / name)
            for name in ('admin.css', 'admin.mjs', 'config.js',
                         'lib/github.mjs', 'lib/settings.mjs', 'lib/footer-settings.mjs', 'lib/font-settings.mjs',
                         'lib/media-batch.mjs', 'lib/draft-store.mjs', 'lib/guest-upload-settings.mjs')
        }
        index_path = admin_dest / 'index.html'
        index_html = index_path.read_text(encoding='utf-8')
        index_html = index_html.replace('href="./admin.css"', f'href="./admin.css?v={versions["admin.css"]}"')
        index_html = index_html.replace('src="./config.js"', f'src="./config.js?v={versions["config.js"]}"')
        index_html = index_html.replace('src="./admin.mjs"', f'src="./admin.mjs?v={versions["admin.mjs"]}"')
        index_path.write_text(index_html, encoding='utf-8')
        admin_script = admin_dest / 'admin.mjs'
        admin_text = admin_script.read_text(encoding='utf-8')
        for lib in ('github', 'settings', 'footer-settings', 'font-settings', 'media-batch', 'draft-store', 'guest-upload-settings'):
            admin_text = admin_text.replace(f"from './lib/{lib}.mjs'", f"from './lib/{lib}.mjs?v={versions[f'lib/{lib}.mjs']}'")
        admin_script.write_text(admin_text, encoding='utf-8')
        settings_script = admin_dest / 'lib' / 'settings.mjs'
        settings_text = settings_script.read_text(encoding='utf-8')
        for lib in ('footer-settings', 'font-settings'):
            settings_text = settings_text.replace(f"from './{lib}.mjs'", f"from './{lib}.mjs?v={versions[f'lib/{lib}.mjs']}'")
        settings_script.write_text(settings_text, encoding='utf-8')

    def copy_guest_upload_files(self):
        """复制访客上传页并注入仅含公开信息的配置（相册列表、是否需密码、Worker 地址；不含密码哈希/token）。"""
        source = self.project_dir / 'guest-upload'
        if not source.is_dir():
            raise FileNotFoundError(f'缺少免登录上传页源目录: {source}')
        dest = self.output_dir / 'guest-upload'
        shutil.copytree(source, dest, ignore=shutil.ignore_patterns('config.js', '__pycache__'))
        worker_url = self.admin_runtime_config()['workerUrl']
        payload = json.dumps({
            'albums': self.guest_upload_albums,
            'workerUrl': worker_url,
            'maxFileMB': GUEST_MAX_FILE_MB,
            'maxFilesPerBatch': GUEST_MAX_FILES_PER_BATCH,
        }, ensure_ascii=False, separators=(',', ':'))
        payload = payload.replace('&', '\\u0026').replace('<', '\\u003c').replace('>', '\\u003e').replace('\u2028', '\\u2028').replace('\u2029', '\\u2029')
        (dest / 'config.js').write_text('/* 由 build_gallery.py 生成的公开访客上传配置；不包含任何密码哈希或密钥。 */\n'
                                         f'window.GALLERY_GUEST_UPLOAD = {payload};\n', encoding='utf-8')
        versions = {name: self._static_version(dest / name) for name in ('guest-upload.css', 'guest-upload.mjs', 'config.js')}
        index_path = dest / 'index.html'
        text = index_path.read_text(encoding='utf-8')
        text = text.replace('href="./guest-upload.css"', f'href="./guest-upload.css?v={versions["guest-upload.css"]}"')
        text = text.replace('src="./guest-upload.mjs"', f'src="./guest-upload.mjs?v={versions["guest-upload.mjs"]}"')
        text = text.replace('src="./config.js"', f'src="./config.js?v={versions["config.js"]}"')
        index_path.write_text(text, encoding='utf-8')

    # ------------------------------------------------------------------ 输出目录安全
    def _validate_output_path(self):
        if not self.input_dir.is_dir():
            raise FileNotFoundError(f'输入目录不存在: {self.input_dir}')

        # 绝不能删除输入目录、脚本所在项目目录或它们的祖先目录
        for protected in (self.input_dir, self.project_dir):
            if is_within(protected, self.output_dir):
                raise ValueError(
                    f'拒绝构建：output 目录 {self.output_dir} 等于或包含了受保护目录 {protected}。'
                    ' 请把 output 配置为项目内的专用子目录（如 ./build_output）。'
                )

        if self.output_dir.exists():
            if not self.output_dir.is_dir():
                raise RuntimeError(f'output 路径已存在且不是目录: {self.output_dir}')
            entries = list(self.output_dir.iterdir())
            if entries and not self._looks_like_build_output():
                raise RuntimeError(
                    f'拒绝清空 output 目录 {self.output_dir}：其中没有画廊构建标记，'
                    ' 看起来不是本脚本生成的输出目录。请改用一个空目录或专用子目录。'
                )

    def _looks_like_build_output(self):
        if (self.output_dir / BUILD_MARKER).is_file():
            return True
        # 兼容旧版本脚本生成的 build_output（无标记文件）
        legacy_files = ('index.html', 'style.css', 'enhancements.js')
        return all((self.output_dir / name).is_file() for name in legacy_files)

    # ------------------------------------------------------------------ 主流程
    def build(self):
        """构建完整的画廊网站（每次都从干净状态开始）。"""
        print('🚀 开始构建画廊...')
        self._validate_output_path()

        if self.output_dir.exists():
            shutil.rmtree(self.output_dir)
        self.output_dir.mkdir(parents=True, exist_ok=True)
        # 先写标记再构建：即使中途失败，下次也能识别并清理这个半成品目录
        marker = {'generator': 'build_gallery.py', 'format': BUILD_FORMAT_VERSION}
        (self.output_dir / BUILD_MARKER).write_text(
            json.dumps(marker, ensure_ascii=False, indent=2) + '\n', encoding='utf-8'
        )

        try:
            print('📁 扫描画廊目录...')
            albums = self.scan_gallery()
            self.guest_upload_albums = self.guest_upload_settings(albums)
            if not albums:
                print('⚠️  警告: 未找到任何相册，将生成空画廊首页')
            else:
                print(f'✅ 找到 {len(albums)} 个相册')

            print('📋 复制媒体文件...')
            self.copy_media_files(albums)

            self.generate_thumbnails(albums)

            print('🌐 生成HTML页面...')
            start_time = time.time()
            with open(self.output_dir / 'index.html', 'w', encoding='utf-8') as f:
                f.write(self.generate_index_html(albums))
            print('  ✅ 首页生成完成')

            def generate_album_pages(album):
                album_html = self.generate_album_html(album)
                with open(self.output_dir / album['page'], 'w', encoding='utf-8') as f:
                    f.write(album_html)
                for media in album['media']:
                    media_html = self.generate_media_html(album, media)
                    with open(self.output_dir / media['page'], 'w', encoding='utf-8') as f:
                        f.write(media_html)
                return f"相册 {album['name']}: 1个相册页面 + {len(album['media'])}个媒体页面"

            failures = []
            if albums:
                with ThreadPoolExecutor(max_workers=min(4, len(albums))) as executor:
                    futures = {executor.submit(generate_album_pages, album): album for album in albums}
                    for future in as_completed(futures):
                        album = futures[future]
                        try:
                            print(f"  ✅ {future.result()}")
                        except Exception as exc:  # noqa: BLE001
                            failures.append(f"{album['name']}: {exc}")
            print(f'✅ HTML页面生成完成，耗时: {time.time() - start_time:.2f}秒')
            if failures:
                raise RuntimeError('生成相册页面失败:\n  ' + '\n  '.join(failures))

            print('🎨 复制主题文件...')
            self.copy_theme_files()
            print('🔐 生成站内管理后台...')
            self.copy_admin_files()
            print('🌍 生成免登录上传页...')
            self.copy_guest_upload_files()

            total_media = sum(len(album['media']) for album in albums)
            print('🎉 构建完成！')
            print(f'📊 统计: {len(albums)} 个相册, {total_media} 个媒体文件')
            print(f'📂 输出目录: {self.output_dir}')
        except Exception as exc:
            print(f'❌ 构建失败: {exc}')
            raise


def main(argv=None):
    parser = argparse.ArgumentParser(description='生成静态图片画廊')
    parser.add_argument(
        '--config', default=None,
        help='配置文件路径（默认使用脚本所在目录的 config.json）；相对路径按当前工作目录解析'
    )
    args = parser.parse_args(argv)
    GalleryBuilder(args.config).build()


if __name__ == '__main__':
    main()
