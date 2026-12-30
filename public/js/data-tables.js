/**
 * data-tables.js — 数据表模块（前端）
 *
 * 定位：承载"游戏附加信息 / 摸底表"这类多行多列、带图片矩阵的结构化数据。
 * 交互对标腾讯文档智能表格 / 飞书多维表格：
 *   - 表头真合并（colspan）实现分组表头，数据区不合并（合并会破坏排序/筛选/导出）
 *   - 单击选中、双击 / Enter / F2 / 直接键入 进入编辑；Enter 提交下移、Tab 提交右移、Esc 取消
 *   - 编辑器是覆盖在单元格之上的 fixed 浮层，绝不改动 td 几何尺寸（避免布局抖动）
 *   - 图片 / 文件单元格 = 附件字段式多图宫格，固定缩略图尺寸不撑行高
 *   - Ctrl+V：优先解析 text/html（DOMParser 展开 rowspan/colspan），降级 text/plain；
 *     剪贴板里有图片则走上传通道（同步 getAsFile，事件回调内不 await）
 *   - 列宽由 <colgroup><col> + table-layout:fixed 控制，可拖拽
 *   - 冻结首列 + 冻结表头（sticky，border-collapse:separate）
 *
 * 后端：/api/data-tables（见 data-tables.js）
 * 依赖：core.js（API_BASE、showToast）、auth.js（authFetch）、media-viewer.js（图片灯箱）
 */
(function () {
    'use strict';

    // ===================== 模块状态 =====================
    var DT = {
        tables: [],
        tid: null,
        table: null,
        columns: [],
        rows: [],
        sel: null,          // { r, c } 锚点（活动单元格）
        focus: null,        // { r, c } 选区活动端（Shift 扩展时移动的一端）
        range: null,        // { r1, c1, r2, c2 } 归一化矩形选区；null 表示单格
        undo: [],           // 撤销栈（一次拖拽填充 / 一次清除 = 一个事务）
        redo: [],
        lastFill: null,     // 最近一次填充，供"填充选项"切换重算
        editing: false,
        gameId: null,       // 按游戏筛选
        games: [],
        saving: 0,
        _els: {}
    };
    window.DT = DT;

    var TYPE_LABEL = {
        text: '文本', number: '数字', image: '图片', file: '附件',
        url: '链接', select: '单选', date: '日期'
    };
    var TYPE_ICON = {
        text: 'Aa', number: '#', image: '🖼', file: '📎',
        url: '🔗', select: '◉', date: '📅'
    };

    // ===================== 工具函数 =====================
    function esc(s) {
        if (s === null || s === undefined) return '';
        return String(s)
            .replace(/&/g, '&amp;')
            .replace(/</g, '&lt;')
            .replace(/>/g, '&gt;')
            .replace(/"/g, '&quot;')
            .replace(/'/g, '&#39;');
    }
    function toast(msg, type) {
        if (typeof showToast === 'function') showToast(msg, type || 'info');
        else console.log('[DT]', msg);
    }
    function $(id) { return document.getElementById(id); }

    /** 统一的 JSON API 调用 */
    function api(path, options) {
        options = options || {};
        var url = (typeof API_BASE !== 'undefined' ? API_BASE : '/api') + '/data-tables' + path;
        if (!options.method) options.method = 'GET';
        if (options.body && typeof options.body !== 'string') {
            options.body = JSON.stringify(options.body);
        }
        return authFetch(url, options).then(function (r) {
            return r.json().catch(function () { return { error: '响应解析失败' }; });
        });
    }

    /** 文件上传（FormData，不能走 authFetch 的 JSON Content-Type） */
    function upload(file, kind) {
        var fd = new FormData();
        fd.append('file', file);
        var headers = {};
        var tk = localStorage.getItem('authToken');
        if (tk) headers['X-Auth-Token'] = tk;
        var url = (typeof API_BASE !== 'undefined' ? API_BASE : '/api') + '/upload' + (kind ? '/' + kind : '');
        return fetch(url, { method: 'POST', headers: headers, credentials: 'same-origin', body: fd })
            .then(function (r) { return r.json(); });
    }

    function setStatus(text, cls) {
        var el = $('dt-status');
        if (!el) return;
        el.className = 'dt-status' + (cls ? ' ' + cls : '');
        el.textContent = text || '';
    }

    function beginSave() { DT.saving++; setStatus('保存中…', 'dt-saving'); }
    function endSave(err) {
        DT.saving = Math.max(0, DT.saving - 1);
        if (err) setStatus('保存失败：' + err, 'dt-error');
        else if (DT.saving === 0) setStatus('已保存');
    }

    // ===================== 入口：加载表列表 =====================
    function loadDataTables() {
        setStatus('加载中…');
        return api('/').then(function (res) {
            if (!res.success) throw new Error(res.error || '加载数据表失败');
            DT.tables = res.tables || [];
            renderTableList();
            if (!DT.tables.length) {
                DT.tid = null; DT.table = null; DT.columns = []; DT.rows = [];
                renderToolbar();      // 无表时也要刷新游戏筛选器，保持与入口跳转一致
                renderGrid();
                setStatus('');
                return;
            }
            var keep = DT.tables.some(function (t) { return t.id === DT.tid; });
            return dtOpenTable(keep ? DT.tid : DT.tables[0].id, DT.gameId);
        }).catch(function (e) {
            console.error('[DT] loadDataTables', e);
            setStatus(e.message, 'dt-error');
        });
    }
    window.loadDataTables = loadDataTables;

    function renderTableList() {
        var box = $('dt-table-list');
        if (!box) return;
        if (!DT.tables.length) {
            box.innerHTML = '<div class="dt-empty" style="padding:24px 8px;">还没有数据表<br>点上方 ＋ 新建表</div>';
            return;
        }
        box.innerHTML = DT.tables.map(function (t) {
            var act = t.id === DT.tid ? ' active' : '';
            return '<div class="dt-table-item' + act + '" data-tid="' + t.id + '" onclick="dtOpenTable(' + t.id + ')">' +
                '<span class="dt-ti-icon">' + esc(t.icon || '📊') + '</span>' +
                '<span class="dt-ti-name" title="' + esc(t.title) + '">' + esc(t.title) + '</span>' +
                '<span class="dt-ti-del" title="删除此表" onclick="event.stopPropagation();dtDeleteTable(' + t.id + ')">✕</span>' +
                '</div>';
        }).join('');
    }

    // ===================== 打开一张表 =====================
    function dtOpenTable(tid, gameId) {
        DT.tid = Number(tid);
        if (gameId !== undefined) DT.gameId = gameId;
        closeEditor(true);
        var q = DT.gameId ? ('?game_id=' + encodeURIComponent(DT.gameId)) : '';
        return api('/' + DT.tid + q).then(function (res) {
            if (!res.success) throw new Error(res.error || '打开数据表失败');
            DT.table = res.table;
            DT.columns = res.columns || [];
            DT.rows = res.rows || [];
            DT.sel = null;
            DT.focus = null;
            DT.range = null;
            DT.undo = [];        // 换表后旧撤销栈（行 id 属于另一张表）必须清空
            DT.redo = [];
            DT.lastFill = null;
            hideFillOptions();
            renderTableList();
            renderToolbar();
            renderGrid();
            setStatus('');
        }).catch(function (e) {
            console.error('[DT] dtOpenTable', e);
            toast(e.message, 'error');
        });
    }
    window.dtOpenTable = dtOpenTable;

    /** 从游戏列表跳转：打开该游戏关联的数据表 */
    function openGameDataTables(gameId) {
        DT.gameId = gameId ? Number(gameId) : null;
        if (typeof switchTab === 'function') switchTab('data-tables');
        else loadDataTables();
    }
    window.openGameDataTables = openGameDataTables;

    // ===================== 工具栏 =====================
    function renderToolbar() {
        var titleEl = $('dt-title');
        if (titleEl && DT.table) titleEl.value = DT.table.title || '';
        // 游戏筛选下拉
        var sel = $('dt-game-filter');
        if (sel) {
            var games = DT.games.length ? DT.games : (window.allGamesData || []);
            DT.games = games;
            var html = '<option value="">全部游戏</option>';
            games.forEach(function (g) {
                html += '<option value="' + g.id + '"' + (Number(DT.gameId) === Number(g.id) ? ' selected' : '') + '>' + esc(g.name) + '</option>';
            });
            sel.innerHTML = html;
        }
    }

    function dtOnGameFilterChange(val) {
        DT.gameId = val ? Number(val) : null;
        if (DT.tid) dtOpenTable(DT.tid);
    }
    window.dtOnGameFilterChange = dtOnGameFilterChange;

    function dtRenameTable(title) {
        if (!DT.tid || !title || !title.trim()) return;
        beginSave();
        api('/' + DT.tid, { method: 'PATCH', body: { title: title.trim() } })
            .then(function (res) {
                if (!res.success) throw new Error(res.error);
                DT.table.title = title.trim();
                var t = DT.tables.filter(function (x) { return x.id === DT.tid; })[0];
                if (t) t.title = title.trim();
                renderTableList();
                endSave();
            }).catch(function (e) { endSave(e.message); });
    }
    window.dtRenameTable = dtRenameTable;

    // ===================== 渲染：表头（分组合并） =====================
    /**
     * 分组表头算法：
     *   把列按「相邻同名 group_name」分段。空 group_name 的列在分组行里用 rowspan=2 独占一格，
     *   非空分组的列在分组行里用 colspan 合并、并在叶子行逐列展开。
     *   校验：分组行槽位 = 序号列(rowspan2) + Σ段宽；叶子行槽位 = Σ非空分组列数；两者之和恒等于总列数。
     */
    function buildHeaderHtml() {
        var cols = DT.columns;
        var hasGroup = cols.some(function (c) { return (c.group_name || '').trim(); });

        // 分段：空 group_name 的列不参与合并，每列独立成段（否则多个无分组列会被错误合并成一格）
        var segs = [];
        cols.forEach(function (c, ci) {
            var g = (c.group_name || '').trim();
            if (!g) { segs.push({ name: '', count: 1, start: ci }); return; }
            var last = segs[segs.length - 1];
            if (last && last.name === g) last.count++;
            else segs.push({ name: g, count: 1, start: ci });
        });

        var html = '';
        if (hasGroup) {
            html += '<tr class="dt-group-row">';
            html += '<th class="dt-idx-col" rowspan="2">#</th>';
            segs.forEach(function (s) {
                if (!s.name) {
                    // 无分组列：整列独占一格（跨两行），表头内容直接放这里
                    html += thHtml(cols[s.start], s.start, ' rowspan="2" class="dt-group-leaf"');
                } else {
                    html += '<th class="dt-group-cell" colspan="' + s.count + '">' + esc(s.name) + '</th>';
                }
            });
            html += '<th class="dt-th-addcol" rowspan="2" onclick="dtAddColumn()" title="添加列">＋</th>';
            html += '</tr>';

            html += '<tr class="dt-head-row">';
            cols.forEach(function (c, ci) {
                if (!(c.group_name || '').trim()) return;   // 空分组列已在分组行 rowspan
                html += thHtml(c, ci);
            });
            html += '</tr>';
        } else {
            html += '<tr class="dt-head-row">';
            html += '<th class="dt-idx-col">#</th>';
            cols.forEach(function (c, ci) { html += thHtml(c, ci); });
            html += '<th class="dt-th-addcol" onclick="dtAddColumn()" title="添加列">＋</th>';
            html += '</tr>';
        }
        return { html: html, hasGroup: hasGroup };
    }

    function thHtml(c, ci, extraAttrs) {
        var w = c.width || 140;
        return '<th data-ci="' + ci + '" data-col-id="' + c.id + '"' + (extraAttrs || '') +
            ' style="width:' + w + 'px;min-width:' + w + 'px;">' +
            '<div class="dt-th-inner">' +
            '<span class="dt-th-title" title="' + esc(c.title) + '">' + esc(c.title) + '</span>' +
            '<span class="dt-th-type" title="' + esc(TYPE_LABEL[c.col_type] || c.col_type) + '">' + esc(TYPE_ICON[c.col_type] || '') + '</span>' +
            '<span class="dt-th-menu" title="列操作" onclick="event.stopPropagation();dtColumnMenu(event,' + ci + ')">▾</span>' +
            '</div>' +
            '<span class="dt-col-resizer" data-ci="' + ci + '"></span>' +
            '</th>';
    }

    // ===================== 渲染：单元格内容 =====================
    function cellDisplay(col, val) {
        var t = col.col_type;
        if (val === null || val === undefined || val === '') {
            if (t === 'image' || t === 'file') return '';
            return '<span class="dt-cell-empty">—</span>';
        }
        switch (t) {
            case 'number':
                return '<span class="dt-cell-number">' + esc(typeof val === 'number' ? val : val) + '</span>';
            case 'date':
                return '<span class="dt-cell-date">' + esc(val) + '</span>';
            case 'url':
                return '<a class="dt-cell-url" href="' + esc(val) + '" target="_blank" rel="noopener noreferrer" ' +
                    'onclick="event.stopPropagation()" title="' + esc(val) + '">' + esc(val) + '</a>';
            case 'select':
                return '<span class="dt-pill">' + esc(val) + '</span>';
            case 'image': {
                var imgs = Array.isArray(val) ? val : [val];
                imgs = imgs.filter(Boolean);
                if (!imgs.length) return '';
                var show = imgs.slice(0, 3);
                var h = '<div class="dt-imgs">';
                show.forEach(function (u, i) {
                    h += '<img class="dt-img-thumb" src="' + esc(u) + '" data-img-idx="' + i + '" loading="lazy" alt="">';
                });
                if (imgs.length > show.length) h += '<span class="dt-img-more">+' + (imgs.length - show.length) + '</span>';
                h += '<span class="dt-img-add" title="添加图片">＋</span></div>';
                return h;
            }
            case 'file': {
                var files = Array.isArray(val) ? val : [{ url: val, name: val }];
                files = files.filter(function (f) { return f && f.url; });
                if (!files.length) return '';
                var h2 = '<div class="dt-files">';
                files.slice(0, 2).forEach(function (f) {
                    var name = f.name || String(f.url).split('/').pop();
                    h2 += '<a class="dt-file-chip" href="' + esc(f.url) + '" target="_blank" rel="noopener noreferrer" ' +
                        'onclick="event.stopPropagation()" title="' + esc(name) + '">📎 ' + esc(name) + '</a>';
                });
                if (files.length > 2) h2 += '<span class="dt-img-more">+' + (files.length - 2) + '</span>';
                h2 += '</div>';
                return h2;
            }
            default:
                return '<span class="dt-cell-text" title="' + esc(val) + '">' + esc(val) + '</span>';
        }
    }

    function cellText(col, val) {
        if (val === null || val === undefined) return '';
        if (col.col_type === 'image') return (Array.isArray(val) ? val : [val]).filter(Boolean).join('\n');
        if (col.col_type === 'file') {
            return (Array.isArray(val) ? val : [{ url: val }]).map(function (f) { return (f && f.url) || ''; }).join('\n');
        }
        return String(val);
    }

    // ===================== 渲染：整表 =====================
    function renderGrid() {
        var wrap = $('dt-grid-wrap');
        if (!wrap) return;

        if (!DT.table) {
            var gname = '';
            if (DT.gameId) {
                var g = (DT.games || []).filter(function (x) { return Number(x.id) === Number(DT.gameId); })[0];
                gname = g ? g.name : ('ID ' + DT.gameId);
            }
            wrap.innerHTML = '<div class="dt-empty"><span class="dt-empty-icon">📑</span>' +
                (gname
                    ? '「' + esc(gname) + '」还没有关联的数据表<br>点击左侧「＋ 新建表」创建，新建的行会自动关联到该游戏'
                    : '还没有数据表<br>点击左侧「＋ 新建表」开始，或在游戏库的操作列点「数据表」进入') +
                '</div>';
            return;
        }
        if (!DT.columns.length) {
            wrap.innerHTML = '<div class="dt-empty"><span class="dt-empty-icon">📋</span>' +
                '这张表还没有列<br>点击表头右侧的 ＋ 添加第一列，或用「导入 Excel」自动生成</div>';
            return;
        }

        var head = buildHeaderHtml();
        var html = '<table class="dt-grid" id="dt-grid"><colgroup>';
        html += '<col style="width:46px;min-width:46px;">';
        DT.columns.forEach(function (c) {
            var w = c.width || 140;
            html += '<col data-ci="' + DT.columns.indexOf(c) + '" style="width:' + w + 'px;min-width:' + w + 'px;">';
        });
        html += '<col style="width:44px;min-width:44px;">';
        html += '</colgroup><thead>' + head.html + '</thead><tbody>';

        DT.rows.forEach(function (row, ri) {
            html += '<tr data-ri="' + ri + '" data-row-id="' + row.id + '">';
            html += '<td class="dt-idx-col" title="右键操作行">' + (ri + 1) + '</td>';
            DT.columns.forEach(function (col, ci) {
                var v = row.cells ? row.cells[col.col_key] : undefined;
                html += '<td data-ci="' + ci + '" data-col-key="' + esc(col.col_key) + '">' + cellDisplay(col, v) + '</td>';
            });
            html += '<td></td>';
            html += '</tr>';
        });

        if (!DT.rows.length) {
            html += '<tr><td colspan="' + (DT.columns.length + 2) + '" style="text-align:center;color:var(--text-light);height:56px;">' +
                '暂无数据，点下方「＋ 添加一行」或直接 Ctrl+V 粘贴 Excel 区域</td></tr>';
        }

        html += '<tr class="dt-add-row" onclick="dtAddRow()"><td colspan="' + (DT.columns.length + 2) + '">＋ 添加一行</td></tr>';
        html += '</tbody></table>';

        wrap.innerHTML = html;
        applySelection();
    }
    window.dtRenderGrid = renderGrid;

    // ===================== 选中与导航 =====================
    function tdOf(r, c) {
        var wrap = $('dt-grid-wrap');
        if (!wrap) return null;
        return wrap.querySelector('tbody tr[data-ri="' + r + '"] td[data-ci="' + c + '"]');
    }

    function normRange(a, b) {
        return {
            r1: Math.min(a.r, b.r), c1: Math.min(a.c, b.c),
            r2: Math.max(a.r, b.r), c2: Math.max(a.c, b.c)
        };
    }

    /** 当前选区（未设置 range 时退化为锚点单格） */
    function curRange() {
        if (!DT.sel) return null;
        if (!DT.range) return { r1: DT.sel.r, c1: DT.sel.c, r2: DT.sel.r, c2: DT.sel.c };
        return DT.range;
    }
    function isMultiSel() {
        var g = curRange();
        return !!g && (g.r2 > g.r1 || g.c2 > g.c1);
    }

    function applySelection() {
        var wrap = $('dt-grid-wrap');
        if (!wrap) return;
        wrap.querySelectorAll('td.dt-cell-selected').forEach(function (td) { td.classList.remove('dt-cell-selected'); });
        wrap.querySelectorAll('td.dt-cell-inrange').forEach(function (td) { td.classList.remove('dt-cell-inrange'); });
        wrap.querySelectorAll('tr.dt-row-selected').forEach(function (tr) { tr.classList.remove('dt-row-selected'); });
        // 行/列被删除或重排后，索引可能越界：先夹紧，避免选区指向不存在的单元格
        var maxR = DT.rows.length - 1, maxC = DT.columns.length - 1;
        if (DT.sel && (DT.sel.r > maxR || DT.sel.c > maxC || maxR < 0 || maxC < 0)) {
            DT.sel = null; DT.focus = null; DT.range = null;
        }
        if (DT.range && maxR >= 0 && maxC >= 0) {
            DT.range = {
                r1: Math.max(0, Math.min(DT.range.r1, maxR)), r2: Math.max(0, Math.min(DT.range.r2, maxR)),
                c1: Math.max(0, Math.min(DT.range.c1, maxC)), c2: Math.max(0, Math.min(DT.range.c2, maxC))
            };
        }
        if (!DT.sel) { positionFillHandle(); return; }
        var g = curRange();
        for (var r = g.r1; r <= g.r2; r++) {
            var tr = wrap.querySelector('tbody tr[data-ri="' + r + '"]');
            if (tr) tr.classList.add('dt-row-selected');
            for (var c = g.c1; c <= g.c2; c++) {
                var td = tdOf(r, c);
                if (td) td.classList.add('dt-cell-inrange');
            }
        }
        var anchor = tdOf(DT.sel.r, DT.sel.c);
        if (anchor) anchor.classList.add('dt-cell-selected');
        positionFillHandle();
    }

    function selectCell(r, c, focusWrap) {
        if (!DT.columns.length || !DT.rows.length) return;
        r = Math.max(0, Math.min(DT.rows.length - 1, r));
        c = Math.max(0, Math.min(DT.columns.length - 1, c));
        DT.sel = { r: r, c: c };
        DT.focus = { r: r, c: c };
        DT.range = null;
        applySelection();
        var td = tdOf(r, c);
        if (td && td.scrollIntoView) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (focusWrap !== false) {
            var wrap = $('dt-grid-wrap');
            if (wrap) wrap.focus({ preventScroll: true });
        }
    }
    window.dtSelectCell = selectCell;

    /** Shift+点击 / Shift+方向键 / 拖拽：移动选区活动端，锚点不动 */
    function extendSelTo(r, c) {
        if (!DT.sel) { selectCell(r, c); return; }
        r = Math.max(0, Math.min(DT.rows.length - 1, r));
        c = Math.max(0, Math.min(DT.columns.length - 1, c));
        DT.focus = { r: r, c: c };
        DT.range = normRange(DT.sel, DT.focus);
        applySelection();
        var td = tdOf(r, c);
        if (td && td.scrollIntoView) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    }
    function extendSel(dr, dc) {
        if (!DT.sel) return;
        var f = DT.focus || DT.sel;
        extendSelTo(f.r + dr, f.c + dc);
    }

    function moveSel(dr, dc) {
        if (!DT.sel) return;
        var r = DT.sel.r + dr, c = DT.sel.c + dc;
        if (c < 0) { c = DT.columns.length - 1; r--; }
        if (c >= DT.columns.length) { c = 0; r++; }
        if (r < 0 || r >= DT.rows.length) return;
        selectCell(r, c);
    }

    // ===================== 填充柄（Fill Handle） =====================
    function ensureFillHandle() {
        var wrap = $('dt-grid-wrap');
        if (!wrap) return null;
        var h = DT._els.fillHandle;
        if (!h || !h.parentNode) {
            h = document.createElement('div');
            h.className = 'dt-fill-handle';
            h.title = '拖拽批量填充；双击向下填充到相邻列末尾';
            wrap.appendChild(h);
            DT._els.fillHandle = h;
        }
        return h;
    }

    function positionFillHandle() {
        var wrap = $('dt-grid-wrap');
        if (!wrap) return;
        var h = ensureFillHandle();
        if (!h) return;
        var g = curRange();
        if (!g || DT.editing) { h.style.display = 'none'; return; }
        var td = tdOf(g.r2, g.c2);
        if (!td) { h.style.display = 'none'; return; }
        var wr = wrap.getBoundingClientRect();
        var tr = td.getBoundingClientRect();
        h.style.display = 'block';
        h.style.left = (tr.right - wr.left + wrap.scrollLeft - 5) + 'px';
        h.style.top = (tr.bottom - wr.top + wrap.scrollTop - 5) + 'px';
    }
    window.dtPositionFillHandle = positionFillHandle;

    // ===================== 批量写入 / 撤销重做 =====================
    function cloneVal(v) {
        return (v && typeof v === 'object') ? JSON.parse(JSON.stringify(v)) : v;
    }
    function sameVal(a, b) { return JSON.stringify(a) === JSON.stringify(b); }
    function isBlank(v) {
        return v === undefined || v === null || v === '' || (Array.isArray(v) && !v.length);
    }

    /**
     * 提交一批单元格修改（乐观渲染 + 单事务批量接口 + 成功后才入撤销栈）
     * changes: [{ ri, ci, rowId, key, before, after }]
     */
    function commitChanges(changes, label, opts) {
        opts = opts || {};
        if (!changes.length || !DT.tid) return Promise.resolve(false);
        var updates = {};
        changes.forEach(function (ch) {
            var row = DT.rows[ch.ri];
            if (!row) return;
            if (!row.cells) row.cells = {};
            row.cells[ch.key] = ch.after;
            (updates[ch.rowId] = updates[ch.rowId] || {})[ch.key] = ch.after;
            var col = DT.columns[ch.ci];
            var td = tdOf(ch.ri, ch.ci);
            if (col && td) td.innerHTML = cellDisplay(col, ch.after);
        });
        var list = Object.keys(updates).map(function (rid) { return { row_id: Number(rid), cells: updates[rid] }; });
        if (!list.length) return Promise.resolve(false);

        beginSave();
        return api('/' + DT.tid + '/rows/batch', { method: 'PUT', body: { updates: list } })
            .then(function (res) {
                if (!res || !res.success) throw new Error((res && res.error) || '保存失败');
                endSave();
                if (opts.replaceEntry) {
                    // 「填充选项」切换：复用同一个撤销事务，保留最初的 before
                    var orig = {};
                    opts.replaceEntry.items.forEach(function (it) { orig[it.rowId + '::' + it.key] = it.before; });
                    opts.replaceEntry.items = changes.map(function (ch) {
                        var k = ch.rowId + '::' + ch.key;
                        return Object.assign({}, ch, { before: (k in orig) ? orig[k] : ch.before });
                    });
                } else if (!opts.noUndo) {
                    DT.undo.push({ label: label, items: changes });
                    if (DT.undo.length > 50) DT.undo.shift();
                    DT.redo = [];
                }
                return true;
            })
            .catch(function (e) {
                changes.forEach(function (ch) {
                    var row = DT.rows[ch.ri];
                    if (row && row.cells) row.cells[ch.key] = ch.before;
                    var col = DT.columns[ch.ci];
                    var td = tdOf(ch.ri, ch.ci);
                    if (col && td) td.innerHTML = cellDisplay(col, ch.before);
                });
                endSave(e.message);
                toast('保存失败：' + e.message, 'error');
                return false;
            });
    }

    function locateRow(rowId) {
        for (var i = 0; i < DT.rows.length; i++) if (DT.rows[i].id === Number(rowId)) return i;
        return -1;
    }
    function locateCol(key) {
        for (var j = 0; j < DT.columns.length; j++) if (DT.columns[j].col_key === key) return j;
        return -1;
    }

    function applyHistoryEntry(entry, useBefore) {
        var changes = [];
        entry.items.forEach(function (it) {
            var ri = locateRow(it.rowId);
            var ci = locateCol(it.key);
            if (ri < 0 || ci < 0) return;
            changes.push({
                ri: ri, ci: ci, rowId: it.rowId, key: it.key,
                before: useBefore ? it.after : it.before,
                after: useBefore ? it.before : it.after
            });
        });
        if (!changes.length) {
            toast('无法撤销：对应的行或列已被删除', 'warning');
            return Promise.resolve(false);
        }
        return commitChanges(changes, useBefore ? '撤销' : '重做', { noUndo: true });
    }

    function dtUndo() {
        if (!DT.undo.length) { toast('没有可撤销的操作', 'info'); return; }
        var entry = DT.undo.pop();
        applyHistoryEntry(entry, true).then(function (ok) {
            if (ok) { DT.redo.push(entry); toast('已撤销：' + entry.label, 'success'); }
            else DT.undo.push(entry);
        });
    }
    function dtRedo() {
        if (!DT.redo.length) { toast('没有可重做的操作', 'info'); return; }
        var entry = DT.redo.pop();
        applyHistoryEntry(entry, false).then(function (ok) {
            if (ok) { DT.undo.push(entry); toast('已重做：' + entry.label, 'success'); }
            else DT.redo.push(entry);
        });
    }
    window.dtUndo = dtUndo;
    window.dtRedo = dtRedo;

    // ===================== 智能填充（对标腾讯文档 / 飞书在线表格） =====================
    var CYCLE_LISTS = [
        ['星期一', '星期二', '星期三', '星期四', '星期五', '星期六', '星期日'],
        ['周一', '周二', '周三', '周四', '周五', '周六', '周日'],
        ['一月', '二月', '三月', '四月', '五月', '六月', '七月', '八月', '九月', '十月', '十一月', '十二月'],
        ['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'],
        ['January', 'February', 'March', 'April', 'May', 'June', 'July', 'August', 'September', 'October', 'November', 'December']
    ];

    /**
     * 推断填充序列。mode: 'auto'（单格复制 / 多格找规律）| 'copy' | 'series'
     * 返回 { values: [...], used: 'copy' | 'series' }
     * 图片 / 附件 / 单选 / 链接列一律退化为复制引用（与竞品一致，不做序列化推断）
     */
    function inferSeries(col, src, mode, count) {
        var out = [];
        var n = src.length;
        function copyFill() {
            for (var i = 0; i < count; i++) out.push(cloneVal(src[i % n]));
            return { values: out, used: 'copy' };
        }
        if (!n) return { values: out, used: 'copy' };
        if (mode === 'copy' || n < 2) return copyFill();
        if (['image', 'file', 'select', 'url'].indexOf(col.col_type) >= 0) return copyFill();
        if (src.some(isBlank)) return copyFill();

        // 1) 纯数字 → 等差
        var nums = src.map(function (v) {
            if (typeof v === 'number') return v;
            if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
            return null;
        });
        if (nums.every(function (x) { return x !== null; })) {
            var step = nums[n - 1] - nums[n - 2];
            var base = nums[n - 1];
            for (var i2 = 1; i2 <= count; i2++) {
                var v2 = base + step * i2;
                out.push(col.col_type === 'text' ? String(v2) : v2);
            }
            return { values: out, used: 'series' };
        }

        // 2) 日期 → 按日递增（保留分隔符与补零宽度）
        var dRe = /^(\d{4})([-/.])(\d{1,2})\2(\d{1,2})$/;
        var ds = src.map(function (v) {
            var m = (typeof v === 'string') ? v.trim().match(dRe) : null;
            return m ? { t: Date.UTC(Number(m[1]), Number(m[3]) - 1, Number(m[4])), sep: m[2], pad: m[3].length > 1 } : null;
        });
        if (ds.every(function (x) { return x !== null; })) {
            var dstep = ds[n - 1].t - ds[n - 2].t;
            var pad2 = function (x) { return (x < 10 ? '0' : '') + x; };
            for (var j = 1; j <= count; j++) {
                var d = new Date(ds[n - 1].t + dstep * j);
                var mo = d.getUTCMonth() + 1, da = d.getUTCDate();
                out.push(d.getUTCFullYear() + ds[n - 1].sep + (ds[n - 1].pad ? pad2(mo) : mo) + ds[n - 1].sep + (ds[n - 1].pad ? pad2(da) : da));
            }
            return { values: out, used: 'series' };
        }

        // 3) 字符 + 数字（如 房间号-001）→ 保留前导零宽度
        var tRe = /^(.*?)(\d+)(\D*)$/;
        var ts = src.map(function (v) {
            var m = (typeof v === 'string') ? v.match(tRe) : null;
            return m ? { pre: m[1], num: Number(m[2]), width: m[2].length, suf: m[3] } : null;
        });
        if (ts.every(function (x) { return x !== null; }) &&
            ts.every(function (x) { return x.pre === ts[0].pre && x.suf === ts[0].suf; })) {
            var tstep = ts[n - 1].num - ts[n - 2].num;
            for (var k = 1; k <= count; k++) {
                var nv = ts[n - 1].num + tstep * k;
                var s = String(Math.abs(nv));
                while (s.length < ts[n - 1].width) s = '0' + s;
                out.push(ts[n - 1].pre + (nv < 0 ? '-' : '') + s + ts[n - 1].suf);
            }
            return { values: out, used: 'series' };
        }

        // 4) 周期词（星期 / 月份，中英）
        if (src.every(function (v) { return typeof v === 'string'; })) {
            for (var ci = 0; ci < CYCLE_LISTS.length; ci++) {
                var list = CYCLE_LISTS[ci];
                var idxs = src.map(function (v) {
                    var low = v.trim().toLowerCase();
                    for (var x = 0; x < list.length; x++) if (list[x].toLowerCase() === low) return x;
                    return -1;
                });
                if (idxs.every(function (x) { return x >= 0; })) {
                    for (var q = 1; q <= count; q++) {
                        out.push(list[(((idxs[n - 1] + q) % list.length) + list.length) % list.length]);
                    }
                    return { values: out, used: 'series' };
                }
            }
        }

        return copyFill();
    }

    /**
     * 填充：src 为源选区，dir ∈ down/up/right/left，count 为延伸格数
     * opts.replaceEntry：切换「填充选项」时复用同一个撤销事务
     */
    function applyFill(src, dir, count, mode, opts) {
        opts = opts || {};
        if (!DT.tid || count <= 0) return Promise.resolve(false);
        var vertical = (dir === 'down' || dir === 'up');
        var reverse = (dir === 'up' || dir === 'left');
        var changes = [];
        var usedMode = 'copy';

        function pushCell(r, c, val) {
            var row = DT.rows[r], col = DT.columns[c];
            if (!row || !col) return;
            var before = row.cells ? row.cells[col.col_key] : undefined;
            if (sameVal(before, val)) return;
            changes.push({ ri: r, ci: c, rowId: row.id, key: col.col_key, before: before, after: val });
        }

        if (vertical) {
            for (var c = src.c1; c <= src.c2; c++) {
                var col = DT.columns[c];
                if (!col) continue;
                var seq = [];
                for (var r = src.r1; r <= src.r2; r++) {
                    seq.push(DT.rows[r] && DT.rows[r].cells ? DT.rows[r].cells[col.col_key] : '');
                }
                if (reverse) seq.reverse();
                var res = inferSeries(col, seq, mode, count);
                if (res.used === 'series') usedMode = 'series';
                for (var i = 0; i < count; i++) {
                    var rr = reverse ? (src.r1 - 1 - i) : (src.r2 + 1 + i);
                    pushCell(rr, c, res.values[i]);
                }
            }
        } else {
            // 横向：各列类型可能不同，不做序列推断，按源块循环复制（与竞品「单格复制」语义一致）
            var w = src.c2 - src.c1 + 1;
            for (var r2 = src.r1; r2 <= src.r2; r2++) {
                var row = DT.rows[r2];
                if (!row) continue;
                for (var z = 0; z < count; z++) {
                    var cc = reverse ? (src.c1 - 1 - z) : (src.c2 + 1 + z);
                    var srcCol = reverse
                        ? (src.c2 - (z % w))
                        : (src.c1 + (z % w));
                    var colS = DT.columns[srcCol];
                    if (!colS) continue;
                    pushCell(r2, cc, cloneVal(row.cells ? row.cells[colS.col_key] : ''));
                }
            }
        }

        if (!changes.length) { toast('没有需要填充的内容', 'info'); return Promise.resolve(false); }

        var newRange = {
            r1: Math.min(src.r1, dir === 'up' ? src.r1 - count : src.r1),
            c1: Math.min(src.c1, dir === 'left' ? src.c1 - count : src.c1),
            r2: Math.max(src.r2, dir === 'down' ? src.r2 + count : src.r2),
            c2: Math.max(src.c2, dir === 'right' ? src.c2 + count : src.c2)
        };

        return commitChanges(changes, '填充', { replaceEntry: opts.replaceEntry }).then(function (ok) {
            if (!ok) return false;
            DT.range = newRange;
            DT.focus = { r: newRange.r2, c: newRange.c2 };
            applySelection();
            if (!opts.replaceEntry) {
                DT.lastFill = { src: src, dir: dir, count: count, mode: mode, used: usedMode, entry: DT.undo[DT.undo.length - 1] };
                showFillOptions();
            } else if (DT.lastFill) {
                DT.lastFill.used = usedMode;
                DT.lastFill.mode = mode;
            }
            setStatus('已填充 ' + changes.length + ' 个单元格');
            return true;
        });
    }

    /** 填充后右下角的「填充选项」浮标：复制单元格 / 填充序列（切换即重算，不重新拖） */
    function showFillOptions() {
        hideFillOptions();
        var wrap = $('dt-grid-wrap');
        var f = DT.lastFill;
        if (!wrap || !f) return;
        var btn = document.createElement('div');
        btn.className = 'dt-fill-opt';
        btn.title = '填充选项';
        btn.textContent = '▾';
        wrap.appendChild(btn);
        var td = tdOf(f.src.r2, f.src.c2);
        if (td) {
            var wr = wrap.getBoundingClientRect(), tr = td.getBoundingClientRect();
            btn.style.left = (tr.right - wr.left + wrap.scrollLeft + 8) + 'px';
            btn.style.top = (tr.bottom - wr.top + wrap.scrollTop - 10) + 'px';
        }
        btn.addEventListener('mousedown', function (e) { e.stopPropagation(); });
        btn.addEventListener('click', function (e) {
            e.stopPropagation();
            var rect = btn.getBoundingClientRect();
            showMenu(rect.left, rect.bottom + 4, [
                { label: (f.used === 'copy' ? '✓ ' : '　') + '复制单元格', act: function () { refillWith('copy'); } },
                { label: (f.used === 'series' ? '✓ ' : '　') + '填充序列', act: function () { refillWith('series'); } }
            ]);
        });
        DT._els.fillOpt = btn;
    }
    function hideFillOptions() {
        var b = DT._els.fillOpt;
        if (b && b.parentNode) b.parentNode.removeChild(b);
        DT._els.fillOpt = null;
    }
    function refillWith(mode) {
        var f = DT.lastFill;
        if (!f || !f.entry) return;
        if (mode === f.used) return;
        // 先把目标区域还原成填充前的值，再按新模式重算
        f.entry.items.forEach(function (it) {
            var ri = locateRow(it.rowId);
            if (ri < 0) return;
            var row = DT.rows[ri];
            if (!row.cells) row.cells = {};
            row.cells[it.key] = it.before;
        });
        hideFillOptions();
        applyFill(f.src, f.dir, f.count, mode, { replaceEntry: f.entry });
    }

    /** 双击填充柄：向下填充到相邻列（左右取较长者）最后一个非空行 */
    function fillDownToNeighbor() {
        var src = curRange();
        if (!src) return;
        var refLast = -1;
        [src.c1 - 1, src.c2 + 1].forEach(function (c) {
            if (c < 0 || c >= DT.columns.length) return;
            var col = DT.columns[c];
            for (var r = DT.rows.length - 1; r > src.r2; r--) {
                var v = DT.rows[r].cells ? DT.rows[r].cells[col.col_key] : '';
                if (!isBlank(v)) { refLast = Math.max(refLast, r); break; }
            }
        });
        if (refLast <= src.r2) {
            toast('无法确认填充范围：相邻列没有数据可参考', 'warning');
            return;
        }
        applyFill(src, 'down', refLast - src.r2, 'auto');
    }

    /** Ctrl+D / Ctrl+R：把选区首行（首列）复制填充到选区其余部分；单格时向下填充连续空白格 */
    function fillFromSelection(dir) {
        var g = curRange();
        if (!g) return;
        if (dir === 'down' && g.r1 === g.r2) {
            var c = g.c1;
            var r = g.r1 + 1;
            while (r < DT.rows.length && isBlank(DT.rows[r].cells ? DT.rows[r].cells[DT.columns[c].col_key] : '')) r++;
            if (r - 1 <= g.r1) { toast('下方没有空白单元格可填充', 'info'); return; }
            applyFill(g, 'down', r - 1 - g.r1, 'copy');
            return;
        }
        if (dir === 'right' && g.c1 === g.c2) {
            var rr = g.r1;
            var cc = g.c1 + 1;
            while (cc < DT.columns.length && isBlank(DT.rows[rr].cells ? DT.rows[rr].cells[DT.columns[cc].col_key] : '')) cc++;
            if (cc - 1 <= g.c1) { toast('右侧没有空白单元格可填充', 'info'); return; }
            applyFill(g, 'right', cc - 1 - g.c1, 'copy');
            return;
        }
        if (dir === 'down') applyFill({ r1: g.r1, c1: g.c1, r2: g.r1, c2: g.c2 }, 'down', g.r2 - g.r1, 'copy');
        else applyFill({ r1: g.r1, c1: g.c1, r2: g.r2, c2: g.c1 }, 'right', g.c2 - g.c1, 'copy');
    }

    /** 批量清空选区内容（Delete / 右键「清除内容」） */
    function clearRange() {
        var g = curRange();
        if (!g) return;
        var changes = [];
        for (var r = g.r1; r <= g.r2; r++) {
            var row = DT.rows[r];
            if (!row) continue;
            for (var c = g.c1; c <= g.c2; c++) {
                var col = DT.columns[c];
                if (!col) continue;
                var before = row.cells ? row.cells[col.col_key] : undefined;
                var after = (col.col_type === 'image' || col.col_type === 'file') ? [] : '';
                if (sameVal(before, after)) continue;
                changes.push({ ri: r, ci: c, rowId: row.id, key: col.col_key, before: before, after: after });
            }
        }
        if (!changes.length) return;
        commitChanges(changes, '清除内容').then(function (ok) {
            if (ok) toast('已清除 ' + changes.length + ' 个单元格', 'success');
        });
    }
    window.dtClearRange = clearRange;

    // ===================== 编辑器（fixed 浮层覆盖） =====================
    function closeEditor(silent) {
        var ed = DT._els.editor;
        if (ed && ed.parentNode) ed.parentNode.removeChild(ed);
        DT._els.editor = null;
        var med = DT._els.mediaEditor;
        if (med && med.parentNode) med.parentNode.removeChild(med);
        DT._els.mediaEditor = null;
        DT.editing = false;
        if (!silent) applySelection();
    }
    window.dtCloseEditor = closeEditor;

    function positionEditor(ed, td) {
        var rect = td.getBoundingClientRect();
        ed.style.left = rect.left + 'px';
        ed.style.top = rect.top + 'px';
        ed.style.width = Math.max(rect.width, 140) + 'px';
        ed.style.height = rect.height + 'px';
    }

    /** 进入编辑态 */
    function startEdit(initialChar) {
        if (DT.editing || !DT.sel) return;
        var col = DT.columns[DT.sel.c];
        var row = DT.rows[DT.sel.r];
        if (!col || !row) return;
        var td = tdOf(DT.sel.r, DT.sel.c);
        if (!td) return;

        if (col.col_type === 'image' || col.col_type === 'file') {
            openMediaEditor(col, row, td);
            return;
        }

        var val = row.cells ? row.cells[col.col_key] : '';
        if (val === null || val === undefined) val = '';
        if (initialChar !== undefined) val = initialChar;

        var ed = document.createElement('div');
        ed.className = 'dt-editor';
        var input;
        if (col.col_type === 'select') {
            ed.innerHTML = '<select>' +
                '<option value="">（空）</option>' +
                (col.options || []).map(function (o) {
                    return '<option value="' + esc(o) + '"' + (String(o) === String(val) ? ' selected' : '') + '>' + esc(o) + '</option>';
                }).join('') + '</select>';
            input = ed.querySelector('select');
        } else if (col.col_type === 'date') {
            ed.innerHTML = '<input type="date" value="' + esc(String(val).slice(0, 10)) + '">';
            input = ed.querySelector('input');
        } else if (col.col_type === 'number') {
            ed.innerHTML = '<input type="number" step="any" value="' + esc(val) + '">';
            input = ed.querySelector('input');
        } else if (col.col_type === 'url') {
            ed.innerHTML = '<input type="url" placeholder="https://..." value="' + esc(val) + '">';
            input = ed.querySelector('input');
        } else {
            ed.innerHTML = '<input type="text" value="' + esc(val) + '">';
            input = ed.querySelector('input');
        }

        document.body.appendChild(ed);
        positionEditor(ed, td);
        DT._els.editor = ed;
        DT.editing = true;
        DT._els.editorTd = td;

        var composing = false;
        input.addEventListener('compositionstart', function () { composing = true; });
        input.addEventListener('compositionend', function () { composing = false; });

        input.addEventListener('keydown', function (e) {
            e.stopPropagation();
            if (composing || e.isComposing) return;      // ★ 中文输入法选词回车不提交
            if (e.key === 'Enter') {
                e.preventDefault();
                commitEditor('down');
            } else if (e.key === 'Tab') {
                e.preventDefault();
                commitEditor(e.shiftKey ? 'left' : 'right');
            } else if (e.key === 'Escape') {
                e.preventDefault();
                closeEditor();
            }
        });
        input.addEventListener('blur', function () {
            setTimeout(function () {
                if (DT._els.editor === ed && !DT.editing) return;
                if (DT._els.editor === ed) commitEditor('stay');
            }, 120);
        });

        input.focus();
        if (initialChar === undefined && input.select) { try { input.select(); } catch (e2) {} }
    }
    window.dtStartEdit = startEdit;

    function commitEditor(move) {
        var ed = DT._els.editor;
        if (!ed) return;
        var input = ed.querySelector('input, select, textarea');
        var col = DT.columns[DT.sel.c];
        var row = DT.rows[DT.sel.r];
        var raw = input ? input.value : '';
        var td = DT._els.editorTd;
        closeEditor(true);

        var val = raw;
        if (col.col_type === 'number') {
            if (raw === '') val = '';
            else {
                var n = Number(String(raw).replace(/[,，\s]/g, '').replace(/%$/, ''));
                val = isNaN(n) ? raw : n;    // 解析失败降级为文本，不丢数据
            }
        }
        setCellValue(DT.sel.r, col, val, td);
        if (move === 'down') moveSel(1, 0);
        else if (move === 'right') moveSel(0, 1);
        else if (move === 'left') moveSel(0, -1);
        else applySelection();
        var wrap = $('dt-grid-wrap');
        if (wrap) wrap.focus({ preventScroll: true });
    }

    /** 写入单元格（乐观更新 + 批量接口 + 进撤销栈） */
    function setCellValue(ri, col, val, td) {
        var row = DT.rows[ri];
        if (!row || !col) return Promise.resolve(false);
        var ci = DT.columns.indexOf(col);
        if (ci < 0) return Promise.resolve(false);
        var before = row.cells ? row.cells[col.col_key] : undefined;
        if (sameVal(before, val)) return Promise.resolve(false);
        return commitChanges([{ ri: ri, ci: ci, rowId: row.id, key: col.col_key, before: before, after: val }], '编辑');
    }
    window.dtSetCellValue = setCellValue;

    // ===================== 图片 / 附件编辑浮层 =====================
    function openMediaEditor(col, row, td) {
        closeEditor(true);
        var isImg = col.col_type === 'image';
        var list = row.cells ? row.cells[col.col_key] : null;
        list = Array.isArray(list) ? list.slice() : (list ? [list] : []);
        if (!isImg) {
            list = list.map(function (f) { return (f && f.url) ? { url: f.url, name: f.name } : { url: String(f), name: String(f).split('/').pop() }; });
        }

        var box = document.createElement('div');
        box.className = 'dt-media-editor';
        box.innerHTML =
            '<div class="dt-media-head"><span>' + (isImg ? '🖼 图片' : '📎 附件') + '（' + esc(col.title) + '）</span>' +
            '<span class="dt-media-close" title="关闭">×</span></div>' +
            '<div class="dt-media-grid"></div>' +
            '<div class="dt-media-drop">点击选择文件 / 拖拽文件到此<br>或直接 <b>Ctrl+V</b> 粘贴截图</div>' +
            '<div class="dt-media-foot"><button class="tool-btn" data-act="cancel">取消</button>' +
            '<button class="tool-btn tool-btn-primary" data-act="ok">确定</button></div>';
        document.body.appendChild(box);

        var rect = td.getBoundingClientRect();
        var top = rect.bottom + 4;
        if (top + 260 > window.innerHeight) top = Math.max(8, rect.top - 264);
        box.style.left = Math.max(8, Math.min(rect.left, window.innerWidth - 356)) + 'px';
        box.style.top = top + 'px';

        DT._els.mediaEditor = box;
        DT.editing = true;
        var grid = box.querySelector('.dt-media-grid');
        var drop = box.querySelector('.dt-media-drop');
        var fileInput = document.createElement('input');
        fileInput.type = 'file';
        fileInput.multiple = true;
        fileInput.accept = isImg ? 'image/*' : '*/*';
        fileInput.style.display = 'none';
        box.appendChild(fileInput);

        function refresh() {
            if (!list.length) { grid.innerHTML = '<div style="font-size:12px;color:var(--text-light);padding:8px 2px;">暂无内容</div>'; return; }
            grid.innerHTML = list.map(function (it, i) {
                if (isImg) {
                    return '<div class="dt-media-item"><img src="' + esc(it) + '" data-i="' + i + '" alt="">' +
                        '<span class="dt-media-rm" data-rm="' + i + '">×</span></div>';
                }
                var name = it.name || String(it.url).split('/').pop();
                return '<div class="dt-media-item"><a class="dt-media-file" href="' + esc(it.url) + '" target="_blank" rel="noopener noreferrer">' +
                    '📎<br>' + esc(name) + '</a><span class="dt-media-rm" data-rm="' + i + '">×</span></div>';
            }).join('');
        }
        refresh();

        function addFiles(files) {
            Array.prototype.slice.call(files).forEach(function (f) {
                var tmp = URL.createObjectURL(f);
                var entry = isImg ? tmp : { url: tmp, name: f.name };
                list.push(entry);
                refresh();
                upload(f, isImg ? 'image' : 'file').then(function (res) {
                    var idx = list.indexOf(entry);
                    if (res && res.success && res.url) {
                        var real = isImg ? res.url : { url: res.url, name: res.name || f.name };
                        if (idx >= 0) list[idx] = real;
                    } else {
                        if (idx >= 0) list.splice(idx, 1);
                        toast('上传失败：' + ((res && res.error) || '未知错误'), 'error');
                    }
                    URL.revokeObjectURL(tmp);
                    refresh();
                }).catch(function (e) {
                    var idx = list.indexOf(entry);
                    if (idx >= 0) list.splice(idx, 1);
                    URL.revokeObjectURL(tmp);
                    toast('上传出错：' + e.message, 'error');
                    refresh();
                });
            });
        }

        box.addEventListener('click', function (e) {
            var rm = e.target.closest('[data-rm]');
            if (rm) { list.splice(Number(rm.dataset.rm), 1); refresh(); return; }
            var img = e.target.closest('img[data-i]');
            if (img && window.MediaViewer) { window.MediaViewer.show(list.filter(function (x) { return typeof x === 'string'; }), { initialIndex: Number(img.dataset.i) }); return; }
            if (e.target.closest('.dt-media-close') || e.target.dataset.act === 'cancel') { closeEditor(); return; }
            if (e.target.dataset.act === 'ok') {
                var final = list.filter(function (x) { return typeof x === 'string' ? /^https?:|^\//.test(x) : (x && x.url && /^https?:|^\//.test(x.url)); });
                setCellValue(DT.sel.r, col, final, td);
                closeEditor();
                return;
            }
            if (e.target.closest('.dt-media-drop')) { fileInput.click(); }
        });
        fileInput.addEventListener('change', function () { addFiles(fileInput.files); fileInput.value = ''; });
        drop.addEventListener('dragover', function (e) { e.preventDefault(); drop.classList.add('dt-dragover'); });
        drop.addEventListener('dragleave', function () { drop.classList.remove('dt-dragover'); });
        drop.addEventListener('drop', function (e) {
            e.preventDefault();
            drop.classList.remove('dt-dragover');
            if (e.dataTransfer && e.dataTransfer.files) addFiles(e.dataTransfer.files);
        });
        // 浮层内粘贴图片
        box.addEventListener('paste', function (e) {
            var files = filesFromClipboard(e);
            if (files.length) { e.preventDefault(); e.stopPropagation(); addFiles(files); }
        });
    }

    function filesFromClipboard(e) {
        var out = [];
        var cd = e.clipboardData;
        if (!cd) return out;
        if (cd.items) {
            for (var i = 0; i < cd.items.length; i++) {
                var it = cd.items[i];
                if (it.kind === 'file' && /^image\//i.test(it.type)) {
                    var f = it.getAsFile();     // ★ 必须同步取走，事件回调后可能失效
                    if (f) out.push(f);
                }
            }
        }
        return out;
    }

    // ===================== 粘贴：多行多列 + 图片 =====================
    /** 解析 text/html 里的 table，展开 rowspan/colspan 成二维数组 */
    function parseHtmlTable(html) {
        var doc;
        try { doc = new DOMParser().parseFromString(html, 'text/html'); } catch (e) { return null; }
        var tbl = doc.querySelector('table');
        if (!tbl) return null;
        var trs = Array.prototype.slice.call(tbl.querySelectorAll('tr'));
        if (!trs.length) return null;
        var grid = [];
        trs.forEach(function (tr, ri) {
            if (!grid[ri]) grid[ri] = [];
            var ci = 0;
            Array.prototype.slice.call(tr.children).forEach(function (cell) {
                while (grid[ri][ci] !== undefined) ci++;
                var cs = parseInt(cell.getAttribute('colspan') || '1', 10) || 1;
                var rs = parseInt(cell.getAttribute('rowspan') || '1', 10) || 1;
                var txt = cellTextOf(cell);
                for (var r = 0; r < rs; r++) {
                    for (var c = 0; c < cs; c++) {
                        if (!grid[ri + r]) grid[ri + r] = [];
                        grid[ri + r][ci + c] = (r === 0 && c === 0) ? txt : '';
                    }
                }
                ci += cs;
            });
        });
        var maxLen = grid.reduce(function (m, r) { return Math.max(m, r.length); }, 0);
        return grid.map(function (r) {
            var out = [];
            for (var i = 0; i < maxLen; i++) out.push(r[i] === undefined ? '' : r[i]);
            return out;
        });
    }
    function cellTextOf(cell) {
        var clone = cell.cloneNode(true);
        Array.prototype.slice.call(clone.querySelectorAll('br')).forEach(function (br) {
            br.parentNode.replaceChild(document.createTextNode('\n'), br);
        });
        return (clone.textContent || '').replace(/\u00a0/g, ' ').trim();
    }

    function parsePlainText(text) {
        var lines = String(text).replace(/\r\n/g, '\n').replace(/\r/g, '\n').split('\n');
        while (lines.length && lines[lines.length - 1] === '') lines.pop();
        if (!lines.length) return [];
        return lines.map(function (l) { return l.split('\t'); });
    }

    /**
     * 把剪贴板里的原始文本按目标列类型转换。
     * 返回 null 表示「该值不适合写入此列」，调用方应跳过（避免把普通文本塞进图片列变成裂图）。
     */
    function coerce(col, raw) {
        var v = String(raw == null ? '' : raw).trim();
        if (v === '') return '';
        switch (col.col_type) {
            case 'number': {
                var n = Number(v.replace(/[,，\s]/g, '').replace(/%$/, ''));
                return isNaN(n) ? v : n;
            }
            case 'date': {
                var m = v.match(/^(\d{4})[\/\-.](\d{1,2})[\/\-.](\d{1,2})/);
                if (m) return m[1] + '-' + ('0' + m[2]).slice(-2) + '-' + ('0' + m[3]).slice(-2);
                return v;
            }
            case 'image':
            case 'file':
                // 图片 / 附件列只接受 URL，普通文本跳过
                return /^https?:\/\/|^\//i.test(v) ? v : null;
            default: return v;
        }
    }

    function handlePaste(e) {
        if (!DT.table || !DT.columns.length) return;
        // 浮层内自己处理
        if (DT._els.mediaEditor && DT._els.mediaEditor.contains(e.target)) return;
        if (DT.editing) return;

        var cd = e.clipboardData;
        if (!cd) return;

        // 1) 图片通道
        var imgs = filesFromClipboard(e);
        if (imgs.length) {
            e.preventDefault();
            if (!DT.sel) selectCell(0, 0);
            var col = DT.columns[DT.sel.c];
            var row = DT.rows[DT.sel.r];
            if (!row) { toast('请先添加一行', 'warning'); return; }
            if (col.col_type !== 'image' && col.col_type !== 'file') {
                toast('当前列是「' + (TYPE_LABEL[col.col_type] || col.col_type) + '」类型，请选中图片/附件列再粘贴图片', 'warning');
                return;
            }
            var td = tdOf(DT.sel.r, DT.sel.c);
            var cur = row.cells ? row.cells[col.col_key] : null;
            var list = Array.isArray(cur) ? cur.slice() : (cur ? [cur] : []);
            if (col.col_type === 'file') list = list.map(function (f) { return (f && f.url) ? f : { url: String(f), name: String(f).split('/').pop() }; });
            imgs.forEach(function (f) {
                var tmp = URL.createObjectURL(f);
                var entry = col.col_type === 'image' ? tmp : { url: tmp, name: f.name };
                list.push(entry);
                setCellValue(DT.sel.r, col, list.slice(), td);
                upload(f, col.col_type === 'image' ? 'image' : 'file').then(function (res) {
                    var idx = list.indexOf(entry);
                    if (res && res.success && res.url) {
                        if (idx >= 0) list[idx] = col.col_type === 'image' ? res.url : { url: res.url, name: res.name || f.name };
                    } else {
                        if (idx >= 0) list.splice(idx, 1);
                        toast('上传失败：' + ((res && res.error) || '未知错误'), 'error');
                    }
                    URL.revokeObjectURL(tmp);
                    setCellValue(DT.sel.r, col, list.slice(), td);
                }).catch(function (err) {
                    var idx = list.indexOf(entry);
                    if (idx >= 0) list.splice(idx, 1);
                    URL.revokeObjectURL(tmp);
                    toast('上传出错：' + err.message, 'error');
                    setCellValue(DT.sel.r, col, list.slice(), td);
                });
            });
            return;
        }

        // 2) 表格通道
        var html = cd.getData('text/html');
        var text = cd.getData('text/plain');
        var grid = (html && parseHtmlTable(html)) || (text ? parsePlainText(text) : null);
        if (!grid || !grid.length) return;
        e.preventDefault();

        if (!DT.sel) selectCell(0, 0);
        applyPasteGrid(grid, DT.sel.r, DT.sel.c);
    }

    function applyPasteGrid(grid, startR, startC) {
        var needRows = startR + grid.length;
        var needCols = startC + Math.max.apply(null, grid.map(function (r) { return r.length; }));
        var created = [];
        var promise = Promise.resolve();

        if (needCols > DT.columns.length) {
            // 自动扩列
            var toAdd = needCols - DT.columns.length;
            promise = promise.then(function () {
                var chain = Promise.resolve();
                for (var i = 0; i < toAdd; i++) {
                    (function (idx) {
                        chain = chain.then(function () {
                            return api('/' + DT.tid + '/columns', { method: 'POST', body: { title: '新列' + (DT.columns.length + idx + 1), col_type: 'text' } })
                                .then(function (res) {
                                    if (res.success) created.push({ id: res.id, col_key: res.col_key });
                                });
                        });
                    })(i);
                }
                return chain;
            });
        }

        promise.then(function () {
            return needRows > DT.rows.length ? addRows(needRows - DT.rows.length) : null;
        }).then(function () {
            return api('/' + DT.tid + (DT.gameId ? '?game_id=' + DT.gameId : ''));
        }).then(function (res) {
            if (!res.success) throw new Error(res.error);
            DT.columns = res.columns || [];
            DT.rows = res.rows || [];
            // 收集变更 → 单事务批量提交（同时进撤销栈，一次 Ctrl+Z 可整体回退）
            var changes = [];
            for (var r = 0; r < grid.length; r++) {
                var row = DT.rows[startR + r];
                if (!row) continue;
                for (var c = 0; c < grid[r].length; c++) {
                    var col = DT.columns[startC + c];
                    if (!col) continue;
                    var cv = coerce(col, grid[r][c]);
                    if (cv === null) continue;          // 类型不匹配，跳过该格
                    var before = row.cells ? row.cells[col.col_key] : undefined;
                    if (sameVal(before, cv)) continue;
                    changes.push({ ri: startR + r, ci: startC + c, rowId: row.id, key: col.col_key, before: before, after: cv });
                }
            }
            return commitChanges(changes, '粘贴');
        }).then(function (ok) {
            renderGrid();
            selectCell(startR, startC);
            toast(ok ? ('已粘贴 ' + grid.length + ' 行') : '没有可粘贴的内容（类型不匹配或内容为空）', ok ? 'success' : 'info');
            setStatus('已保存');
        }).catch(function (e) {
            console.error('[DT] applyPasteGrid', e);
            toast('粘贴失败：' + e.message, 'error');
        });
    }
    window.dtApplyPasteGrid = applyPasteGrid;

    // ===================== 行操作 =====================
    function addRows(n) {
        var list = [];
        for (var i = 0; i < n; i++) list.push({ cells: {}, game_id: DT.gameId || null });
        return api('/' + DT.tid + '/import', { method: 'POST', body: { rows: list } }).then(function (res) {
            if (!res.success) throw new Error(res.error);
            return res;
        });
    }

    function dtAddRow() {
        if (!DT.tid) return;
        beginSave();
        api('/' + DT.tid + '/rows', { method: 'POST', body: { cells: {}, game_id: DT.gameId || null } })
            .then(function (res) {
                if (!res.success) throw new Error(res.error);
                return api('/' + DT.tid + (DT.gameId ? '?game_id=' + DT.gameId : ''));
            }).then(function (res) {
                if (!res.success) throw new Error(res.error);
                DT.columns = res.columns || [];
                DT.rows = res.rows || [];
                renderGrid();
                selectCell(DT.rows.length - 1, 0);
                endSave();
            }).catch(function (e) { endSave(e.message); toast(e.message, 'error'); });
    }
    window.dtAddRow = dtAddRow;

    function dtDeleteRow(ri) {
        var row = DT.rows[ri];
        if (!row) return;
        var doDelete = function () {
            beginSave();
            api('/' + DT.tid + '/rows/' + row.id, { method: 'DELETE' })
                .then(function (res) {
                    if (!res.success) throw new Error(res.error);
                    DT.rows.splice(ri, 1);
                    DT.sel = null; DT.focus = null; DT.range = null;
                    renderGrid();
                    endSave();
                }).catch(function (e) { endSave(e.message); toast(e.message, 'error'); });
        };
        var msg = '确认删除第 ' + (ri + 1) + ' 行？删除后不可恢复。';
        if (typeof uiConfirm === 'function') {
            uiConfirm(msg, { danger: true, okText: '删除' }).then(function (ok) { if (ok) doDelete(); });
        } else if (window.confirm(msg)) {
            doDelete();
        }
    }
    window.dtDeleteRow = dtDeleteRow;

    /** 批量删除连续行（选区跨多行时右键可用） */
    function deleteRowsRange(r1, r2) {
        var ids = [];
        for (var r = r1; r <= r2; r++) if (DT.rows[r]) ids.push(DT.rows[r].id);
        if (!ids.length) return;
        var doDelete = function () {
            beginSave();
            var chain = Promise.resolve();
            ids.forEach(function (id) {
                chain = chain.then(function () { return api('/' + DT.tid + '/rows/' + id, { method: 'DELETE' }); });
            });
            chain.then(function () {
                return api('/' + DT.tid + (DT.gameId ? '?game_id=' + DT.gameId : ''));
            }).then(function (res) {
                if (!res.success) throw new Error(res.error);
                DT.columns = res.columns || DT.columns;
                DT.rows = res.rows || [];
                DT.sel = null; DT.focus = null; DT.range = null;
                renderGrid();
                endSave();
                toast('已删除 ' + ids.length + ' 行', 'success');
            }).catch(function (e) { endSave(e.message); toast('删除失败：' + e.message, 'error'); });
        };
        var msg = '确定删除选中的 ' + ids.length + ' 行？删除后不可恢复（撤销只覆盖单元格内容，不含删行）。';
        if (typeof uiConfirm === 'function') {
            uiConfirm(msg, { danger: true, okText: '删除' }).then(function (ok) { if (ok) doDelete(); });
        } else if (window.confirm(msg)) {
            doDelete();
        }
    }

    /** 单元格右键菜单：批量操作入口（对标腾讯文档「清除内容」/ 飞书「清除数据」） */
    function dtCellMenu(e) {
        var g = curRange();
        if (!g) return;
        var n = (g.r2 - g.r1 + 1) * (g.c2 - g.c1 + 1);
        var items = [
            { label: '🧹 清除内容（' + n + ' 格）', act: function () { clearRange(); } },
            { divider: true },
            { label: '⬇ 向下填充（Ctrl+D）', act: function () { fillFromSelection('down'); } },
            { label: '➡ 向右填充（Ctrl+R）', act: function () { fillFromSelection('right'); } }
        ];
        if (g.r2 > g.r1) {
            items.push({ divider: true });
            items.push({
                label: '🗑 删除所选的 ' + (g.r2 - g.r1 + 1) + ' 行',
                danger: true,
                act: function () { deleteRowsRange(g.r1, g.r2); }
            });
        }
        showMenu(e.clientX, e.clientY, items);
    }
    window.dtCellMenu = dtCellMenu;

    /** 填充柄拖拽：预览虚框 → 松手提交；Esc 或拖回源区取消 */
    function startFillDrag(e) {
        var wrap = $('dt-grid-wrap');
        var src = curRange();
        if (!wrap || !src) return;
        var a = tdOf(src.r1, src.c1), b = tdOf(src.r2, src.c2);
        if (!a || !b) return;
        var ra = a.getBoundingClientRect(), rb = b.getBoundingClientRect();
        var srcRect = {
            left: Math.min(ra.left, rb.left), top: Math.min(ra.top, rb.top),
            right: Math.max(ra.right, rb.right), bottom: Math.max(ra.bottom, rb.bottom)
        };
        var preview = null;
        var cancelled = false;
        document.body.classList.add('dt-filling');
        hideFillOptions();

        function clearPreview() {
            wrap.querySelectorAll('td.dt-fill-preview').forEach(function (td) { td.classList.remove('dt-fill-preview'); });
        }
        function onMove(ev) {
            if (cancelled) return;
            var dy = ev.clientY > srcRect.bottom ? ev.clientY - srcRect.bottom : (ev.clientY < srcRect.top ? ev.clientY - srcRect.top : 0);
            var dx = ev.clientX > srcRect.right ? ev.clientX - srcRect.right : (ev.clientX < srcRect.left ? ev.clientX - srcRect.left : 0);
            if (!dy && !dx) { clearPreview(); preview = null; return; }
            var dir = Math.abs(dy) >= Math.abs(dx) ? (dy > 0 ? 'down' : 'up') : (dx > 0 ? 'right' : 'left');
            var el = document.elementFromPoint(ev.clientX, ev.clientY);
            var t = el && el.closest ? el.closest('tbody td[data-ci]') : null;
            if (!t) return;
            var pr = Number(t.parentNode.dataset.ri), pc = Number(t.dataset.ci);
            var count = dir === 'down' ? pr - src.r2 : (dir === 'up' ? src.r1 - pr : (dir === 'right' ? pc - src.c2 : src.c1 - pc));
            if (count <= 0) { clearPreview(); preview = null; return; }
            var area = dir === 'down' ? { r1: src.r2 + 1, r2: src.r2 + count, c1: src.c1, c2: src.c2 }
                : dir === 'up' ? { r1: src.r1 - count, r2: src.r1 - 1, c1: src.c1, c2: src.c2 }
                : dir === 'right' ? { r1: src.r1, r2: src.r2, c1: src.c2 + 1, c2: src.c2 + count }
                : { r1: src.r1, r2: src.r2, c1: src.c1 - count, c2: src.c1 - 1 };
            preview = { dir: dir, count: count };
            clearPreview();
            for (var r = area.r1; r <= area.r2; r++) {
                for (var c = area.c1; c <= area.c2; c++) {
                    var td = tdOf(r, c);
                    if (td) td.classList.add('dt-fill-preview');
                }
            }
        }
        function cleanup() {
            document.removeEventListener('mousemove', onMove);
            document.removeEventListener('mouseup', onUp);
            document.removeEventListener('keydown', onKey, true);
            document.body.classList.remove('dt-filling');
        }
        function onKey(ev) {
            if (ev.key !== 'Escape') return;
            cancelled = true;
            clearPreview();
            cleanup();
            toast('已取消填充', 'info');
        }
        function onUp() {
            cleanup();
            clearPreview();
            if (cancelled || !preview) return;
            applyFill(src, preview.dir, preview.count, 'auto');
        }
        document.addEventListener('mousemove', onMove);
        document.addEventListener('mouseup', onUp);
        document.addEventListener('keydown', onKey, true);
    }
    window.dtStartFillDrag = startFillDrag;

    function dtRowMenu(e, ri) {
        e.preventDefault();
        e.stopPropagation();
        showMenu(e.clientX, e.clientY, [
            { label: '⬆ 在上方插入一行', act: function () { insertRowAt(ri); } },
            { label: '⬇ 在下方插入一行', act: function () { insertRowAt(ri + 1); } },
            { divider: true },
            { label: '🗑 删除此行', danger: true, act: function () { dtDeleteRow(ri); } }
        ]);
    }
    window.dtRowMenu = dtRowMenu;

    function insertRowAt(ri) {
        // 后端只支持末尾追加 + reorder；这里用「追加后重排」实现中间插入
        beginSave();
        api('/' + DT.tid + '/rows', { method: 'POST', body: { cells: {}, game_id: DT.gameId || null } })
            .then(function (res) {
                if (!res.success) throw new Error(res.error);
                var newId = res.id;
                var ids = DT.rows.map(function (r) { return r.id; });
                ids.splice(ri, 0, newId);
                return api('/' + DT.tid + '/rows/reorder', { method: 'PUT', body: { ids: ids } }).then(function () { return newId; });
            }).then(function () {
                return api('/' + DT.tid + (DT.gameId ? '?game_id=' + DT.gameId : ''));
            }).then(function (res) {
                DT.columns = res.columns || [];
                DT.rows = res.rows || [];
                renderGrid();
                selectCell(ri, 0);
                endSave();
            }).catch(function (e) { endSave(e.message); toast(e.message, 'error'); });
    }

    // ===================== 列操作 =====================
    function dtAddColumn() {
        if (!DT.tid) return;
        openColumnModal(null);
    }
    window.dtAddColumn = dtAddColumn;

    function dtColumnMenu(e, ci) {
        e.preventDefault();
        e.stopPropagation();
        var col = DT.columns[ci];
        if (!col) return;
        showMenu(e.clientX, e.clientY, [
            { label: '✏️ 修改列（名称/类型/分组）', act: function () { openColumnModal(col); } },
            { label: '⬅ 向左插入列', act: function () { insertColumnAt(ci); } },
            { label: '➡ 向右插入列', act: function () { insertColumnAt(ci + 1); } },
            { divider: true },
            { label: '🗑 删除此列', danger: true, act: function () { deleteColumn(ci); } }
        ]);
    }
    window.dtColumnMenu = dtColumnMenu;

    function insertColumnAt(ci) {
        beginSave();
        api('/' + DT.tid + '/columns', { method: 'POST', body: { title: '新列', col_type: 'text' } })
            .then(function (res) {
                if (!res.success) throw new Error(res.error);
                var newId = res.id;
                // 后端无列排序接口：读取后本地重排并逐列写 sort_order
                return api('/' + DT.tid).then(function (r2) {
                    var cols = r2.columns || [];
                    var target = cols.filter(function (c) { return c.id === newId; })[0];
                    if (!target) return null;
                    cols = cols.filter(function (c) { return c.id !== newId; });
                    cols.splice(ci, 0, target);
                    var jobs = cols.map(function (c, i) {
                        if (c.sort_order === i) return null;
                        return api('/' + DT.tid + '/columns/' + c.id, { method: 'PATCH', body: { sort_order: i } });
                    }).filter(Boolean);
                    return Promise.all(jobs);
                });
            }).then(function () { return api('/' + DT.tid + (DT.gameId ? '?game_id=' + DT.gameId : '')); })
            .then(function (res) {
                DT.columns = res.columns || [];
                DT.rows = res.rows || [];
                renderGrid();
                endSave();
            }).catch(function (e) { endSave(e.message); toast(e.message, 'error'); });
    }

    function deleteColumn(ci) {
        var col = DT.columns[ci];
        if (!col) return;
        if (!confirm('确认删除列「' + col.title + '」？该列所有数据会一并清除。')) return;
        beginSave();
        api('/' + DT.tid + '/columns/' + col.id, { method: 'DELETE' })
            .then(function (res) {
                if (!res.success) throw new Error(res.error);
                return api('/' + DT.tid + (DT.gameId ? '?game_id=' + DT.gameId : ''));
            }).then(function (res) {
                DT.columns = res.columns || [];
                DT.rows = res.rows || [];
                DT.sel = null;
                renderGrid();
                endSave();
            }).catch(function (e) { endSave(e.message); toast(e.message, 'error'); });
    }

    function openColumnModal(col) {
        var isNew = !col;
        var opts = (col && col.options) || [];
        var mask = document.createElement('div');
        mask.className = 'dt-modal-mask';
        mask.innerHTML =
            '<div class="dt-modal">' +
            '<div class="dt-modal-head"><span>' + (isNew ? '添加列' : '修改列') + '</span><span class="dt-modal-close">×</span></div>' +
            '<div class="dt-modal-body">' +
            '<div class="dt-field"><label>列名</label><input type="text" id="dt-col-title" value="' + esc(col ? col.title : '') + '" placeholder="例如：4K 达标截图"></div>' +
            '<div class="dt-field"><label>列类型</label><select id="dt-col-type">' +
            Object.keys(TYPE_LABEL).map(function (k) {
                return '<option value="' + k + '"' + (col && col.col_type === k ? ' selected' : '') + '>' + TYPE_ICON[k] + ' ' + TYPE_LABEL[k] + '</option>';
            }).join('') + '</select>' +
            '<div class="dt-field-tip">图片 / 附件列支持多文件宫格、拖拽上传与 Ctrl+V 粘贴截图</div></div>' +
            '<div class="dt-field"><label>分组表头（可选）</label><input type="text" id="dt-col-group" value="' + esc(col ? (col.group_name || '') : '') + '" placeholder="例如：4K">' +
            '<div class="dt-field-tip">相邻的同名分组会在表头自动合并成一格（仅表头合并，数据区不合并）</div></div>' +
            '<div class="dt-field"><label>列宽（px）</label><input type="number" id="dt-col-width" value="' + (col ? (col.width || 140) : 140) + '" min="60" max="800"></div>' +
            '<div class="dt-field" id="dt-col-opts-wrap" style="' + (col && col.col_type === 'select' ? '' : 'display:none;') + '">' +
            '<label>单选选项（逗号分隔）</label><input type="text" id="dt-col-opts" value="' + esc(opts.join(',')) + '" placeholder="达标,不达标,跳过"></div>' +
            '</div>' +
            '<div class="dt-modal-foot"><button class="tool-btn" data-act="cancel">取消</button>' +
            '<button class="tool-btn tool-btn-primary" data-act="ok">保存</button></div>' +
            '</div>';
        document.body.appendChild(mask);

        var typeSel = mask.querySelector('#dt-col-type');
        var optsWrap = mask.querySelector('#dt-col-opts-wrap');
        typeSel.addEventListener('change', function () {
            optsWrap.style.display = typeSel.value === 'select' ? '' : 'none';
        });

        function close() { if (mask.parentNode) mask.parentNode.removeChild(mask); }
        mask.addEventListener('click', function (e) {
            if (e.target === mask || e.target.closest('.dt-modal-close') || e.target.dataset.act === 'cancel') { close(); return; }
            if (e.target.dataset.act === 'ok') {
                var body = {
                    title: mask.querySelector('#dt-col-title').value.trim() || '新列',
                    col_type: typeSel.value,
                    group_name: mask.querySelector('#dt-col-group').value.trim(),
                    width: Number(mask.querySelector('#dt-col-width').value) || 140,
                    options: mask.querySelector('#dt-col-opts').value.split(',').map(function (s) { return s.trim(); }).filter(Boolean)
                };
                beginSave();
                var req = isNew
                    ? api('/' + DT.tid + '/columns', { method: 'POST', body: body })
                    : api('/' + DT.tid + '/columns/' + col.id, { method: 'PATCH', body: body });
                req.then(function (res) {
                    if (!res.success) throw new Error(res.error);
                    return api('/' + DT.tid + (DT.gameId ? '?game_id=' + DT.gameId : ''));
                }).then(function (res) {
                    DT.columns = res.columns || [];
                    DT.rows = res.rows || [];
                    renderGrid();
                    endSave();
                    close();
                }).catch(function (err) { endSave(err.message); toast(err.message, 'error'); });
            }
        });
        var t = mask.querySelector('#dt-col-title');
        if (t) { t.focus(); t.select(); }
    }
    window.dtOpenColumnModal = openColumnModal;

    // ===================== 表操作 =====================
    function dtNewTable() {
        var mask = document.createElement('div');
        mask.className = 'dt-modal-mask';
        mask.innerHTML =
            '<div class="dt-modal">' +
            '<div class="dt-modal-head"><span>新建数据表</span><span class="dt-modal-close">×</span></div>' +
            '<div class="dt-modal-body">' +
            '<div class="dt-field"><label>表名</label><input type="text" id="dt-new-title" placeholder="例如：hook模式设置成序列帧摸底"></div>' +
            '<div class="dt-field"><label>图标</label><input type="text" id="dt-new-icon" value="📊" maxlength="4"></div>' +
            '<div class="dt-field"><label>说明（可选）</label><textarea id="dt-new-desc" rows="2" placeholder="这张表用来记录什么"></textarea></div>' +
            '<div class="dt-field"><label>快速模板</label><select id="dt-new-tpl">' +
            '<option value="blank">空白表（稍后自己加列）</option>' +
            '<option value="frame">序列帧摸底（分组表头 + 图片矩阵）</option>' +
            '</select><div class="dt-field-tip">「序列帧摸底」会预置：游戏/模式/分辨率分组（4K、2.5K、1080P）+ 达标截图图片列</div></div>' +
            '</div>' +
            '<div class="dt-modal-foot"><button class="tool-btn" data-act="cancel">取消</button>' +
            '<button class="tool-btn tool-btn-primary" data-act="ok">创建</button></div>' +
            '</div>';
        document.body.appendChild(mask);
        function close() { if (mask.parentNode) mask.parentNode.removeChild(mask); }
        mask.addEventListener('click', function (e) {
            if (e.target === mask || e.target.closest('.dt-modal-close') || e.target.dataset.act === 'cancel') { close(); return; }
            if (e.target.dataset.act === 'ok') {
                var title = mask.querySelector('#dt-new-title').value.trim();
                if (!title) { toast('请填写表名', 'warning'); return; }
                var tpl = mask.querySelector('#dt-new-tpl').value;
                var columns = tpl === 'frame' ? frameTemplateColumns() : [];
                beginSave();
                api('/', { method: 'POST', body: {
                    title: title,
                    icon: mask.querySelector('#dt-new-icon').value.trim() || '📊',
                    description: mask.querySelector('#dt-new-desc').value.trim(),
                    columns: columns
                }                 }).then(function (res) {
                    if (!res.success) throw new Error(res.error);
                    DT.tid = res.id;
                    // 保留 DT.gameId：从游戏入口进来时，新建表里的行会自动关联到该游戏
                    return loadDataTables();
                }).then(function () { endSave(); close(); })
                  .catch(function (err) { endSave(err.message); toast(err.message, 'error'); });
            }
        });
        var t = mask.querySelector('#dt-new-title');
        if (t) t.focus();
    }
    window.dtNewTable = dtNewTable;

    function frameTemplateColumns() {
        var cols = [
            { title: '游戏', col_type: 'text', width: 160 },
            { title: 'hook 模式', col_type: 'select', width: 120, options: ['序列帧', '视频', '混合'] },
            { title: '备注', col_type: 'text', width: 180 }
        ];
        ['4K', '2.5K', '1080P'].forEach(function (g) {
            cols.push({ title: g + ' 达标', col_type: 'select', group_name: g, width: 100, options: ['达标', '不达标', '跳过'] });
            cols.push({ title: g + ' 截图', col_type: 'image', group_name: g, width: 130 });
        });
        return cols;
    }

    function dtDeleteTable(tid) {
        var t = DT.tables.filter(function (x) { return x.id === Number(tid); })[0];
        if (!t) return;
        if (!confirm('确认删除数据表「' + t.title + '」？表内所有列与数据都会一并删除，不可恢复。')) return;
        beginSave();
        api('/' + tid, { method: 'DELETE' })
            .then(function (res) {
                if (!res.success) throw new Error(res.error);
                if (DT.tid === Number(tid)) { DT.tid = null; DT.table = null; }
                return loadDataTables();
            }).then(function () { endSave(); })
            .catch(function (e) { endSave(e.message); toast(e.message, 'error'); });
    }
    window.dtDeleteTable = dtDeleteTable;

    // ===================== 导入 Excel / 导出 CSV =====================
    function dtImportExcel() {
        if (!DT.tid) { toast('请先选择一张表', 'warning'); return; }
        var input = document.createElement('input');
        input.type = 'file';
        input.accept = '.xlsx,.xls,.csv';
        input.onchange = function () {
            var f = input.files && input.files[0];
            if (!f) return;
            var reader = new FileReader();
            reader.onload = function (ev) {
                try {
                    var wb = XLSX.read(ev.target.result, { type: 'array' });
                    var sheet = wb.Sheets[wb.SheetNames[0]];
                    var grid = XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
                    grid = grid.filter(function (r) { return r.some(function (x) { return String(x).trim() !== ''; }); });
                    if (!grid.length) { toast('文件是空的', 'warning'); return; }
                    openPasteConfirm(grid, f.name);
                } catch (err) {
                    toast('解析失败：' + err.message, 'error');
                }
            };
            reader.readAsArrayBuffer(f);
        };
        input.click();
    }
    window.dtImportExcel = dtImportExcel;

    /** 粘贴 / 导入确认：首行做表头？ */
    function openPasteConfirm(grid, sourceName) {
        var mask = document.createElement('div');
        mask.className = 'dt-modal-mask';
        var preview = '<div class="dt-paste-preview"><table><thead><tr>' +
            grid[0].map(function (c) { return '<th>' + esc(c) + '</th>'; }).join('') + '</tr></thead><tbody>' +
            grid.slice(1, 21).map(function (r) {
                return '<tr>' + r.map(function (c) { return '<td>' + esc(c) + '</td>'; }).join('') + '</tr>';
            }).join('') + '</tbody></table></div>';

        mask.innerHTML =
            '<div class="dt-modal" style="width:640px;">' +
            '<div class="dt-modal-head"><span>导入数据' + (sourceName ? '（' + esc(sourceName) + '）' : '') + '</span><span class="dt-modal-close">×</span></div>' +
            '<div class="dt-modal-body">' +
            '<div class="dt-field"><label>共 ' + grid.length + ' 行 × ' + Math.max.apply(null, grid.map(function (r) { return r.length; })) + ' 列，预览前 20 行</label>' + preview + '</div>' +
            '<div class="dt-field"><label><input type="checkbox" id="dt-first-header" checked> 第一行作为表头（自动创建/匹配列名）</label>' +
            '<div class="dt-field-tip">Excel 里的浮动图片无法随单元格导入，导入后请在图片列用拖拽或 Ctrl+V 补图</div></div>' +
            '</div>' +
            '<div class="dt-modal-foot"><button class="tool-btn" data-act="cancel">取消</button>' +
            '<button class="tool-btn tool-btn-primary" data-act="ok">导入</button></div>' +
            '</div>';
        document.body.appendChild(mask);
        function close() { if (mask.parentNode) mask.parentNode.removeChild(mask); }
        mask.addEventListener('click', function (e) {
            if (e.target === mask || e.target.closest('.dt-modal-close') || e.target.dataset.act === 'cancel') { close(); return; }
            if (e.target.dataset.act === 'ok') {
                var useHeader = mask.querySelector('#dt-first-header').checked;
                close();
                importGrid(grid, useHeader);
            }
        });
    }
    window.dtOpenPasteConfirm = openPasteConfirm;

    function importGrid(grid, useHeader) {
        beginSave();
        setStatus('导入中…', 'dt-saving');
        var header = useHeader ? grid[0].map(function (x) { return String(x).trim(); }) : null;
        var body = useHeader ? grid.slice(1) : grid;
        var maxLen = Math.max.apply(null, grid.map(function (r) { return r.length; }));
        while (header && header.length < maxLen) header.push('');

        // 建/匹配列（已有列沿用其类型，新列一律 text）
        var chain = Promise.resolve();
        var colKeys = [];
        var colByKey = {};
        for (var i = 0; i < maxLen; i++) {
            (function (idx) {
                chain = chain.then(function () {
                    var title = (header && header[idx]) || ('列' + (idx + 1));
                    var exist = DT.columns.filter(function (c) { return c.title === title; })[0];
                    if (exist) { colKeys[idx] = exist.col_key; colByKey[exist.col_key] = exist; return null; }
                    return api('/' + DT.tid + '/columns', { method: 'POST', body: { title: title, col_type: 'text' } })
                        .then(function (res) {
                            if (res.success) {
                                colKeys[idx] = res.col_key;
                                colByKey[res.col_key] = { col_type: 'text' };
                            }
                        });
                });
            })(i);
        }

        chain.then(function () {
            var rows = body.map(function (r) {
                var cells = {};
                for (var c = 0; c < maxLen; c++) {
                    if (!colKeys[c]) continue;
                    var col = colByKey[colKeys[c]] || { col_type: 'text' };
                    var v = coerce(col, r[c]);
                    if (v === null) continue;      // 类型不匹配（如往图片列写普通文本）跳过
                    cells[colKeys[c]] = v;
                }
                return { cells: cells, game_id: DT.gameId || null };
            }).filter(function (r) { return Object.keys(r.cells).some(function (k) { return r.cells[k] !== ''; }); });
            if (!rows.length) throw new Error('没有可导入的数据行');
            return api('/' + DT.tid + '/import', { method: 'POST', body: { rows: rows } });
        }).then(function () {
            return api('/' + DT.tid + (DT.gameId ? '?game_id=' + DT.gameId : ''));
        }).then(function (res) {
            DT.columns = res.columns || [];
            DT.rows = res.rows || [];
            renderGrid();
            endSave();
            toast('导入完成', 'success');
        }).catch(function (e) {
            endSave(e.message);
            toast('导入失败：' + e.message, 'error');
        });
    }

    function dtExportCsv() {
        if (!DT.table) { toast('请先选择一张表', 'warning'); return; }
        var lines = [];
        lines.push(DT.columns.map(function (c) { return csvCell(c.title); }).join(','));
        DT.rows.forEach(function (r) {
            lines.push(DT.columns.map(function (c) { return csvCell(cellText(c, r.cells ? r.cells[c.col_key] : '')); }).join(','));
        });
        var blob = new Blob(['\ufeff' + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
        var a = document.createElement('a');
        a.href = URL.createObjectURL(blob);
        a.download = (DT.table.title || '数据表') + '.csv';
        document.body.appendChild(a);
        a.click();
        setTimeout(function () { URL.revokeObjectURL(a.href); a.remove(); }, 200);
    }
    window.dtExportCsv = dtExportCsv;
    function csvCell(s) {
        s = String(s == null ? '' : s);
        return /[",\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
    }

    // ===================== 通用菜单 =====================
    function showMenu(x, y, items) {
        closeMenu();
        var menu = document.createElement('div');
        menu.className = 'dt-menu';
        menu.innerHTML = items.map(function (it, i) {
            if (it.divider) return '<div class="dt-menu-divider"></div>';
            return '<div class="dt-menu-item' + (it.danger ? ' danger' : '') + '" data-i="' + i + '">' + esc(it.label) + '</div>';
        }).join('');
        document.body.appendChild(menu);
        var w = menu.offsetWidth, h = menu.offsetHeight;
        menu.style.left = Math.max(8, Math.min(x, window.innerWidth - w - 8)) + 'px';
        menu.style.top = Math.max(8, Math.min(y, window.innerHeight - h - 8)) + 'px';
        menu.addEventListener('click', function (e) {
            var it = e.target.closest('.dt-menu-item');
            if (!it) return;
            var def = items[Number(it.dataset.i)];
            closeMenu();
            if (def && def.act) def.act();
        });
        DT._els.menu = menu;
        setTimeout(function () {
            document.addEventListener('mousedown', onDocDown, true);
            document.addEventListener('keydown', onDocKey, true);
        }, 0);
    }
    function onDocDown(e) {
        if (DT._els.menu && DT._els.menu.contains(e.target)) return;
        closeMenu();
    }
    function onDocKey(e) { if (e.key === 'Escape') closeMenu(); }
    function closeMenu() {
        var m = DT._els.menu;
        if (m && m.parentNode) m.parentNode.removeChild(m);
        DT._els.menu = null;
        document.removeEventListener('mousedown', onDocDown, true);
        document.removeEventListener('keydown', onDocKey, true);
    }
    window.dtCloseMenu = closeMenu;

    // ===================== 事件绑定（只绑一次） =====================
    var _bound = false;
    function bindEvents() {
        if (_bound) return;
        var wrap = $('dt-grid-wrap');
        if (!wrap) return;
        _bound = true;

        // ---- 单击选中 / 双击编辑 / 图片点击 ----
        wrap.addEventListener('click', function (e) {
            if (DT._suppressClick) { DT._suppressClick = false; return; }
            if (DT.editing) return;
            hideFillOptions();
            var td = e.target.closest('tbody td[data-ci]');
            if (!td) return;
            var ri = Number(td.parentNode.dataset.ri);
            var ci = Number(td.dataset.ci);
            var col = DT.columns[ci];
            if (!col) return;

            if (e.target.closest('.dt-img-thumb') && window.MediaViewer) {
                e.stopPropagation();
                var row = DT.rows[ri];
                var v = row && row.cells ? row.cells[col.col_key] : null;
                var arr = Array.isArray(v) ? v : (v ? [v] : []);
                window.MediaViewer.show(arr.filter(Boolean), { initialIndex: Number(e.target.dataset.imgIdx) || 0 });
                return;
            }
            if (e.target.closest('.dt-img-add')) {
                selectCell(ri, ci, false);
                startEdit();
                return;
            }
            if (e.shiftKey && DT.sel) { extendSelTo(ri, ci); return; }
            selectCell(ri, ci);
        });

        wrap.addEventListener('dblclick', function (e) {
            if (e.target.closest('.dt-fill-handle')) {
                e.preventDefault();
                e.stopPropagation();
                fillDownToNeighbor();
                return;
            }
            var td = e.target.closest('tbody td[data-ci]');
            if (!td) return;
            var ri = Number(td.parentNode.dataset.ri);
            var ci = Number(td.dataset.ci);
            selectCell(ri, ci, false);
            startEdit();
        });

        // ---- 拖拽框选 + 填充柄拖拽 ----
        wrap.addEventListener('mousedown', function (e) {
            if (e.button !== 0) return;
            DT._suppressClick = false;      // 新手势开始：丢弃上一次拖拽留下的 click 抑制标记
            if (e.target.closest('.dt-fill-handle')) {
                e.preventDefault();
                e.stopPropagation();
                startFillDrag(e);
                return;
            }
            if (DT.editing) return;
            if (e.target.closest('.dt-col-resizer') || e.target.closest('thead')) return;
            var td = e.target.closest('tbody td[data-ci]');
            if (!td) return;
            var startR = Number(td.parentNode.dataset.ri);
            var startC = Number(td.dataset.ci);
            var dragging = false;
            function onMoveSel(ev) {
                if (!dragging) {
                    if (Math.abs(ev.clientX - e.clientX) + Math.abs(ev.clientY - e.clientY) < 5) return;
                    dragging = true;
                    document.body.classList.add('dt-selecting');
                    // 拖拽起点即新锚点（按住 Shift 时保留原锚点做扩展）
                    if (!e.shiftKey || !DT.sel) {
                        DT.sel = { r: startR, c: startC };
                        DT.focus = { r: startR, c: startC };
                        DT.range = null;
                    }
                }
                var el = document.elementFromPoint(ev.clientX, ev.clientY);
                var t = el && el.closest ? el.closest('tbody td[data-ci]') : null;
                if (!t) return;
                extendSelTo(Number(t.parentNode.dataset.ri), Number(t.dataset.ci));
            }
            function onUpSel() {
                document.removeEventListener('mousemove', onMoveSel);
                document.removeEventListener('mouseup', onUpSel);
                document.body.classList.remove('dt-selecting');
                if (dragging) {
                    DT._suppressClick = true;      // 拖拽结束后紧跟的 click 不应重置选区
                    setTimeout(function () { DT._suppressClick = false; }, 0);   // 兜底：click 未触发时也要复位
                    var w2 = $('dt-grid-wrap');
                    if (w2) w2.focus({ preventScroll: true });
                }
            }
            document.addEventListener('mousemove', onMoveSel);
            document.addEventListener('mouseup', onUpSel);
        });

        // ---- 右键：行菜单 ----
        wrap.addEventListener('contextmenu', function (e) {
            var idxTd = e.target.closest('tbody td.dt-idx-col');
            if (idxTd) {
                dtRowMenu(e, Number(idxTd.parentNode.dataset.ri));
                return;
            }
            var th = e.target.closest('thead th[data-ci]');
            if (th) {
                dtColumnMenu(e, Number(th.dataset.ci));
                return;
            }
            var td = e.target.closest('tbody td[data-ci]');
            if (td) {
                e.preventDefault();
                var cri = Number(td.parentNode.dataset.ri), cci = Number(td.dataset.ci);
                var g = curRange();
                var inside = g && cri >= g.r1 && cri <= g.r2 && cci >= g.c1 && cci <= g.c2;
                if (!inside) selectCell(cri, cci);
                dtCellMenu(e);
            }
        });

        // ---- 键盘导航（根级委托） ----
        wrap.addEventListener('keydown', function (e) {
            if (DT.editing) return;
            var ctrl = e.ctrlKey || e.metaKey;

            // 撤销 / 重做（对标腾讯文档 / 飞书：Ctrl+Z / Ctrl+Y / Ctrl+Shift+Z）
            if (ctrl && !e.altKey && (e.key === 'z' || e.key === 'Z')) {
                e.preventDefault();
                if (e.shiftKey) dtRedo(); else dtUndo();
                return;
            }
            if (ctrl && !e.altKey && (e.key === 'y' || e.key === 'Y')) { e.preventDefault(); dtRedo(); return; }

            if (!DT.sel) {
                if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].indexOf(e.key) >= 0 && DT.rows.length) {
                    e.preventDefault();
                    selectCell(0, 0);
                }
                return;
            }

            if (ctrl) {
                if (e.key === 'a' || e.key === 'A') {
                    e.preventDefault();
                    if (DT.rows.length && DT.columns.length) {
                        DT.range = { r1: 0, c1: 0, r2: DT.rows.length - 1, c2: DT.columns.length - 1 };
                        DT.focus = { r: DT.rows.length - 1, c: DT.columns.length - 1 };
                        applySelection();
                    }
                    return;
                }
                if (e.key === 'd' || e.key === 'D') { e.preventDefault(); fillFromSelection('down'); return; }
                if (e.key === 'r' || e.key === 'R') { e.preventDefault(); fillFromSelection('right'); return; }
                return;    // 其余 Ctrl+C/V 交给 copy/paste 事件
            }

            if (e.shiftKey && ['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight'].indexOf(e.key) >= 0) {
                e.preventDefault();
                extendSel(e.key === 'ArrowUp' ? -1 : (e.key === 'ArrowDown' ? 1 : 0),
                          e.key === 'ArrowLeft' ? -1 : (e.key === 'ArrowRight' ? 1 : 0));
                return;
            }
            if (e.shiftKey && (e.key === ' ' || e.code === 'Space')) {
                e.preventDefault();
                DT.range = { r1: DT.sel.r, r2: DT.sel.r, c1: 0, c2: DT.columns.length - 1 };
                DT.focus = { r: DT.sel.r, c: DT.columns.length - 1 };
                applySelection();
                return;
            }

            switch (e.key) {
                case 'ArrowUp': e.preventDefault(); moveSel(-1, 0); break;
                case 'ArrowDown': e.preventDefault(); moveSel(1, 0); break;
                case 'ArrowLeft': e.preventDefault(); moveSel(0, -1); break;
                case 'ArrowRight': e.preventDefault(); moveSel(0, 1); break;
                case 'Tab': e.preventDefault(); moveSel(0, e.shiftKey ? -1 : 1); break;
                case 'Enter':
                case 'F2':
                    e.preventDefault();
                    startEdit();
                    break;
                case 'Delete':
                case 'Backspace':
                    e.preventDefault();
                    clearRange();
                    break;
                case 'Escape':
                    DT.sel = null; DT.focus = null; DT.range = null;
                    hideFillOptions();
                    applySelection();
                    break;
                default:
                    // 直接键入字符进入编辑（排除功能键）
                    if (e.key.length === 1 && !e.altKey) {
                        e.preventDefault();
                        startEdit(e.key);
                    }
            }
        });

        // ---- 复制：整个选区（text/plain 制表符分隔 + text/html 表格，可贴回 Excel） ----
        wrap.addEventListener('copy', function (e) {
            if (DT.editing || !DT.sel) return;
            var g = curRange();
            var tsv = [], htmlRows = [];
            for (var r = g.r1; r <= g.r2; r++) {
                var line = [], cells = [];
                for (var c = g.c1; c <= g.c2; c++) {
                    var col = DT.columns[c], row = DT.rows[r];
                    if (!col) continue;
                    var v = (row && row.cells) ? row.cells[col.col_key] : '';
                    var txt = cellText(col, v) || '';
                    line.push(txt.replace(/\t/g, ' '));
                    cells.push('<td>' + esc(txt).replace(/\n/g, '<br>') + '</td>');
                }
                tsv.push(line.join('\t'));
                htmlRows.push('<tr>' + cells.join('') + '</tr>');
            }
            e.clipboardData.setData('text/plain', tsv.join('\n'));
            e.clipboardData.setData('text/html', '<table>' + htmlRows.join('') + '</table>');
            e.preventDefault();
        });

        wrap.addEventListener('paste', handlePaste);

        // ---- 滚动时让编辑浮层 / 填充柄跟随 ----
        wrap.addEventListener('scroll', function () {
            var ed = DT._els.editor;
            if (ed && DT._els.editorTd) positionEditor(ed, DT._els.editorTd);
            positionFillHandle();
        });

        // ---- 列宽拖拽 ----
        wrap.addEventListener('mousedown', function (e) {
            var handle = e.target.closest('.dt-col-resizer');
            if (!handle) return;
            e.preventDefault();
            e.stopPropagation();
            var ci = Number(handle.dataset.ci);
            var col = DT.columns[ci];
            if (!col) return;
            var th = handle.parentNode;
            var startX = e.clientX;
            var startW = th.offsetWidth;
            var colEl = wrap.querySelector('colgroup col[data-ci="' + ci + '"]');
            document.body.classList.add('dt-resizing-col');
            handle.classList.add('dt-resizing');

            function onMove(ev) {
                var w = Math.max(60, Math.min(800, startW + (ev.clientX - startX)));
                th.style.width = w + 'px';
                th.style.minWidth = w + 'px';
                if (colEl) { colEl.style.width = w + 'px'; colEl.style.minWidth = w + 'px'; }
            }
            function onUp() {
                document.removeEventListener('mousemove', onMove);
                document.removeEventListener('mouseup', onUp);
                document.body.classList.remove('dt-resizing-col');
                handle.classList.remove('dt-resizing');
                var finalW = th.offsetWidth;
                col.width = finalW;
                api('/' + DT.tid + '/columns/' + col.id, { method: 'PATCH', body: { width: finalW } })
                    .catch(function () { /* 列宽保存失败不阻塞 */ });
            }
            document.addEventListener('mousemove', onMove);
            document.addEventListener('mouseup', onUp);
        });

        // ---- 表头单击排序（简易：升/降切换） ----
        wrap.addEventListener('click', function (e) {
            var th = e.target.closest('thead th[data-ci]');
            if (!th || e.target.closest('.dt-th-menu') || e.target.closest('.dt-col-resizer')) return;
            var ci = Number(th.dataset.ci);
            var col = DT.columns[ci];
            if (!col) return;
            var asc = th.dataset.sort !== 'asc';
            wrap.querySelectorAll('thead th[data-sort]').forEach(function (x) { delete x.dataset.sort; });
            th.dataset.sort = asc ? 'asc' : 'desc';
            DT.rows.sort(function (a, b) {
                var av = a.cells ? a.cells[col.col_key] : '';
                var bv = b.cells ? b.cells[col.col_key] : '';
                if (col.col_type === 'number') {
                    return (asc ? 1 : -1) * ((Number(av) || 0) - (Number(bv) || 0));
                }
                return (asc ? 1 : -1) * String(av || '').localeCompare(String(bv || ''), 'zh-CN');
            });
            DT.sel = null;
            renderGrid();
        });
    }
    window.dtBindEvents = bindEvents;

    // ===================== 初始化 =====================
    function init() {
        bindEvents();
        DT.games = window.allGamesData || [];
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
