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
        sel: null,          // { r, c } 数据行列索引（c 不含序号列）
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

    function applySelection() {
        var wrap = $('dt-grid-wrap');
        if (!wrap) return;
        wrap.querySelectorAll('td.dt-cell-selected').forEach(function (td) { td.classList.remove('dt-cell-selected'); });
        wrap.querySelectorAll('tr.dt-row-selected').forEach(function (tr) { tr.classList.remove('dt-row-selected'); });
        if (!DT.sel) return;
        var td = tdOf(DT.sel.r, DT.sel.c);
        if (td) td.classList.add('dt-cell-selected');
        var tr = wrap.querySelector('tbody tr[data-ri="' + DT.sel.r + '"]');
        if (tr) tr.classList.add('dt-row-selected');
    }

    function selectCell(r, c, focusWrap) {
        if (!DT.columns.length || !DT.rows.length) return;
        r = Math.max(0, Math.min(DT.rows.length - 1, r));
        c = Math.max(0, Math.min(DT.columns.length - 1, c));
        DT.sel = { r: r, c: c };
        applySelection();
        var td = tdOf(r, c);
        if (td && td.scrollIntoView) td.scrollIntoView({ block: 'nearest', inline: 'nearest' });
        if (focusWrap !== false) {
            var wrap = $('dt-grid-wrap');
            if (wrap) wrap.focus({ preventScroll: true });
        }
    }
    window.dtSelectCell = selectCell;

    function moveSel(dr, dc) {
        if (!DT.sel) return;
        var r = DT.sel.r + dr, c = DT.sel.c + dc;
        if (c < 0) { c = DT.columns.length - 1; r--; }
        if (c >= DT.columns.length) { c = 0; r++; }
        if (r < 0 || r >= DT.rows.length) return;
        selectCell(r, c);
    }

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

    /** 写入单元格（乐观更新 + PATCH 局部合并） */
    function setCellValue(ri, col, val, td) {
        var row = DT.rows[ri];
        if (!row) return;
        var old = row.cells ? row.cells[col.col_key] : undefined;
        if (JSON.stringify(old) === JSON.stringify(val)) return;
        if (!row.cells) row.cells = {};
        row.cells[col.col_key] = val;
        var target = td || tdOf(ri, DT.columns.indexOf(col));
        if (target) target.innerHTML = cellDisplay(col, val);
        beginSave();
        api('/' + DT.tid + '/rows/' + row.id, { method: 'PATCH', body: { cells: (function () { var o = {}; o[col.col_key] = val; return o; })() } })
            .then(function (res) {
                if (!res.success) throw new Error(res.error);
                endSave();
            }).catch(function (e) {
                row.cells[col.col_key] = old;
                if (target) target.innerHTML = cellDisplay(col, old);
                endSave(e.message);
                toast('保存失败：' + e.message, 'error');
            });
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
            // 逐行 PATCH（一次事务批量）
            var jobs = [];
            for (var r = 0; r < grid.length; r++) {
                var row = DT.rows[startR + r];
                if (!row) continue;
                var cells = {};
                for (var c = 0; c < grid[r].length; c++) {
                    var col = DT.columns[startC + c];
                    if (!col) continue;
                    var cv = coerce(col, grid[r][c]);
                    if (cv === null) continue;          // 类型不匹配，跳过该格
                    cells[col.col_key] = cv;
                }
                if (!Object.keys(cells).length) continue;
                row.cells = Object.assign({}, row.cells || {}, cells);
                jobs.push(api('/' + DT.tid + '/rows/' + row.id, { method: 'PATCH', body: { cells: cells } }));
            }
            return Promise.all(jobs);
        }).then(function () {
            renderGrid();
            selectCell(startR, startC);
            toast('已粘贴 ' + grid.length + ' 行', 'success');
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
        if (!confirm('确认删除第 ' + (ri + 1) + ' 行？')) return;
        beginSave();
        api('/' + DT.tid + '/rows/' + row.id, { method: 'DELETE' })
            .then(function (res) {
                if (!res.success) throw new Error(res.error);
                DT.rows.splice(ri, 1);
                DT.sel = null;
                renderGrid();
                endSave();
            }).catch(function (e) { endSave(e.message); toast(e.message, 'error'); });
    }
    window.dtDeleteRow = dtDeleteRow;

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
            if (DT.editing) return;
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
            selectCell(ri, ci);
        });

        wrap.addEventListener('dblclick', function (e) {
            var td = e.target.closest('tbody td[data-ci]');
            if (!td) return;
            var ri = Number(td.parentNode.dataset.ri);
            var ci = Number(td.dataset.ci);
            selectCell(ri, ci, false);
            startEdit();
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
                selectCell(Number(td.parentNode.dataset.ri), Number(td.dataset.ci));
            }
        });

        // ---- 键盘导航（根级委托） ----
        wrap.addEventListener('keydown', function (e) {
            if (DT.editing) return;
            if (!DT.sel) {
                if (['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Enter'].indexOf(e.key) >= 0 && DT.rows.length) {
                    e.preventDefault();
                    selectCell(0, 0);
                }
                return;
            }
            var ctrl = e.ctrlKey || e.metaKey;
            if (ctrl) return;    // Ctrl+C/V 交给 copy/paste 事件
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
                case 'Backspace': {
                    e.preventDefault();
                    var col = DT.columns[DT.sel.c];
                    if (!col) break;
                    setCellValue(DT.sel.r, col, col.col_type === 'image' || col.col_type === 'file' ? [] : '', tdOf(DT.sel.r, DT.sel.c));
                    break;
                }
                case 'Escape': DT.sel = null; applySelection(); break;
                default:
                    // 直接键入字符进入编辑（排除功能键）
                    if (e.key.length === 1 && !e.altKey) {
                        e.preventDefault();
                        startEdit(e.key);
                    }
            }
        });

        // ---- 复制：同时写 text/plain 与 text/html（可贴回 Excel / 本表） ----
        wrap.addEventListener('copy', function (e) {
            if (DT.editing || !DT.sel) return;
            var col = DT.columns[DT.sel.c];
            var row = DT.rows[DT.sel.r];
            if (!col || !row) return;
            var v = row.cells ? row.cells[col.col_key] : '';
            var txt = cellText(col, v);
            e.clipboardData.setData('text/plain', txt);
            e.clipboardData.setData('text/html', '<table><tr><td>' + esc(txt).replace(/\n/g, '<br>') + '</td></tr></table>');
            e.preventDefault();
        });

        wrap.addEventListener('paste', handlePaste);

        // ---- 滚动时让编辑浮层跟随 ----
        wrap.addEventListener('scroll', function () {
            var ed = DT._els.editor;
            if (ed && DT._els.editorTd) positionEditor(ed, DT._els.editorTd);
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
