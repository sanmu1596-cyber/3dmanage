/**
 * 数据表模块（Data Tables）
 *
 * 定位：承载"游戏附加信息/摸底表"这类多行多列、带图片矩阵的结构化数据。
 * 设计参考腾讯文档智能表格 / 飞书多维表格：
 *   - 一张表 = dt_tables；列定义 = dt_columns（带类型与分组表头）；行数据 = dt_rows（cells 存 JSON）
 *   - 单元格类型：text | number | image | file | url | select | date
 *   - 图片/文件单元格存 URL 数组（配合 /api/upload/* 上传），前端用宫格展示
 *   - dt_rows.game_id 关联游戏，实现"游戏列表 → 数据表"跳转与按游戏筛选
 *
 * 表结构：
 *   dt_tables   id, table_key, title, icon, description, sort_order, created_at, updated_at
 *   dt_columns  id, table_id, col_key, title, col_type, group_name, width, options(JSON), sort_order
 *   dt_rows     id, table_id, game_id, cells(JSON), sort_order, created_at, updated_at
 */

const express = require('express');
const db = require('./database');
const auth = require('./auth');

const router = express.Router();
router.use(auth.verifyToken);

// ============ 建表（幂等） ============
db.serialize(() => {
  db.run(`CREATE TABLE IF NOT EXISTS dt_tables (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_key TEXT UNIQUE,
    title TEXT,
    icon TEXT DEFAULT '📊',
    description TEXT DEFAULT '',
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS dt_columns (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_id INTEGER NOT NULL,
    col_key TEXT NOT NULL,
    title TEXT,
    col_type TEXT DEFAULT 'text',
    group_name TEXT DEFAULT '',
    width INTEGER DEFAULT 140,
    options TEXT DEFAULT '[]',
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
  db.run(`CREATE TABLE IF NOT EXISTS dt_rows (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    table_id INTEGER NOT NULL,
    game_id INTEGER,
    cells TEXT DEFAULT '{}',
    sort_order INTEGER DEFAULT 0,
    created_at DATETIME DEFAULT CURRENT_TIMESTAMP,
    updated_at DATETIME DEFAULT CURRENT_TIMESTAMP
  )`);
});

const VALID_TYPES = ['text', 'number', 'image', 'file', 'url', 'select', 'date'];

function genKey(prefix) {
  return prefix + Date.now().toString(36) + Math.random().toString(36).slice(2, 6);
}
function safeJson(str, fallback) {
  try { return str ? JSON.parse(str) : fallback; } catch (e) { return fallback; }
}
function parseRow(r) {
  return Object.assign({}, r, { cells: safeJson(r.cells, {}) });
}

// ============ 表：列表 / 新建 / 详情 / 改名 / 删除 ============

router.get('/', (req, res) => {
  db.all('SELECT * FROM dt_tables ORDER BY sort_order ASC, id ASC', [], (err, rows) => {
    if (err) return res.status(500).json({ error: err.message });
    res.json({ success: true, tables: rows });
  });
});

router.post('/', (req, res) => {
  const { title, icon, description, columns } = req.body || {};
  if (!title || !String(title).trim()) return res.status(400).json({ error: '表名不能为空' });
  const key = genKey('t');
  db.run(
    'INSERT INTO dt_tables (table_key, title, icon, description, sort_order) VALUES (?, ?, ?, ?, (SELECT COALESCE(MAX(sort_order), 0) + 1 FROM dt_tables))',
    [key, String(title).trim(), icon || '📊', description || ''],
    function (err) {
      if (err) return res.status(500).json({ error: err.message });
      const tableId = this.lastID;
      // 可选：带初始列一起建
      const cols = Array.isArray(columns) ? columns : [];
      if (!cols.length) return res.json({ success: true, id: tableId, table_key: key });
      let pending = cols.length;
      let failed = null;
      cols.forEach((c, i) => {
        const ctype = VALID_TYPES.includes(c.col_type) ? c.col_type : 'text';
        db.run(
          'INSERT INTO dt_columns (table_id, col_key, title, col_type, group_name, width, options, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
          [tableId, c.col_key || genKey('c'), c.title || ('列' + (i + 1)), ctype, c.group_name || '', c.width || 140, JSON.stringify(c.options || []), i],
          (e) => {
            if (e && !failed) failed = e.message;
            if (--pending === 0) {
              if (failed) return res.status(500).json({ error: failed });
              res.json({ success: true, id: tableId, table_key: key });
            }
          }
        );
      });
    }
  );
});

router.get('/:id', (req, res) => {
  const id = Number(req.params.id);
  db.get('SELECT * FROM dt_tables WHERE id = ?', [id], (err, table) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!table) return res.status(404).json({ error: '数据表不存在' });
    db.all('SELECT * FROM dt_columns WHERE table_id = ? ORDER BY sort_order ASC, id ASC', [id], (e2, cols) => {
      if (e2) return res.status(500).json({ error: e2.message });
      // 支持 ?game_id= 按游戏筛选
      const gameId = req.query.game_id ? Number(req.query.game_id) : null;
      const sql = gameId
        ? 'SELECT * FROM dt_rows WHERE table_id = ? AND game_id = ? ORDER BY sort_order ASC, id ASC'
        : 'SELECT * FROM dt_rows WHERE table_id = ? ORDER BY sort_order ASC, id ASC';
      const params = gameId ? [id, gameId] : [id];
      db.all(sql, params, (e3, rows) => {
        if (e3) return res.status(500).json({ error: e3.message });
        res.json({
          success: true,
          table: table,
          columns: cols.map((c) => Object.assign({}, c, { options: safeJson(c.options, []) })),
          rows: rows.map(parseRow)
        });
      });
    });
  });
});

router.patch('/:id', (req, res) => {
  const id = Number(req.params.id);
  const sets = [];
  const vals = [];
  ['title', 'icon', 'description'].forEach((f) => {
    if (req.body && req.body[f] !== undefined) { sets.push(`${f} = ?`); vals.push(req.body[f]); }
  });
  if (!sets.length) return res.status(400).json({ error: '没有可更新的字段' });
  vals.push(id);
  db.run(`UPDATE dt_tables SET ${sets.join(', ')}, updated_at = CURRENT_TIMESTAMP WHERE id = ?`, vals, function (err) {
    if (err) return res.status(500).json({ error: err.message });
    if (this.changes === 0) return res.status(404).json({ error: '数据表不存在' });
    res.json({ success: true });
  });
});

router.delete('/:id', (req, res) => {
  const id = Number(req.params.id);
  db.serialize(() => {
    db.run('BEGIN TRANSACTION');
    db.run('DELETE FROM dt_rows WHERE table_id = ?', [id]);
    db.run('DELETE FROM dt_columns WHERE table_id = ?', [id]);
    db.run('DELETE FROM dt_tables WHERE id = ?', [id], function (err) {
      if (err) {
        db.run('ROLLBACK');
        return res.status(500).json({ error: err.message });
      }
      db.run('COMMIT', (e2) => {
        if (e2) return res.status(500).json({ error: e2.message });
        res.json({ success: true });
      });
    });
  });
});

// ============ 列：新增 / 修改 / 删除 ============

router.post('/:id/columns', (req, res) => {
  const tableId = Number(req.params.id);
  const { title, col_type, group_name, width, options } = req.body || {};
  const ctype = VALID_TYPES.includes(col_type) ? col_type : 'text';
  db.get('SELECT COALESCE(MAX(sort_order), -1) AS m FROM dt_columns WHERE table_id = ?', [tableId], (err, r) => {
    if (err) return res.status(500).json({ error: err.message });
    const key = genKey('c');
    db.run(
      'INSERT INTO dt_columns (table_id, col_key, title, col_type, group_name, width, options, sort_order) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
      [tableId, key, title || '新列', ctype, group_name || '', width || 140, JSON.stringify(options || []), (r ? r.m : -1) + 1],
      function (e2) {
        if (e2) return res.status(500).json({ error: e2.message });
        res.json({ success: true, id: this.lastID, col_key: key });
      }
    );
  });
});

router.patch('/:id/columns/:colId', (req, res) => {
  const tableId = Number(req.params.id);
  const colId = Number(req.params.colId);
  const sets = [];
  const vals = [];
  if (req.body.title !== undefined) { sets.push('title = ?'); vals.push(req.body.title); }
  if (req.body.col_type !== undefined && VALID_TYPES.includes(req.body.col_type)) {
    sets.push('col_type = ?'); vals.push(req.body.col_type);
  }
  if (req.body.group_name !== undefined) { sets.push('group_name = ?'); vals.push(req.body.group_name); }
  if (req.body.width !== undefined) { sets.push('width = ?'); vals.push(Number(req.body.width) || 140); }
  if (req.body.options !== undefined) { sets.push('options = ?'); vals.push(JSON.stringify(req.body.options)); }
  if (req.body.sort_order !== undefined) { sets.push('sort_order = ?'); vals.push(Number(req.body.sort_order) || 0); }
  if (!sets.length) return res.status(400).json({ error: '没有可更新的字段' });
  vals.push(colId, tableId);
  db.run(`UPDATE dt_columns SET ${sets.join(', ')} WHERE id = ? AND table_id = ?`, vals, function (err) {
    if (err) return res.status(500).json({ error: err.message });
    if (this.changes === 0) return res.status(404).json({ error: '列不存在' });
    res.json({ success: true });
  });
});

router.delete('/:id/columns/:colId', (req, res) => {
  const tableId = Number(req.params.id);
  const colId = Number(req.params.colId);
  db.get('SELECT col_key FROM dt_columns WHERE id = ? AND table_id = ?', [colId, tableId], (err, col) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!col) return res.status(404).json({ error: '列不存在' });
    db.run('DELETE FROM dt_columns WHERE id = ? AND table_id = ?', [colId, tableId], (e2) => {
      if (e2) return res.status(500).json({ error: e2.message });
      // 清理各行中该列数据
      db.all('SELECT id, cells FROM dt_rows WHERE table_id = ?', [tableId], (e3, rows) => {
        if (e3) return res.json({ success: true });
        let pending = rows.length;
        if (!pending) return res.json({ success: true });
        rows.forEach((r) => {
          const cells = safeJson(r.cells, {});
          delete cells[col.col_key];
          db.run('UPDATE dt_rows SET cells = ? WHERE id = ?', [JSON.stringify(cells), r.id], () => {
            if (--pending === 0) res.json({ success: true });
          });
        });
      });
    });
  });
});

// ============ 行：新增 / 改单元格 / 删除 / 排序 / 批量导入 ============

router.post('/:id/rows', (req, res) => {
  const tableId = Number(req.params.id);
  const { cells, game_id } = req.body || {};
  db.get('SELECT COALESCE(MAX(sort_order), -1) AS m FROM dt_rows WHERE table_id = ?', [tableId], (err, r) => {
    if (err) return res.status(500).json({ error: err.message });
    db.run(
      'INSERT INTO dt_rows (table_id, game_id, cells, sort_order) VALUES (?, ?, ?, ?)',
      [tableId, game_id ? Number(game_id) : null, JSON.stringify(cells || {}), (r ? r.m : -1) + 1],
      function (e2) {
        if (e2) return res.status(500).json({ error: e2.message });
        res.json({ success: true, id: this.lastID });
      }
    );
  });
});

// 改单元格：body.cells 为局部合并（只覆盖传入的列）
router.patch('/:id/rows/:rowId', (req, res) => {
  const tableId = Number(req.params.id);
  const rowId = Number(req.params.rowId);
  db.get('SELECT * FROM dt_rows WHERE id = ? AND table_id = ?', [rowId, tableId], (err, row) => {
    if (err) return res.status(500).json({ error: err.message });
    if (!row) return res.status(404).json({ error: '行不存在' });
    const cells = safeJson(row.cells, {});
    const incoming = (req.body && req.body.cells) || {};
    Object.keys(incoming).forEach((k) => { cells[k] = incoming[k]; });
    const sets = ['cells = ?', 'updated_at = CURRENT_TIMESTAMP'];
    const vals = [JSON.stringify(cells)];
    if (req.body && req.body.game_id !== undefined) {
      sets.push('game_id = ?');
      vals.push(req.body.game_id ? Number(req.body.game_id) : null);
    }
    vals.push(rowId, tableId);
    db.run(`UPDATE dt_rows SET ${sets.join(', ')} WHERE id = ? AND table_id = ?`, vals, function (e2) {
      if (e2) return res.status(500).json({ error: e2.message });
      res.json({ success: true });
    });
  });
});

router.delete('/:id/rows/:rowId', (req, res) => {
  const tableId = Number(req.params.id);
  const rowId = Number(req.params.rowId);
  db.run('DELETE FROM dt_rows WHERE id = ? AND table_id = ?', [rowId, tableId], function (err) {
    if (err) return res.status(500).json({ error: err.message });
    if (this.changes === 0) return res.status(404).json({ error: '行不存在' });
    res.json({ success: true });
  });
});

// 批量改单元格：body.updates = [{ row_id, cells: { col_key: value } }]，单事务原子提交
// 供「填充柄批量填充 / 批量清除 / 粘贴 / 撤销重做」使用，避免逐行 PATCH 造成半成品状态
router.put('/:id/rows/batch', (req, res) => {
  const tableId = Number(req.params.id);
  const updates = (req.body && req.body.updates) || [];
  if (!Array.isArray(updates) || !updates.length) {
    return res.status(400).json({ error: 'updates 必须是非空数组' });
  }
  const MAX_ROWS = 2000;
  if (updates.length > MAX_ROWS) {
    return res.status(400).json({ error: `单次批量最多 ${MAX_ROWS} 行，请分批操作` });
  }

  let pending = updates.length;
  let failed = null;
  let done = false;

  const finish = () => {
    if (done) return;
    done = true;
    if (failed) {
      db.run('ROLLBACK');
      return res.status(500).json({ error: failed });
    }
    db.run('COMMIT', (e) => {
      if (e) return res.status(500).json({ error: e.message });
      res.json({ success: true, updated: updates.length });
    });
  };

  db.serialize(() => {
    db.run('BEGIN TRANSACTION');
    updates.forEach((u) => {
      const rowId = Number(u && u.row_id);
      const incoming = (u && u.cells) || {};
      if (!rowId || !Object.keys(incoming).length) {
        if (--pending === 0) finish();
        return;
      }
      db.get('SELECT cells FROM dt_rows WHERE id = ? AND table_id = ?', [rowId, tableId], (err, row) => {
        if (err || !row) {
          if (!failed) failed = err ? err.message : `行不存在: ${rowId}`;
          if (--pending === 0) finish();
          return;
        }
        const cells = safeJson(row.cells, {});
        Object.keys(incoming).forEach((k) => { cells[k] = incoming[k]; });
        db.run(
          'UPDATE dt_rows SET cells = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ? AND table_id = ?',
          [JSON.stringify(cells), rowId, tableId],
          (e2) => {
            if (e2 && !failed) failed = e2.message;
            if (--pending === 0) finish();
          }
        );
      });
    });
  });
});

router.put('/:id/rows/reorder', (req, res) => {
  const tableId = Number(req.params.id);
  const ids = (req.body && req.body.ids) || [];
  if (!Array.isArray(ids) || !ids.length) return res.status(400).json({ error: 'ids 必须是非空数组' });
  db.serialize(() => {
    db.run('BEGIN TRANSACTION');
    let pending = ids.length;
    let failed = null;
    ids.forEach((rid, i) => {
      db.run('UPDATE dt_rows SET sort_order = ? WHERE id = ? AND table_id = ?', [i, Number(rid), tableId], (e) => {
        if (e && !failed) failed = e.message;
        if (--pending === 0) {
          if (failed) { db.run('ROLLBACK'); return res.status(500).json({ error: failed }); }
          db.run('COMMIT', (e2) => {
            if (e2) return res.status(500).json({ error: e2.message });
            res.json({ success: true });
          });
        }
      });
    });
  });
});

// 批量导入：body.rows = [{cells:{col_key:value}, game_id?}, ...]
router.post('/:id/import', (req, res) => {
  const tableId = Number(req.params.id);
  const rows = (req.body && req.body.rows) || [];
  if (!Array.isArray(rows) || !rows.length) return res.status(400).json({ error: 'rows 必须是非空数组' });
  db.get('SELECT COALESCE(MAX(sort_order), -1) AS m FROM dt_rows WHERE table_id = ?', [tableId], (err, r) => {
    if (err) return res.status(500).json({ error: err.message });
    let base = (r ? r.m : -1) + 1;
    db.serialize(() => {
      db.run('BEGIN TRANSACTION');
      let pending = rows.length;
      let failed = null;
      rows.forEach((row, i) => {
        db.run(
          'INSERT INTO dt_rows (table_id, game_id, cells, sort_order) VALUES (?, ?, ?, ?)',
          [tableId, row.game_id ? Number(row.game_id) : null, JSON.stringify(row.cells || {}), base + i],
          (e) => {
            if (e && !failed) failed = e.message;
            if (--pending === 0) {
              if (failed) { db.run('ROLLBACK'); return res.status(500).json({ error: failed }); }
              db.run('COMMIT', (e2) => {
                if (e2) return res.status(500).json({ error: e2.message });
                res.json({ success: true, imported: rows.length });
              });
            }
          }
        );
      });
    });
  });
});

module.exports = router;
