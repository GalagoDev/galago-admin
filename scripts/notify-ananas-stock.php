<?php
declare(strict_types=1);

// Installed beside Nalto's private app directory. Only called after a committed
// device sync, outside the customer response, fiscal queue and VAT transactions.
if (($cid ?? '') !== '3458877b-cd21-4bed-b15c-6c91494c6233' || db()->inTransaction()) return;

// Heartbeats without warehouse changes must never wake the marketplace worker.
// Keep a local digest only. No inventory or customer data goes into the POST.
$digest = static function () use ($cid): string {
    $today = (new DateTimeImmutable('now', new DateTimeZone('Europe/Sarajevo')))->format('Y-m-d');
    $rows = query('SELECT w.code, SUM(w.quantity) AS units, SUM(CASE WHEN EXISTS (
            SELECT 1 FROM sales_context s WHERE s.company_id=w.company_id
              AND s.document_id=w.document_id AND s.channel=?
        ) THEN -w.quantity ELSE 0 END) AS booked
        FROM warehouse_inventory w JOIN documents d ON d.id=w.document_id AND d.company_id=w.company_id
        WHERE w.company_id=? AND w.warehouse_name=? AND d.doc_date<=?
        GROUP BY w.code ORDER BY w.code', ['Ananas', $cid, 'Glavno skladište', $today])->fetchAll(PDO::FETCH_NUM);
    if (!$rows) throw new RuntimeException('Missing stock');
    return hash('sha256', json_encode($rows, JSON_THROW_ON_ERROR));
};
$state = __DIR__.'/delivered.sha256';
$key = trim((string)file_get_contents(__DIR__.'/wake.key'));
if (!preg_match('/^[a-f0-9]{64}$/D', $key)) throw new RuntimeException('Missing notification key');
$lock = fopen(__DIR__.'/notify.lock', 'c');
if (!$lock) throw new RuntimeException('Missing notification lock');
try {
    if (!flock($lock, LOCK_EX)) return;
    $current = $digest();
    if (is_file($state) && file_get_contents($state) === $current) return;
    $time = (string)time();
    $signature = hash_hmac('sha256', 'nalto-stock:'.$time, $key);
    $curl = curl_init('https://magenta-tarsier-949777.hostingersite.com/api/integrations/ananas/nalto-stock');
    curl_setopt_array($curl, [
        CURLOPT_POST => true, CURLOPT_POSTFIELDS => '', CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 3, CURLOPT_TIMEOUT => 12, CURLOPT_FOLLOWLOCATION => false,
        CURLOPT_HTTPHEADER => ['X-Nalto-Time: '.$time, 'X-Nalto-Signature: '.$signature],
    ]);
    $ok = curl_exec($curl) !== false && curl_getinfo($curl, CURLINFO_RESPONSE_CODE) === 204;
    if (!$ok) throw new RuntimeException('Stock check pending');
    if (file_put_contents($state.'.tmp', $current) !== 64 || !rename($state.'.tmp', $state)) {
        throw new RuntimeException('Cannot store stock acknowledgment');
    }
} finally {
    fclose($lock);
}
