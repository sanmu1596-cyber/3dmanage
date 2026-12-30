/**
 * entities.js — 实体管理CRUD模块
 * 职责：设备/游戏/成员列表渲染与行内编辑、适配进展、导入导出Excel、打印PDF、筛选统计
 * 依赖：core.js, auth.js, router.js（switchTab, authFetch, showToast等）
 */
var App = window.App;

// ========== 缺陷描述/复现步骤 富文本编辑器（RichEditor） ==========
var _bugDescEditor = null;
var _bugStepsEditor = null;

// 挂载缺陷富文本编辑器（描述+复现步骤），RichEditor 未就绪时降级 textarea
function mountBugEditors(descHtml, stepsHtml) {
    destroyBugEditors();
    if (window.RichEditor && RichEditor.isReady && RichEditor.isReady()) {
        try {
            _bugDescEditor = RichEditor.create({ containerId: 'bug-description-editor', value: descHtml || '', height: 200, placeholder: '请输入缺陷描述...' });
            _bugStepsEditor = RichEditor.create({ containerId: 'bug-steps-editor', value: stepsHtml || '', height: 200, placeholder: '请输入复现步骤...' });
        } catch (e) { console.error('缺陷富文本挂载失败:', e); }
    }
    // 降级：编辑器未挂载则显示原 textarea
    if (!_bugDescEditor) { var t1 = document.getElementById('bug-description'); if (t1) { t1.style.display = ''; t1.value = descHtml || ''; } }
    if (!_bugStepsEditor) { var t2 = document.getElementById('bug-steps'); if (t2) { t2.style.display = ''; t2.value = stepsHtml || ''; } }
}

function getBugDescValue() {
    if (_bugDescEditor) return _bugDescEditor.getHtml();
    var t = document.getElementById('bug-description'); return t ? t.value : '';
}
function getBugStepsValue() {
    if (_bugStepsEditor) return _bugStepsEditor.getHtml();
    var t = document.getElementById('bug-steps'); return t ? t.value : '';
}

function destroyBugEditors() {
    try { if (_bugDescEditor) _bugDescEditor.destroy(); } catch (e) {}
    try { if (_bugStepsEditor) _bugStepsEditor.destroy(); } catch (e) {}
    _bugDescEditor = null; _bugStepsEditor = null;
    var c1 = document.getElementById('bug-description-editor'); if (c1) c1.innerHTML = '';
    var c2 = document.getElementById('bug-steps-editor'); if (c2) c2.innerHTML = '';
}

// 剥离 HTML 标签取纯文本（列表摘要用，防标签乱码）
function bugPlain(html) {
    if (!html) return '';
    if (html.indexOf('<') < 0) return html;
    var d = document.createElement('div'); d.innerHTML = html; return (d.textContent || d.innerText || '').trim();
}

// ========== 通用表头拖拽排序系统（TAPD风格）==========

// 全局标志：是否刚完成长按拖拽（用于阻止click排序）
let _isHeaderLongPress = false;

/**
 * 各模块列顺序配置注册表
 * key: tableId (如 'games-table', 'members-table')
 * value: { order: [], storageKey: '', defaultOrder: [] }
 */
const _columnConfigs = {};

/**
 * 注册模块的列顺序配置（在页面加载时调用）
 */
function registerColumnConfig(tableId, defaultOrder, storageKey) {
    _columnConfigs[tableId] = {
        order: [...defaultOrder],
        defaultOrder: [...defaultOrder],
        storageKey: storageKey || tableId + 'ColumnOrder'
    };
    // 从localStorage加载已保存的顺序
    const saved = localStorage.getItem(_columnConfigs[tableId].storageKey);
    if (saved) {
        try {
            const parsed = JSON.parse(saved);
            if (Array.isArray(parsed) && parsed.length > 0) {
                // ★ 合并策略(修复"新增字段不显示"bug)：
                //   1. 只保留 defaultOrder 中仍存在的字段(剔除已废弃字段)，保留用户拖拽偏好
                //   2. defaultOrder 中存在但 localStorage 缺失的"新增字段"追加到末尾
                // 否则：旧版本保存的列顺序会永久覆盖默认顺序，导致后续新增的列(如 game_name)永不渲染
                const validSaved = parsed.filter(f => defaultOrder.includes(f));
                const missingNew = defaultOrder.filter(f => !validSaved.includes(f));
                const merged = [...validSaved, ...missingNew];
                _columnConfigs[tableId].order = merged;
                // 如有变化(新增/废弃字段)，回写 localStorage，使修复持久化
                if (merged.length !== parsed.length || merged.some((f, i) => f !== parsed[i])) {
                    try { localStorage.setItem(_columnConfigs[tableId].storageKey, JSON.stringify(merged)); } catch (e) {}
                }
            }
        } catch (e) {
            console.warn(`加载${tableId}列顺序失败:`, e);
        }
    }
}

/**
 * 获取指定表格的当前列顺序
 */
function getColumnOrder(tableId) {
    return _columnConfigs[tableId] ? _columnConfigs[tableId].order : [];
}

/**
 * 保存指定表格的列顺序到localStorage
 */
function saveColumnOrderForTable(tableId) {
    const config = _columnConfigs[tableId];
    if (!config) return;
    try {
        localStorage.setItem(config.storageKey, JSON.stringify(config.order));
    } catch (e) {
        console.warn(`保存${tableId}列顺序失败:`, e);
    }
}

// 游戏模块列顺序（保持向后兼容）
registerColumnConfig('games-table',
    ['name', 'english_name', 'platform', 'game_id', 'game_type', 'description',
     'developer', 'operator', 'release_date', 'config_path',
     'owner', 'online_status', 'quality', 'game_account', 'storage_location', 'game_engine', 'work_output'],
    'gamesColumnOrder'
);

// 成员模块列顺序
registerColumnConfig('members-table',
    ['name', 'wechat_id', 'role', 'duty', 'status'],
    'membersColumnOrder'
);

// 设备模块列顺序
registerColumnConfig('devices-table',
    ['manufacturer', 'device_type', 'name', 'requirements', 'quantity',
     'keeper', 'notes', 'completed_adaptations'],
    'devicesColumnOrder'
);

// 测试模块列顺序
registerColumnConfig('tests-table',
    ['name', 'game_name', 'device_name', 'tester_name', 'test_date',
     'status', 'priority', 'bugs_count'],
    'testsColumnOrder'
);

// 缺陷模块列顺序
registerColumnConfig('bugs-table',
    ['game_name', 'versions', 'device_name', 'impact_scope', 'discovery_time', 'owner', 'bug_status',
     'priority', 'problem_type', 'description'],
    'bugsColumnOrder'
);

// 配置计划模块列顺序
registerColumnConfig('plan-list-table',
    ['number', 'title', 'status', 'date', 'game_count', 'assignee_count',
     'progress', 'requirement', 'creator'],
    'planListColumnOrder'
);

// 报表游戏状态表列顺序
registerColumnConfig('report-games-table',
    ['name', 'status', 'platform', 'notes'],
    'reportGamesColumnOrder'
);

// ==================== 设备行内编辑 ====================

// P1.1: 行内编辑焦点管理 - 记录当前编辑的td
let _inlineEditCurrentTd = null;

/**
 * 双击单元格进入编辑模式
 * @param {HTMLElement} td - 被双击的<td>元素
 * @param {number} deviceId - 设备ID
 * @param {string} field - 字段名 (requirements/quantity/keeper/notes)
 * @param {string} inputType - 输入类型 (text/number)
 */
function startInlineEdit(td, deviceId, field, inputType) {
    // 只读模式（非管理员）禁止行内编辑
    if (td.closest('.lib-readonly')) return;
    // 防止重复激活
    if (td.querySelector('input, textarea, select')) return;

    const currentValue = td.textContent.trim();
    const displayValue = currentValue === '-' ? '' : currentValue;
    // ★ 保留原 innerHTML 作为不可见占位符撑住td尺寸
    const originalHtml = td.innerHTML;

    td.classList.add('editing');
    // P1.1: 记录当前编辑的td，用于外部点击判断
    _inlineEditCurrentTd = td;

    // ★ 关键修复：不再设置 td.style.width/maxWidth/height（避免列宽重排）
    // 改用 position:relative + 占位符 + absolute 浮层
    td.style.position = 'relative';

    // 设备类型：固定下拉选项
    if (field === 'device_type') {
        const DEVICE_TYPE_OPTIONS = ['显示器', '显示器(带交织)', '笔电', '掌机', '其他'];
        const select = document.createElement('select');
        select.className = 'inline-edit-select';
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = '-- 选择设备类型 --';
        select.appendChild(emptyOpt);
        DEVICE_TYPE_OPTIONS.forEach(t => {
            const opt = document.createElement('option');
            opt.value = t;
            opt.textContent = t;
            if (t === displayValue) opt.selected = true;
            select.appendChild(opt);
        });
        td.innerHTML = '';
        td.appendChild(select);
        select.focus();
        try { select.showPicker(); } catch(e) { select.click(); }
        select.addEventListener('change', () => saveInlineEdit(td, deviceId, field, select.value));
        select.addEventListener('blur', () => {
            setTimeout(() => {
                if (td.querySelector('select')) cancelInlineEdit(td, currentValue);
            }, 150);
        });
        select.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') cancelInlineEdit(td, currentValue);
        });
    }
    // 保管者：下拉选择（从成员列表获取）
    else if (field === 'keeper') {
        const select = document.createElement('select');
        select.className = 'inline-edit-select';
        // 空选项
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = '-- 选择保管者 --';
        select.appendChild(emptyOpt);
        // 从成员列表填充
        (allMembersData || []).forEach(member => {
            const opt = document.createElement('option');
            opt.value = member.name;
            opt.textContent = member.name;
            if (member.name === displayValue) opt.selected = true;
            select.appendChild(opt);
        });
        td.innerHTML = '';
        td.appendChild(select);
        select.focus();
        // 自动展开下拉选项
        try { select.showPicker(); } catch(e) { select.click(); }
        // change 直接保存
        select.addEventListener('change', () => saveInlineEdit(td, deviceId, field, select.value));
        select.addEventListener('blur', () => {
            // 延迟关闭，让change事件先触发
            setTimeout(() => {
                if (td.querySelector('select')) cancelInlineEdit(td, currentValue);
            }, 150);
        });
        select.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') cancelInlineEdit(td, currentValue);
        });
    }
    // 设备需求：改用 input（保持单行，和显示状态一致）
    else if (field === 'requirements') {
        td.innerHTML = `<input type="text" class="inline-edit-input" value="${escapeHtml(displayValue)}">`;
        const input = td.querySelector('input');
        input.focus();
        // TAPD风格：光标定位到句尾
        input.setSelectionRange(input.value.length, input.value.length);
        input.addEventListener('blur', () => saveInlineEdit(td, deviceId, field, input.value));
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
            if (e.key === 'Escape') cancelInlineEdit(td, currentValue);
        });
    }
    // 数量：纯文本 input + 数字校验（不用 type=number 避免丑箭头）
    else if (field === 'quantity') {
        td.innerHTML = `<input type="text" inputmode="numeric" class="inline-edit-input inline-edit-qty" value="${escapeHtml(displayValue)}">`;
        const input = td.querySelector('input');
        input.focus();
        // 光标定位到句尾
        input.setSelectionRange(input.value.length, input.value.length);
        input.addEventListener('blur', () => saveInlineEdit(td, deviceId, field, input.value));
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
            if (e.key === 'Escape') cancelInlineEdit(td, currentValue);
        });
    }
    // 其他：通用 input
    else {
        td.innerHTML = `<input type="text" class="inline-edit-input" value="${escapeHtml(displayValue)}">`;
        const input = td.querySelector('input');
        input.focus();
        // TAPD风格：光标定位到句尾，而不是全选
        input.setSelectionRange(input.value.length, input.value.length);
        input.addEventListener('blur', () => saveInlineEdit(td, deviceId, field, input.value));
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
            if (e.key === 'Escape') cancelInlineEdit(td, currentValue);
        });
    }
}

/**
 * 保存行内编辑
 */
async function saveInlineEdit(td, deviceId, field, newValue) {
    td.classList.remove('editing');
    const trimmed = newValue.trim();

    // 构造PATCH请求体
    const body = {};
    body[field] = field === 'quantity' ? (parseInt(trimmed) || 1) : trimmed;

    try {
        const response = await authFetch(`${API_BASE}/devices/${deviceId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });

        if (response.ok) {
            // 更新本地数据
            const device = allDevicesData.find(d => d.id === deviceId);
            if (device) device[field] = body[field];
            // 只恢复当前单元格显示（不整表重渲染，避免抖动）
            td.textContent = trimmed || '-';
            // ★ 清除 position（不再有 width/maxWidth/height 内联样式）
            td.style.position = '';
            // 异步刷新关联模块缓存（适配进展中的设备信息可能变化）
            if (['keeper', 'notes', 'requirements', 'quantity'].includes(field)) {
                window._progressDataStale = true; // 标记适配进展数据需刷新
            }
        } else {
            td.textContent = trimmed || '-';
            td.style.position = '';
            showToast('保存失败', 'danger');
        }
    } catch (error) {
        console.error('行内编辑保存失败:', error);
        td.textContent = trimmed || '-';
        td.style.position = '';
        showToast('保存失败', 'danger');
    }
}

/**
 * 取消行内编辑（按Esc）
 */
function cancelInlineEdit(td, originalValue) {
    td.classList.remove('editing');
    // ★ 清除 position
    td.style.position = '';
    td.textContent = originalValue;
}

// 加载游戏列表
async function loadGames() {
    try {
        const response = await authFetch(`${API_BASE}/games`);
        const result = await response.json();

        // 保存所有游戏数据
        allGamesData = result.data || [];
        filteredGamesData = [...allGamesData]; // 初始时筛选数据等于全部数据

        // 自动填充游戏账号
        allGamesData.forEach(game => {
            if (!game.game_account) {
                game.game_account = getGameAccount(game.name);
            }
        });

        // 填充筛选下拉框
        populateFilterOptions();

        // 初始化拖拽排序
        initHeaderDrag('games-table');

        renderGamesPage();

        // 更新测试游戏下拉框（使用全部数据）
        updateSelectOptions('test-game', allGamesData, 'id', 'name', '请选择游戏');
    } catch (error) {
        console.error('加载游戏失败:', error);
    }
}

// 填充筛选下拉框选项
function populateFilterOptions() {
    // 游戏平台筛选
    const platformFilter = document.getElementById('platform-filter');
    if (!platformFilter) return;
    // 保留第一个"全部"选项，清空其他选项
    while (platformFilter.options.length > 1) {
        platformFilter.remove(1);
    }
    const platforms = [...new Set(allGamesData.map(game => game.platform).filter(p => p))];
    platforms.forEach(platform => {
        const option = document.createElement('option');
        option.value = platform;
        option.textContent = platform;
        platformFilter.appendChild(option);
    });

    // 游戏类型筛选
    const typeFilter = document.getElementById('type-filter');
    if (!typeFilter) return;
    // 保留第一个"全部"选项，清空其他选项
    while (typeFilter.options.length > 1) {
        typeFilter.remove(1);
    }
    const types = [...new Set(allGamesData.map(game => game.game_type).filter(t => t))];
    types.forEach(type => {
        const option = document.createElement('option');
        option.value = type;
        option.textContent = type;
        typeFilter.appendChild(option);
    });
}

// 渲染当前页游戏
function renderGamesPage() {
    const tbody = document.getElementById('games-table');
    const totalGames = filteredGamesData.length;

    // 如果显示全部
    let gamesToShow = filteredGamesData;
    if (pageSize !== -1) {
        const startIndex = (currentPage - 1) * pageSize;
        const endIndex = startIndex + pageSize;
        gamesToShow = filteredGamesData.slice(startIndex, endIndex);
    }

    // 更新表头的显示/隐藏
    updateColumnHeaders('games-table');

    if (gamesToShow.length > 0) {
        tbody.innerHTML = gamesToShow.map((game, index) => {
            const globalIndex = pageSize === -1 ? index + 1 : (currentPage - 1) * pageSize + index + 1;
            // ★ 第一列：复选框（与thead的.batch-th对齐，render时同步输出，避免后续MutationObserver异步插入引发列错位抖动）
            let rowHtml = `<td class="batch-td"><input type="checkbox" class="row-checkbox" data-id="${game.id}" data-resource="games" onchange="batchToggleRow(this)"></td>`;
            rowHtml += `<td class="text-center"><strong>${globalIndex}</strong></td>`;

            // 根据columnOrder顺序生成单元格
            getColumnOrder('games-table').forEach(field => {
                if (!visibleColumns[field]) return;
                
                switch (field) {
                    case 'name':
                        rowHtml += `<td class="cell-game-name editable-cell" ondblclick="startGameTextEdit(this, ${game.id}, 'name')" title="双击编辑">${highlightSearch(game.name, 'games-table')}</td>`;
                        break;
                    case 'english_name':
                        rowHtml += `<td class="cell-game-name editable-cell" ondblclick="startGameTextEdit(this, ${game.id}, 'english_name')" title="双击编辑">${highlightSearch(game.english_name || '-', 'games-table')}</td>`;
                        break;
                    case 'platform':
                        rowHtml += `<td class="editable-cell" onclick="startGameDropdownEdit(this, ${game.id}, 'platform', 'game_platform')" title="点击选择">${escapeHtml(game.platform || '-')}</td>`;
                        break;
                    case 'game_id':
                        rowHtml += `<td class="editable-cell" ondblclick="startGameTextEdit(this, ${game.id}, 'game_id')" title="双击编辑">${highlightSearch(game.game_id || '-', 'games-table')}</td>`;
                        break;
                    case 'game_type':
                        rowHtml += `<td class="editable-cell" onclick="startGameDropdownEdit(this, ${game.id}, 'game_type', 'game_type')" title="点击选择">${highlightSearch(game.game_type || '-', 'games-table')}</td>`;
                        break;
                    case 'description':
                        rowHtml += `<td class="cell-description editable-cell" ondblclick="startGameTextEdit(this, ${game.id}, 'description')" title="双击编辑">${highlightSearch(game.description || '-', 'games-table')}</td>`;
                        break;
                    case 'developer':
                        rowHtml += `<td class="editable-cell" ondblclick="startGameTextEdit(this, ${game.id}, 'developer')" title="双击编辑">${highlightSearch(game.developer || '-', 'games-table')}</td>`;
                        break;
                    case 'operator':
                        rowHtml += `<td class="editable-cell" ondblclick="startGameTextEdit(this, ${game.id}, 'operator')" title="双击编辑">${highlightSearch(game.operator || '-', 'games-table')}</td>`;
                        break;
                    case 'release_date':
                        rowHtml += `<td class="editable-cell" ondblclick="startGameTextEdit(this, ${game.id}, 'release_date')" title="双击编辑">${escapeHtml(game.release_date || '-')}</td>`;
                        break;
                    case 'config_path':
                        rowHtml += `<td class="editable-cell text-left" ondblclick="startGameTextEdit(this, ${game.id}, 'config_path')" title="双击编辑">${escapeHtml(game.config_path || '-')}</td>`;
                        break;
                    case 'owner':
                        rowHtml += `<td class="editable-cell" onclick="startGameDropdownEdit(this, ${game.id}, 'owner_id', 'members', '${escapeHtml(game.owner_id || '')}')" title="点击选择">${escapeHtml(game.owner_name || '-')}</td>`;
                        break;
                    case 'online_status':
                        rowHtml += `<td class="editable-cell" onclick="startGameDropdownEdit(this, ${game.id}, 'online_status', 'online_status')" title="点击选择">${escapeHtml(getFieldOptionLabel('online_status', game.online_status) || '-')}</td>`;
                        break;
                    case 'quality':
                        rowHtml += `<td class="editable-cell" onclick="startGameDropdownEdit(this, ${game.id}, 'quality', 'quality', '${escapeHtml(game.quality || '')}')" title="点击选择">${escapeHtml(getFieldOptionLabel('quality', game.quality) || '-')}</td>`;
                        break;
                    case 'game_account':
                        const acctText = game.game_account || '-';
                        const acctHtml = acctText.split('\n').map(a => escapeHtml(a.trim())).filter(Boolean).join('<br>');
                        rowHtml += `<td class="editable-cell text-left" style="white-space:nowrap;font-size:12px;" ondblclick="startGameTextEdit(this, ${game.id}, 'game_account')" title="双击编辑">${acctHtml}</td>`;
                        break;
                    case 'storage_location':
                        rowHtml += `<td class="editable-cell" onclick="startGameDropdownEdit(this, ${game.id}, 'storage_location', 'storage_location')" title="点击选择">${escapeHtml(game.storage_location || '硬盘1号')}</td>`;
                        break;
                    case 'game_engine':
                        rowHtml += `<td class="editable-cell" ondblclick="startGameTextEdit(this, ${game.id}, 'game_engine')" title="双击编辑">${escapeHtml(game.game_engine || '-')}</td>`;
                        break;
                    case 'work_output':
                        rowHtml += `<td class="work-output-cell" onclick="openWorkOutputModal(${game.id})" title="点击编辑工作输出（贴图/文件/视频/URL）">${renderWorkOutputSummary(game.work_output)}</td>`;
                        break;
                }
            });

            rowHtml += `
                <td class="text-center action-icons">
                    <button class="btn btn-small btn-edit" onclick="editGame(${game.id})">编辑</button>
                    <span class="dt-game-entry" title="查看该游戏关联的数据表（摸底表/附加信息）" onclick="event.stopPropagation();openGameDataTables(${game.id})">📑 数据表</span>
                    <button class="btn btn-small btn-delete" onclick="deleteGame(${game.id})">删除</button>
                </td>
            `;

            return `<tr class="clickable" data-id="${game.id}">${rowHtml}</tr>`;
        }).join('');
    } else {
        // 计算显示的列数（包括序号、checkbox选择列和操作列）
        const visibleCount = Object.values(visibleColumns).filter(v => v).length + 3;
        tbody.innerHTML = `
            <tr>
                <td colspan="${visibleCount}" class="empty-state">
                    <div class="empty-icon">🎮</div>
                    <div class="empty-text">还没有游戏数据</div>
                    <div class="empty-sub">添加游戏以开始管理裸眼3D适配工作</div>
                    <div class="empty-action">
                        <button class="btn btn-primary" onclick="openModal('game-modal')">➕ 添加第一个游戏</button>
                        <button class="btn" onclick="document.getElementById('excel-import-input').click()" style="margin-left:8px">📥 导入Excel</button>
                    </div>
                </td>
            </tr>
        `;
    }

    // 更新分页信息和控件
    updatePaginationControls();
    // P0: 为长文本单元格添加 tooltip
    applyCellTooltips('games-table');
    // P0: 初始化表头排序
    initTableSort('games-table');
    // ★ 列宽锁定+resize手柄（同步执行，避免tab切换时handle消失）
    if (typeof initColumnResize === 'function') {
        // 用 rAF 等本帧渲染完成再锁定，确保拿到正确列宽
        requestAnimationFrame(() => initColumnResize());
    }
    // 注意：批量选择checkbox由 ui-features.js 的 MutationObserver 自动注入（injectBatchCheckboxes）
    // 不再在此调用 initBatchSelect，避免重复插入复选框列
}

// 🐛 DEBUG: 表格状态采样器（用于排查列表抖动）
window._tableSnap = function(label) {
    try {
        const tbody = document.getElementById('games-table');
        const tbl = tbody?.closest('table');
        if (!tbl) return null;
        const ths = tbl.querySelectorAll('thead th');
        const firstRow = tbody.querySelector('tr');
        const tds = firstRow?.children || [];
        const snap = {
            label: label || 'snap',
            time: Date.now(),
            tableScrollWidth: tbl.scrollWidth,
            tableClientWidth: tbl.clientWidth,
            tableLayout: getComputedStyle(tbl).tableLayout,
            theadColCount: ths.length,
            tbodyFirstRowColCount: tds.length,
            theadWidths: Array.from(ths).map(th => ({ field: th.dataset.field || th.className || '-', w: th.offsetWidth })),
            tbodyFirstRowWidths: Array.from(tds).map(td => ({ cls: td.className || '-', w: td.offsetWidth }))
        };
        if (!window._tableSnaps) window._tableSnaps = [];
        window._tableSnaps.push(snap);
        console.log(`📸 [${label}] tableW=${snap.tableScrollWidth}px thead=${snap.theadColCount}列 tbody=${snap.tbodyFirstRowColCount}列 layout=${snap.tableLayout}`);
        return snap;
    } catch(e) { console.error('snap error:', e); }
};

// 自动捕获：每500ms采样一次表格状态，连续记录前后变化
window._startTableMonitor = function() {
    if (window._tableMonitorTimer) {
        clearInterval(window._tableMonitorTimer);
        console.log('🔴 已停止旧监控');
    }
    window._tableSnaps = [];
    let lastWidth = -1;
    let counter = 0;
    window._tableMonitorTimer = setInterval(() => {
        const tbody = document.getElementById('games-table');
        const tbl = tbody?.closest('table');
        if (!tbl) return;
        const w = tbl.scrollWidth;
        // 只在宽度变化时记录，避免太多无用日志
        if (w !== lastWidth) {
            window._tableSnap(`auto#${++counter}`);
            lastWidth = w;
        }
    }, 100);
    console.log('🟢 表格监控已启动 (每100ms采样)，调用 _stopTableMonitor() 停止，_dumpSnaps() 查看记录');
};
window._stopTableMonitor = function() {
    clearInterval(window._tableMonitorTimer);
    console.log('🔴 监控已停止，共记录', (window._tableSnaps||[]).length, '个变化点');
};
window._dumpSnaps = function() {
    console.log('=== 所有采样 ===');
    (window._tableSnaps||[]).forEach((s, i) => {
        console.log(`#${i} [${s.label}] @${new Date(s.time).toISOString().slice(11,23)} tableW=${s.tableScrollWidth} thead=${s.theadColCount} tbody=${s.tbodyFirstRowColCount} layout=${s.tableLayout}`);
        console.log('  thead:', s.theadWidths.map(x => `${x.field}=${x.w}`).join(' | '));
        console.log('  tbody:', s.tbodyFirstRowWidths.map(x => `${x.cls}=${x.w}`).join(' | '));
    });
    return window._tableSnaps;
};

// ========== 游戏列表行内编辑 ==========

// 双击文本编辑（游戏简介、游戏账号）
function startGameTextEdit(td, gameId, field) {
    if (td.closest('.lib-readonly')) return; // 只读模式禁止编辑
    if (td.classList.contains('editing')) return;
    td.classList.add('editing');

    // ★ 关键：保留单元格原宽度，编辑框用 absolute 浮在单元格上方，不影响表格列布局
    const rect = td.getBoundingClientRect();
    const originalHtml = td.innerHTML;
    const originalWidth = rect.width;
    const originalHeight = rect.height;

    // 不改变 td 的宽度！只设置 position:relative 让 input 可以 absolute 定位
    td.style.position = 'relative';

    const game = allGamesData.find(g => g.id === gameId);
    const originalValue = game ? (game[field] || '') : '';

    // 游戏账号用 textarea（多行），简介用 input
    let input;
    if (field === 'game_account') {
        input = document.createElement('textarea');
        input.className = 'inline-edit-textarea inline-edit-overlay';
        input.value = originalValue;
        input.rows = 3;
        // ★ absolute 定位浮在单元格上方，不影响表格列宽
        input.style.cssText = `position:absolute;left:0;top:0;width:${Math.max(originalWidth, 280)}px;min-height:${Math.max(originalHeight, 70)}px;z-index:100;`;
    } else {
        input = document.createElement('input');
        input.type = 'text';
        input.className = 'inline-edit-input inline-edit-overlay';
        input.value = originalValue;
        // ★ absolute 定位，宽度可以超出单元格不挤压表格
        input.style.cssText = `position:absolute;left:0;top:0;width:${Math.max(originalWidth * 1.5, 200)}px;height:${originalHeight}px;z-index:100;`;
    }

    // ★★★ 关键修复：保留原内容作为不可见占位符，撑住td的几何尺寸
    // 否则 input 是 absolute 不占空间 → td 塌缩 → 整张表 reflow → 视觉抖动
    const placeholder = document.createElement('span');
    placeholder.className = 'inline-edit-placeholder';
    placeholder.style.cssText = 'visibility:hidden;display:block;';
    placeholder.innerHTML = originalHtml;

    td.innerHTML = '';
    td.appendChild(placeholder);  // 占位符保持原宽高
    td.appendChild(input);         // 浮层编辑框
    input.focus();
    // 光标定位到句尾，不全选
    if (input.tagName === 'TEXTAREA') {
        input.selectionStart = input.selectionEnd = input.value.length;
    } else {
        input.setSelectionRange(input.value.length, input.value.length);
    }

    let saved = false;
    const save = async () => {
        if (saved) return;
        saved = true;
        const newValue = input.value.trim();
        // 无变化直接还原
        if (newValue === originalValue) {
            td.classList.remove('editing');
            td.innerHTML = originalHtml;
            td.style.position = ''; td.style.width = ''; td.style.minWidth = ''; td.style.maxWidth = ''; td.style.height = '';
            return;
        }
        try {
            const response = await authFetch(`${API_BASE}/games/${gameId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({ [field]: newValue })
            });
            if (response.ok) {
                if (game) game[field] = newValue;
                // 更新显示
                if (field === 'game_account') {
                    const lines = (newValue || '-').split('\n').map(a => escapeHtml(a.trim())).filter(Boolean).join('<br>');
                    td.innerHTML = lines;
                } else {
                    td.textContent = newValue || '-';
                }
            } else {
                td.innerHTML = originalHtml;
                showToast('保存失败', 'danger');
            }
        } catch (e) {
            td.innerHTML = originalHtml;
            showToast('保存失败', 'danger');
        }
        td.classList.remove('editing');
        td.style.position = ''; td.style.width = ''; td.style.minWidth = ''; td.style.maxWidth = ''; td.style.height = '';
    };

    input.addEventListener('blur', save);
    input.addEventListener('keydown', (e) => {
        if (e.key === 'Enter' && field !== 'game_account') { e.preventDefault(); input.blur(); }
        if (e.key === 'Escape') {
            saved = true;
            td.classList.remove('editing');
            td.innerHTML = originalHtml;
            td.style.position = ''; td.style.width = ''; td.style.minWidth = ''; td.style.maxWidth = ''; td.style.height = '';
        }
    });
}

// 点击下拉编辑（游戏平台、游戏类型、负责人、品质）
function startGameDropdownEdit(td, gameId, field, optionSource, currentRawValue) {
    if (td.closest('.lib-readonly')) return; // 只读模式禁止编辑
    if (td.classList.contains('editing')) return;
    td.classList.add('editing');

    // ★ 关键：保留原宽度，select 用 absolute 浮在单元格上方，不影响表格列布局
    const rect = td.getBoundingClientRect();
    const originalWidth = rect.width;
    const originalHeight = rect.height;

    // 不改变 td 的宽度！只设置 position:relative 让 select 可以 absolute 定位
    td.style.position = 'relative';

    const game = allGamesData.find(g => g.id === gameId);
    const originalHtml = td.innerHTML;

    const select = document.createElement('select');
    select.className = 'inline-edit-select inline-edit-overlay';
    // ★ absolute 定位浮在单元格上方
    select.style.cssText = `position:absolute;left:0;top:0;width:${Math.max(originalWidth * 1.3, 160)}px;height:${originalHeight}px;z-index:100;`;

    // 空选项
    const emptyOpt = document.createElement('option');
    emptyOpt.value = '';
    emptyOpt.textContent = '-- 请选择 --';
    select.appendChild(emptyOpt);

    // 填充选项
    if (optionSource === 'members') {
        // 负责人：从成员列表
        (allMembersData || []).forEach(m => {
            const opt = document.createElement('option');
            opt.value = m.id;
            opt.textContent = m.name;
            if (String(game.owner_id) === String(m.id)) opt.selected = true;
            select.appendChild(opt);
        });
    } else {
        // 从字段设置获取选项
        const options = getFieldOptionsByKey(optionSource);
        const currentVal = game ? (game[field] || '') : '';
        options.forEach(o => {
            const opt = document.createElement('option');
            opt.value = o.value;
            opt.textContent = o.label;
            if (o.value === currentVal) opt.selected = true;
            select.appendChild(opt);
        });
    }

    // ★★★ 关键修复：保留原内容作为不可见占位符，撑住td的几何尺寸
    const placeholder = document.createElement('span');
    placeholder.className = 'inline-edit-placeholder';
    placeholder.style.cssText = 'visibility:hidden;display:block;';
    placeholder.innerHTML = originalHtml;

    td.innerHTML = '';
    td.appendChild(placeholder);
    td.appendChild(select);
    select.focus();

    let saved = false;
    const save = async () => {
        if (saved) return;
        saved = true;
        const newValue = select.value;
        const patchBody = { [field]: newValue || null };

        try {
            const response = await authFetch(`${API_BASE}/games/${gameId}`, {
                method: 'PATCH',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(patchBody)
            });
            if (response.ok) {
                const result = await response.json();
                if (game) game[field] = newValue || null;
                // 更新显示文本
                if (optionSource === 'members') {
                    const memberName = result.owner_name || '-';
                    if (game) game.owner_name = memberName;
                    td.textContent = memberName;
                } else {
                    td.textContent = getFieldOptionLabel(optionSource, newValue) || newValue || '-';
                }
            } else {
                td.innerHTML = originalHtml;
                showToast('保存失败', 'danger');
            }
        } catch (e) {
            td.innerHTML = originalHtml;
            showToast('保存失败', 'danger');
        }
        td.classList.remove('editing');
        td.style.position = ''; td.style.width = ''; td.style.minWidth = ''; td.style.maxWidth = ''; td.style.height = '';
    };

    select.addEventListener('change', save);
    select.addEventListener('blur', () => {
        // blur时如果还没保存（用户没选就点别处），还原
        if (!saved) {
            saved = true;
            td.classList.remove('editing');
            td.innerHTML = originalHtml;
            td.style.position = ''; td.style.width = ''; td.style.minWidth = ''; td.style.maxWidth = ''; td.style.height = '';
        }
    });
}

// 更新分页控件
function updatePaginationControls() {
    const totalGames = filteredGamesData.length;
    const totalPages = pageSize === -1 ? 1 : Math.ceil(totalGames / pageSize);

    // 更新显示信息（pagination-info 已移除，安全跳过）
    const startShow = totalGames === 0 ? 0 : (currentPage - 1) * pageSize + 1;
    const endShow = pageSize === -1 ? totalGames : Math.min(currentPage * pageSize, totalGames);
    const paginationInfo = document.getElementById('pagination-info');
    if (paginationInfo) {
        paginationInfo.textContent = `显示 ${startShow}-${endShow} 共 ${totalGames} 条`;
    }

    // 更新按钮状态
    const prevBtn = document.getElementById('prev-btn');
    const nextBtn = document.getElementById('next-btn');
    if (prevBtn) prevBtn.disabled = currentPage <= 1;
    if (nextBtn) nextBtn.disabled = pageSize === -1 || currentPage >= totalPages;

    // 更新页码显示
    const pageNumbersDiv = document.getElementById('page-numbers');
    if (!pageNumbersDiv) return;
    if (totalPages <= 1) {
        pageNumbersDiv.innerHTML = '';
        // 即使只有一页也显示分页增强控件
        pageNumbersDiv.innerHTML = buildPaginationExtras(totalPages);
        return;
    }

    // 生成页码按钮（带省略号，避免页数多时溢出）
    const pageNumbersHTML = (typeof renderPageButtons === 'function')
        ? renderPageButtons(currentPage, totalPages, 'goToPage')
        : (function () {
            let h = '';
            for (let i = 1; i <= totalPages; i++) {
                h += `<button class="btn btn-small page-number ${i === currentPage ? 'active' : ''}" onclick="goToPage(${i})">${i}</button>`;
            }
            return h;
        })();
    pageNumbersDiv.innerHTML = pageNumbersHTML + buildPaginationExtras(totalPages);
}

/**
 * 构建分页增强控件（跳转输入框 + 每页条数选择器）
 */
function buildPaginationExtras(totalPages) {
    let html = '';

    // 跳转到指定页
    html += `<span class="page-jump-wrapper">跳至`;
    html += `<input type="number" min="1" max="${totalPages}" value="${currentPage}" `;
    html += `onkeydown="if(event.key==='Enter'){const v=parseInt(this.value);if(v>=1&&v<=${totalPages})goToPage(v);this.value=${currentPage};}" `;
    html += `title="输入页码后按回车跳转">`;
    html += `/${totalPages} 页</span>`;

    // 每页条数选择器
    const sizes = [20, 50, 100];
    html += `<span class="page-size-selector">每页`;
    html += `<select onchange="changePageSizeCustom(this.value)">`;
    sizes.forEach(s => {
        html += `<option value="${s}" ${pageSize === s ? 'selected' : ''}>${s}条</option>`;
    });
    html += `<option value="-1" ${pageSize === -1 ? 'selected' : ''}>全部</option>`;
    html += `</select></span>`;

    return html;
}

/**
 * 自定义每页条数（由增强分页选择器调用）
 */
function changePageSizeCustom(val) {
    pageSize = parseInt(val);
    currentPage = 1;

    // 同步到原有的 select（如果存在）
    const oldSelect = document.getElementById('page-size');
    if (oldSelect) oldSelect.value = val;

    renderGamesPage();
}

// 切换到上一页
function prevPage() {
    if (currentPage > 1) {
        currentPage--;
        renderGamesPage();
    }
}

// 切换到下一页
function nextPage() {
    const totalGames = filteredGamesData.length;
    const totalPages = Math.ceil(totalGames / pageSize);
    if (currentPage < totalPages) {
        currentPage++;
        renderGamesPage();
    }
}

// 跳转到指定页
function goToPage(page) {
    currentPage = page;
    renderGamesPage();
}

// 改变每页显示数量
function changePageSize() {
    const select = document.getElementById('page-size');
    if (!select) return;
    pageSize = parseInt(select.value);
    currentPage = 1; // 重置到第一页
    renderGamesPage();
}

// 筛选游戏
function filterGames() {
    const searchTerm = (document.getElementById('search-input')?.value || '').toLowerCase();
    const platformFilter = document.getElementById('platform-filter')?.value || '';
    const typeFilter = document.getElementById('type-filter')?.value || '';
    const statusFilter = document.getElementById('status-filter')?.value || '';

    // P0: 注册搜索关键词用于高亮渲染
    setSearchKeyword('games-table', searchTerm);

    filteredGamesData = allGamesData.filter(game => {
        // 搜索匹配（游戏名称或ID）
        const matchesSearch = !searchTerm ||
            (game.name && game.name.toLowerCase().includes(searchTerm)) ||
            (game.game_id && game.game_id.toString().includes(searchTerm));

        // 平台匹配
        const matchesPlatform = !platformFilter || game.platform === platformFilter;

        // 类型匹配
        const matchesType = !typeFilter || game.game_type === typeFilter;

        // 状态匹配
        const matchesStatus = !statusFilter || game.adaptation_status === statusFilter;

        return matchesSearch && matchesPlatform && matchesType && matchesStatus;
    });

    // 重置到第一页
    currentPage = 1;
    renderGamesPage();

    // 渲染筛选条件标签
    renderFilterChips({ searchTerm, platformFilter, typeFilter, statusFilter });
}

// 渲染筛选条件为可移除的Chip标签
function renderFilterChips(filters) {
    const container = document.getElementById('filter-chips');
    if (!container) return;

    const chips = [];

    if (filters.searchTerm) {
        chips.push({
            label: `搜索: "${filters.searchTerm}"`,
            onRemove: () => {
                const el = document.getElementById('search-input');
                if (el) { el.value = ''; filterGames(); }
            }
        });
    }

    if (filters.platformFilter) {
        const selectEl = document.getElementById('platform-filter');
        const text = selectEl?.options[selectEl.selectedIndex]?.text || filters.platformFilter;
        chips.push({
            label: `平台: ${text}`,
            onRemove: () => {
                const el = document.getElementById('platform-filter');
                if (el) { el.value = ''; filterGames(); }
            }
        });
    }

    if (filters.typeFilter) {
        const selectEl = document.getElementById('type-filter');
        const text = selectEl?.options[selectEl.selectedIndex]?.text || filters.typeFilter;
        chips.push({
            label: `类型: ${text}`,
            onRemove: () => {
                const el = document.getElementById('type-filter');
                if (el) { el.value = ''; filterGames(); }
            }
        });
    }

    if (filters.statusFilter) {
        const selectEl = document.getElementById('status-filter');
        const text = selectEl?.options[selectEl.selectedIndex]?.text || filters.statusFilter;
        chips.push({
            label: `状态: ${text}`,
            onRemove: () => {
                const el = document.getElementById('status-filter');
                if (el) { el.value = ''; filterGames(); }
            }
        });
    }

    if (chips.length === 0) {
        container.innerHTML = '';
        container.style.display = 'none';
        return;
    }

    container.style.display = '';
    container.innerHTML = chips.map((chip, i) =>
        `<span class="filter-chip"><span class="chip-label">${escapeHtml(chip.label)}</span>` +
        `<span class="chip-remove" data-chip-idx="${i}">✕</span></span>`
    ).join('');

    // 绑定移除事件（使用事件委托更高效）
    container.addEventListener('click', (e) => {
        if (e.target.classList.contains('chip-remove')) {
            const idx = parseInt(e.target.dataset.chipIdx);
            if (chips[idx]) chips[idx].onRemove();
        }
    }, { once: false });
}

// 重置筛选条件
function resetFilters() {
    const searchInput = document.getElementById('search-input');
    const platformFilter = document.getElementById('platform-filter');
    const typeFilter = document.getElementById('type-filter');
    const statusFilter = document.getElementById('status-filter');
    if (searchInput) searchInput.value = '';
    if (platformFilter) platformFilter.value = '';
    if (typeFilter) typeFilter.value = '';
    if (statusFilter) statusFilter.value = '';

    filteredGamesData = [...allGamesData];
    currentPage = 1;
    renderGamesPage();
}

// ========== 通用导入/导出 Excel ==========

// 各模块导出配置
const exportConfigs = {
    games: {
        sheetName: '游戏列表',
        getData: () => filteredGamesData || allGamesData,
        columns: [
            { key: 'name', label: '游戏名称' }, { key: 'english_name', label: '英文名称' },
            { key: 'platform', label: '游戏平台' }, { key: 'game_id', label: '游戏ID' },
            { key: 'game_type', label: '游戏类型' }, { key: 'description', label: '游戏简介' },
            { key: 'developer', label: '开发商' }, { key: 'operator', label: '运营商' },
            { key: 'release_date', label: '上线日期' }, { key: 'config_path', label: '配置路径' },
            { key: 'owner_name', label: '负责人' },
            { key: 'online_status', label: '适配状态' }, { key: 'quality', label: '品质' },
            { key: 'game_account', label: '游戏账号' }, { key: 'storage_location', label: '存储位置' }
        ]
    },
    members: {
        sheetName: '项目成员',
        getData: () => allMembersData,
        columns: [
            { key: 'name', label: '姓名' }, { key: 'wechat_id', label: '企业微信ID' },
            { key: 'role', label: '角色' }, { key: 'duty', label: '职责' },
            { key: 'status', label: '状态' }
        ]
    },
    devices: {
        sheetName: '客户列表',
        getData: () => allDevicesData,
        columns: [
            { key: 'manufacturer', label: '客户名称' }, { key: 'device_type', label: '设备类型' },
            { key: 'name', label: '设备名称' }, { key: 'requirements', label: '设备需求' },
            { key: 'quantity', label: '数量' }, { key: 'keeper', label: '保管者' },
            { key: 'notes', label: '备注' },
            { key: 'completed_adaptations', label: '适配完成数' }, { key: 'status', label: '状态' }
        ]
    },
    tests: {
        sheetName: '测试列表',
        getData: () => allTestsData,
        columns: [
            { key: 'name', label: '测试名称' }, { key: 'game_name', label: '游戏' },
            { key: 'device_name', label: '设备' }, { key: 'tester_name', label: '测试人' },
            { key: 'test_date', label: '测试日期' }, { key: 'status', label: '状态' },
            { key: 'priority', label: '优先级' }, { key: 'result', label: '测试结果' },
            { key: 'bugs_count', label: '缺陷数' }, { key: 'description', label: '描述' }
        ]
    },
    bugs: {
        sheetName: '缺陷列表',
        getData: () => (allBugsData || []).map(b => Object.assign({}, b, {
            impact_scope: (b.impact_scope === 'all') ? '影响所有客户' : '仅该客户',
            device_name: (b.impact_scope === 'all') ? '全部客户' : (b.device_name || '')
        })),
        columns: [
            { key: 'versions', label: '涉及版本' }, { key: 'device_name', label: '客户名称' },
            { key: 'impact_scope', label: '影响范围' },
            { key: 'discovery_time', label: '发现时间' }, { key: 'owner', label: '负责人' },
            { key: 'bug_status', label: '缺陷状态' }, { key: 'priority', label: '优先级' },
            { key: 'problem_type', label: '问题类型' }, { key: 'description', label: '描述' },
            { key: 'steps', label: '复现步骤' }, { key: 'planned_fix_time', label: '计划修复' },
            { key: 'actual_fix_time', label: '实际修复' }
        ]
    },
    reports: {
        sheetName: '游戏适配状态详情',
        getData: () => typeof allReportGameData !== 'undefined' ? allReportGameData : [],
        columns: [
            { key: 'name', label: '游戏名称' }, { key: 'statusLabel', label: '适配状态' },
            { key: 'platform', label: '平台' }, { key: 'notes', label: '备注' }
        ],
        customExport: typeof exportReport === 'function' ? exportReport : null
    }
};

// ========== 打印 & PDF 导出 ==========

/** 打印当前激活的Tab页面 */
function printCurrentPage() {
    const activeTab = document.querySelector('.tab-content.active');
    if (!activeTab) { showToast('没有可打印的内容', 'warning'); return; }

    // 设置打印日期水印
    document.body.setAttribute('data-print-date',
        '打印时间: ' + new Date().toLocaleString('zh-CN'));

    window.print();

    // 延迟清除（等打印对话框关闭）
    setTimeout(() => { document.body.removeAttribute('data-print-date'); }, 1000);
}

/**
 * 导出当前页面为PDF
 * 使用 html2pdf.js (CDN动态加载)
 */
async function exportToPDF(moduleName) {
    const activeTab = document.querySelector('.tab-content.active');
    if (!activeTab) { showToast('没有可导出的内容', 'warning'); return; }

    showToast('正在生成PDF，请稍候...', 'info');

    try {
        // 动态加载 html2pdf.js
        if (typeof html2pdf === 'undefined') {
            await loadScript('https://cdnjs.cloudflare.com/ajax/libs/html2pdf.js/0.10.1/html2pdf.bundle.min.js');
        }

        const element = activeTab.cloneNode(true);
        // 清理不需要的元素
        element.querySelectorAll('.more-actions-wrapper, .toolbar, .filter-panel, button, .more-actions-dropdown')
            .forEach(el => el.remove());
        element.style.background = 'white';
        element.style.padding = '16px';

        const opt = {
            margin: [10, 10, 10, 10],
            filename: `${moduleName || 'report'}_${new Date().toISOString().slice(0, 10)}.pdf`,
            image: { type: 'jpeg', quality: 0.95 },
            html2canvas: { scale: 2, useCORS: true, letterRendering: true },
            jsPDF: { unit: 'mm', format: 'a4', orientation: 'landscape' }
        };

        await html2pdf().set(opt).from(element).save();
        showToast('PDF导出成功 ✅', 'success');
    } catch (e) {
        console.error('[PDF导出失败]', e);
        // 降级：使用浏览器打印功能作为替代
        showToast('PDF生成失败，将使用浏览器打印', 'warning');
        printCurrentPage();
    }
}

/** 动态加载JS脚本 */
function loadScript(src) {
    return new Promise((resolve, reject) => {
        const s = document.createElement('script');
        s.src = src;
        s.onload = resolve;
        s.onerror = reject;
        document.head.appendChild(s);
    });
}

function exportToExcel(moduleName) {
    moduleName = moduleName || 'games';
    if (typeof XLSX === 'undefined') { showToast('XLSX 库未加载，无法导出', 'warning'); return; }
    const config = exportConfigs[moduleName];
    if (!config) { showToast('不支持的导出模块', 'warning'); return; }
    
    const rawData = config.getData() || [];
    const data = rawData.map((item, i) => {
        const row = { '序号': i + 1 };
        config.columns.forEach(col => { row[col.label] = item[col.key] || ''; });
        return row;
    });
    
    const ws = XLSX.utils.json_to_sheet(data);
    const wb = XLSX.utils.book_new();
    XLSX.utils.book_append_sheet(wb, ws, config.sheetName);
    XLSX.writeFile(wb, `${config.sheetName}_${new Date().toISOString().slice(0, 10)}.xlsx`);
    showToast(`${config.sheetName}导出成功`, 'success');
}

function handleExcelUpload(event) {
    const file = event.target.files[0];
    if (!file) return;
    if (typeof XLSX === 'undefined') {
        showToast('XLSX 库未加载，无法导入', 'warning');
        return;
    }
    const reader = new FileReader();
    reader.onload = async function(e) {
        try {
            const wb = XLSX.read(e.target.result, { type: 'array' });
            const ws = wb.Sheets[wb.SheetNames[0]];
            const rows = XLSX.utils.sheet_to_json(ws);
            if (rows.length === 0) { showToast('文件中没有数据', 'warning'); return; }
            
            showConfirm(`读取到 ${rows.length} 条数据，确认导入到游戏列表？`, async () => {
                let success = 0, fail = 0;
                for (const row of rows) {
                    try {
                        const gameData = {
                            name: row['游戏名称'] || row['name'] || '',
                            english_name: row['英文名称'] || row['english_name'] || '',
                            platform: row['游戏平台'] || row['platform'] || '',
                            game_id: row['游戏ID'] || row['game_id'] || '',
                            game_type: row['游戏类型'] || row['game_type'] || '',
                            description: row['游戏简介'] || row['description'] || '',
                            developer: row['开发商'] || row['developer'] || '',
                            operator: row['运营商'] || row['operator'] || '',
                            release_date: row['上线日期'] || row['release_date'] || '',
                            config_path: row['配置路径'] || row['config_path'] || '',
                            online_status: row['适配状态'] || row['hook开发状态'] || row['online_status'] || 'undeveloped',
                            quality: row['品质'] || row['quality'] || 'normal',
                            game_account: row['游戏账号'] || row['game_account'] || '',
                            storage_location: row['存储位置'] || row['storage_location'] || ''
                        };
                        if (!gameData.name) { fail++; continue; }
                        const resp = await authFetch(`${API_BASE}/games`, {
                            method: 'POST',
                            headers: { 'Content-Type': 'application/json' },
                            body: JSON.stringify(gameData)
                        });
                        const result = await resp.json();
                        if (result.success) success++; else fail++;
                    } catch { fail++; }
                }
                showToast(`导入完成：成功 ${success}，失败 ${fail}`, success > 0 ? 'success' : 'danger');
                if (success > 0) await loadGames();
            });
        } catch (err) {
            showToast('文件解析失败: ' + err.message, 'danger');
        }
    };
    reader.readAsArrayBuffer(file);
    event.target.value = '';
}

// 加载测试列表
async function loadTests() {
    try {
        const response = await authFetch(`${API_BASE}/tests`);
        const result = await response.json();

        allTestsData = result.data || [];
        renderTestsTable(allTestsData);
    } catch (error) {
        console.error('加载测试失败:', error);
    }
}

// P0: 渲染测试表格（支持筛选后的子集 + 列拖拽排序）
function renderTestsTable(data) {
    const tbody = document.getElementById('tests-table');

    // 更新表头列顺序
    if (typeof updateColumnHeaders === 'function') updateColumnHeaders('tests-table');
    // 初始化拖拽排序
    if (typeof initHeaderDrag === 'function') initHeaderDrag('tests-table');
    // 初始化点击排序
    if (typeof initTableSort === 'function') initTableSort('tests-table');
    // ★ 列宽锁定+resize手柄（同步执行，避免tab切换时handle消失）
    if (typeof initColumnResize === 'function') requestAnimationFrame(() => initColumnResize());

    if (data && data.length > 0) {
        const colOrder = typeof getColumnOrder === 'function' ? getColumnOrder('tests-table') :
            ['name', 'game_name', 'device_name', 'tester_name', 'test_date', 'status', 'priority', 'bugs_count'];

        tbody.innerHTML = data.map((test, index) => {
            // ★ 第一列：复选框（与thead的.batch-th对齐）
            let rowHtml = `<td class="batch-td"><input type="checkbox" class="row-checkbox" data-id="${test.id}" data-resource="tests" onchange="batchToggleRow(this)"></td>`;
            rowHtml += `<td class="text-center"><strong>${index + 1}</strong></td>`;

            colOrder.forEach(field => {
                if (typeof testVisibleColumns !== 'undefined' && !testVisibleColumns[field]) return;
                switch (field) {
                    case 'name':
                        rowHtml += `<td class="text-left">${highlightSearch(test.name, 'tests-table')}</td>`;
                        break;
                    case 'game_name':
                        rowHtml += `<td class="text-left">${highlightSearch(test.game_name || '-', 'tests-table')}</td>`;
                        break;
                    case 'device_name':
                        rowHtml += `<td class="text-left">${highlightSearch(test.device_name || '-', 'tests-table')}</td>`;
                        break;
                    case 'tester_name':
                        rowHtml += `<td>${highlightSearch(test.tester_name || '-', 'tests-table')}</td>`;
                        break;
                    case 'test_date':
                        rowHtml += `<td>${escapeHtml(test.test_date || '-')}</td>`;
                        break;
                    case 'status':
                        rowHtml += `<td class="text-center"><span class="status-badge status-${sanitizeCssClass(test.status)}">${getTestStatusText(test.status)}</span></td>`;
                        break;
                    case 'priority':
                        rowHtml += `<td class="text-center"><span class="priority-badge priority-${sanitizeCssClass(test.priority)}">${getPriorityText(test.priority)}</span></td>`;
                        break;
                    case 'bugs_count':
                        rowHtml += `<td>${test.bugs_count || 0}</td>`;
                        break;
                }
            });

            rowHtml += `
                <td class="text-center">
                    <button class="btn btn-small btn-edit" onclick="editTest(${test.id})">编辑</button>
                    <button class="btn btn-small btn-delete" onclick="deleteTest(${test.id})">删除</button>
                </td>
            `;
            return `<tr data-id="${test.id}">${rowHtml}</tr>`;
        }).join('');

        applyCellTooltips('tests-table');
        // 注意：批量选择checkbox由 ui-features.js 的 MutationObserver 自动注入
    } else {
        tbody.innerHTML = `
            <tr>
                <td colspan="11" class="empty-state">
                    <div class="empty-icon">🧪</div>
                    <div class="empty-text">还没有测试记录</div>
                    <div class="empty-sub">创建测试记录以追踪游戏在各设备上的表现</div>
                    <div class="empty-action">
                        <button class="btn btn-primary" onclick="openModal('test-modal')">➕ 创建第一个测试</button>
                    </div>
                </td>
            </tr>
        `;
    }
}

// 加载缺陷列表
async function loadBugs() {
    try {
        const response = await authFetch(`${API_BASE}/bugs`);
        const result = await response.json();

        allBugsData = result.data || [];
        renderBugsTable(allBugsData);
    } catch (error) {
        console.error('加载缺陷失败:', error);
    }
}

// P0: 渲染缺陷表格（支持筛选后的子集 + 列拖拽排序）
function renderBugsTable(data) {
    const tbody = document.getElementById('bugs-table');

    // 更新表头列顺序
    if (typeof updateColumnHeaders === 'function') updateColumnHeaders('bugs-table');
    // 初始化拖拽排序
    if (typeof initHeaderDrag === 'function') initHeaderDrag('bugs-table');
    // 初始化点击排序
    if (typeof initTableSort === 'function') initTableSort('bugs-table');
    // ★ 列宽锁定+resize手柄（同步执行，避免tab切换时handle消失）
    if (typeof initColumnResize === 'function') requestAnimationFrame(() => initColumnResize());

    if (data && data.length > 0) {
        const colOrder = typeof getColumnOrder === 'function' ? getColumnOrder('bugs-table') :
            ['game_name', 'versions', 'device_name', 'impact_scope', 'discovery_time', 'owner', 'bug_status', 'priority', 'problem_type', 'description'];

        tbody.innerHTML = data.map((bug, index) => {
            // ★ 第一列：复选框（与thead的.batch-th对齐）
            let rowHtml = `<td class="batch-td"><input type="checkbox" class="row-checkbox" data-id="${bug.id}" data-resource="bugs" onchange="batchToggleRow(this)"></td>`;
            rowHtml += `<td class="text-center"><strong>${index + 1}</strong></td>`;

            colOrder.forEach(field => {
                if (typeof bugVisibleColumns !== 'undefined' && !bugVisibleColumns[field]) return;
                switch (field) {
                    case 'game_name':
                        if (bug.game_name) {
                            rowHtml += `<td><a class="link-cell" onclick="jumpToGameByName('${escapeHtml(bug.game_name).replace(/'/g, "\\'")}')" title="点击查看该游戏">${highlightSearch(bug.game_name, 'bugs-table')}</a></td>`;
                        } else {
                            rowHtml += `<td>-</td>`;
                        }
                        break;
                    case 'versions':
                        rowHtml += `<td>${highlightSearch(bug.versions || '-', 'bugs-table')}</td>`;
                        break;
                    case 'device_name':
                        if (bug.impact_scope === 'all') {
                            rowHtml += `<td><span class="scope-badge scope-all" title="该缺陷影响所有客户">全部客户</span></td>`;
                        } else if (bug.device_name) {
                            rowHtml += `<td><a class="link-cell" onclick="jumpToCustomerByName('${escapeHtml(bug.device_name).replace(/'/g, "\\'")}')" title="点击查看该客户">${highlightSearch(bug.device_name, 'bugs-table')}</a></td>`;
                        } else {
                            rowHtml += `<td>-</td>`;
                        }
                        break;
                    case 'impact_scope':
                        if (bug.impact_scope === 'all') {
                            rowHtml += `<td class="text-center"><span class="scope-badge scope-all">影响所有客户</span></td>`;
                        } else {
                            rowHtml += `<td class="text-center"><span class="scope-badge scope-single">仅该客户</span></td>`;
                        }
                        break;
                    case 'discovery_time':
                        rowHtml += `<td>${escapeHtml(bug.discovery_time || '-')}</td>`;
                        break;
                    case 'owner':
                        rowHtml += `<td>${highlightSearch(bug.owner || '-', 'bugs-table')}</td>`;
                        break;
                    case 'bug_status':
                        rowHtml += `<td class="text-center"><span class="status-badge status-${sanitizeCssClass(bug.bug_status)}">${getBugStatusText(bug.bug_status)}</span></td>`;
                        break;
                    case 'priority':
                        rowHtml += `<td class="text-center"><span class="priority-badge priority-${sanitizeCssClass(bug.priority)}">${getPriorityText(bug.priority)}</span></td>`;
                        break;
                    case 'problem_type':
                        rowHtml += `<td>${highlightSearch(bug.problem_type || '-', 'bugs-table')}</td>`;
                        break;
                    case 'description':
                        rowHtml += `<td class="text-left">${highlightSearch(bugPlain(bug.description) || '-', 'bugs-table')}</td>`;
                        break;
                }
            });

            rowHtml += `
                <td class="text-center">
                    <button class="btn btn-small btn-edit" onclick="editBug(${bug.id})">编辑</button>
                    <button class="btn btn-small btn-delete" onclick="deleteBug(${bug.id})">删除</button>
                </td>
            `;
            return `<tr data-id="${bug.id}">${rowHtml}</tr>`;
        }).join('');

        applyCellTooltips('bugs-table');
    } else {
        tbody.innerHTML = `
            <tr>
                <td colspan="11" class="empty-state">
                    <div class="empty-icon">🐛</div>
                    <div class="empty-text">暂无缺陷记录</div>
                    <div class="empty-sub">测试过程中发现的问题会记录在这里</div>
                    <div class="empty-action">
                        <button class="btn btn-primary" onclick="openBugModal()">➕ 报告一个缺陷</button>
                    </div>
                </td>
            </tr>
        `;
    }
}

// ========== P0/P1.7: 通用模块筛选 ==========
function filterModule(moduleName) {
    const searchEl = document.getElementById(`${moduleName}-search`);
    const statusEl = document.getElementById(`${moduleName}-status-filter`);
    const keyword = (searchEl ? searchEl.value : '').toLowerCase().trim();
    const statusVal = statusEl ? statusEl.value : '';

    // P0: 注册搜索关键词用于高亮渲染
    setSearchKeyword(`${moduleName}-table`, keyword);

    // 筛选配置：定义每个模块的搜索字段和状态字段
    const config = {
        members: {
            source: () => allMembersData,
            searchFields: ['name', 'role', 'duty', 'wechat_id'],
            statusField: 'status',
            render: renderMembersTable,
            filteredVar: 'filteredMembersData'
        },
        devices: {
            source: () => allDevicesData,
            searchFields: ['name', 'manufacturer', 'device_type', 'keeper'],
            statusField: 'status',
            render: renderDevicesTable,
            filteredVar: 'filteredDevicesData'
        },
        tests: {
            source: () => allTestsData,
            searchFields: ['name', 'game_name', 'device_name', 'tester_name'],
            statusField: 'status',
            render: renderTestsTable,
            filteredVar: 'filteredTestsData'
        },
        bugs: {
            source: () => allBugsData,
            searchFields: ['description', 'game_name', 'device_name', 'owner', 'problem_type', 'versions'],
            statusField: 'bug_status',
            render: renderBugsTable,
            filteredVar: 'filteredBugsData'
        }
    };

    const cfg = config[moduleName];
    if (!cfg) return;

    let data = cfg.source() || [];

    // 关键字筛选
    if (keyword) {
        data = data.filter(item =>
            cfg.searchFields.some(field => {
                const val = item[field];
                return val && String(val).toLowerCase().includes(keyword);
            })
        );
    }

    // 状态筛选
    if (statusVal) {
        data = data.filter(item => item[cfg.statusField] === statusVal);
    }

    // P1.7: 保存筛选后的数据到全局变量，供分页回调使用
    if (cfg.filteredVar) {
        window[cfg.filteredVar] = data;
    }

    cfg.render(data);

    // P1.5: 渲染筛选条件Chips标签
    renderModuleFilterChips(moduleName, {
        searchTerm: keyword,
        statusFilter: statusVal
    });
}

// 更新统计数据（直接查后端API，确保实时准确）
async function updateStats() {
    const setStatText = (id, text) => {
        const el = document.getElementById(id);
        if (el) el.textContent = text;
    };
    try {
        const response = await authFetch(`${API_BASE}/stats/dashboard`);
        const result = await response.json();
        if (result.success) {
            const d = result.data;
            setStatText('stat-members', d.members_total || 0);
            setStatText('stat-devices', d.devices_total || 0);
            setStatText('stat-games', d.games_total || 0);
            setStatText('stat-tests', d.tests_total || 0);
            setStatText('stat-bugs', d.bugs_total || 0);
        }
    } catch (e) {
        // 后端不可用时降级到内存数据
        setStatText('stat-members', (allMembersData || []).length);
        setStatText('stat-devices', (allDevicesData || []).length);
        setStatText('stat-games', (allGamesData || []).length);
        setStatText('stat-tests', (allTestsData || []).length);
        setStatText('stat-bugs', (allBugsData || []).length);
    }

    // 更新各模块底部统计
    updateGamesModuleStats();
    updateMembersModuleStats();
    updateDevicesModuleStats();
    updateTestsModuleStats();
    updateBugsModuleStats();
}

// ========== 各模块底部统计 ==========

function makeStatCard(label, num, highlight) {
    const cls = highlight ? ' highlight' : '';
    return `<div class="stat-card"><span class="stat-num${cls}">${num}</span><span class="stat-label">${label}</span></div>`;
}

// 游戏列表统计
function updateGamesModuleStats() {
    const container = document.getElementById('games-stats-items');
    if (!container) return;
    const data = allGamesData || [];
    const total = data.length;

    // 按平台统计
    const platformCounts = {};
    data.forEach(g => {
        const p = g.platform || '未知';
        platformCounts[p] = (platformCounts[p] || 0) + 1;
    });

    // 上线状态统计
    const onlineStatusMap = {};
    try { getFieldOptionsByKey('online_status').forEach(o => onlineStatusMap[o.value] = o.label); } catch(e) {}
    if (!onlineStatusMap['completed']) Object.assign(onlineStatusMap, {'completed':'已发布','developing':'开发中','undeveloped':'未开始','anticheat':'反外挂','not_applicable':'不适用'});

    const onlineCounts = {};
    data.forEach(g => {
        const s = g.online_status || 'undeveloped';
        const label = onlineStatusMap[s] || s;
        onlineCounts[label] = (onlineCounts[label] || 0) + 1;
    });

    // 品质统计
    const qualityCounts = { '推荐': 0, '一般': 0 };
    data.forEach(g => {
        if (g.quality === 'recommended') qualityCounts['推荐']++;
        else qualityCounts['一般']++;
    });

    let html = makeStatCard('游戏总数', total, true);

    // 平台统计（按数量降序，最多显示5个）
    const sortedPlatforms = Object.entries(platformCounts).sort((a, b) => b[1] - a[1]).slice(0, 5);
    sortedPlatforms.forEach(([name, count]) => {
        html += makeStatCard(name, count);
    });

    // 上线状态
    Object.entries(onlineCounts).forEach(([label, count]) => {
        if (count > 0) html += makeStatCard(label, count);
    });

    // 品质
    if (qualityCounts['推荐'] > 0) html += makeStatCard('推荐', qualityCounts['推荐']);

    container.innerHTML = html;
}

// 成员列表统计
function updateMembersModuleStats() {
    const container = document.getElementById('members-stats-items');
    if (!container) return;
    const data = allMembersData || [];
    const total = data.length;

    // 按角色统计
    const roleCounts = {};
    data.forEach(m => {
        const r = m.role || '未设定';
        roleCounts[r] = (roleCounts[r] || 0) + 1;
    });

    // 按状态统计
    const activeCnt = data.filter(m => m.status === 'active').length;
    const inactiveCnt = total - activeCnt;

    let html = makeStatCard('成员总数', total, true);
    html += makeStatCard('在职', activeCnt);
    if (inactiveCnt > 0) html += makeStatCard('离职', inactiveCnt);

    Object.entries(roleCounts).forEach(([role, count]) => {
        html += makeStatCard(role, count);
    });

    container.innerHTML = html;
}

// 设备列表统计
function updateDevicesModuleStats() {
    const container = document.getElementById('devices-stats-items');
    if (!container) return;
    const rows = document.querySelectorAll('#devices-table tr:not(.empty-state)');
    const total = rows.length;

    // 按厂商统计
    const mfrCounts = {};
    rows.forEach(row => {
        const cells = row.querySelectorAll('td');
        if (cells.length > 1) {
            const mfr = cells[1].textContent.trim() || '未知';
            mfrCounts[mfr] = (mfrCounts[mfr] || 0) + 1;
        }
    });

    let html = makeStatCard('设备总数', total, true);
    Object.entries(mfrCounts).forEach(([mfr, count]) => {
        if (mfr !== '-') html += makeStatCard(mfr, count);
    });

    container.innerHTML = html;
}

// 适配进展统计
function updateProgressModuleStats(deviceIndex) {
    const container = document.getElementById('progress-stats-items');
    if (!container) return;

    if (deviceIndex === undefined || deviceIndex === null || !progressData[deviceIndex]) {
        container.innerHTML = '';
        return;
    }

    const device = progressData[deviceIndex];
    const games = device.games || [];
    const total = games.length;

    // 上线状态统计
    const onlineStatusMap = {};
    try { getFieldOptionsByKey('online_status').forEach(o => onlineStatusMap[o.value] = o.label); } catch(e) {}
    if (!onlineStatusMap['completed']) Object.assign(onlineStatusMap, {'completed':'已发布','developing':'开发中','undeveloped':'未开始','anticheat':'反外挂','not_applicable':'不适用'});

    const statusCounts = {};
    games.forEach(g => {
        const s = g.onlineStatus || 'pending';
        const label = onlineStatusMap[s] || s;
        statusCounts[label] = (statusCounts[label] || 0) + 1;
    });

    // 品质统计
    const recommendedCnt = games.filter(g => g.quality === 'recommended').length;

    // 平均进度
    const avgProgress = total > 0 ? Math.round(games.reduce((sum, g) => sum + (g.adapterProgress || 0), 0) / total) : 0;

    let html = makeStatCard('游戏总数', total, true);
    Object.entries(statusCounts).forEach(([label, count]) => {
        if (count > 0) html += makeStatCard(label, count);
    });
    if (recommendedCnt > 0) html += makeStatCard('推荐', recommendedCnt);
    html += makeStatCard('平均进度', avgProgress + '%');

    container.innerHTML = html;
}

// 测试列表统计
function updateTestsModuleStats() {
    const container = document.getElementById('tests-stats-items');
    if (!container) return;
    const rows = document.querySelectorAll('#tests-table tr:not(.empty-state)');
    const total = rows.length;

    let html = makeStatCard('测试总数', total, true);
    container.innerHTML = html;
}

// 缺陷列表统计
function updateBugsModuleStats() {
    const container = document.getElementById('bugs-stats-items');
    if (!container) return;
    const rows = document.querySelectorAll('#bugs-table tr:not(.empty-state)');
    const total = rows.length;

    let html = makeStatCard('缺陷总数', total, true);
    container.innerHTML = html;
}

// 表单处理
function initForms() {
    // 成员表单
    document.getElementById('member-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!acquireSubmitLock('member-form')) return;
        if (!validateForm('member-form')) { releaseSubmitLock('member-form'); return; }
        const id = document.getElementById('member-id').value;
        const data = {
            name: document.getElementById('member-name').value,
            wechat_id: document.getElementById('member-wechat-id').value,
            role: document.getElementById('member-role').value,
            duty: document.getElementById('member-duty').value,
            status: document.getElementById('member-status').value
        };

        const url = id ? `${API_BASE}/members/${id}` : `${API_BASE}/members`;
        const method = id ? 'PUT' : 'POST';

        try {
            const response = await authFetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });

            if (response.ok) {
                closeModal('member-modal');
                showToast(id ? '成员已更新' : '成员已添加', 'success');
                loadMembers();
                resetForm('member-form');
            }
        } catch (error) {
            console.error('保存成员失败:', error);
            showToast('保存失败', 'danger');
        } finally {
            releaseSubmitLock('member-form');
        }
    });

    // 设备表单
    document.getElementById('device-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!acquireSubmitLock('device-form')) return;
        if (!validateForm('device-form')) { releaseSubmitLock('device-form'); return; }
        const id = document.getElementById('device-id').value;
        const data = {
            manufacturer: document.getElementById('device-manufacturer').value,
            device_type: document.getElementById('device-type').value,
            name: document.getElementById('device-name').value,
            requirements: document.getElementById('device-requirements').value,
            quantity: document.getElementById('device-quantity').value,
            keeper: document.getElementById('device-keeper').value,
            notes: document.getElementById('device-notes').value,
            status: document.getElementById('device-status').value,
            assigned_to: document.getElementById('device-assigned').value || null
        };

        const url = id ? `${API_BASE}/devices/${id}` : `${API_BASE}/devices`;
        const method = id ? 'PUT' : 'POST';

        try {
            const response = await authFetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });

            if (response.ok) {
                closeModal('device-modal');
                showToast(id ? '设备已更新' : '设备已添加', 'success');
                loadDevices();
                resetForm('device-form');
            }
        } catch (error) {
            console.error('保存设备失败:', error);
            showToast('保存失败', 'danger');
        } finally {
            releaseSubmitLock('device-form');
        }
    });

    // 游戏表单
    document.getElementById('game-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!acquireSubmitLock('game-form')) return;
        if (!validateForm('game-form')) { releaseSubmitLock('game-form'); return; }
        const id = document.getElementById('game-id').value;
        const data = {
            name: document.getElementById('game-name').value,
            english_name: document.getElementById('game-english-name').value,
            platform: document.getElementById('game-platform').value,
            game_id: document.getElementById('game-id-input').value,
            game_type: document.getElementById('game-type').value,
            description: document.getElementById('game-description').value,
            developer: document.getElementById('game-developer').value,
            operator: document.getElementById('game-operator').value,
            release_date: document.getElementById('game-release-date').value,
            config_path: document.getElementById('game-config-path').value,
            version: document.getElementById('game-version').value,
            package_size: document.getElementById('game-package-size').value,
            adaptation_notes: document.getElementById('game-adaptation-notes').value,
            owner_id: document.getElementById('game-owner').value,
            online_status: document.getElementById('game-online-status').value,
            quality: document.getElementById('game-quality').value,
            game_account: document.getElementById('game-account').value,
            storage_location: document.getElementById('game-storage-location').value,
            game_engine: document.getElementById('game-engine').value
        };

        const url = id ? `${API_BASE}/games/${id}` : `${API_BASE}/games`;
        const method = id ? 'PUT' : 'POST';

        try {
            const response = await authFetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });

            if (response.ok) {
                closeModal('game-modal');
                showToast(id ? '游戏已更新' : '游戏已添加', 'success');
                await loadGames(); // 重新加载所有数据并重新筛选
                resetForm('game-form');
            }
        } catch (error) {
            console.error('保存游戏失败:', error);
            showToast('保存失败', 'danger');
        } finally {
            releaseSubmitLock('game-form');
        }
    });

    // 测试表单
    document.getElementById('test-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!acquireSubmitLock('test-form')) return;
        if (!validateForm('test-form')) { releaseSubmitLock('test-form'); return; }
        const id = document.getElementById('test-id').value;
        const data = {
            name: document.getElementById('test-name').value,
            game_id: document.getElementById('test-game').value,
            device_id: document.getElementById('test-device').value,
            tester_id: document.getElementById('test-tester').value,
            test_date: document.getElementById('test-date').value,
            status: document.getElementById('test-status').value,
            priority: document.getElementById('test-priority').value,
            result: document.getElementById('test-result').value,
            bugs_count: document.getElementById('test-bugs').value,
            description: document.getElementById('test-description').value
        };

        const url = id ? `${API_BASE}/tests/${id}` : `${API_BASE}/tests`;
        const method = id ? 'PUT' : 'POST';

        try {
            const response = await authFetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });

            if (response.ok) {
                closeModal('test-modal');
                showToast(id ? '测试已更新' : '测试已添加', 'success');
                loadTests();
                resetForm('test-form');
            }
        } catch (error) {
            console.error('保存测试失败:', error);
            showToast('保存失败', 'danger');
        } finally {
            releaseSubmitLock('test-form');
        }
    });

    // 缺陷表单
    document.getElementById('bug-form').addEventListener('submit', async (e) => {
        e.preventDefault();
        if (!acquireSubmitLock('bug-form')) return;
        // 富文本值回写隐藏 textarea，供必填校验（校验看的是纯文本非空）
        var _bd = document.getElementById('bug-description');
        if (_bd) _bd.value = bugPlain(getBugDescValue());
        if (!validateForm('bug-form')) { releaseSubmitLock('bug-form'); return; }
        const id = document.getElementById('bug-id').value;
        const data = {
            versions: document.getElementById('bug-versions').value,
            game_name: document.getElementById('bug-game-name').value,
            impact_scope: (document.getElementById('bug-impact-scope') || {}).value || 'single',
            device_name: document.getElementById('bug-device-name').value,
            discovery_time: document.getElementById('bug-discovery-time').value,
            owner: document.getElementById('bug-owner').value,
            bug_status: document.getElementById('bug-status').value,
            priority: document.getElementById('bug-priority').value,
            problem_type: document.getElementById('bug-problem-type').value,
            description: getBugDescValue(),
            steps: getBugStepsValue(),
            planned_fix_time: document.getElementById('bug-planned-fix-time').value,
            actual_fix_time: document.getElementById('bug-actual-fix-time').value
        };

        const url = id ? `${API_BASE}/bugs/${id}` : `${API_BASE}/bugs`;
        const method = id ? 'PUT' : 'POST';

        try {
            const response = await authFetch(url, {
                method,
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify(data)
            });

            if (response.ok) {
                closeModal('bug-modal');
                showToast(id ? '缺陷已更新' : '缺陷已添加', 'success');
                loadBugs();
                resetForm('bug-form');
            }
        } catch (error) {
            console.error('保存缺陷失败:', error);
            showToast('保存失败', 'danger');
        } finally {
            releaseSubmitLock('bug-form');
        }
    });

    // P0: 初始化表单实时校验
    initFormValidations();
}

// 模态框操作
let _previousFocus = null; // P1.8: 记录弹窗打开前的焦点元素

function openModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) {
        // P1.8: 保存当前焦点元素
        _previousFocus = document.activeElement;
        
        modal.style.display = 'block';
        
        // P1.8: 弹窗打开后将焦点移动到弹窗内的第一个可交互元素
        setTimeout(() => {
            const focusable = modal.querySelector('input:not([disabled]), textarea:not([disabled]), select:not([disabled]), button:not([disabled]), [tabindex]:not([tabindex="-1"])');
            if (focusable) {
                focusable.focus();
            } else {
                // 如果没有可交互元素，聚焦到弹窗本身
                modal.focus();
            }
        }, 50);
    }
}

function closeModal(modalId) {
    const modal = document.getElementById(modalId);
    if (modal) modal.style.display = 'none';
    // 富文本编辑器随弹窗关闭销毁，防内存泄漏
    if (modalId === 'bug-modal' && typeof destroyBugEditors === 'function') destroyBugEditors();
    if (modalId === 'test-case-modal' && typeof destroyTcStepsEditor === 'function') destroyTcStepsEditor();
    resetForm(modalId.replace('-modal', '-form'));
    
    // P1.8: 弹窗关闭后恢复焦点到之前保存的元素
    if (_previousFocus && _previousFocus.focus) {
        setTimeout(() => {
            _previousFocus.focus();
            _previousFocus = null;
        }, 50);
    }
}

// 点击模态框外部关闭 - 已禁用自动关闭功能
// 用户必须点击关闭按钮或取消按钮来关闭模态框，防止误触
// 如果需要恢复点击背景关闭功能，取消下面的注释
/*
window.onclick = function(event) {
    if (event.target.classList.contains('modal')) {
        const modalId = event.target.id;
        if (modalId) {
            closeModal(modalId);
        } else {
            event.target.style.display = 'none';
        }
    }
}
*/

// 重置表单
function resetForm(formId) {
    const form = document.getElementById(formId);
    if (form) form.reset();
    const idField = document.getElementById(formId.replace('-form', '-id'));
    if (idField) {
        idField.value = '';
    }
}

// ========== 成员列表 - 双击行内编辑 ==========
/**
 * 双击成员单元格进入编辑模式
 * @param {HTMLElement} td - 被双击的<td>元素
 * @param {number} memberId - 成员ID
 * @param {string} field - 字段名 (name/wechat_id/role/duty/status)
 * @param {string} inputType - 输入类型 (text/select/textarea)
 */
function startMemberInlineEdit(td, memberId, field, inputType) {
    // 只读模式（非管理员）禁止行内编辑
    if (td.closest('.lib-readonly')) return;
    // 防止重复激活
    if (td.querySelector('input, textarea, select')) return;

    const currentValue = td.textContent.trim();
    const displayValue = currentValue === '-' ? '' : currentValue;
    // ★ 保留原 innerHTML，作为不可见占位符撑住td尺寸（消除编辑抖动）
    const originalHtml = td.innerHTML;

    td.classList.add('editing');

    // ★ 关键修复：不再设置 td.style.width/maxWidth（避免触发列宽重排）
    // 改为 position:relative + 不可见占位符 + absolute 浮层编辑框
    const rect = td.getBoundingClientRect();
    const originalWidth = rect.width;
    const originalHeight = rect.height;
    td.style.position = 'relative';

    // 角色：下拉选择（从字段选项获取）
    if (field === 'role') {
        const select = document.createElement('select');
        select.className = 'inline-edit-select';
        const emptyOpt = document.createElement('option');
        emptyOpt.value = '';
        emptyOpt.textContent = '-- 请选择角色 --';
        select.appendChild(emptyOpt);

        // 优先从 fieldOptions 获取，兜底写死
        const roleOptions = getFieldOptionsByKey('member_role').length > 0 ? getFieldOptionsByKey('member_role') : [
            {value:'项目经理',label:'项目经理'},{value:'开发工程师',label:'开发工程师'},
            {value:'测试工程师',label:'测试工程师'},{value:'适配工程师',label:'适配工程师'},
            {value:'UI设计师',label:'UI设计师'}
        ];
        roleOptions.forEach(opt => {
            const o = document.createElement('option');
            o.value = opt.value;
            o.textContent = opt.label;
            if (opt.value === displayValue || opt.label === displayValue) o.selected = true;
            select.appendChild(o);
        });

        td.innerHTML = '';
        td.appendChild(select);
        select.focus();
        try { select.showPicker(); } catch(e) { select.click(); }
        select.addEventListener('change', () => saveMemberInlineEdit(td, memberId, field, select.value));
        select.addEventListener('blur', () => {
            setTimeout(() => {
                if (td.querySelector('select')) cancelMemberInlineEdit(td, memberId, field, currentValue);
            }, 150);
        });
        select.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') cancelMemberInlineEdit(td, memberId, field, currentValue);
        });
    }
    // 状态：下拉选择
    else if (field === 'status') {
        const select = document.createElement('select');
        select.className = 'inline-edit-select';
        const statusOptions = getFieldOptionsByKey('member_status').length > 0 ? getFieldOptionsByKey('member_status') : [
            {value:'active',label:'活跃'},{value:'inactive',label:'非活跃'}
        ];
        statusOptions.forEach(opt => {
            const o = document.createElement('option');
            o.value = opt.value;
            o.textContent = opt.label;
            // 找到当前成员的实际status值
            const member = (allMembersData || []).find(m => m.id === memberId);
            if (member && member.status === opt.value) o.selected = true;
            select.appendChild(o);
        });

        td.innerHTML = '';
        td.appendChild(select);
        select.focus();
        try { select.showPicker(); } catch(e) { select.click(); }
        select.addEventListener('change', () => saveMemberInlineEdit(td, memberId, field, select.value));
        select.addEventListener('blur', () => {
            setTimeout(() => {
                if (td.querySelector('select')) cancelMemberInlineEdit(td, memberId, field, currentValue);
            }, 150);
        });
        select.addEventListener('keydown', (e) => {
            if (e.key === 'Escape') cancelMemberInlineEdit(td, memberId, field, currentValue);
        });
    }
    // 职责：textarea（多行文本）
    else if (field === 'duty') {
        td.innerHTML = `<textarea class="inline-edit-input" style="min-height:60px;resize:vertical;">${escapeHtml(displayValue)}</textarea>`;
        const textarea = td.querySelector('textarea');
        textarea.focus();
        textarea.setSelectionRange(textarea.value.length, textarea.value.length);
        textarea.addEventListener('blur', () => saveMemberInlineEdit(td, memberId, field, textarea.value));
        textarea.addEventListener('keydown', (e) => {
            if (e.key === 'Enter' && e.ctrlKey) { e.preventDefault(); textarea.blur(); }
            if (e.key === 'Escape') cancelMemberInlineEdit(td, memberId, field, currentValue);
        });
    }
    // 其他字段：通用 input
    else {
        td.innerHTML = `<input type="text" class="inline-edit-input" value="${escapeHtml(displayValue)}">`;
        const input = td.querySelector('input');
        input.focus();
        input.setSelectionRange(input.value.length, input.value.length);
        input.addEventListener('blur', () => saveMemberInlineEdit(td, memberId, field, input.value));
        input.addEventListener('keydown', (e) => {
            if (e.key === 'Enter') { e.preventDefault(); input.blur(); }
            if (e.key === 'Escape') cancelMemberInlineEdit(td, memberId, field, currentValue);
        });
    }
}

/**
 * 保存成员行内编辑
 */
async function saveMemberInlineEdit(td, memberId, field, newValue) {
    td.classList.remove('editing');
    const trimmed = newValue.trim();

    // 构造PATCH请求体
    const body = {};
    body[field] = trimmed;

    try {
        const response = await authFetch(`${API_BASE}/members/${memberId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify(body)
        });

        if (response.ok) {
            // 更新本地数据
            const member = (allMembersData || []).find(m => m.id === memberId);
            if (member) member[field] = trimmed;

            // 恢复单元格显示
            if (field === 'status') {
                td.innerHTML = `<span class="status-badge status-${sanitizeCssClass(trimmed)}">${getStatusText(trimmed)}</span>`;
            } else {
                td.textContent = trimmed || '-';
            }

            // ★ 清除 td 的 position（不再有内联width/maxWidth/height了）
            td.style.position = '';

            showToast('已保存', 'success');
        } else {
            // 保存失败，恢复原值
            cancelMemberInlineEditRestore(td, memberId, field);
            showToast('保存失败', 'danger');
        }
    } catch (error) {
        cancelMemberInlineEditRestore(td, memberId, field);
        showToast('保存失败', 'danger');
    }
}

/**
 * 取消成员行内编辑（ESC或blur时未change）
 */
function cancelMemberInlineEdit(td, memberId, field, originalValue) {
    td.classList.remove('editing');
    if (field === 'status') {
        const member = (allMembersData || []).find(m => m.id === memberId);
        const statusVal = member ? member.status : 'active';
        td.innerHTML = `<span class="status-badge status-${sanitizeCssClass(statusVal)}">${getStatusText(statusVal)}</span>`;
    } else {
        td.textContent = originalValue || '-';
    }
    td.style.position = '';
}

/**
 * 保存失败时恢复（从本地数据恢复）
 */
function cancelMemberInlineEditRestore(td, memberId, field) {
    const member = (allMembersData || []).find(m => m.id === memberId);
    if (field === 'status') {
        const statusVal = member ? member.status : 'active';
        td.innerHTML = `<span class="status-badge status-${sanitizeCssClass(statusVal)}">${getStatusText(statusVal)}</span>`;
    } else {
        td.textContent = member ? (member[field] || '-') : '-';
    }
    td.style.position = '';
}

// 编辑成员
async function editMember(id) {
    try {
        const response = await authFetch(`${API_BASE}/members`);
        const result = await response.json();
        const member = result.data.find(m => m.id === id);

        if (member) {
            document.getElementById('member-id').value = member.id;
            document.getElementById('member-name').value = member.name;
            document.getElementById('member-wechat-id').value = member.wechat_id || '';
            document.getElementById('member-role').value = member.role || '';
            document.getElementById('member-duty').value = member.duty || '';
            document.getElementById('member-status').value = member.status;
            openModal('member-modal');
        }
    } catch (error) {
        console.error('加载成员失败:', error);
    }
}

// 删除成员
async function deleteMember(id) {
    showConfirm('确定要删除该成员吗？', async () => {
        try {
            const response = await authFetch(`${API_BASE}/members/${id}`, {
                method: 'DELETE'
            });
            if (response.ok) {
                showToast('成员已删除', 'success');
                loadMembers();
            }
        } catch (error) {
            console.error('删除成员失败:', error);
            showToast('删除失败', 'danger');
        }
    });
}

// 编辑设备
// 用「项目成员库」成员填充设备保管者下拉
function populateDeviceKeeperSelect(selectedName) {
    const sel = document.getElementById('device-keeper');
    if (!sel) return;
    sel.innerHTML = '<option value="">-- 选择保管者 --</option>';
    (window.allMembersData || []).forEach(m => {
        const opt = document.createElement('option');
        opt.value = m.name;
        opt.textContent = m.name;
        if (m.name === selectedName) opt.selected = true;
        sel.appendChild(opt);
    });
}

// 打开「添加设备」弹窗（重置表单 + 填充保管者下拉）
function openDeviceModal() {
    const form = document.getElementById('device-form');
    if (form) form.reset();
    const idEl = document.getElementById('device-id');
    if (idEl) idEl.value = '';
    populateDeviceKeeperSelect('');
    openModal('device-modal');
}

async function editDevice(id) {
    try {
        const response = await authFetch(`${API_BASE}/devices`);
        const result = await response.json();
        const device = result.data.find(d => d.id === id);

        if (device) {
            document.getElementById('device-id').value = device.id;
            document.getElementById('device-manufacturer').value = device.manufacturer || '';
            document.getElementById('device-type').value = device.device_type || '';
            document.getElementById('device-name').value = device.name;
            document.getElementById('device-requirements').value = device.requirements || '';
            document.getElementById('device-quantity').value = device.quantity || 1;
            populateDeviceKeeperSelect(device.keeper || '');
            document.getElementById('device-keeper').value = device.keeper || '';
            document.getElementById('device-notes').value = device.notes || '';
            document.getElementById('device-status').value = device.status;
            document.getElementById('device-assigned').value = device.assigned_to || '';
            openModal('device-modal');
        }
    } catch (error) {
        console.error('加载设备失败:', error);
    }
}

// 删除设备
async function deleteDevice(id) {
    showConfirm('确定要删除该设备吗？', async () => {
        try {
            const response = await authFetch(`${API_BASE}/devices/${id}`, {
                method: 'DELETE'
            });
            if (response.ok) {
                showToast('设备已删除', 'success');
                loadDevices();
            }
        } catch (error) {
            console.error('删除设备失败:', error);
            showToast('删除失败', 'danger');
        }
    });
}

// 编辑游戏
async function editGame(id) {
    try {
        const response = await authFetch(`${API_BASE}/games`);
        const result = await response.json();
        const game = result.data.find(g => g.id === id);

        if (game) {
            document.getElementById('game-id').value = game.id;
            document.getElementById('game-name').value = game.name;
            document.getElementById('game-english-name').value = game.english_name || '';
            document.getElementById('game-platform').value = game.platform || '';
            document.getElementById('game-id-input').value = game.game_id || '';
            document.getElementById('game-type').value = game.game_type || '';
            document.getElementById('game-description').value = game.description || '';
            document.getElementById('game-developer').value = game.developer || '';
            document.getElementById('game-operator').value = game.operator || '';
            document.getElementById('game-release-date').value = game.release_date || '';
            document.getElementById('game-config-path').value = game.config_path || '';
            document.getElementById('game-version').value = game.version || '';
            document.getElementById('game-package-size').value = game.package_size || '';
            document.getElementById('game-adaptation-notes').value = game.adaptation_notes || '';
            document.getElementById('game-owner').value = game.owner_id || '';
            document.getElementById('game-online-status').value = game.online_status || 'undeveloped';
            document.getElementById('game-quality').value = game.quality || 'normal';
            document.getElementById('game-account').value = game.game_account || '';
            document.getElementById('game-storage-location').value = game.storage_location || '硬盘1号';
            document.getElementById('game-engine').value = game.game_engine || '';
            openModal('game-modal');
        }
    } catch (error) {
        console.error('加载游戏失败:', error);
    }
}

// 删除游戏
async function deleteGame(id) {
    showConfirm('确定要删除该游戏吗？', async () => {
        try {
            const response = await authFetch(`${API_BASE}/games/${id}`, {
                method: 'DELETE'
            });
            if (response.ok) {
                showToast('游戏已删除', 'success');
                await loadGames();
            }
        } catch (error) {
            console.error('删除游戏失败:', error);
            showToast('删除失败', 'danger');
        }
    });
}

// 编辑测试
async function editTest(id) {
    try {
        const response = await authFetch(`${API_BASE}/tests`);
        const result = await response.json();
        const test = result.data.find(t => t.id === id);

        if (test) {
            document.getElementById('test-id').value = test.id;
            document.getElementById('test-name').value = test.name;
            document.getElementById('test-game').value = test.game_id;
            document.getElementById('test-device').value = test.device_id;
            document.getElementById('test-tester').value = test.tester_id;
            document.getElementById('test-date').value = test.test_date || '';
            document.getElementById('test-status').value = test.status;
            document.getElementById('test-priority').value = test.priority;
            document.getElementById('test-result').value = test.result || '';
            document.getElementById('test-bugs').value = test.bugs_count || 0;
            document.getElementById('test-description').value = test.description || '';
            openModal('test-modal');
        }
    } catch (error) {
        console.error('加载测试失败:', error);
    }
}

// 删除测试
async function deleteTest(id) {
    showConfirm('确定要删除该测试吗？', async () => {
        try {
            const response = await authFetch(`${API_BASE}/tests/${id}`, {
                method: 'DELETE'
            });
            if (response.ok) {
                showToast('测试已删除', 'success');
                loadTests();
            }
        } catch (error) {
            console.error('删除测试失败:', error);
            showToast('删除失败', 'danger');
        }
    });
}

// P0-1/P1: 从缺陷点击「关联游戏」→跳转游戏列表并【精确定位】只显示该游戏一条
// 游戏列表筛选入口是 filterGames()(用 search-input 搜索框 + filteredGamesData 分页渲染)。
// 精确定位 = name 完全相等过滤(只显示该游戏)，同时把游戏名填进搜索框让用户可见可清除。
function jumpToGameByName(gameName) {
    if (!gameName) return;
    const target = String(gameName).trim();
    if (typeof switchTab === 'function') switchTab('games');
    setTimeout(function () {
        if (typeof allGamesData === 'undefined' || !Array.isArray(allGamesData)) return;
        const exact = target.toLowerCase();
        // 优先精确匹配 name；匹配不到时退回包含匹配，保证总能定位
        let matched = allGamesData.filter(g => (g.name || '').toLowerCase().trim() === exact);
        if (matched.length === 0) {
            matched = allGamesData.filter(g => (g.name || '').toLowerCase().includes(exact));
        }
        // 把游戏名填进搜索框：用户可见，且手动清空即可恢复全部列表(走 filterGames)
        const searchInput = document.getElementById('search-input');
        if (searchInput) searchInput.value = target;
        // 清空其他筛选，避免精确结果被平台/类型/状态过滤掉
        ['platform-filter', 'type-filter', 'status-filter'].forEach(id => {
            const el = document.getElementById(id);
            if (el) el.value = '';
        });
        filteredGamesData = matched;
        if (typeof currentPage !== 'undefined') currentPage = 1;  // 回到第1页避免落在空页
        if (typeof setSearchKeyword === 'function') setSearchKeyword('games-table', target);  // 高亮游戏名
        if (typeof renderGamesPage === 'function') renderGamesPage();
        if (typeof showToast === 'function') {
            showToast(matched.length === 1
                ? `已精确定位到游戏「${target}」，清空搜索框可恢复全部`
                : `已定位到「${target}」相关游戏 ${matched.length} 条`, 'info');
        }
    }, 120);
}

// P0-1: 从缺陷点击「客户名称」→跳转客户列表并按名称筛选高亮
// 软关联兜底：传入值若是历史"设备名"，自动换算成对应客户名(manufacturer)
function jumpToCustomerByName(name) {
    if (!name) return;
    let customer = name;
    if (typeof allDevicesData !== 'undefined' && Array.isArray(allDevicesData)) {
        const isManufacturer = allDevicesData.some(d => (d.manufacturer || '').trim() === name.trim());
        if (!isManufacturer) {
            const byDeviceName = allDevicesData.find(d => (d.name || '').trim() === name.trim());
            if (byDeviceName && byDeviceName.manufacturer) customer = byDeviceName.manufacturer;
        }
    }
    if (typeof switchTab === 'function') switchTab('devices');
    setTimeout(function () {
        const search = document.getElementById('devices-search');
        if (search) {
            search.value = customer;
            if (typeof filterModule === 'function') filterModule('devices');
        }
        if (typeof showToast === 'function') showToast(`已定位到客户「${customer}」`, 'info');
    }, 120);
}

// P0-1: 打开「添加缺陷」弹窗（先填充下拉再打开）
async function openBugModal() {
    if (typeof resetForm === 'function') resetForm('bug-form');
    document.getElementById('bug-id').value = '';
    openModal('bug-modal');
    await populateBugModalSelects();
    const scopeSel = document.getElementById('bug-impact-scope');
    if (scopeSel) scopeSel.value = 'single';
    onBugScopeChange();
    mountBugEditors('', '');
}

// P1-2: 影响范围切换 —— 选「影响所有客户」时禁用并清空客户选择
function onBugScopeChange() {
    const scopeSel = document.getElementById('bug-impact-scope');
    const devSel = document.getElementById('bug-device-name');
    const devGroup = document.getElementById('bug-device-group');
    if (!scopeSel || !devSel) return;
    if (scopeSel.value === 'all') {
        devSel.value = '';
        devSel.disabled = true;
        if (devGroup) devGroup.style.opacity = '0.5';
    } else {
        devSel.disabled = false;
        if (devGroup) devGroup.style.opacity = '';
    }
}

// P0-1: 填充缺陷弹窗的「游戏名称」「客户名称」下拉
// 游戏名 value=游戏名文本(重名用平台后缀在label区分); 客户名 value=manufacturer(客户名)
// 修复: 用户未先访问游戏/客户列表时, allGamesData/allDevicesData 为空 -> 下拉只有「未关联」。
//       这里按需直接拉接口兜底, 不依赖全局数组是否已预热。
async function populateBugModalSelects() {
    // 兜底: 全局数组为空时直接拉取
    try {
        if (typeof allGamesData === 'undefined' || !Array.isArray(allGamesData) || allGamesData.length === 0) {
            const gr = await authFetch(`${API_BASE}/games`);
            const gj = await gr.json();
            allGamesData = gj.data || [];
        }
    } catch (e) { console.error('缺陷弹窗加载游戏数据失败:', e); }
    try {
        if (typeof allDevicesData === 'undefined' || !Array.isArray(allDevicesData) || allDevicesData.length === 0) {
            const dr = await authFetch(`${API_BASE}/devices`);
            const dj = await dr.json();
            allDevicesData = dj.data || [];
        }
    } catch (e) { console.error('缺陷弹窗加载客户数据失败:', e); }

    const gameSel = document.getElementById('bug-game-name');
    const devSel = document.getElementById('bug-device-name');
    if (gameSel && typeof allGamesData !== 'undefined' && Array.isArray(allGamesData)) {
        // 统计重名游戏，重名才加平台后缀
        const nameCount = {};
        allGamesData.forEach(g => { const n = g.name || ''; nameCount[n] = (nameCount[n] || 0) + 1; });
        let html = '<option value="">未关联</option>';
        allGamesData.slice().sort((a, b) => (a.name || '').localeCompare(b.name || '', 'zh')).forEach(g => {
            const n = g.name || '';
            if (!n) return;
            const label = (nameCount[n] > 1 && g.platform) ? `${n}（${g.platform}）` : n;
            html += `<option value="${escapeHtml(n)}">${escapeHtml(label)}</option>`;
        });
        gameSel.innerHTML = html;
    }
    if (devSel && typeof allDevicesData !== 'undefined' && Array.isArray(allDevicesData)) {
        // 按客户名(manufacturer)去重
        const seen = new Set();
        const customers = [];
        allDevicesData.forEach(d => {
            const m = (d.manufacturer || '').trim();
            if (m && !seen.has(m)) { seen.add(m); customers.push(m); }
        });
        customers.sort((a, b) => a.localeCompare(b, 'zh'));
        let html = '<option value="">未关联</option>';
        customers.forEach(m => { html += `<option value="${escapeHtml(m)}">${escapeHtml(m)}</option>`; });
        devSel.innerHTML = html;
    }
}

// 编辑缺陷
async function editBug(id) {
    try {
        const response = await authFetch(`${API_BASE}/bugs`);
        const result = await response.json();
        const bug = result.data.find(b => b.id === id);

        if (bug) {
            await populateBugModalSelects();
            document.getElementById('bug-id').value = bug.id;
            document.getElementById('bug-versions').value = bug.versions || '';
            document.getElementById('bug-game-name').value = bug.game_name || '';
            const scopeSel = document.getElementById('bug-impact-scope');
            if (scopeSel) scopeSel.value = (bug.impact_scope === 'all') ? 'all' : 'single';
            document.getElementById('bug-device-name').value = bug.device_name || '';
            onBugScopeChange();
            document.getElementById('bug-discovery-time').value = bug.discovery_time || '';
            document.getElementById('bug-owner').value = bug.owner || '';
            document.getElementById('bug-status').value = bug.bug_status;
            document.getElementById('bug-priority').value = bug.priority;
            document.getElementById('bug-problem-type').value = bug.problem_type || '';
            document.getElementById('bug-planned-fix-time').value = bug.planned_fix_time || '';
            document.getElementById('bug-actual-fix-time').value = bug.actual_fix_time || '';
            openModal('bug-modal');
            mountBugEditors(bug.description || '', bug.steps || '');
        }
    } catch (error) {
        console.error('加载缺陷失败:', error);
    }
}

// 删除缺陷
async function deleteBug(id) {
    showConfirm('确定要删除该缺陷吗？', async () => {
        try {
            const response = await authFetch(`${API_BASE}/bugs/${id}`, {
                method: 'DELETE'
            });
            if (response.ok) {
                showToast('缺陷已删除', 'success');
                loadBugs();
            }
        } catch (error) {
            console.error('删除缺陷失败:', error);
            showToast('删除失败', 'danger');
        }
    });
}

// 更新表头显示/隐藏
function updateColumnHeaders(tableId) {
    const table = document.getElementById(tableId);
    if (!table) return;

    const thead = table.previousElementSibling;
    if (!thead) return;
    const headerRow = thead.querySelector('tr');
    if (!headerRow) return;

    const config = _columnConfigs[tableId];
    if (!config) return;

    // 获取所有表头（排除固定列：序号、checkbox、操作）
    const allHeaders = Array.from(headerRow.querySelectorAll('th'));
    const fixedHeaders = allHeaders.filter(th => !th.dataset.field);
    const draggableHeaders = allHeaders.filter(th => th.dataset.field);

    // 按columnOrder排序可拖拽列
    const sortedHeaders = [];
    config.order.forEach(field => {
        const header = draggableHeaders.find(th => th.dataset.field === field);
        if (header) sortedHeaders.push(header);
    });

    // 清空表头行
    headerRow.innerHTML = '';

    // 重新按顺序添加：固定列前 -> 排序后的可拖拽列 -> 固定列后
    fixedHeaders.forEach((header, index) => {
        if (index < fixedHeaders.length / 2) {
            headerRow.appendChild(header);
        }
    });

    sortedHeaders.forEach(header => {
        headerRow.appendChild(header);
    });

    fixedHeaders.forEach((header, index) => {
        if (index >= fixedHeaders.length / 2) {
            headerRow.appendChild(header);
        }
    });

    // 同步表头可见性（根据各表的 visibleColumns 隐藏对应 th）
    // 注意：visibleColumns/deviceVisibleColumns 在 core.js 中用 let 声明，不挂 window，需直接访问
    const visibilityMap = {
        'games-table': () => typeof visibleColumns !== 'undefined' ? visibleColumns : null,
        'devices-table': () => typeof deviceVisibleColumns !== 'undefined' ? deviceVisibleColumns : null,
        'members-table': () => typeof memberVisibleColumns !== 'undefined' ? memberVisibleColumns : null,
        'tests-table': () => typeof testVisibleColumns !== 'undefined' ? testVisibleColumns : null,
        'bugs-table': () => typeof bugVisibleColumns !== 'undefined' ? bugVisibleColumns : null,
        'plan-list-table': () => typeof planListVisibleColumns !== 'undefined' ? planListVisibleColumns : null,
        'report-games-table': () => typeof reportVisibleColumns !== 'undefined' ? reportVisibleColumns : null
    };
    const getVisibility = visibilityMap[tableId];
    if (typeof getVisibility === 'function') {
        const visConfig = getVisibility();
        if (visConfig) {
            sortedHeaders.forEach(th => {
                const field = th.dataset.field;
                if (field && field in visConfig) {
                    th.style.display = visConfig[field] ? '' : 'none';
                }
            });
        }
    }
}

// 切换字段显示设置面板
function toggleColumnSettings() {
    const panel = document.getElementById('column-settings');
    if (panel.style.display === 'none' || !panel.style.display) {
        // 打开前保存当前状态，用于取消时恢复
        panel._snapshot = JSON.parse(JSON.stringify(visibleColumns));
        panel.style.display = 'block';
    } else {
        panel.style.display = 'none';
    }
}

// 直接收起面板（不保存、不恢复）
function closeColumnSettings() {
    const panel = document.getElementById('column-settings');
    panel.style.display = 'none';
}

// 取消修改：恢复打开前的状态并关闭
function cancelColumnSettings() {
    const panel = document.getElementById('column-settings');
    // 恢复快照状态
    if (panel._snapshot) {
        Object.assign(visibleColumns, panel._snapshot);
        // 恢复复选框
        const checkboxes = document.querySelectorAll('.column-settings-panel input[type="checkbox"]');
        checkboxes.forEach(checkbox => {
            checkbox.checked = visibleColumns[checkbox.value] || false;
        });
    }
    panel.style.display = 'none';
}

// 全选所有列
function selectAllColumns() {
    const checkboxes = document.querySelectorAll('.column-settings-panel input[type="checkbox"]');
    checkboxes.forEach(checkbox => {
        checkbox.checked = true;
    });
}

// 取消全选所有列
function deselectAllColumns() {
    const checkboxes = document.querySelectorAll('.column-settings-panel input[type="checkbox"]');
    checkboxes.forEach(checkbox => {
        checkbox.checked = false;
    });
}

// 应用列显示设置
function applyColumnSettings() {
    const checkboxes = document.querySelectorAll('.column-settings-panel input[type="checkbox"]');

    checkboxes.forEach(checkbox => {
        const field = checkbox.value;
        visibleColumns[field] = checkbox.checked;
    });

    // 重新渲染游戏列表
    renderGamesPage();

    // 隐藏设置面板
    toggleColumnSettings();

    // 可选:保存到localStorage
    try {
        localStorage.setItem('visibleColumns', JSON.stringify(visibleColumns));
    } catch (e) {
        console.warn('保存列设置到 localStorage 失败:', e);
    }
}

// 从localStorage加载列显示设置
function loadColumnSettings() {
    const savedSettings = localStorage.getItem('visibleColumns');
    if (savedSettings) {
        try {
            const saved = JSON.parse(savedSettings);

            // 合并保存的设置到默认设置中，新增字段默认显示
            // 这样旧的localStorage中没有的新字段会保持默认值true
            for (const key in saved) {
                if (key in visibleColumns) {
                    visibleColumns[key] = saved[key];
                }
            }

            // 更新设置面板中的复选框状态
            const checkboxes = document.querySelectorAll('.column-settings-panel input[type="checkbox"]');
            checkboxes.forEach(checkbox => {
                const field = checkbox.value;
                checkbox.checked = visibleColumns[field] || false;
            });
        } catch (error) {
            console.error('加载列显示设置失败:', error);
        }
    }
}

// ==================== 设备列显示设置（对标游戏列表）====================

/** 切换设备字段设置面板 */
function toggleDeviceColumnSettings() {
    var panel = document.getElementById('device-column-settings');
    if (!panel) return;
    if (panel.style.display === 'none' || panel.style.display === '') {
        panel.style.display = 'block';
        panel._snapshot = JSON.stringify(window.deviceVisibleColumns || {});
    } else {
        panel.style.display = 'none';
    }
}

/** 关闭设备字段设置面板 */
function closeDeviceColumnSettings() {
    var panel = document.getElementById('device-column-settings');
    if (panel) panel.style.display = 'none';
}

/** 取消设备字段设置修改，恢复快照 */
function cancelDeviceColumnSettings() {
    var panel = document.getElementById('device-column-settings');
    if (panel && panel._snapshot) {
        try {
            window.deviceVisibleColumns = JSON.parse(panel._snapshot);
            var checkboxes = panel.querySelectorAll('input[type="checkbox"]');
            checkboxes.forEach(function(cb) { cb.checked = window.deviceVisibleColumns[cb.value] || false; });
        } catch (e) { console.warn('恢复快照失败:', e); }
    }
    closeDeviceColumnSettings();
}

/** 设备列表全选列 */
function selectAllDeviceColumns() {
    var checkboxes = document.querySelectorAll('#device-column-settings input[type="checkbox"]');
    checkboxes.forEach(function(cb) { cb.checked = true; });
}

/** 设备列表取消全选列 */
function deselectAllDeviceColumns() {
    var checkboxes = document.querySelectorAll('#device-column-settings input[type="checkbox"]');
    checkboxes.forEach(function(cb) { cb.checked = false; });
}

/** 应用设备列显示设置 */
function applyDeviceColumnSettings() {
    var panel = document.getElementById('device-column-settings');
    var checkboxes = panel.querySelectorAll('#device-column-settings input[type="checkbox"]');
    checkboxes.forEach(function(checkbox) {
        var field = checkbox.value;
        if (window.deviceVisibleColumns && field in window.deviceVisibleColumns) {
            window.deviceVisibleColumns[field] = checkbox.checked;
        }
    });
    try {
        localStorage.setItem('deviceVisibleColumns', JSON.stringify(window.deviceVisibleColumns));
    } catch (e) { console.warn('保存设备列设置失败:', e); }
    renderDevicesTable(filteredDevicesData || allDevicesData);
    closeDeviceColumnSettings();
}

/** 从localStorage加载设备列设置（页面加载时调用） */
function loadDeviceColumnSettings() {
    try {
        var saved = localStorage.getItem('deviceVisibleColumns');
        if (saved && window.deviceVisibleColumns) {
            var parsed = JSON.parse(saved);
            for (var key in parsed) {
                if (key in window.deviceVisibleColumns) {
                    window.deviceVisibleColumns[key] = parsed[key];
                }
            }
            var checkboxes = document.querySelectorAll('#device-column-settings input[type="checkbox"]');
            checkboxes.forEach(function(cb) { cb.checked = window.deviceVisibleColumns[cb.value] || false; });
        }
    } catch (e) { console.error('加载设备列设置失败:', e); }
}

// ==================== 通用列设置面板逻辑（4 模块共享）====================
// 每模块只需提供：moduleKey('member'/'test'/'bug'/'planList')、visibleColumns 对象引用、重渲染函数
function _genericColumnPanel(moduleKey, getVisibleObj, doRender) {
    var panelId = moduleKey + '-column-settings';
    var storageKey = moduleKey + 'VisibleColumns';

    return {
        toggle: function() {
            var panel = document.getElementById(panelId);
            if (!panel) return;
            if (panel.style.display === 'none' || panel.style.display === '') {
                panel.style.display = 'block';
                panel._snapshot = JSON.stringify(getVisibleObj() || {});
            } else { panel.style.display = 'none'; }
        },
        close: function() {
            var p = document.getElementById(panelId);
            if (p) p.style.display = 'none';
        },
        cancel: function() {
            var panel = document.getElementById(panelId);
            if (panel && panel._snapshot) {
                try {
                    var snap = JSON.parse(panel._snapshot);
                    var vis = getVisibleObj();
                    for (var k in snap) { if (k in vis) vis[k] = snap[k]; }
                    panel.querySelectorAll('input[type="checkbox"]').forEach(function(cb) {
                        cb.checked = vis[cb.value] || false;
                    });
                } catch (e) {}
            }
            var p = document.getElementById(panelId);
            if (p) p.style.display = 'none';
        },
        selectAll: function() {
            document.querySelectorAll('#' + panelId + ' input[type="checkbox"]').forEach(function(cb) { cb.checked = true; });
        },
        deselectAll: function() {
            document.querySelectorAll('#' + panelId + ' input[type="checkbox"]').forEach(function(cb) { cb.checked = false; });
        },
        apply: function() {
            var vis = getVisibleObj();
            document.querySelectorAll('#' + panelId + ' input[type="checkbox"]').forEach(function(cb) {
                if (cb.value in vis) vis[cb.value] = cb.checked;
            });
            try { localStorage.setItem(storageKey, JSON.stringify(vis)); } catch (e) {}
            if (typeof doRender === 'function') doRender();
            var p = document.getElementById(panelId);
            if (p) p.style.display = 'none';
        },
        load: function() {
            try {
                var saved = localStorage.getItem(storageKey);
                if (saved) {
                    var parsed = JSON.parse(saved);
                    var vis = getVisibleObj();
                    if (!vis) return;
                    for (var k in parsed) { if (k in vis) vis[k] = parsed[k]; }
                    document.querySelectorAll('#' + panelId + ' input[type="checkbox"]').forEach(function(cb) {
                        cb.checked = vis[cb.value] || false;
                    });
                }
            } catch (e) {}
        }
    };
}

// ===== 成员模块 =====
var _memberPanel = _genericColumnPanel('member',
    function() { return typeof memberVisibleColumns !== 'undefined' ? memberVisibleColumns : null; },
    function() { if (typeof renderMembersTable === 'function' && typeof allMembersData !== 'undefined') renderMembersTable(allMembersData); }
);
function toggleMemberColumnSettings() { _memberPanel.toggle(); }
function closeMemberColumnSettings() { _memberPanel.close(); }
function cancelMemberColumnSettings() { _memberPanel.cancel(); }
function selectAllMemberColumns() { _memberPanel.selectAll(); }
function deselectAllMemberColumns() { _memberPanel.deselectAll(); }
function applyMemberColumnSettings() { _memberPanel.apply(); }
function loadMemberColumnSettings() { _memberPanel.load(); }

// ===== 测试模块 =====
var _testPanel = _genericColumnPanel('test',
    function() { return typeof testVisibleColumns !== 'undefined' ? testVisibleColumns : null; },
    function() {
        if (typeof renderTestsTable === 'function') {
            var data = (typeof filteredTestsData !== 'undefined' && filteredTestsData && filteredTestsData.length) ? filteredTestsData
                : (typeof allTestsData !== 'undefined' ? allTestsData : []);
            renderTestsTable(data);
        }
    }
);
function toggleTestColumnSettings() { _testPanel.toggle(); }
function closeTestColumnSettings() { _testPanel.close(); }
function cancelTestColumnSettings() { _testPanel.cancel(); }
function selectAllTestColumns() { _testPanel.selectAll(); }
function deselectAllTestColumns() { _testPanel.deselectAll(); }
function applyTestColumnSettings() { _testPanel.apply(); }
function loadTestColumnSettings() { _testPanel.load(); }

// ===== 缺陷模块 =====
var _bugPanel = _genericColumnPanel('bug',
    function() { return typeof bugVisibleColumns !== 'undefined' ? bugVisibleColumns : null; },
    function() {
        if (typeof renderBugsTable === 'function') {
            var data = (typeof filteredBugsData !== 'undefined' && filteredBugsData && filteredBugsData.length) ? filteredBugsData
                : (typeof allBugsData !== 'undefined' ? allBugsData : []);
            renderBugsTable(data);
        }
    }
);
function toggleBugColumnSettings() { _bugPanel.toggle(); }
function closeBugColumnSettings() { _bugPanel.close(); }
function cancelBugColumnSettings() { _bugPanel.cancel(); }
function selectAllBugColumns() { _bugPanel.selectAll(); }
function deselectAllBugColumns() { _bugPanel.deselectAll(); }
function applyBugColumnSettings() { _bugPanel.apply(); }
function loadBugColumnSettings() { _bugPanel.load(); }

// ===== 配置计划模块 =====
var _planListPanel = _genericColumnPanel('planList',
    function() { return typeof planListVisibleColumns !== 'undefined' ? planListVisibleColumns : null; },
    function() { if (typeof renderPlanListTable === 'function') renderPlanListTable(); }
);
function togglePlanListColumnSettings() { _planListPanel.toggle(); }
function closePlanListColumnSettings() { _planListPanel.close(); }
function cancelPlanListColumnSettings() { _planListPanel.cancel(); }
function selectAllPlanListColumns() { _planListPanel.selectAll(); }
function deselectAllPlanListColumns() { _planListPanel.deselectAll(); }
function applyPlanListColumnSettings() { _planListPanel.apply(); }
function loadPlanListColumnSettings() { _planListPanel.load(); }

// ===== 报表模块 =====
var _reportPanel = _genericColumnPanel('report',
    function() { return typeof reportVisibleColumns !== 'undefined' ? reportVisibleColumns : null; },
    function() { if (typeof renderReportTable === 'function') renderReportTable(); }
);
function toggleReportColumnSettings() { _reportPanel.toggle(); }
function closeReportColumnSettings() { _reportPanel.close(); }
function cancelReportColumnSettings() { _reportPanel.cancel(); }
function selectAllReportColumns() { _reportPanel.selectAll(); }
function deselectAllReportColumns() { _reportPanel.deselectAll(); }
function applyReportColumnSettings() { _reportPanel.apply(); }
function loadReportColumnSettings() { _reportPanel.load(); }

// ==================== 通用游戏选择器组件（穿梭框）====================
/**
 * 可复用的游戏穿梭框选择器 — 复用 #game-select-modal DOM
 * 用于：适配进展添加游戏、报表新增行、配置计划添加游戏 等
 *
 * 用法：
 *   openGameSelector({
 *       title: '选择要添加的游戏',
 *       mode: 'single',              // 'single' | 'batch'
 *       excludeIds: [],               // 排除的游戏ID（如已添加的）
 *       onConfirm: function(games) {} // 确认回调，参数为选中游戏数组
 *   });
 *
 * 内部管理：
 *   - 统一用 authFetch 加载游戏数据（带认证）
 *   - 共享 _gameSelectorCache 避免重复请求
 *   - 源列表/目标列表状态隔离（不影响 plans.js 的全局变量）
 */

var _gameSelectorCache = null;          // 共享游戏数据缓存 [{id,name,platform,game_type}, ...]
var _gameSelectorCallback = null;        // 当前确认回调
var _gsSourceList = [];                  // 当前实例的源列表
var _gstTargetList = [];                 // 当前实例的目标列表（注意变量名避免和plans.js冲突）
var _gsExcludeIds = new Set();           // 当前排除ID集合

/** 加载共享游戏数据（authFetch，带认证） */
function loadSharedGameList(forceRefresh) {
    if (_gameSelectorCache && !forceRefresh) return Promise.resolve(_gameSelectorCache);
    if (typeof authFetch !== 'function') return Promise.resolve([]);

    return authFetch(typeof API_BASE !== 'undefined' ? API_BASE + '/games' : '/api/games')
        .then(function(r) { return r.json(); })
        .then(function(result) {
            var data = result && result.data ? result.data : (Array.isArray(result) ? result : []);
            _gameSelectorCache = data.map(function(g) {
                return {
                    id: g.id,
                    name: g.name || '',
                    platform: g.platform || '-',
                    gameType: g.game_type || g.game_type || '-'
                };
            });
            return _gameSelectorCache;
        })
        .catch(function(err) {
            console.warn('[GameSelector] 加载游戏列表失败:', err);
            return [];
        });
}

/**
 * 打开通用游戏选择器弹窗
 * @param {Object} opts
 * @param {string} [opts.title='选择游戏'] - 弹窗标题
 * @param {string} [opts.mode='single'] - 'single' 单选 | 'batch' 多选
 * @param {Array}  [opts.excludeIds=[]] - 要排除的游戏ID数组
 * @param {Function} opts.onConfirm - 确认回调 function(selectedGames[])
 */
function openGameSelector(opts) {
    var title = (opts && opts.title) || '选择游戏';
    var mode = (opts && opts.mode) || 'single';
    var excludeIds = (opts && opts.excludeIds) || [];
    _gameSelectorCallback = (opts && opts.onConfirm) || null;
    _gsExcludeIds = new Set(excludeIds);

    // 设置标题和确认按钮文本
    var titleEl = document.getElementById('game-select-modal-title');
    if (titleEl) titleEl.textContent = title;

    // 加载数据 → 过滤 → 渲染 → 显示
    loadSharedGameList().then(function(allGames) {
        // 过滤排除项
        _gsSourceList = allGames.filter(function(g) {
            return !_gsExcludeIds.has(g.id);
        }).map(function(g) {
            return { id: g.id, name: g.name, platform: g.platform, gameType: g.gameType, checked: false };
        });
        _gstTargetList = [];

        // 渲染两列
        _gsRenderSourceList('');
        _gsRenderTargetList();

        // 重置搜索和全选
        var srcSearch = document.getElementById('game-select-search');
        var tgtSearch = document.getElementById('target-select-search');
        var srcAll = document.getElementById('select-all-games');
        var tgtAll = document.getElementById('select-all-target');
        if (srcSearch) srcSearch.value = '';
        if (tgtSearch) tgtSearch.value = '';
        if (srcAll) srcAll.checked = false;
        if (tgtAll) tgtAll.checked = false;
        _gsUpdateCounts();

        // 显示弹窗 + 动态绑定确认按钮
        var modal = document.getElementById('game-select-modal');
        if (modal) {
            // 重绑确认按钮到通用回调（plans.js走自己的confirmAddGamesToProgress，这里不影响）
            var footerBtns = modal.querySelectorAll('.modal-footer .tool-btn-primary');
            footerBtns.forEach(function(btn) {
                btn.setAttribute('onclick', '_gsConfirm()');
            });
            modal.style.display = 'block';
        }
    });
}

/** 关闭游戏选择器 */
function closeGameSelector() {
    var modal = document.getElementById('game-select-modal');
    if (modal) modal.style.display = 'none';
    _gameSelectorCallback = null;
}

// ====== 内部渲染函数（_gs 前缀避免和 plans.js 全局变量冲突）======

/** HTML转义 */
function _gsEscape(str) {
    if (!str) return '';
    return String(str).replace(/&/g,'&amp;').replace(/</g,'&lt;').replace(/>/g,'&gt;').replace(/"/g,'&quot;');
}

/** 渲染源列表 */
function _gsRenderSourceList(filterText) {
    var container = document.getElementById('source-game-list');
    if (!container) return;
    var items = _gsSourceList;
    if (filterText) {
        var kw = filterText.toLowerCase();
        items = items.filter(function(g) { return g.name.toLowerCase().indexOf(kw) !== -1; });
    }
    if (items.length === 0) {
        container.innerHTML = '<div class="game-select-empty">无可用游戏</div>';
        return;
    }
    container.innerHTML = items.map(function(game, idx) {
        var realIdx = _gsSourceList.indexOf(game);
        return '<div class="game-select-item ' + (game.checked ? 'selected' : '') + '" onclick="_gsToggleCheck(' + realIdx + ')" ondblclick="event.stopPropagation(); _gsDblTransfer(' + realIdx + ')">' +
            '<input type="checkbox" ' + (game.checked ? 'checked' : '') + ' onclick="event.stopPropagation(); _gsToggleCheck(' + realIdx + ')">' +
            '<div class="game-select-item-info">' +
                '<span class="game-select-item-name">' + _gsEscape(game.name) + '</span>' +
                '<span class="game-select-item-meta">' + _gsEscape(game.platform) + ' &middot; ' + _gsEscape(game.gameType) + '</span>' +
            '</div></div>';
    }).join('');
    _gsUpdateCounts();
}

/** 渲染目标列表 */
function _gsRenderTargetList(filterText) {
    var container = document.getElementById('target-game-list');
    if (!container) return;
    var items = _gstTargetList;
    if (filterText) {
        var kw = filterText.toLowerCase();
        items = items.filter(function(g) { return g.name.toLowerCase().indexOf(kw) !== -1; });
    }
    if (items.length === 0) {
        container.innerHTML = '<div class="game-select-empty">无数据</div>';
        return;
    }
    container.innerHTML = items.map(function(game, idx) {
        var realIdx = _gstTargetList.indexOf(game);
        return '<div class="game-select-item selected" onclick="_gsToggleTargetCheck(' + realIdx + ')" ondblclick="event.stopPropagation(); _gsDblTransferBack(' + realIdx + ')">' +
            '<input type="checkbox" checked onclick="event.stopPropagation(); _gsToggleTargetCheck(' + realIdx + ')">' +
            '<div class="game-select-item-info">' +
                '<span class="game-select-item-name">' + _gsEscape(game.name) + '</span>' +
                '<span class="game-select-item-meta">' + _gsEscape(game.platform) + ' &middot; ' + _gsEscape(game.gameType) + '</span>' +
            '</div></div>';
    }).join('');
    _gsUpdateCounts();
}

/** 切换源列表勾选 */
function _gsToggleCheck(index) {
    if (index >= 0 && index < _gsSourceList.length) {
        _gsSourceList[index].checked = !_gsSourceList[index].checked;
        _gsRenderSourceList(document.getElementById('game-select-search') ? document.getElementById('game-select-search').value : '');
    }
}

/** 切换目标列表勾选 */
function _gsToggleTargetCheck(index) {
    if (index >= 0 && index < _gstTargetList.length) {
        // 目标列表始终视为checked（checkbox只是UI）
    }
}

/** 双击源列表项 → 移到目标 */
function _gsDblTransfer(index) {
    if (index < 0 || index >= _gsSourceList.length) return;
    var game = _gsSourceList.splice(index, 1)[0];
    game.checked = false;
    _gstTargetList.push(game);
    _gsRenderSourceList(document.getElementById('game-select-search') ? document.getElementById('game-select-search').value : '');
    _gsRenderTargetList(document.getElementById('target-select-search') ? document.getElementById('target-select-search').value : '');
}

/** 双击目标列表项 → 移回源 */
function _gsDblTransferBack(index) {
    if (index < 0 || index >= _gstTargetList.length) return;
    var game = _gstTargetList.splice(index, 1)[0];
    game.checked = false;
    _gsSourceList.push(game);
    _gsRenderSourceList(document.getElementById('game-select-search') ? document.getElementById('game-select-search').value : '');
    _gsRenderTargetList(document.getElementById('target-select-search') ? document.getElementById('target-select-search').value : '');
}

/** 源列表搜索过滤 */
function _gsFilterSource() {
    var searchEl = document.getElementById('game-select-search');
    _gsRenderSourceList(searchEl ? searchEl.value : '');
}

/** 目标列表搜索过滤 */
function _gsFilterTarget() {
    var searchEl = document.getElementById('target-select-search');
    _gsRenderTargetList(searchEl ? searchEl.value : '');
}

/** 源列表全选/取消 */
function _gsToggleSelectAll() {
    var chk = document.getElementById('select-all-games');
    if (!chk) return;
    var filterText = document.getElementById('game-select-search') ? document.getElementById('game-select-search').value : '';
    var kw = filterText ? filterText.toLowerCase() : '';
    _gsSourceList.forEach(function(g) {
        if (!kw || g.name.toLowerCase().indexOf(kw) !== -1) {
            g.checked = chk.checked;
        }
    });
    _gsRenderSourceList(filterText);
}

/** 目标列表全选/取消 */
function _gsToggleSelectAllTarget() {
    var chk = document.getElementById('select-all-target');
    if (!chk) return;
    // 目标列表的全选只做视觉反馈，实际逻辑不需要
}

/** 穿梭：源→目标（选中项） */
function _gsTransferToTarget() {
    var checked = _gsSourceList.filter(function(g) { return g.checked; });
    checked.forEach(function(game) {
        var idx = _gsSourceList.indexOf(game);
        if (idx !== -1) {
            _gsSourceList.splice(idx, 1);
            game.checked = false;
            _gstTargetList.push(game);
        }
    });
    _gsRenderSourceList(document.getElementById('game-select-search') ? document.getElementById('game-select-search').value : '');
    _gsRenderTargetList(document.getElementById('target-select-search') ? document.getElementById('target-select-search').value : '');
}

/** 穿梭：目标→源（选中项） */
function _gsTransferFromTarget() {
    // 从目标移回所有（目标列表没有多选checkbox区分，直接全部移回或按选中）
    // 简化：将目标列表全部移回
    _gstTargetList.forEach(function(game) {
        game.checked = false;
        _gsSourceList.push(game);
    });
    _gstTargetList = [];
    _gsRenderSourceList(document.getElementById('game-select-search') ? document.getElementById('game-select-search').value : '');
    _gsRenderTargetList('');
}

/** 更新计数显示 */
function _gsUpdateCounts() {
    var srcCount = document.getElementById('source-game-count');
    var tgtCount = document.getElementById('target-game-count');
    var srcChecked = _gsSourceList.filter(function(g) { return g.checked; }).length;
    if (srcCount) srcCount.textContent = srcChecked + '/' + _gsSourceList.length;
    if (tgtCount) tgtCount.textContent = _gstTargetList.length + '/' + _gstTargetList.length;

    // 更新全选状态
    var srcAll = document.getElementById('select-all-games');
    var filterText = document.getElementById('game-select-search') ? document.getElementById('game-select-search').value : '';
    var visibleItems = _gsSourceList;
    if (filterText) {
        var kw = filterText.toLowerCase();
        visibleItems = _gsSourceList.filter(function(g) { return g.name.toLowerCase().indexOf(kw) !== -1; });
    }
    if (srcAll) srcAll.checked = visibleItems.length > 0 && srcChecked === visibleItems.length;
}

/** 确认选择 */
function _gsConfirm() {
    if (_gameSelectorCallback) {
        // 返回完整游戏对象数组（不含内部checked字段）
        var selected = _gstTargetList.map(function(g) {
            return { id: g.id, name: g.name, platform: g.platform, gameType: g.gameType };
        });
        _gameSelectorCallback(selected);
    }
    closeGameSelector();
}

// 将 _gs 函数挂载到 window（HTML onclick 需要）
window._gsToggleCheck = _gsToggleCheck;
window._gsToggleTargetCheck = _gsToggleTargetCheck;
window._gsDblTransfer = _gsDblTransfer;
window._gsDblTransferBack = _gsDblTransferBack;
window._gsFilterSource = _gsFilterSource;
window._gsFilterTarget = _gsFilterTarget;
window._gsToggleSelectAll = _gsToggleSelectAll;
window._gsToggleSelectAllTarget = _gsToggleSelectAllTarget;
window._gsTransferToTarget = _gsTransferToTarget;
window._gsTransferFromTarget = _gsTransferFromTarget;
window._gsConfirm = _gsConfirm;
// 兼容旧名称
window.closeGameSelectModal = closeGameSelector;


// ==================== 通用表格列排序功能 ====================

/**
 * 排序状态（按tableId分别管理）
 * key: tableId, value: { field: string, direction: 'asc'|'desc'|null }
 */
const _tableSortStates = {};

function getSortState(tableId) {
    if (!_tableSortStates[tableId]) _tableSortStates[tableId] = { field: null, direction: null };
    return _tableSortStates[tableId];
}

/**
 * 初始化表头排序点击事件（在 DOMContentLoaded 或表格渲染后调用）
 * 为带有 data-field 属性的 <th> 添加点击排序
 */
function initTableSort(tableId) {
    const thead = document.querySelector(`#${tableId}`).closest('table')?.querySelector('thead');
    if (!thead) return;

    thead.querySelectorAll('th[data-field]').forEach(th => {
        // 跳过已初始化的（避免重复绑定）
        if (th.dataset.sortInit) return;
        th.dataset.sortInit = '1';

        th.style.userSelect = 'none';
        th.style.position = 'relative';

        // ★ th本身不设pointer光标（空白区域不响应排序）
        th.style.cursor = 'default';

        // ★ 将表头文字包裹在 sort-label span 中，只有这个区域可点击排序
        if (!th.querySelector('.sort-label')) {
            const label = document.createElement('span');
            label.className = 'sort-label';

            // 收集所有文本子节点（排除已有的 sort-arrow）
            Array.from(th.childNodes).forEach(node => {
                if (node.nodeType === 3 || (node.nodeType === 1 && !node.classList.contains('sort-arrow'))) {
                    label.appendChild(node.cloneNode(true));
                }
            });

            // 清空th，重新组装：文字标签 + 箭头
            const oldArrow = th.querySelector('.sort-arrow');
            th.innerHTML = '';
            th.appendChild(label);

            // 排序箭头放在 label 内部右侧
            const arrow = document.createElement('span');
            arrow.className = 'sort-arrow';
            arrow.innerHTML = ' <span class="sort-indicator"></span>';
            label.appendChild(arrow);
        }

        // 更新当前排序状态显示
        updateSortIndicator(th, tableId);

        // ★ 点击事件只绑定到 sort-label，不在整个 th 上
        const sortLabel = th.querySelector('.sort-label');
        if (sortLabel) {
            sortLabel.addEventListener('click', () => {
                // 如果刚完成长按拖拽，跳过排序（防止竞争）
                if (_isHeaderLongPress) {
                    _isHeaderLongPress = false;
                    return;
                }
                const field = th.getAttribute('data-field');
                handleSortClick(tableId, field);
            });
        }
    });
}

/**
 * 处理表头点击排序（通用）
 * 三态循环: default → asc → desc → default
 */
function handleSortClick(tableId, field) {
    const sortState = getSortState(tableId);
    if (sortState.field === field) {
        if (sortState.direction === 'asc') {
            sortState.direction = 'desc';
        } else if (sortState.direction === 'desc') {
            sortState.field = null;
            sortState.direction = null;
        } else {
            sortState.direction = 'asc';
        }
    } else {
        sortState.field = field;
        sortState.direction = 'asc';
    }

    // 更新所有表头箭头显示
    const thead = document.querySelector(`#${tableId}`)?.closest('table')?.querySelector('thead');
    if (thead) {
        thead.querySelectorAll('th[data-field]').forEach(th => updateSortIndicator(th, tableId));
    }

    // 应用排序并重新渲染
    applyTableSort(tableId);

    // 更新重置排序按钮的显示状态
    updateResetSortBtn(tableId);
}

/**
 * 通用表格排序应用（根据tableId对对应数据排序并重新渲染）
 */
function applyTableSort(tableId) {
    const sortState = getSortState(tableId);
    if (!sortState.field || !sortState.direction) return;

    const { field, direction } = sortState;
    const dir = direction;

    // 根据tableId找到对应的数据数组和渲染函数
    const tableConfigs = {
        'games-table': { data: () => filteredGamesData, render: () => renderGamesPage(), page: () => { currentPage = 1; } },
        'members-table': { data: () => window.filteredMembersData || window.allMembersData || [], render: () => { if(typeof renderMembersTable === 'function' && window.allMembersData) renderMembersTable(window.allMembersData); }, page: () => {} },
        'devices-table': { data: () => window.filteredDevicesData || window.allDevicesData || [], render: () => { if(typeof renderDevicesTable === 'function' && window.allDevicesData) renderDevicesTable(window.allDevicesData); }, page: () => {} },
        'tests-table': { data: () => window.filteredTestsData || window.allTestsData || [], render: () => { if(typeof renderTestsTable === 'function') renderTestsTable(filteredTestsData || allTestsData || []); }, page: () => {} },
        'bugs-table': { data: () => window.filteredBugsData || window.allBugsData || [], render: () => { if(typeof renderBugsTable === 'function') renderBugsTable(filteredBugsData || allBugsData || []); }, page: () => {} },
        'report-games-table': { data: () => filteredReportGameData, render: () => renderReportTable(), page: () => { reportCurrentPage = 1; } }
    };

    const cfg = tableConfigs[tableId];
    if (!cfg) return;

    const dataArr = cfg.data();
    dataArr.sort((a, b) => {
        let valA = a[field];
        let valB = b[field];

        // 数字类型字段的特殊处理
        const numFields = ['quantity', 'completed_adaptations', 'online_games', 'bugs_count'];
        if (numFields.includes(field)) {
            valA = parseInt(valA) || 0;
            valB = parseInt(valB) || 0;
        } else {
            valA = (valA != null ? String(valA) : '');
            valB = (valB != null ? String(valB) : '');
        }

        let cmp = 0;
        if (typeof valA === 'number' && typeof valB === 'number') {
            cmp = valA - valB;
        } else {
            cmp = valA.localeCompare(valB, 'zh-CN', { numeric: true });
        }
        return dir === 'asc' ? cmp : -cmp;
    });

    cfg.page();
    cfg.render();
}

/**
 * 重置指定表格的排序，恢复初始顺序（通用）
 */
function resetTableSort(tableId) {
    const sortState = getSortState(tableId);
    sortState.field = null;
    sortState.direction = null;

    // 恢复原始数据顺序（按ID排序作为默认顺序）
    const dataMap = {
        'games-table': () => filteredGamesData,
        'members-table': () => window.allMembersData,
        'devices-table': () => window.allDevicesData,
        'tests-table': () => window.allTestsData,
        'bugs-table': () => window.allBugsData
    };
    const getData = dataMap[tableId];
    if (getData) {
        const arr = getData();
        if (arr) arr.sort((a, b) => (a.id || 0) - (b.id || 0));
    }

    // 更新表头箭头显示
    const thead = document.querySelector(`#${tableId}`)?.closest('table')?.querySelector('thead');
    if (thead) {
        thead.querySelectorAll('th[data-field]').forEach(th => updateSortIndicator(th, tableId));
    }

    // 重新渲染
    applyTableSort(tableId); // 会触发render（虽然field为null会直接return，所以需要单独调render）
    const renderMap = {
        'games-table': () => renderGamesPage(),
        'members-table': () => { if(window.allMembersData && typeof renderMembersTable === 'function') renderMembersTable(window.allMembersData); },
        'devices-table': () => { if(window.allDevicesData && typeof renderDevicesTable === 'function') renderDevicesTable(window.allDevicesData); },
        'tests-table': () => { if(typeof renderTestsTable === 'function') renderTestsTable(filteredTestsData || allTestsData || []); },
        'bugs-table': () => { if(typeof renderBugsTable === 'function') renderBugsTable(filteredBugsData || allBugsData || []); }
    };
    (renderMap[tableId] || function(){})();

    updateResetSortBtn(tableId);
    showToast('已恢复初始顺序', 'success');
}

/**
 * 更新重置排序按钮的可见性（通用）
 */
function updateResetSortBtn(tableId) {
    const btnIdMap = {
        'games-table': 'reset-sort-btn',
        'members-table': 'reset-sort-members-btn',
        'devices-table': 'reset-sort-devices-btn',
        'tests-table': 'reset-sort-tests-btn',
        'bugs-table': 'reset-sort-bugs-btn'
    };
    const btnId = btnIdMap[tableId];
    if (!btnId) return;
    const btn = document.getElementById(btnId);
    if (btn) {
        const sortState = getSortState(tableId);
        btn.style.display = sortState.field ? '' : 'none';
    }
}

/**
 * 更新单个表头的排序箭头显示（通用）
 * @param {HTMLElement} th - 表头元素
 * @param {string} tableId - 表格ID（用于获取对应排序状态）
 */
function updateSortIndicator(th, tableId) {
    const field = th.getAttribute('data-field');
    const indicator = th.querySelector('.sort-indicator');
    if (!indicator) return;

    // 从th所属的table推断tableId（如果未传入）
    const tid = tableId || th.closest('tbody')?.id || th.closest('table')?.querySelector('tbody')?.id;
    const sortState = tid ? getSortState(tid) : null;

    th.classList.remove('sort-asc', 'sort-desc');

    if (sortState && sortState.field === field && sortState.direction) {
        th.classList.add(sortState.direction === 'asc' ? 'sort-asc' : 'sort-desc');
        indicator.innerHTML = sortState.direction === 'asc' ? '▲' : '▼';
        indicator.style.opacity = '1';
    } else {
        indicator.innerHTML = '▽';
        indicator.style.opacity = '0.3';
    }
}

// ========== 表单校验配置注册（P0） ==========

/**
 * 初始化所有表单的校验规则
 * 在 DOMContentLoaded 或 initForms() 末尾调用
 */
function initFormValidations() {
    // 成员表单：姓名必填
    registerFormValidation('member-form', {
        'member-name': [{ rule: 'required', message: '请输入成员姓名' }]
    });

    // 设备表单：名称必填，数量必须是数字
    registerFormValidation('device-form', {
        'device-name': [{ rule: 'required', message: '请输入设备名称' }],
        'device-quantity': [{ rule: 'isNumber', message: '数量必须是有效数字' }]
    });

    // 游戏表单：名称必填（最强校验）
    registerFormValidation('game-form', {
        'game-name': [
            { rule: 'required', message: '请输入游戏名称' },
            { rule: 'minLength', param: 2, message: '游戏名称至少2个字符' }
        ],
        'game-release-date': [{ rule: 'isDate', message: '日期格式不正确（如 2024-01-15）' }]
    });

    // 测试表单：测试名称必填
    registerFormValidation('test-form', {
        'test-name': [{ rule: 'required', message: '请输入测试名称' }],
        'test-date': [{ rule: 'isDate', message: '请输入有效的测试日期' }]
    });

    // 缺陷表单：描述必填
    registerFormValidation('bug-form', {
        'bug-description': [{ rule: 'required', message: '请输入缺陷描述' }],
        'bug-discovery-time': [{ rule: 'isDate', message: '请输入有效的发现时间' }]
    });
}

// P1.1: 全局点击事件处理 - 外部点击自动保存行内编辑
document.addEventListener('click', function(e) {
    // 如果没有正在编辑的单元格，不处理
    if (!_inlineEditCurrentTd) return;
    
    // 检查点击目标是否在编辑单元格内
    if (_inlineEditCurrentTd.contains(e.target)) return;
    
    // 点击在编辑单元格外，检查是否是input/select
    const input = _inlineEditCurrentTd.querySelector('input, textarea, select');
    if (input && document.contains(e.target) && !_inlineEditCurrentTd.contains(e.target)) {
        // 外部点击，触发blur保存
        input.blur();
    }
});

// P1.1: 编辑完成后清除记录
function clearInlineEditState() {
    _inlineEditCurrentTd = null;
}

// 在saveInlineEdit完成后调用clearInlineEditState
// 修改saveInlineEdit函数
const originalSaveInlineEdit = saveInlineEdit;
saveInlineEdit = async function(td, deviceId, field, newValue) {
    const result = await originalSaveInlineEdit(td, deviceId, field, newValue);
    clearInlineEditState();
    return result;
};

// cancelInlineEdit也需要清除状态
const originalCancelInlineEdit = cancelInlineEdit;
cancelInlineEdit = function(td, currentValue) {
    originalCancelInlineEdit(td, currentValue);
    clearInlineEditState();
};

// ========== 通用表头拖拽排序 - TAPD风格 ==========

// 初始化表头拖拽（通用版，支持任意表格）
function initHeaderDrag(tableId) {
    const table = document.getElementById(tableId);
    if (!table) return;

    const config = _columnConfigs[tableId];
    if (!config) return;

    const thead = table.previousElementSibling;
    if (!thead) return;

    const headerRow = thead.querySelector('tr');
    if (!headerRow) return;

    // 防重复绑定
    if (headerRow.dataset.headerDragInit) return;
    headerRow.dataset.headerDragInit = '1';

    let dragState = {
        isDragging: false,
        sourceTh: null,
        sourceField: null,
        sourceIndex: -1,
        ghost: null,
        indicator: null,
        longPressTimer: null,
        startX: 0,
        startY: 0
    };

    const LONG_PRESS_DELAY = 400; // 长按触发时间(ms)

    // 获取所有可拖拽的表头
    function getDraggableHeaders() {
        return Array.from(headerRow.querySelectorAll('th[data-field]'));
    }

    // 创建幽灵元素
    function createGhost(th, x, y) {
        const ghost = document.createElement('div');
        ghost.className = 'column-drag-ghost';
        ghost.textContent = th.textContent.trim();
        ghost.style.left = x + 'px';
        ghost.style.top = y + 'px';
        document.body.appendChild(ghost);
        return ghost;
    }

    // 创建插入指示器
    function createIndicator() {
        const indicator = document.createElement('div');
        indicator.className = 'column-drop-indicator';
        indicator.style.display = 'none';
        headerRow.appendChild(indicator);
        return indicator;
    }

    // 显示插入指示器
    function showIndicator(targetTh, position) {
        if (!dragState.indicator) {
            dragState.indicator = createIndicator();
        }

        const rect = targetTh.getBoundingClientRect();
        const rowRect = headerRow.getBoundingClientRect();

        dragState.indicator.style.display = 'block';
        dragState.indicator.style.height = rowRect.height + 'px';

        if (position === 'before') {
            dragState.indicator.style.left = (rect.left - rowRect.left) + 'px';
        } else {
            dragState.indicator.style.left = (rect.right - rowRect.left - 3) + 'px';
        }
    }

    // 隐藏插入指示器
    function hideIndicator() {
        if (dragState.indicator) {
            dragState.indicator.style.display = 'none';
        }
    }

    // 获取目标位置
    function getDropPosition(x, headers) {
        for (let i = 0; i < headers.length; i++) {
            const rect = headers[i].getBoundingClientRect();
            const midX = rect.left + rect.width / 2;

            if (x < midX) {
                return { index: i, position: 'before', th: headers[i] };
            }
        }
        return { index: headers.length, position: 'after', th: headers[headers.length - 1] };
    }

    // 执行列移动
    function moveColumn(fromField, toIndex) {
        const order = config.order;
        const fromIndex = order.indexOf(fromField);
        if (fromIndex === -1) return;

        order.splice(fromIndex, 1);

        let adjustedIndex = toIndex;
        if (fromIndex < toIndex) {
            adjustedIndex = toIndex - 1;
        }
        order.splice(adjustedIndex, 0, fromField);

        saveColumnOrderForTable(tableId);

        // 根据tableId调用对应的重渲染函数（注意：核心数据用let声明，不挂window，需直接访问）
        const renderFns = {
            'games-table': () => renderGamesPage(),
            'members-table': typeof renderMembersTable === 'function' ? () => { if(typeof allMembersData !== 'undefined') renderMembersTable(allMembersData); } : null,
            'devices-table': typeof renderDevicesTable === 'function' ? () => { if(typeof allDevicesData !== 'undefined') renderDevicesTable(typeof filteredDevicesData !== 'undefined' && filteredDevicesData ? filteredDevicesData : allDevicesData); } : null,
            'tests-table': typeof renderTestsTable === 'function' ? () => { if(typeof allTestsData !== 'undefined') renderTestsTable(typeof filteredTestsData !== 'undefined' && filteredTestsData ? filteredTestsData : allTestsData); } : null,
            'bugs-table': typeof renderBugsTable === 'function' ? () => { if(typeof allBugsData !== 'undefined') renderBugsTable(typeof filteredBugsData !== 'undefined' && filteredBugsData ? filteredBugsData : allBugsData); } : null,
            'report-games-table': typeof renderReportTable === 'function' ? () => renderReportTable() : null
        };
        const renderFn = renderFns[tableId];
        if (renderFn) renderFn();
    }

    // 高亮对应列的数据单元格
    function highlightColumn(field, highlight) {
        const tbl = document.getElementById(tableId);
        if (!tbl) return;

        const headers = getDraggableHeaders();
        const colIndex = headers.findIndex(h => h.dataset.field === field);
        if (colIndex === -1) return;

        // 表头高亮
        headers[colIndex].classList.toggle('dragging-source', highlight);

        // 数据行高亮（+1因为有序号列，+1如果还有checkbox列）
        let dataColIndex = colIndex + 1;
        // 如果有batch-th（checkbox），再+1
        if (tbl.closest('table')?.querySelector('thead .batch-th')) dataColIndex++;
        tbl.querySelectorAll('tbody tr').forEach(row => {
            const cell = row.children[dataColIndex];
            if (cell) {
                cell.classList.toggle('dragging-col', highlight);
            }
        });
    }

    // mousedown事件
    headerRow.addEventListener('mousedown', (e) => {
        const th = e.target.closest('th[data-field]');
        if (!th) return;

        if (e.button !== 0) return;
        if (e.target.classList.contains('col-resize-handle')) return;

        dragState.sourceTh = th;
        dragState.sourceField = th.dataset.field;
        dragState.startX = e.clientX;
        dragState.startY = e.clientY;

        th.classList.add('press-hint');

        dragState.longPressTimer = setTimeout(() => {
            dragState.isDragging = true;
            _isHeaderLongPress = true;
            th.classList.remove('press-hint');

            highlightColumn(dragState.sourceField, true);

            dragState.ghost = createGhost(th, e.clientX, e.clientY);

            document.body.style.userSelect = 'none';
        }, LONG_PRESS_DELAY);
    });

    // mousemove事件
    document.addEventListener('mousemove', (e) => {
        if (!dragState.sourceTh) return;

        if (!dragState.isDragging) {
            const dx = Math.abs(e.clientX - dragState.startX);
            const dy = Math.abs(e.clientY - dragState.startY);

            if (dx > 5 || dy > 5) {
                clearTimeout(dragState.longPressTimer);
                dragState.sourceTh.classList.remove('press-hint');
                dragState.sourceTh = null;
            }
            return;
        }

        if (dragState.ghost) {
            dragState.ghost.style.left = e.clientX + 'px';
            dragState.ghost.style.top = e.clientY + 'px';
        }

        const headers = getDraggableHeaders();
        const dropPos = getDropPosition(e.clientX, headers);

        if (dropPos.th && dropPos.th !== dragState.sourceTh) {
            showIndicator(dropPos.th, dropPos.position);
        } else {
            hideIndicator();
        }
    });

    // mouseup事件
    document.addEventListener('mouseup', (e) => {
        if (!dragState.sourceTh) return;

        clearTimeout(dragState.longPressTimer);
        dragState.sourceTh.classList.remove('press-hint');

        if (dragState.isDragging) {
            const headers = getDraggableHeaders();
            const dropPos = getDropPosition(e.clientX, headers);

            if (dropPos.th && dropPos.th !== dragState.sourceTh) {
                const targetIndex = config.order.indexOf(dropPos.th.dataset.field);
                if (targetIndex !== -1) {
                    let insertIndex = targetIndex;
                    if (dropPos.position === 'after') {
                        insertIndex = targetIndex + 1;
                    }
                    moveColumn(dragState.sourceField, insertIndex);
                }
            }

            highlightColumn(dragState.sourceField, false);

            if (dragState.ghost) {
                dragState.ghost.remove();
                dragState.ghost = null;
            }

            hideIndicator();
            document.body.style.userSelect = '';
        }

        dragState = {
            isDragging: false,
            sourceTh: null,
            sourceField: null,
            sourceIndex: -1,
            ghost: null,
            indicator: null,
            longPressTimer: null,
            startX: 0,
            startY: 0
        };
    });

    // 防止拖拽时选中文字
    headerRow.addEventListener('selectstart', (e) => {
        if (dragState.isDragging) {
            e.preventDefault();
        }
    });
}


// ==================== 游戏「工作输出」富媒体单元格 ====================
// 像在线文档一样在表格里记录报告/数据/图片/文件/视频/URL，点击单元格弹富文本编辑器
var _workOutputEditor = null;
var _workOutputGameId = null;

function renderWorkOutputSummary(html) {
    if (!html || !String(html).trim()) return '<span style="opacity:.4;">＋ 添加</span>';
    var box = document.createElement('div');
    box.innerHTML = String(html);
    var imgs = box.querySelectorAll('img');
    var vids = box.querySelectorAll('video, source');
    var links = box.querySelectorAll('a[href]');
    var parts = [];
    if (imgs.length) {
        // 取第一张小图做缩略图（只展示，不撑大单元格）
        var src = imgs[0].getAttribute('src') || '';
        if (src && /^(\/|https?:\/\/|data:image\/)/i.test(src)) {
            parts.push('<img src="' + escapeHtml(src) + '" style="width:28px;height:28px;object-fit:cover;border-radius:4px;vertical-align:middle;margin-right:4px;">');
        }
        parts.push('<span>🖼️' + imgs.length + '</span>');
    }
    if (vids.length) parts.push('<span>🎬' + vids.length + '</span>');
    if (links.length) parts.push('<span>🔗' + links.length + '</span>');
    var txt = (box.textContent || box.innerText || '').trim().replace(/\s+/g, ' ');
    if (txt) parts.push('<span>' + escapeHtml(txt.slice(0, 24)) + (txt.length > 24 ? '…' : '') + '</span>');
    if (!parts.length) parts.push('<span>📝 已填写</span>');
    return '<span style="display:inline-flex;align-items:center;gap:5px;max-width:220px;overflow:hidden;white-space:nowrap;font-size:12px;cursor:pointer;">' + parts.join('') + '</span>';
}

function openWorkOutputModal(gameId) {
    var game = (window.allGamesData || []).find(function (g) { return g.id === gameId; });
    if (!game) return;
    _workOutputGameId = gameId;
    var titleEl = document.getElementById('work-output-title');
    if (titleEl) titleEl.textContent = '工作输出 · ' + (game.name || '');
    closeWorkOutputEditorOnly();
    if (typeof RichEditor !== 'undefined' && RichEditor.isReady && RichEditor.isReady()) {
        _workOutputEditor = RichEditor.create({
            containerId: 'work-output-editor',
            value: game.work_output || '',
            height: 340,
            placeholder: '记录适配报告、数据表、截图、文件、视频或链接…（可直接粘贴图片）'
        });
    } else {
        var c = document.getElementById('work-output-editor');
        if (c) c.innerHTML = '<textarea id="work-output-fallback" rows="12" style="width:100%;box-sizing:border-box;">' + escapeHtml(game.work_output || '') + '</textarea>';
    }
    openModal('work-output-modal');
}

function closeWorkOutputEditorOnly() {
    if (_workOutputEditor) {
        try { _workOutputEditor.destroy(); } catch (e) {}
        _workOutputEditor = null;
    }
    var c = document.getElementById('work-output-editor');
    if (c) c.innerHTML = '';
}

function closeWorkOutputModal() {
    closeWorkOutputEditorOnly();
    _workOutputGameId = null;
    closeModal('work-output-modal');
}

function getWorkOutputHtml() {
    if (_workOutputEditor) return _workOutputEditor.getHtml();
    var fb = document.getElementById('work-output-fallback');
    return fb ? fb.value : '';
}

async function saveWorkOutput() {
    if (!_workOutputGameId) return;
    var html = getWorkOutputHtml();
    try {
        var resp = await authFetch(`${API_BASE}/games/${_workOutputGameId}`, {
            method: 'PATCH',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ work_output: html })
        });
        var res = await resp.json();
        if (!resp.ok) throw new Error(res.error || '保存失败');
        var game = (window.allGamesData || []).find(function (g) { return g.id === _workOutputGameId; });
        if (game) game.work_output = html;
        closeWorkOutputModal();
        if (typeof showToast === 'function') showToast('工作输出已保存', 'success');
        if (typeof loadGames === 'function') loadGames();
    } catch (e) {
        console.error('保存工作输出失败:', e);
        if (typeof showToast === 'function') showToast('保存失败：' + e.message, 'danger');
    }
}

async function handleWorkOutputFile(input) {
    var file = input.files && input.files[0];
    if (!file) return;
    if (file.size > 50 * 1024 * 1024) {
        if (typeof showToast === 'function') showToast('文件不能超过 50MB', 'danger');
        input.value = '';
        return;
    }
    try {
        var fd = new FormData();
        fd.append('file', file);
        var headers = {};
        var tk = typeof getToken === 'function' ? getToken() : '';
        if (tk) headers['X-Auth-Token'] = tk;
        var resp = await fetch('/api/upload/file', { method: 'POST', headers: headers, credentials: 'same-origin', body: fd });
        var res = await resp.json();
        if (!res.success) throw new Error(res.error || '上传失败');
        if (_workOutputEditor && _workOutputEditor.insertFile) _workOutputEditor.insertFile(res.url, res.name);
        if (typeof showToast === 'function') showToast('文件已贴入', 'success');
    } catch (e) {
        if (typeof showToast === 'function') showToast('上传失败：' + e.message, 'danger');
    }
    input.value = '';
}

function promptWorkOutputUrl() {
    var url = prompt('请输入 URL（https://…）');
    if (!url) return;
    if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
    if (_workOutputEditor && _workOutputEditor.insertUrl) _workOutputEditor.insertUrl(url, url);
}
