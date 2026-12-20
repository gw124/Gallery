# Footer 图标库

`footer-icons.json` 由同作者的 HomePage 项目内置的 224 个 xicon 图标（`src/utils/xicons.ts`）生成：

- 图标来自 `@vicons/fa` 0.13.0（Font Awesome Free，许可证 CC BY 4.0）；仅包含图标 SVG 路径数据、`viewBox` 与中文搜索别名，不包含 Vue 运行时代码。
- `build_gallery.py` 读取同一份 JSON，在构建期把所选图标内联进页脚 HTML；`/admin/` 的图标选择器在浏览器中读取 `../assets/icons/footer-icons.json`（由 `copy_theme_files` 复制到输出）。
- 管理后台只允许选择这里的图标名；若手工编辑 `albums/config.json` 写了未知名称，生成器安全回退到 `Link` 图标，不会把原始字符串写入 HTML。
- 更新图标库时重新生成此 JSON 即可，无需改动 Python 或后台业务逻辑。
