/**
 * Read-only: units of each product sold in paid nutrient packs. Before pack payments reduced stock,
 * these units were never taken off, so compare the counts with a physical count before correcting anything.
 *
 *   node scripts/pack-stock-report.cjs --db=<database name> [--before=<ISO date the fix was deployed>]
 *
 * It also lists products whose stock is below zero, with the dates and quantities of their paid orders.
 *
 * --db must match the database in DATABASE_URL, so the wrong one cannot be read by accident.
 * It prints product data only: no customers, payment references or credentials.
 */
require('dotenv').config({ quiet: true });
const mariadb = require('mariadb');

const option = (name) => process.argv.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);

async function main() {
  const url = new URL(process.env.DATABASE_URL || '');
  const database = url.pathname.slice(1);
  if (option('db') !== database) throw new Error(`Pass --db=${database} to confirm the database to read.`);
  const before = new Date(option('before') || Date.now());
  if (Number.isNaN(before.getTime())) throw new Error('--before must be a date.');

  const connection = await mariadb.createConnection({
    host: url.hostname, port: Number(url.port) || 3306, database,
    user: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    ssl: process.env.PACK_REPORT_NO_SSL === '1' ? undefined : { rejectUnauthorized: false },
    connectTimeout: 20000, bigIntAsNumber: true, decimalAsNumber: true, insertIdAsNumber: true,
  });
  try {
    await connection.query('START TRANSACTION READ ONLY');
    const paidPacks = `
      FROM \`Order\` o JOIN Payment p ON p.orderId = o.id
      WHERE p.status = 'success' AND COALESCE(p.paidAt, p.createdAt) < ?
        AND (p.metadata LIKE '%"checkoutType":"pack"%' OR o.notes LIKE 'Pack checkout for %')`;
    const [totals] = await connection.query(
      `SELECT COUNT(*) orders, MIN(COALESCE(p.paidAt, p.createdAt)) first, MAX(COALESCE(p.paidAt, p.createdAt)) last ${paidPacks}`, [before]);
    const rows = await connection.query(
      `SELECT s.id, s.name, s.stock, SUM(oi.quantity) soldInPacks, COUNT(DISTINCT oi.orderId) orders
       FROM OrderItem oi JOIN Supplement s ON s.id = oi.supplementId
       WHERE oi.orderId IN (SELECT o.id ${paidPacks})
       GROUP BY s.id, s.name, s.stock ORDER BY soldInPacks DESC, s.id`, [before]);
    const negative = await connection.query(
      `SELECT s.id, s.name, s.stock, s.status,
              COALESCE(SUM(paid.quantity), 0) sold, COUNT(DISTINCT paid.orderId) orders,
              GROUP_CONCAT(CONCAT(DATE_FORMAT(paid.paidOn, '%Y-%m-%d'), ' x', paid.quantity) ORDER BY paid.paidOn SEPARATOR ', ') sales
       FROM Supplement s
       LEFT JOIN (
         SELECT oi.supplementId, oi.orderId, oi.quantity, COALESCE(p.paidAt, p.createdAt) paidOn
         FROM OrderItem oi JOIN Payment p ON p.orderId = oi.orderId WHERE p.status = 'success'
       ) paid ON paid.supplementId = s.id
       WHERE s.stock < 0 GROUP BY s.id, s.name, s.stock, s.status ORDER BY s.stock, s.id`);

    console.log(`Database: ${database}`);
    console.log(`Paid pack orders: ${totals.orders}${totals.orders ? ` (${totals.first.toISOString().slice(0, 10)} to ${totals.last.toISOString().slice(0, 10)})` : ''}`);
    console.log(`Products already below zero stock: ${negative.length}`);
    for (const row of negative) {
      console.log(`  #${row.id} ${row.name} | stock ${row.stock} (${row.status}) | sold ${row.sold} in ${row.orders} paid orders | ${row.sales || 'no paid orders'}`);
    }
    console.log('Paid pack sales by product:');
    console.table(rows.map((row) => ({
      id: row.id, product: row.name, 'pack orders': row.orders, 'sold in packs': row.soldInPacks,
      'recorded stock': row.stock, 'if corrected': row.stock - row.soldInPacks,
    })));
  } finally {
    await connection.query('ROLLBACK').catch(() => undefined);
    await connection.end();
  }
}

main().catch((error) => { console.error(error.message); process.exitCode = 1; });
