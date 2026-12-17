<?php
declare(strict_types=1);

// Private CLI bridge. All application data is read inside a read-only transaction.
if (PHP_SAPI !== 'cli') {
    http_response_code(404);
    exit;
}

try {
    $app = getenv('NALTO_APP_PATH') ?: '';
    $companyId = getenv('NALTO_COMPANY_ID') ?: '';
    if ($app === '' || $app[0] !== '/' || $companyId !== '3458877b-cd21-4bed-b15c-6c91494c6233') {
        throw new RuntimeException('Configuration');
    }

    $config = require rtrim($app, '/') . '/config.php';
    $db = new PDO($config['dsn'], $config['user'] ?? '', $config['password'] ?? '', [
        PDO::ATTR_ERRMODE => PDO::ERRMODE_EXCEPTION,
        PDO::ATTR_DEFAULT_FETCH_MODE => PDO::FETCH_ASSOC,
        PDO::ATTR_EMULATE_PREPARES => false,
        PDO::ATTR_TIMEOUT => 15,
    ]);
    $driver = $db->getAttribute(PDO::ATTR_DRIVER_NAME);
    if ($driver === 'mysql') {
        $db->exec('SET NAMES utf8mb4');
        $db->exec('SET TRANSACTION READ ONLY');
    } elseif ($driver === 'sqlite') {
        $db->exec('PRAGMA query_only=ON');
    } else {
        throw new RuntimeException('Unsupported database');
    }
    $db->beginTransaction();

    $query = function (string $sql, array $args) use ($db): PDOStatement {
        $statement = $db->prepare($sql);
        $statement->execute($args);
        return $statement;
    };
    if (!$query('SELECT id FROM companies WHERE id=?', [$companyId])->fetch()) {
        throw new RuntimeException('Company');
    }

    $warehouseIds = [];
    $warehouses = $query('SELECT warehouse_id,warehouse_name FROM warehouse_inventory WHERE company_id=? GROUP BY warehouse_id,warehouse_name', [$companyId]);
    foreach ($warehouses as $warehouse) {
        if ($warehouse['warehouse_name'] === 'Glavno skladište') {
            $warehouseIds[(string)$warehouse['warehouse_id']] = true;
        }
    }
    if (count($warehouseIds) !== 1) {
        throw new RuntimeException('Missing or ambiguous warehouse');
    }
    $warehouseId = array_key_first($warehouseIds);
    $today = (new DateTimeImmutable('now', new DateTimeZone('Europe/Sarajevo')))->format('Y-m-d');
    $rows = $query('SELECT w.code,SUM(w.quantity) AS quantity_thousandths,
        SUM(CASE WHEN EXISTS (
          SELECT 1 FROM sales_context s WHERE s.company_id=w.company_id
            AND s.document_id=w.document_id AND s.channel=?
        ) THEN -w.quantity ELSE 0 END) AS ananas_thousandths
        FROM warehouse_inventory w
        JOIN documents d ON d.id=w.document_id AND d.company_id=w.company_id
        WHERE w.company_id=? AND w.warehouse_id=? AND w.warehouse_name=? AND d.doc_date<=?
        GROUP BY w.code ORDER BY LENGTH(w.code),w.code', ['Ananas', $companyId, $warehouseId, 'Glavno skladište', $today]);

    $stocks = [];
    foreach ($rows as $row) {
        $code = (string)$row['code'];
        $quantity = (string)$row['quantity_thousandths'];
        if (!preg_match('/^[a-zA-Z0-9._-]{1,100}$/D', $code) || !preg_match('/^-?\d+$/D', $quantity)) {
            throw new RuntimeException('Invalid inventory row');
        }
        if (abs((float)$quantity) > 900000000000000 || isset($stocks[$code])) {
            throw new RuntimeException('Invalid inventory quantity or duplicate code');
        }
        // Nalto stores three decimal places. Keep negative and fractional balances for caller validation.
        $stocks[$code] = ['code' => $code, 'name' => null, 'quantity' => ((int)$quantity) / 1000,
            'ananasBooked' => ((int)$row['ananas_thousandths']) / 1000];
    }
    if (!$stocks || count($stocks) > 5000) {
        throw new RuntimeException('Missing or oversized warehouse inventory');
    }

    // Use current Nalto product names, keyed by code rather than the unrelated product ID.
    $workspace = $query('SELECT payload FROM desktop_workspaces WHERE company_id=? ORDER BY updated DESC LIMIT 1', [$companyId])->fetch();
    if ($workspace) {
        if (strlen($workspace['payload']) > 32 * 1024 * 1024) {
            throw new RuntimeException('Oversized product snapshot');
        }
        $data = json_decode($workspace['payload'], true, 512, JSON_THROW_ON_ERROR);
        $seenCodes = [];
        foreach ($data['products'] ?? [] as $product) {
            $code = (string)($product['code'] ?? '');
            if (!isset($stocks[$code])) {
                continue;
            }
            $name = trim((string)($product['name'] ?? ''));
            if (isset($seenCodes[$code]) || $name === '' || strlen($name) > 2000 || !empty($product['service'])) {
                throw new RuntimeException('Invalid or ambiguous product identity');
            }
            $seenCodes[$code] = true;
            $stocks[$code]['name'] = $name;
        }
    }

    // Older snapshots may not have a master product. Recover its latest recorded document name.
    $missing = array_filter($stocks, static fn(array $stock): bool => $stock['name'] === null);
    if ($missing) {
        $documents = $query('SELECT id,doc_date,payload FROM documents WHERE company_id=? AND doc_date<=? ORDER BY doc_date DESC,id DESC', [$companyId, $today]);
        $nameVersions = [];
        $count = 0;
        foreach ($documents as $document) {
            if (++$count > 100000 || strlen($document['payload']) > 4 * 1024 * 1024) {
                throw new RuntimeException('Oversized document history');
            }
            $payload = json_decode($document['payload'], true, 512, JSON_THROW_ON_ERROR);
            foreach ($payload['lines'] ?? [] as $line) {
                $code = (string)($line['code'] ?? '');
                $name = trim((string)($line['name'] ?? ''));
                if (!isset($missing[$code]) || $name === '' || strlen($name) > 2000 || !empty($line['service'])) {
                    continue;
                }
                $version = $document['doc_date'] . '|' . (string)($payload['issued_at'] ?? '') . '|' . $document['id'];
                if (!isset($nameVersions[$code]) || strcmp($version, $nameVersions[$code]) > 0) {
                    $stocks[$code]['name'] = $name;
                    $nameVersions[$code] = $version;
                }
            }
        }
    }
    foreach ($stocks as $stock) {
        if ($stock['name'] === null) {
            throw new RuntimeException('Warehouse code has no verified product name');
        }
    }

    $db->commit();
    echo json_encode(['companyId' => $companyId, 'stocks' => array_values($stocks)], JSON_THROW_ON_ERROR | JSON_UNESCAPED_UNICODE) . "\n";
} catch (Throwable $error) {
    if (isset($db) && $db->inTransaction()) {
        $db->rollBack();
    }
    fwrite(STDERR, "Nalto stock source unavailable.\n");
    exit(1);
}
