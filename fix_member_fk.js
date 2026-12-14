/**
 * 修复 members→users 合并迁移遗留的悬空外键（根治）
 *
 * 背景：
 *   migration_merge_users_members.js 把 members 表的数据搬到 users 表，
 *   并把 members 表清空/改名；但 SQLite 不支持 ALTER 外键定义，
 *   导致 devices.assigned_to / tests.tester_id / bugs.assignee_id
 *   仍指向 members(id) —— 而 members 表已空 →
 *   任何带这些字段的新增/更新都报 SQLITE_CONSTRAINT: FOREIGN KEY constraint failed。
 *
 * 本模块检测这三张表的 DDL，若仍 REFERENCES members，则在事务内重建表：
 *   CREATE 新表(FK 改指 users) → 复制全部数据 → DROP 旧表 → RENAME → 重建索引。
 * 幂等：已指向 users 的表自动跳过。
 *
 * 用法：
 *   1) 模块方式（server.js 启动自动调用）：
 *      const { fixMemberFks } = require('./fix_member_fk');
 *      fixMemberFks(db).then(...).catch(...);
 *   2) 独立执行：node fix_member_fk.js
 */

// 需要修复的表 → 其悬空外键字段（仅用于日志说明，实际按 DDL 文本 Detection）
const TARGET_TABLES = ['devices', 'tests', 'bugs'];

function run(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.run(sql, params, function (err) {
      if (err) reject(err);
      else resolve(this);
    });
  });
}
function all(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.all(sql, params, (err, rows) => {
      if (err) reject(err);
      else resolve(rows);
    });
  });
}
function get(db, sql, params = []) {
  return new Promise((resolve, reject) => {
    db.get(sql, params, (err, row) => {
      if (err) reject(err);
      else resolve(row);
    });
  });
}

/**
 * 执行外键修复
 * @param {object} db  sqlite3 Database 实例（database.js 导出）
 * @returns {Promise<{fixed: string[], skipped: string[]}>}
 */
async function fixMemberFks(db) {
  const fixed = [];
  const skipped = [];

  // 外键开关必须在事务外切换。先关闭，避免 DROP 父表时被引用表阻挡。
  await run(db, 'PRAGMA foreign_keys=OFF');

  try {
    for (const table of TARGET_TABLES) {
      const row = await get(db, "SELECT sql FROM sqlite_master WHERE type='table' AND name = ?", [table]);
      if (!row || !row.sql) {
        skipped.push(table + '(表不存在)');
        continue;
      }
      // 已指向 users 或无 members 引用 → 跳过（幂等）
      if (!/references\s+members\s*\(/i.test(row.sql)) {
        skipped.push(table + '(已正常)');
        continue;
      }

      // 拿全部列名（保持顺序），用于精确复制数据
      const cols = await all(db, `PRAGMA table_info("${table}")`);
      const colNames = cols.map((c) => c.name);
      const colList = colNames.map((n) => `"${n}"`).join(', ');

      // 收集该表的显式索引（重建后需还原）
      const indexes = await all(
        db,
        "SELECT name, sql FROM sqlite_master WHERE type='index' AND tbl_name = ? AND sql IS NOT NULL",
        [table]
      );

      // 生成新表 DDL：改表名 + FOREIGN KEY 指向 users
      const tmp = table + '__fkfix';
      let newDdl = row.sql.replace(/^CREATE TABLE\s+(?:IF NOT EXISTS\s+)?["`\[]?[\w]+["`\]]?\s*\(/i, `CREATE TABLE "${tmp}" (`);
      newDdl = newDdl.replace(/REFERENCES\s+members\s*\(/gi, 'REFERENCES users(');

      // 事务内重建
      await run(db, 'BEGIN TRANSACTION');
      try {
        await run(db, `DROP TABLE IF EXISTS "${tmp}"`);
        await run(db, newDdl);
        await run(db, `INSERT INTO "${tmp}" (${colList}) SELECT ${colList} FROM "${table}"`);
        await run(db, `DROP TABLE "${table}"`);
        await run(db, `ALTER TABLE "${tmp}" RENAME TO "${table}"`);
        for (const ix of indexes) {
          if (ix.sql) await run(db, ix.sql);
        }
        await run(db, 'COMMIT');
        fixed.push(table);
      } catch (e) {
        await run(db, 'ROLLBACK').catch(() => {});
        throw new Error(`重建 ${table} 失败: ${e.message}`);
      }
    }
  } finally {
    // 无论成功失败都恢复外键检查
    await run(db, 'PRAGMA foreign_keys=ON');
  }

  return { fixed, skipped };
}

module.exports = { fixMemberFks };

// 独立执行入口
if (require.main === module) {
  const db = require('./database');
  fixMemberFks(db)
    .then(({ fixed, skipped }) => {
      console.log('[外键修复] 完成。已修复:', fixed.join(', ') || '(无)', '| 跳过:', skipped.join(', ') || '(无)');
      db.close();
    })
    .catch((e) => {
      console.error('[外键修复] 失败:', e.message);
      db.close();
      process.exit(1);
    });
}
