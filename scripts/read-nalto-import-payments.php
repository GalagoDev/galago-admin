<?php
declare(strict_types=1);

// CLI-only, SELECT-only bridge on the shared host. No public endpoint or Nalto writes.
if (PHP_SAPI !== 'cli') { http_response_code(404); exit; }
try {
    $app = getenv('NALTO_APP_PATH') ?: '';
    $companyId = getenv('NALTO_COMPANY_ID') ?: '';
    if ($app === '' || $app[0] !== '/' || !preg_match('/^[a-zA-Z0-9-]{1,64}$/D', $companyId)) throw new RuntimeException('Configuration');
    $config = require rtrim($app, '/') . '/config.php';
    $db = new PDO($config['dsn'], $config['user'] ?? '', $config['password'] ?? '', [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
        PDO::ATTR_TIMEOUT => 15,
    ]);
    if ($db->getAttribute(PDO::ATTR_DRIVER_NAME) === 'mysql') {
        $db->exec('SET NAMES utf8mb4');
        $db->exec('SET TRANSACTION READ ONLY');
    } else $db->exec('PRAGMA query_only=ON');
    $db->beginTransaction();
    $query = function(string $sql, array $args) use ($db): PDOStatement {
        $statement = $db->prepare($sql); $statement->execute($args); return $statement;
    };
    $company = $query('SELECT id,name FROM companies WHERE id=?', [$companyId])->fetch();
    if (!$company) throw new RuntimeException('Company');
    $supplierFor = static function (string $text): ?string {
        $matches = [];
        foreach (['TADEX'=>'TADEX', 'SHENGFENG'=>'SHENGFENG?', 'HUIDA'=>'HUIDA\s+IMPORT', 'BOLEN'=>'LANGFANG\s+BOLEN'] as $id=>$pattern) {
            if (preg_match('/\b'.$pattern.'\b/i', $text)) $matches[] = $id;
        }
        return count($matches) === 1 && !preg_match('/\bGARMA\b/i', $text) ? $matches[0] : null;
    };
    if (($argv[1] ?? '') === '--receipts') {
        // Only posted stock movements count. PURCHASE_COST, draft invoices and transfers do not.
        $rows = $query("SELECT d.id,d.number,d.partner,d.doc_date,d.payload
            FROM documents d WHERE d.company_id=? AND d.kind='PURCHASE' AND d.total>0
              AND (UPPER(d.partner) LIKE '%TADEX%' OR UPPER(d.partner) LIKE '%SHENGFEN%'
                   OR UPPER(d.partner) LIKE '%HUIDA%' OR UPPER(d.partner) LIKE '%LANGFANG%')
              AND EXISTS (SELECT 1 FROM inventory i WHERE i.company_id=d.company_id
                          AND i.document_id=d.id AND i.quantity>0)", [$companyId]);
        $receipts = [];
        $stockReferences = [];
        $today = (new DateTimeImmutable('now', new DateTimeZone('Europe/Sarajevo')))->format('Y-m-d');
        while ($row = $rows->fetch()) {
            $p = json_decode($row['payload'], true, 512, JSON_THROW_ON_ERROR);
            $details = $p['details'] ?? [];
            if (preg_match('/^(DRAFT|STORNO)\b/i', trim($row['number'])) ||
                !empty($p['cancelled']) || !empty($p['reversed']) ||
                preg_match('/CANCEL|STORNO|VOID|DRAFT/i', $details['accounting_status'] ?? '')) continue;
            $supplier = $supplierFor($row['partner']);
            $reference = trim((string)($p['reference'] ?? ''));
            $date = ($details['purchase_header']['delivery_date'] ?? '') ?: $row['doc_date'];
            $currency = strtoupper(trim($details['currency'] ?? ''));
            if (!$supplier || $reference === '' || $date > $today || $row['doc_date'] > $today ||
                !in_array($currency, ['USD','EUR','BAM'], true)) continue;
            // Historical stock imports are hints, not confirmed deliveries or financial allocations.
            $confirmed = !preg_match('/^TEST\b/i', trim($row['number'])) &&
                (strtoupper($p['mode'] ?? '') !== 'TEST' || !empty($details['operational_confirmation']['created'])) &&
                !preg_match('/REVIEW/i', $details['accounting_status'] ?? '');
            $stockReferences[] = ['supplier'=>$supplier, 'invoice'=>$reference, 'date'=>$date, 'confirmed'=>$confirmed];
            if (!$confirmed) continue;
            $receipts[] = ['id'=>(string)$row['id'], 'number'=>$row['number'], 'date'=>$date,
                'supplier'=>$supplier, 'invoice'=>$reference, 'currency'=>$currency];
        }
        $db->commit();
        echo json_encode(['companyId'=>$company['id'], 'receipts'=>$receipts, 'stockReferences'=>$stockReferences], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
        exit;
    }
    $range = $query('SELECT MIN(statement_date) AS first_date,MAX(statement_date) AS last_date FROM finance_statements WHERE company_id=?', [$companyId])->fetch();
    $rows = $query("SELECT t.id,t.transaction_date,t.partner,t.reference,t.amount,a.name AS account_name,a.currency,
        s.number AS statement_number,s.file_id,m.category
        FROM finance_transactions t
        JOIN finance_statements s ON s.id=t.statement_id AND s.company_id=t.company_id
        JOIN finance_accounts a ON a.id=s.account_id AND a.company_id=t.company_id
        LEFT JOIN bank_transaction_meta m ON m.transaction_id=t.id AND m.company_id=t.company_id
        WHERE t.company_id=? AND t.amount<0 AND (
          UPPER(t.partner) LIKE '%TADEX%' OR UPPER(t.reference) LIKE '%TADEX%'
          OR UPPER(t.partner) LIKE '%SHENGFEN%' OR UPPER(t.reference) LIKE '%SHENGFEN%'
          OR UPPER(t.partner) LIKE '%HUIDA%' OR UPPER(t.reference) LIKE '%HUIDA%'
          OR UPPER(t.partner) LIKE '%LANGFANG%' OR UPPER(t.reference) LIKE '%LANGFANG%'
          OR a.name LIKE '%53201200' OR a.name LIKE '%53201300'
        ) ORDER BY t.transaction_date,t.id", [$companyId])->fetchAll();
    if (count($rows) > 20000) throw new RuntimeException('Limit');
    $payments = [];
    $documentIds = [];
    foreach ($rows as $row) {
        $description = strtoupper($row['partner'] . ' ' . $row['reference']);
        $supplier = $supplierFor($description);
        $fee = $row['category'] === 'BANK_FEE' || preg_match('/PROVIZIJ|NAKNAD|BANK.*FEE|TROSKOVI INO BANKE/', $description);
        // Principal funding on account 50 and FX purchases are not a second supplier payment.
        if ($row['category'] === 'TRANSFER' || preg_match('/KUPOPRODAJ|FX SPOT|PRENOS.*VLASTIT|PRENOS.*SOPSTVEN|KONVERZIJA VALUTE/', $description)) continue;
        if ($fee && !$supplier) continue;
        $payments[] = [
            'id' => $row['id'], 'date' => $row['transaction_date'], 'partner' => $row['partner'],
            'reference' => $row['reference'], 'amountMinor' => abs((int)$row['amount']),
            'currency' => $row['currency'], 'kind' => $fee ? 'fee' : 'payment', 'supplier' => $supplier,
            'statement' => $row['statement_number'], 'account' => $row['account_name'], 'fileId' => $row['file_id'],
        ];
        if (!$fee && $row['file_id'] && (!$supplier || preg_match('/53201[23]00$/', $row['account_name']))) $documentIds[$row['file_id']] = true;
    }
    $documents = [];
    $known = json_decode(getenv('NALTO_KNOWN_DOCUMENTS') ?: '{}', true, 512, JSON_THROW_ON_ERROR);
    foreach (array_keys($documentIds) as $id) {
        $meta = $query('SELECT id,sha256 FROM finance_files WHERE id=? AND company_id=?', [$id,$companyId])->fetch();
        if ($meta && isset($known[$id]) && $known[$id] === $meta['sha256']) { $documents[] = $meta + ['content'=>null]; continue; }
        $file = $query('SELECT id,sha256,content FROM finance_files WHERE id=? AND company_id=?', [$id,$companyId])->fetch();
        if (!$file || strlen($file['content']) > 14 * 1024 * 1024) throw new RuntimeException('Statement file');
        $documents[] = $file;
    }
    $db->commit();
    echo json_encode(['companyId' => $company['id'], 'companyName' => $company['name'],
        'sourceFrom' => $range['first_date'], 'sourceThrough' => $range['last_date'], 'payments' => $payments, 'documents' => $documents], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE);
} catch (Throwable $error) {
    fwrite(STDERR, "Nalto payment source unavailable.\n");
    exit(1);
}
