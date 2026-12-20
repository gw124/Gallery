/**
 * Gallery Simple Theme - 增强功能脚本
 *
 * 字体、页脚内容和版权年份由构建器直接写入 HTML，本脚本不读取运行时配置。
 * 这里只负责：
 *   1. 视口自适应分页（按列 × 行填满一屏，不产生整页纵向滚动）
 *   2. 媒体详情页的“复制链接”
 *   3. 根据本地登录状态在 Footer 第二行切换 Login / Settings / Exit（与 HomePage 一致）
 */
(function () {
    'use strict';

    // 尽早启用“一屏一页”布局：整个画廊固定在一个视口内，页脚始终可见，不产生整页上下滚动
    document.documentElement.classList.add('gallery-viewport-ready');

    var copyStatusTimer = null;
    var activePagination = null;
    var resizeTimer = null;

    document.addEventListener('DOMContentLoaded', function () {
        try {
            initializePagination();
        } catch (error) {
            console.error('初始化分页失败:', error);
        }
        initializeCopyButton();
        initializeFooterAuth();
    });

    var GALLERY_AUTH_KEY = 'gallery_admin_github_auth_v1';
    var GALLERY_OAUTH_STATE_KEY = 'gallery_admin_oauth_state_v1';

    // ---------------------------------------------------------------- 自适应单页分页
    // 整个画廊按“列 × 行”填满一个视口；每页数量随宽高变化，不产生整页上下滚动。
    function computePageLayout() {
        var width = window.innerWidth || document.documentElement.clientWidth || 1280;
        var height = window.innerHeight || document.documentElement.clientHeight || 800;
        var cols;
        if (width >= 1000) cols = 3;
        else if (width >= 360) cols = 2;
        else cols = 1;

        var rows;
        if (cols === 3) rows = height >= 800 ? 3 : (height >= 600 ? 2 : 1);
        else if (cols === 2) rows = height >= 900 ? 4 : (height >= 720 ? 3 : (height >= 520 ? 2 : 1));
        else rows = height >= 720 ? 4 : (height >= 520 ? 3 : (height >= 380 ? 2 : 1));
        return { cols: cols, rows: rows };
    }

    function initializePagination() {
        var albums = Array.prototype.slice.call(document.querySelectorAll('.album'));
        var container = document.querySelector('.pagination-container');
        var grid = document.querySelector('.albums');

        // 没有条目（空画廊）时保持控件隐藏
        if (albums.length === 0 || !container || !grid) return;

        var pagination = new Pagination(albums, container, grid);
        activePagination = pagination;
        pagination.bindControls();
        pagination.setLayout(computePageLayout(), false);
        pagination.showPage(1);

        function relayout() {
            if (!activePagination) return;
            window.clearTimeout(resizeTimer);
            resizeTimer = window.setTimeout(function () {
                if (!activePagination) return;
                activePagination.setLayout(computePageLayout(), true);
                activePagination.showPage(activePagination.currentPage);
            }, 100);
        }
        window.addEventListener('resize', relayout);
        window.addEventListener('orientationchange', relayout);
    }

    function Pagination(albums, container, grid) {
        this.albums = albums;
        this.container = container;
        this.grid = grid;
        this.totalItems = albums.length;
        this.currentPage = 1;
        this.itemsPerPage = 1;
        this.totalPages = 1;
        this.cols = 3;
        this.rows = 3;
        this.prevBtn = document.getElementById('prev-btn');
        this.nextBtn = document.getElementById('next-btn');
        this.numbers = document.getElementById('pagination-numbers');
        this.info = document.getElementById('pagination-info');
    }

    Pagination.prototype.bindControls = function () {
        var self = this;
        if (this.prevBtn) {
            this.prevBtn.addEventListener('click', function () {
                if (self.currentPage > 1) self.showPage(self.currentPage - 1);
            });
        }
        if (this.nextBtn) {
            this.nextBtn.addEventListener('click', function () {
                if (self.currentPage < self.totalPages) self.showPage(self.currentPage + 1);
            });
        }
    };

    Pagination.prototype.setLayout = function (layout, keepFirstItem) {
        var firstIndex = keepFirstItem && this.itemsPerPage ? (this.currentPage - 1) * this.itemsPerPage : 0;
        this.cols = layout.cols;
        this.rows = layout.rows;
        this.itemsPerPage = Math.max(1, this.cols * this.rows);
        this.totalPages = Math.max(1, Math.ceil(this.totalItems / this.itemsPerPage));
        this.currentPage = Math.min(this.totalPages, Math.floor(firstIndex / this.itemsPerPage) + 1);
        this.grid.style.setProperty('--gallery-cols', String(this.cols));
        this.grid.style.setProperty('--gallery-rows', String(this.rows));
        this.grid.style.setProperty('--gallery-rows-active', String(this.rows));
        this.container.hidden = this.totalPages <= 1;
        this.generatePaginationNumbers();
    };

    Pagination.prototype.generatePaginationNumbers = function () {
        if (!this.numbers) return;
        this.numbers.textContent = '';
        var self = this;
        var total = this.totalPages;
        var current = this.currentPage;
        // 页数多时只显示首尾 + 当前页附近的窗口，避免手机上一屏几十个页码把画廊挤小
        var windowItems = [];
        if (total <= 7) {
            for (var n = 1; n <= total; n++) windowItems.push(n);
        } else {
            var start = Math.max(2, current - 1);
            var end = Math.min(total - 1, current + 1);
            if (current <= 3) { start = 2; end = 5; }
            if (current >= total - 2) { start = total - 4; end = total - 1; }
            windowItems.push(1);
            if (start > 2) windowItems.push('ellipsis');
            for (var p = start; p <= end; p++) windowItems.push(p);
            if (end < total - 1) windowItems.push('ellipsis');
            windowItems.push(total);
        }
        windowItems.forEach(function (item) {
            if (item === 'ellipsis') {
                var dots = document.createElement('span');
                dots.className = 'pagination-ellipsis';
                dots.setAttribute('aria-hidden', 'true');
                dots.textContent = '…';
                self.numbers.appendChild(dots);
                return;
            }
            var numberBtn = document.createElement('button');
            numberBtn.type = 'button';
            numberBtn.className = 'pagination-number';
            numberBtn.dataset.page = String(item);
            numberBtn.textContent = String(item);
            numberBtn.setAttribute('aria-label', '第 ' + item + ' 页');
            numberBtn.addEventListener('click', function () { self.showPage(item); });
            self.numbers.appendChild(numberBtn);
        });
    };

    Pagination.prototype.showPage = function (page) {
        this.currentPage = Math.max(1, Math.min(this.totalPages, page));
        var startIndex = (this.currentPage - 1) * this.itemsPerPage;
        var endIndex = Math.min(startIndex + this.itemsPerPage, this.totalItems);
        var visibleCount = endIndex - startIndex;

        // 最后不满一页时只占用实际需要的行数，剩余卡片仍填满可视区域；不会把页面撑高
        var activeRows = Math.max(1, Math.min(this.rows, Math.ceil(visibleCount / this.cols)));
        this.grid.style.setProperty('--gallery-rows-active', String(activeRows));

        this.albums.forEach(function (album, index) {
            album.style.display = (index >= startIndex && index < endIndex) ? '' : 'none';
        });

        // 页码窗口随当前页移动；重建按钮后再更新 active/aria
        this.generatePaginationNumbers();
        this.updatePagination();
    };

    Pagination.prototype.updatePagination = function () {
        var startItem = (this.currentPage - 1) * this.itemsPerPage + 1;
        var endItem = Math.min(this.currentPage * this.itemsPerPage, this.totalItems);
        if (this.info) {
            this.info.textContent = '显示 ' + startItem + '-' + endItem + ' 项，共 ' + this.totalItems + ' 项';
        }
        if (this.prevBtn) this.prevBtn.disabled = this.currentPage === 1;
        if (this.nextBtn) this.nextBtn.disabled = this.currentPage === this.totalPages;

        var currentPage = this.currentPage;
        if (!this.numbers) return;
        Array.prototype.forEach.call(this.numbers.querySelectorAll('.pagination-number'), function (btn) {
            var isActive = parseInt(btn.dataset.page, 10) === currentPage;
            btn.classList.toggle('active', isActive);
            if (isActive) btn.setAttribute('aria-current', 'page');
            else btn.removeAttribute('aria-current');
        });
    };

    // ---------------------------------------------------------------- 复制媒体链接
    function initializeCopyButton() {
        var button = document.getElementById('copy-url-btn');
        if (!button) return;

        button.addEventListener('click', async function () {
            var rawUrl = button.dataset.mediaUrl || '';
            var status = document.getElementById('copy-status');

            // 用 document.baseURI 解析相对地址：部署在 /Gallery/ 等子路径下也能得到正确绝对链接
            var fullUrl;
            try {
                fullUrl = new URL(rawUrl, document.baseURI).href;
            } catch (error) {
                showCopyStatus(status, '❌ 复制失败，请手动复制：' + rawUrl, 'error');
                return;
            }

            try {
                var copied = false;
                if (navigator.clipboard && window.isSecureContext) {
                    try {
                        await navigator.clipboard.writeText(fullUrl);
                        copied = true;
                    } catch (clipboardError) {
                        // 权限被拒 / 非聚焦的 iframe 等情况：回退到 execCommand
                        console.warn('Clipboard API 写入失败，尝试回退方案:', clipboardError);
                    }
                }
                if (!copied) {
                    copied = fallbackCopy(fullUrl);
                }
                if (!copied) {
                    throw new Error('浏览器拒绝了剪贴板写入');
                }
                showCopyStatus(status, '✅ 链接已复制到剪贴板！', 'success');
            } catch (error) {
                console.error('复制失败:', error);
                showCopyStatus(status, '❌ 复制失败，请手动复制：' + fullUrl, 'error');
            }
        });
    }

    function fallbackCopy(text) {
        var textArea = document.createElement('textarea');
        textArea.value = text;
        textArea.setAttribute('readonly', '');
        textArea.style.position = 'fixed';
        textArea.style.left = '-9999px';
        textArea.style.top = '-9999px';
        document.body.appendChild(textArea);
        textArea.focus();
        textArea.select();

        var successful = false;
        try {
            successful = document.execCommand('copy');
        } catch (error) {
            console.error('复制失败:', error);
        } finally {
            document.body.removeChild(textArea);
        }
        return successful;
    }

    function showCopyStatus(element, message, type) {
        if (!element) return;
        window.clearTimeout(copyStatusTimer);
        element.textContent = message;
        element.className = 'copy-status ' + type;
        copyStatusTimer = window.setTimeout(function () {
            element.textContent = '';
            element.className = 'copy-status';
        }, type === 'error' ? 8000 : 3000);
    }

    // ---------------------------------------------------------------- Footer 第二行登录入口
    // 未登录：只显示 Login（指向 /admin/?login=1，自动发起 GitHub OAuth）。
    // 已登录：显示 Settings（进入 /admin/ 后台）与 Exit（清除本地登录）。仅当后台 OAuth 已完整配置时启用。
    function initializeFooterAuth() {
        var loginLink = document.querySelector('[data-footer-auth="login"]');
        var settingsLink = document.querySelector('[data-footer-auth="settings"]');
        var logoutButton = document.querySelector('[data-footer-auth="logout"]');
        if (!loginLink || !settingsLink || !logoutButton) return;
        if (loginLink.getAttribute('data-oauth-ready') !== '1') return;

        function hasStoredAuth() {
            try {
                var raw = localStorage.getItem(GALLERY_AUTH_KEY);
                if (!raw) return false;
                var saved = JSON.parse(raw);
                return Boolean(saved && typeof saved.accessToken === 'string' && saved.accessToken && saved.user && typeof saved.user.login === 'string' && saved.user.login);
            } catch (error) {
                return false;
            }
        }

        function render(authenticated) {
            loginLink.hidden = authenticated;
            settingsLink.hidden = !authenticated;
            logoutButton.hidden = !authenticated;
        }

        function sync() { render(hasStoredAuth()); }
        sync();

        logoutButton.addEventListener('click', function () {
            if (!window.confirm('确定退出管理员登录吗？')) return;
            try {
                localStorage.removeItem(GALLERY_AUTH_KEY);
                sessionStorage.removeItem(GALLERY_OAUTH_STATE_KEY);
            } catch (error) {
                // 存储不可用时仅更新当前界面
            }
            render(false);
        });

        window.addEventListener('storage', function (event) {
            if (event.key === GALLERY_AUTH_KEY || event.key === null) sync();
        });
    }
})();
